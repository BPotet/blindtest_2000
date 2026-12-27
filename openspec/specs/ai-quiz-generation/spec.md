# ai-quiz-generation

_Spec de la fonctionnalité « générer un quiz par IA » : à partir d'un thème ou
d'une chanson de référence, un LLM (API OpenAI-compatible) propose des morceaux
et des QCM en mode audio (`mediaMode: "audio"`, défaut), ou des manches
visuelles sans audio en mode image (`mediaMode: "image"`). En mode audio, le
serveur vérifie chaque candidat contre les extraits officiels iTunes/Deezer
(prioritaires) avant de basculer, en dernier recours, sur une recherche
YouTube. En mode image, chaque image proposée (URL directe ou recherche libre)
est vérifiée par un résolveur sûr avant d'être renseignée ; si aucune image sûre
n'est trouvée après toutes les tentatives, la manche au QCM valide est
**conservée sans image** (`imageMissing: true`, signalée dans `missingImages` et
affichée avec un badge/avertissement « Image manquante » dans l'éditeur) pour
être complétée ou enregistrée sans image. En mode audio, l'hôte peut aussi
activer explicitement `skipVerification: true` (« Ne pas vérifier les
extraits ») : aucune résolution preview/YouTube (ni catalogue en mode chanson)
n'est alors lancée, et chaque manche audio au QCM valide est **conservée sans
extrait** (`audioMissing: true`, `youtube: ""`, aucun champ `audioSource` ni
`preview*`, signalée dans `missingAudio` et affichée avec un
badge/avertissement « Extrait à compléter » dans l'éditeur) pour être complétée
manuellement ou enregistrée sans audio. Par défaut (`skipVerification` absent ou
faux), la vérification stricte reste la règle : aucune manche sans source audio
vérifiée n'est produite. Le résultat est un brouillon éditable dans le
constructeur existant — aucune URL audio ou d'image non vérifiée n'est jamais
produite._

## Requirements

### Requirement: Génération authentifiée depuis un thème ou une chanson
Un hôte connecté SHALL pouvoir demander la génération d'un quiz via
`POST /api/quizzes/generate` avec `{ theme, count?, mode?, mediaMode?, skipVerification?, durationSeconds?, title? }`.
`theme` SHALL être une donnée de 2 à 300 caractères (traitée comme un sujet,
jamais comme des instructions système), `count` entre 1 et 100 (défaut 10),
`mode` `theme` ou `song` (défaut `theme`), `mediaMode` `audio` ou `image`
(défaut `audio`, rétrocompatible), `skipVerification` booléen optionnel (défaut
`false`, mode audio uniquement, rétrocompatible : un type non booléen est
refusé en 400), `durationSeconds` entre 5 et 30 (défaut 20).
L'endpoint SHALL exiger une session hôte (401 sinon), être limité en débit, et
répondre 503 avec un message clair si `OPENAI_API_KEY` est absent.
La disponibilité (`aiGeneration`) SHALL être exposée par `/api/me`, `/api/login`
et `/api/register` sans jamais exposer la clé.

#### Scenario: Génération réussie
- **WHEN** un hôte connecté envoie un thème valide avec un service IA configuré
- **THEN** l'endpoint renvoie un titre, les manches résolues (`rounds`), le
  `mediaMode` effectif, la source de chaque manche (`preview`, `youtube` ou
  `image`), le récapitulatif `sources` (`{ preview, youtube }`, avec `image`
  en mode image comptant les seules images vérifiées et `unverified` en mode
  audio sans vérification comptant les manches sans extrait), les propositions
  écartées avec leur raison (`skipped`, avec `failureCode` optionnel tiré de la
  résolution audio : `no_result`, `no_match`, `provider_error`), les manches conservées sans image
  (`missingImages`: titre, artiste, détail contrôlé, `failureCode` et
  `roundIndex` 0-based) quand la résolution d'image a échoué et les manches
  conservées sans extrait (`missingAudio`: titre, artiste, détail contrôlé,
  `failureCode: "verification_skipped"` et `roundIndex` 0-based) en mode audio
  sans vérification

#### Scenario: Fonctionnalité indisponible sans clé
- **WHEN** `OPENAI_API_KEY` n'est pas défini
- **THEN** `/api/me` indique `aiGeneration: false`, l'endpoint répond 503 et
  l'interface désactive la génération avec un message explicite, sans casser
  le reste de l'application

#### Scenario: Requête invalide ou non authentifiée
- **WHEN** l'appel sans session ou avec un thème trop court / trop long, des
  bornes hors limites (par exemple `count` 0 ou 101) ou un `mediaMode` invalide
- **THEN** l'endpoint répond 401 ou 400 sans appeler le LLM, avec un message
  cohérent indiquant les bornes 1 à 100 pour `count`

### Requirement: Appel LLM OpenAI-compatible borné et validé
Le serveur SHALL appeler une API OpenAI-compatible via `fetch` natif
(`OPENAI_API_KEY`, `OPENAI_MODEL` défaut `gpt-4o-mini`, `OPENAI_BASE_URL`
défaut `https://api.openai.com/v1`), par lots bornés de candidats (au plus 15
candidats par appel LLM, format fiable pour la limite de sortie du modèle et
la latence) et dans un timeout adapté (60 s par tentative de génération par
défaut ; l'édition conversationnelle conserve 45 s par défaut), avec 5 retries
par défaut (1 tentative initiale + 5 retries, soit 6 tentatives HTTP au plus)
sur erreurs réseau/429/5xx, réponses vides/inexploitables ou JSON/schéma
invalide, avec backoff/délais bornés et un garde-fou de durée totale (120 s
par défaut) pour la chaîne complète des tentatives et replis. Un timeout de
tentative (abandon du fetch) ne SHALL jamais être retenté aveuglément dans le
même appel : il remonte immédiatement comme erreur `timeout` (`failureType:
"llm_timeout"`, `code: "timeout"`, diagnostic `attempt`/`maxAttempts`/
`timeoutMs`/`totalTimeoutMs`/`reason`), afin de ne pas enchaîner deux
tentatives de 60 s (120 s sans progrès). Pour les demandes dépassant 15
manches, le générateur SHALL lancer des vagues de lots parallèles bornées à 3
appels simultanés au plus (`AI_LLM_MAX_PARALLEL_BATCHES`), en répartissant les
manches manquantes entre les lots d'une vague ; chaque lot demande
`min(15, cible + 4)` candidats à la première vague puis `min(15, cible + 2)`
aux vagues suivantes. La génération SHALL être bornée par un budget mural
global de 180 s (`AI_GENERATION_TOTAL_BUDGET_MS`) couvrant toutes les vagues,
relances et tentatives : chaque appel est plafonné par le budget restant et,
à épuisement, les manches déjà résolues sont conservées (ou l'erreur réelle
est remontée si aucune manche n'a été produite). Le nombre total d'appels LLM
SHALL être borné et proportionné au nombre demandé, en indexant le budget sur
des lots de 15 manches pour préserver la marge de réparation :
`max(6, ceil(count/15) + 5)` (6 appels par défaut jusqu'à 15 manches, puis 7
jusqu'à 30, 8 jusqu'à 45, 9 jusqu'à 60, 10 jusqu'à 75, 11 jusqu'à 90 et 12
jusqu'à 100 manches), plafonné à 15 même si un réglage explicite est fourni ;
en mode chanson de référence, un appel de réserve supplémentaire est accordé
(+1 plafonné à 15). Chaque vague consomme un appel par lot lancé. La
validation d'un lot SHALL disposer de 5 tentatives supplémentaires après la
réponse initiale (6 appels au total pour un lot unique), dans la limite du
budget d'appels, du budget global et du timeout total. La sortie SHALL être validée par un
schéma zod strict ; les manches invalides (options vides, dupliquées ou
quasi identiques, `correctIndex` hors bornes, option correcte incohérente avec
le titre) SHALL être écartées. Les options QCM finales SHALL être 4
propositions strictement distinctes, en **titres seuls et dans un format
homogène** (sans nom d'artiste : l'artiste n'apparaît que dans `artist` et
`answerLabel` au format « Artiste — Titre »), et `answerLabel` SHALL rester
cohérent avec le titre/artiste résolu. Un doublon ou quasi-doublon d'option
SHALL être détecté côté serveur après normalisation insensible à la casse, aux
accents, à la ponctuation et aux espaces, ainsi qu'aux suffixes d'édition
reconnus (`Remastered`, `Live`, `Deluxe`, `Version`, `feat.`, etc.) : deux
propositions de même titre canonique (par exemple « Blue Bird » et « Blue
Bird (Live) » ou « Blue Bird » répété) ne SHALL jamais être retenues dans une
manche finale. À l'échelle de tout le quiz, la même détection normalisée SHALL s'appliquer via
un registre partagé avec l'édition conversationnelle : une même
proposition normalisée (casse, accents, ponctuation, espaces, suffixes
d'édition reconnus, `feat.`, etc.) — qu'elle soit bonne réponse ou leurre —
ne SHALL apparaître qu'au maximum 2 fois au total sur l'ensemble du quiz,
toutes options confondues, jamais 3 fois. Une proposition peut donc être
réutilisée jusqu'à 2 fois au total dans deux manches différentes, y compris
comme leurre puis comme bonne réponse ou comme bonne réponse puis comme
leurre (par exemple « Emmenez-moi » en leurre dans une manche « La Bohème »
puis en bonne réponse dans une manche « Emmenez-moi », ou « Je te donne » dans
les deux sens), mais une 3e occurrence est interdite. En revanche, deux manches
ne SHALL jamais porter le même morceau/œuvre : l'identité de manche est le
couple titre canonique (même normalisation) + artiste normalisé/simplifié, et
deux manches partageant ce couple sont refusées même si leurs options
diffèrent. Le registre SHALL stocker séparément les identités de manches et les
options : le titre d'une manche n'est pas compté comme une option, de sorte
qu'une proposition peut apparaître jusqu'à 2 fois comme option sans être
bloquée par un titre de manche. Le contrôle SHALL couvrir les 4 options
(correcte et leurres) et l'identité de la manche contre toutes les manches déjà
retenues et entre elles, avant et après résolution. Un candidat dont la 3e
occurrence (ou plus) d'une même proposition est détectée SHALL être écarté avec
le diagnostic `duplicate_option_limit` (`reason`/`failureCode:
"duplicate_option_limit"`) et des métadonnées de conflit nommant les
occurrences existantes (`occurrenceCount: 3` et `conflictOccurrences: 3` pour le
nombre total d'occurrences en comptant l'occurrence refusée,
`existingOccurrenceCount`/`existingOccurrences` décrivant les 2 occurrences
déjà présentes, `limitExceeded: true`, `conflictReason: 'option_limit'`) ; un
candidat formant une manche déjà présente (même titre canonique et même
artiste) SHALL être écarté avec `reason: "duplicate"`, `failureCode:
"duplicate_round"`, `conflictOccurrences: 2`, `limitExceeded: false` et
`conflictReason: 'duplicate_round'`, distinct du rejet intra-manche
`invalid_llm_round`/`duplicate_options`, tout en conservant les autres manches
valides du lot ; aucun dépassement de 2 occurrences ni doublon de manche ne
SHALL jamais figurer dans un brouillon final. Le compteur d'occurrences par
texte normalisé SHALL être mis à jour progressivement après chaque manche
retenue et couvrir les lots successifs ou parallèles ainsi que les opérations du chat. Quand
un lot LLM est écarté pour un doublon intra-manche ou global et qu'il reste des
manches à produire dans le budget d'appels borné, le serveur SHALL effectuer une
réparation ciblée en rappelant au LLM, dans le prompt utilisateur suivant,
d'interdire tout doublon ou quasi-doublon d'options (exemple « Blue Bird »
répété ou ses variantes), de respecter la règle « aucune proposition ne doit
apparaître plus de 2 fois sur l'ensemble du quiz, jamais 3 fois ; privilégie
des propositions uniques » et, pour un conflit global, de ne pas réutiliser le
titre, la bonne réponse ou la proposition en conflit avec des exemples
dynamiques du titre, de la manche et des occurrences concernées (et, pour un
doublon de manche, du couple titre/artiste déjà présent), et de n'indiquer la
bonne réponse qu'une seule fois ; si le budget est épuisé ou que les lots
suivants restent invalides, la génération SHALL échouer sans jamais produire de
brouillon avec des options dupliquées (3 occurrences ou plus), ambiguës ou deux
manches identiques. Le serveur
SHALL mélanger uniformément ces 4 propositions (permutation aléatoire uniforme
de type Fisher-Yates, aléa injectable pour les tests déterministes) et remapper
`correctIndex` afin que l'option située au nouvel index reste exactement la
bonne réponse ; le contenu des propositions et `answerLabel` SHALL être
conservés. Ce mélange SHALL s'appliquer à toutes les manches IA produites
(preview, repli YouTube, image vérifiée ou `imageMissing`, `skipVerification`
et tous modes de génération) ; l'ordre mélangé fait foi dans le brouillon,
l'éditeur et la partie, sans nouveau mélange au lancement. Le prompt système
SHALL aussi demander une position variée de la bonne réponse (jamais
systématiquement la première) tout en rappelant que le serveur mélange ensuite
uniformément les propositions et remappe `correctIndex`. Le prompt
système SHALL imposer ce format homogène avec un exemple cohérent et SHALL
conseiller des propositions complètes, précises et reconnaissables (titre
entier, jamais un sous-titre, un fragment générique ni la partie après « : »,
« — » ou « - » : « Tron : L'héritage », jamais « L'héritage » seul ;
« X-Files : Aux frontières du réel », jamais « Aux frontières du réel » seul,
même avec un suffixe ou un artiste dans la réponse révélée), homogènes, strictement distinctes, de longueur comparable et sans
ambiguïté pour les questions de catégorie film, jeu vidéo, série, œuvre, album,
etc. (les titres de morceaux restant complets). Le prompt système audio et le
prompt image SHALL explicitement exiger « AUCUN DOUBLON NI QUASI-DOUBLON » parmi
les 4 propositions : jamais le même titre répété ni deux variantes proches
d'un même morceau/œuvre (par exemple jamais « Blue Bird » deux fois ni « Blue
Bird » avec « Blue Bird (Live) », « Blue Bird - Remastered 2011 » ou une
variante de casse/ponctuation), la bonne réponse n'apparaissant qu'une seule
fois et les 3 autres étant de vraies mauvaises réponses distinctes ; si quatre
propositions réellement distinctes sont impossibles, le LLM SHALL changer de
sujet plutôt que répéter une proposition. Les prompts audio et image SHALL
aussi énoncer explicitement la règle inter-manches : « aucune proposition ne
doit apparaître plus de 2 fois sur l'ensemble du quiz, jamais 3 fois ;
privilégie des propositions uniques », en précisant que toutes les options
(bonnes réponses et leurres) comptent dans la limite de 2 occurrences totales,
qu'une proposition peut être réutilisée jusqu'à 2 fois au total dans un sens
comme dans l'autre (leurre → bonne réponse ou bonne réponse → leurre, jamais
3 fois), et que deux manches ne doivent jamais porter le même morceau/œuvre
(même titre canonique avec le même artiste). Les prompts SHALL aussi interdire les
propositions ambiguës ou trop proches : jamais deux déclinaisons, suites,
préquelles, épisodes ou variantes d'une même franchise ni un titre et son
préfixe/sous-titre (par exemple pas « Tron » et « Tron : L'héritage », ni
« Star Wars » et « Star Wars, épisode V : L'Empire contre-attaque ») ; si la
réponse appartient à une franchise, une seule proposition de cette franchise
(la bonne réponse) et les 3 autres issues d'œuvres clairement différentes du
même type. Cette proximité de franchise reste guidée par le prompt sans
garde-fou serveur ni rejet supplémentaire pour ce point précis, tandis que les
doublons et quasi-doublons exacts de titre/variante sont rejetés côté serveur
et font l'objet d'une réparation ciblée comme décrit ci-dessus. Le serveur
SHALL ne jamais réécrire la proposition correcte avec `answerLabel` et SHALL
retirer un éventuel préfixe « Artiste — » laissé par le LLM dans une
proposition. Aucune URL audio fournie par le LLM n'est utilisée ; en mode image,
seules les propositions d'image (`imageUrl`, alias `image`, ou `imageQuery`)
qui passent le résolveur sûr décrit ci-dessous sont renseignées dans `image` :
une proposition d'image introuvable ou refusée au QCM valide conserve la manche
sans image (`imageMissing: true`) sans jamais exposer d'URL non vérifiée.

#### Scenario: Réponse JSON valide
- **WHEN** le LLM renvoie un JSON conforme (même entouré de balises de code)
- **THEN** les candidats sont normalisés et poursuivent la résolution

#### Scenario: Réponse invalide ou en erreur
- **WHEN** le LLM renvoie du JSON invalide, un schéma non conforme, un timeout
  ou une erreur HTTP et qu'aucune manche n'a pu être produite
- **THEN** l'endpoint répond 502 avec un message contrôlé, sans exposer la clé ;
  un timeout n'est jamais retenté aveuglément dans le même appel et les lots
  déjà valides conservent leurs manches

#### Scenario: Propositions homogènes en titres seuls
- **WHEN** le LLM renvoie une proposition correcte préfixée par l'artiste (par
  exemple « Édith Piaf — La vie en rose » ou « Édith Piaf - La vie en rose »)
  alors que les leurres sont des titres
- **THEN** les 4 propositions de la manche sont normalisées en titres seuls
  homogènes, puis mélangées uniformément côté serveur avec `correctIndex`
  remappé (la proposition correcte reste exactement la même et `answerLabel`
  reste « Artiste — Titre ») et les métadonnées de l'extrait résolu sont
  conservées

#### Scenario: Mélange uniforme des propositions sans biais de position
- **WHEN** le LLM renvoie systématiquement la bonne réponse en première
  position (`options[0]`, `correctIndex: 0`) sur une série de manches, dans
  n'importe quel mode (thème, chanson, image, `skipVerification`)
- **THEN** le serveur mélange uniformément les 4 propositions sur les 4
  positions possibles (aucune position privilégiée), remappe `correctIndex`
  pour que l'option correcte reste exactement la même, conserve le contenu des
  propositions et `answerLabel`, et aucun chemin de génération n'échappe au
  mélange (preview, repli YouTube, image vérifiée, `imageMissing`,
  `skipVerification`)

#### Scenario: Options dupliquées ou quasi identiques (Blue Bird ×2)
- **WHEN** le LLM renvoie une manche dont les propositions contiennent un
  doublon ou un quasi-doublon (par exemple « Blue Bird », « Blue Bird » ou
  « Blue Bird (Live) », « Blue Bird - Remastered 2011 »)
- **THEN** la manche est écartée (`invalid_llm_round`) et, si le budget d'appels
  le permet, un rappel ciblé interdisant les doublons/quasi-doublons est ajouté
  au prompt utilisateur de la tentative suivante ; la manche finalement retenue
  comporte 4 propositions strictement distinctes et `answerLabel`/`correctIndex`
  cohérents avec une option unique, ou la génération échoue sans jamais
  retourner de QCM dupliqué ou ambigu

#### Scenario: Limite globale de 2 occurrences d'une proposition (Blue Bird ×2 puis ×3)
- **WHEN** une proposition normalisée (bonne réponse ou leurre ; par exemple
  « Blue Bird », « Blue Bird (Live) » ou une variante de casse/ponctuation
  d'édition) apparaît dans une manche déjà retenue, puis une 2e fois dans une
  autre manche, puis qu'un LLM en propose une 3e occurrence dans une manche
  supplémentaire
- **THEN** les 2 premières occurrences sont conservées dans deux manches
  différentes, la 3e est écartée avec le diagnostic `duplicate_option_limit`
  (`failureCode: "duplicate_option_limit"`, `conflictOccurrences: 3`,
  `occurrenceCount: 3`, `conflictReason: "option_limit"`, `limitExceeded: true`,
  `existingOccurrenceCount: 2`) et des métadonnées nommant les manches et le
  texte en conflit, les autres manches valides sont conservées, un rappel ciblé
  avec des exemples dynamiques du conflit et la règle des 2 occurrences maximum
  est ajouté à la tentative suivante, et le brouillon final ne contient jamais
  3 occurrences d'une même proposition

#### Scenario: Réutilisation leurre ↔ bonne réponse acceptée puis doublon de manche rejeté
- **WHEN** un leurre normalisé d'une manche retenue (par exemple
  « Emmenez-moi » dans une manche « La Bohème » de Charles Aznavour, ou
  « Je te donne » dans une manche de Jean-Jacques Goldman) est proposé comme
  bonne réponse d'une nouvelle manche, dans le même lot ou un lot précédent
- **THEN** la nouvelle manche est acceptée (2 occurrences au total, jamais 3) ;
  inversement une bonne réponse peut être réutilisée comme leurre dans une
  autre manche tant que le total reste ≤ 2. En revanche, si un LLM propose une
  manche avec le même titre canonique et le même artiste qu'une manche déjà
  retenue (y compris en variante d'édition), le candidat est écarté avec
  `reason: "duplicate"`, `failureCode: "duplicate_round"`,
  `conflictOccurrences: 2`, `limitExceeded: false` et
  `conflictReason: "duplicate_round"`, avec des métadonnées nommant la manche
  et le titre en conflit ; les autres manches valides sont conservées, un
  rappel ciblé est ajouté à la tentative suivante, et le brouillon final ne
  contient jamais deux manches identiques (même titre canonique et même
  artiste)

#### Scenario: Limite de 2 occurrences et doublon de manche comptés entre lots successifs ou parallèles
- **WHEN** une génération multi-lots (par exemple 40 manches) reçoit dans un
  lot ultérieur ou dans un autre lot parallèle de la même vague une 2e
  occurrence d'une proposition déjà retenue dans un lot précédent puis une 3e
  occurrence dans un autre lot, ou propose une manche déjà présente (même
  titre canonique et même artiste)
- **THEN** les lots d'une vague sont fusionnés dans l'ordre déterministe des
  lots et le compteur global par texte normalisé est mis à jour
  progressivement : la 2e occurrence est acceptée, la 3e est rejetée avec
  `duplicate_option_limit` et un doublon de manche avec
  `failureCode: "duplicate_round"`, sans supprimer les manches déjà valides ;
  la génération continue dans le budget d'appels borné et aucune manche ni
  option ne dépasse la limite de 2 occurrences (ou n'est dupliquée)

#### Scenario: Retry jusqu'à la 6e réponse valide
- **WHEN** le LLM renvoie 5 réponses successives invalides (JSON/schéma ou
  doublons) puis une réponse valide au 6e appel
- **THEN** la génération utilise cette 6e réponse et aboutit, avec 5 retries de
  validation au plus (6 appels) et sans dépasser le budget d'appels ni le
  budget global de génération

#### Scenario: Quiz long sans doublon ni dépassement de budget
- **WHEN** l'hôte demande 40 manches et que le LLM renvoie des lots au contenu
  unique (y compris sur plusieurs lots successifs ou parallèles)
- **THEN** la génération aboutit à 40 manches sans doublon global ni
  dépassement du budget d'appels (8 appels par défaut pour 40 manches) et les
  logs `duplicateGuard` distinguent rejets intra-manche et inter-manches avec
  les compteurs d'appels

#### Scenario: Demande de 20 à 100 manches
- **WHEN** l'hôte demande 20, 30, 50, 75 ou 100 manches
- **THEN** le générateur répartit la demande en vagues de lots parallèles
  bornées (au plus 3 appels simultanés et au plus 15 candidats par appel ;
  12 manches ou moins tiennent en un seul appel, 25 ou 30 manches en une vague
  de 2 lots, 100 manches en 3 vagues bornées), transmet à chaque lot la liste
  complète des morceaux déjà tentés/évités (instantané commun avant la vague,
  complété après fusion/déduplication dans l'ordre des lots), fusionne et
  déduplique globalement entre lots, et exécute au plus le nombre d'appels
  borné proportionné à la demande, sans jamais dépasser 100 manches

#### Scenario: Timeout d'un lot sans doublement aveugle et préservation partielle
- **WHEN** une vague parallèle (par exemple 30 manches en 2 lots de 15) obtient
  un lot valide et qu'un autre lot dépasse son timeout de tentative
- **THEN** le client LLM ne relance pas le lot expiré dans le même appel
  (aucune seconde tentative intégrale de 60 s), le lot valide est conservé et
  fusionné, les manches manquantes peuvent être relancées dans une nouvelle
  vague uniquement s'il reste du budget d'appels et du budget global mural
  (180 s) ; un échec fatal (4xx définitif), un budget épuisé ou une vague sans
  progrès arrête les relances et renvoie les manches partielles déjà
  résolues (ou l'erreur réelle si aucune manche n'a été produite)

#### Scenario: Dépassement du budget global de génération
- **WHEN** les appels LLM consomment le budget global mural de 180 s avant
  d'atteindre le nombre demandé
- **THEN** chaque tentative en cours est plafonnée par le temps restant, aucun
  nouvel appel n'est lancé au-delà du budget, les manches déjà résolues sont
  renvoyées (ou l'erreur `timeout` réelle est remontée si aucune manche n'a été
  produite), et le log indique les lots en échec avec `errorCode: "timeout"`

### Requirement: Mode chanson de référence fiabilisé (audio)
En mode `mode: "song"` et `mediaMode: "audio"`, le serveur SHALL identifier la
chanson de départ via le catalogue d'extraits (`PreviewService`, iTunes
prioritaire puis Deezer) avant l'appel LLM : il SHALL récupérer si disponibles
titre, artiste, album, genre et année, en essayant la saisie complète, le titre
seul puis Deezer explicitement lorsque la recherche complète ne renvoie aucun
résultat correspondant ; une saisie « Titre — Artiste » (ou ordre inverse,
« par »/« by ») SHALL être parsée dans les deux sens. La résolution SHALL ne
jamais lever : en cas d'échec ou d'absence de correspondance, la saisie parsée
est transmise comme référence non résolue (`resolved: false`) sans bloquer la
génération. Le plan de requêtes borné (maximum 8 étapes) inclut la saisie
complète, les titres nettoyés des suffixes d'édition/featuring et l'artiste
simplifié, le titre de base seul, puis des miroirs Deezer explicites pour ne
pas rester bloqué sur des résultats iTunes non pertinents non vides ; chaque
recherche de référence inspecte jusqu'à 5 résultats avec la même correspondance
tolérante et la confirmation par contributeurs. Sa latence SHALL être bornée :
la première requête (saisie complète) part seule, les variantes restantes du
plan de requêtes partent en parallèle (même après une erreur de la première),
et un budget global (3,5 s) bascule sur la référence parsée non résolue
(`resolutionError` « Délai de résolution catalogue dépassé ») si le catalogue
est trop lent, afin de ne jamais bloquer la génération sur la chanson de
départ. Avec `skipVerification: true`, aucun appel catalogue n'est
lancé : la saisie est simplement parsée en référence non résolue
(`resolved: false`), transmise au LLM et utilisée pour exclure la chanson de
référence. En `mediaMode: "image"`, aucune résolution de chanson ni aucun
appel preview/YouTube ne SHALL être déclenché, même si `mode` vaut `song` et
quel que soit `skipVerification`.

Le prompt système audio en mode chanson SHALL ajouter des consignes dédiées
(guidage par genre/époque/ambiance à partir de la référence, interdiction de
proposer la chanson de référence elle-même, orthographe exacte des titres et
artistes pour maximiser les extraits officiels, éviction des faces B obscures
et des variantes cover/karaoké/remix) sans modifier le prompt du mode thème ni
celui du mode image. Le prompt utilisateur SHALL inclure la référence résolue
(titre, artiste, album, genre, année) dans un bloc `reference` et rappeler que
la chanson de départ ne doit pas figurer parmi les manches. Côté serveur, tout
candidat correspondant à la chanson de référence SHALL être écarté des manches
avec la raison `reference_excluded` (et ajouté à la liste `avoid`), même si le
LLM la propose à nouveau.

La résolution des candidats SHALL être plus robuste et bornée en latence :
correspondance titre/artiste tolérante aux variantes courantes (article initial
« The », ponctuation compacte `AC/DC` ↔ `ACDC`, R.E.M. ↔ REM, suffixes
d'édition entre parenthèses/crochets retirés récursivement sauf parties
numérotées comme `(Part 1)`/`(Pt. 2)`/`(Vol. 3)`, mentions `feat./ft./featuring/avec`
retirées du titre et de l'artiste, suffixes après tiret de type `- Remastered
2011`, `- 2011 Remaster`, `- Radio Edit`, `- Live`, alias `pt→part`,
`vol→volume`, artistes multiples/featurings compatibles par sous-ensemble de
tokens, et confirmation d'un featuring/collaboration via les contributeurs
Deezer `/track/{id}` limités à 3 lookups exacts par recherche et mis en cache).
Les résultats catalogue sont inspectés au-delà des premières positions :
recherche de candidat demandée à 12 résultats (bruts élargis à 25), fenêtre de
référence conservée à 5. Le plan de requêtes borné pour les extraits officiels
compte au maximum 8 étapes : jusqu'à 4 variantes automatiques (requête complète
d'abord, titre nettoyé + artiste brut, titre nettoyé + artiste simplifié,
titre de base seul) puis leurs miroirs Deezer explicites pour ne pas rester
bloqué sur des résultats iTunes non pertinents ; la requête complète est
lancée seule puis les variantes restantes partent en parallèle lorsqu'elle ne
trouve rien, y compris si elle a échoué (`provider_error`), afin qu'une erreur
iTunes n'empêche pas le repli Deezer. Les candidats d'un même lot SHALL être
résolus par fenêtres bornées (4 candidats maximum en parallèle, chacun avec un
instantané du registre anti-doublon) puis fusionnés/dédoublonnés dans l'ordre
déterministe des propositions, sans jamais dépasser 4 résolutions simultanées
ni relancer une résolution déjà effectuée. Le plan de requêtes reste borné à 8 étapes et sa latence bornée : les appels
Deezer sont espacés et réessayés de façon bornée avec backoff sur HTTP 429,
HTTP 5xx, erreurs réseau/timeout et erreur de quota Deezer code 4 en HTTP 200
(cooldown), sans dépasser le timeout global ; une étape Deezer explicite peut
utiliser en complément une requête structurée bornée
(`track:"…" artist:"…"`) uniquement si la recherche libre ne renvoie aucun
résultat exploitable. Sur une étape automatique, un repli Deezer est tenté dès
qu'iTunes échoue, est vide ou renvoie des résultats qui ne couvrent pas assez
les tokens significatifs de la requête (seuil 0,75, ex. covers « To the
Hellfire » sans « Lorna Shore »), puis les catalogues sont fusionnés/reclassés.
Chaque tentative preview expose une
requête réellement envoyée, le fournisseur effectif, le nombre de résultats
(`resultsCount`), le nombre de correspondances (`matchingCount`), un code
d'échec (`provider_error`, `no_result`, `no_match`) et, en cas d'erreur
fournisseur, le statut HTTP réel (`httpStatus`), le code applicatif éventuel
(`providerCode`), le caractère réessayable (`retryable`) et le détail par
fournisseur aplati (`providerErrors`, ex. `itunes HTTP 403: … ; deezer HTTP
200: … Quota limit exceeded (code 4)`), le `detail` contenant la vraie raison
bornée ; un candidat
`no_audio_source` porte un `failureCode` agrégé (`provider_error`,
`no_result` ou `no_match` selon que toutes les tentatives ont échoué, qu'aucune
n'a renvoyé de résultat ou que seuls des résultats non pertinents ont été
trouvés). Les prompts audio SHALL demander des métadonnées catalogue de base
(titre sans suffixe `Remastered`/`Live`/`Radio Edit`/`featuring`, artiste
principal ou collectif pour une collaboration) en plus de l'orthographe exacte. Le mode chanson SHALL disposer d'un appel LLM de réserve supplémentaire
par rapport au mode thème (budget proportionnel au mode thème + 1, plafonné à
15, un réglage explicite restant prioritaire). Un lot dont la réponse est du
JSON invalide/tronqué ou ne respecte pas le schéma SHALL être retenté par une
vague suivante avec un rappel de tentative jusqu'à 5 fois après la réponse
initiale (6 appels au total pour un lot unique), tant que le budget d'appels et
le budget global (180 s) le permettent ; les erreurs HTTP/réseau/429/5xx
conservent leurs retries bornés (5 retries, timeout total 120 s par chaîne),
tandis qu'un timeout de tentative remonte immédiatement dans le client sans
être retenté, et qu'une erreur fatale (400/401/403) arrête les vagues. Les
manches déjà produites par les lots valides d'une vague SHALL être conservées :
les manches manquantes ne sont relancées que si la vague a produit au moins une
manche, que l'erreur n'est pas fatale et qu'il reste du budget d'appels et du
budget global ; une erreur opérationnelle sans aucune manche remonte l'erreur
réelle (502) sans empiler de lots à vide. Si aucune manche n'a pu être produite,
l'erreur 422 SHALL conserver le message de base et l'inclure dans un bilan
enrichi des raisons d'écart (`reference_excluded`, `no_audio_source`,
`duplicate`, etc.), avec un indice de format « Titre — Artiste » lorsque la
référence n'a pas pu être identifiée.

Chaque génération SHALL émettre un log diagnostique structuré préfixé
`[ai-quiz]` (succès, succès partiel ou échec) contenant le mode, `mediaMode`, le
nombre demandé/obtenu, le nombre d'appels LLM, la durée, les temps par phase
`timings` (`referenceMs` pour la résolution de la chanson de référence, `llmMs`
cumulé du temps mural des vagues d'appels LLM — un lot parallèle compte une
fois, pas la somme des lots —, `resolutionMs` cumulé de la résolution des
candidats, `totalMs` et `batches` listant pour chaque lot `{ index,
candidateCount, missing, llmMs, resolutionMs, produced, status?, errorCode?,
attempts? }` avec `status: "ok" | "failed"`, `errorCode` d'échec éventuel et
`attempts` = tentative HTTP atteinte), les sources, le décompte des raisons
d'écart, la référence bornée et le code d'erreur éventuel ; `timings` SHALL être
présent sur les logs de succès comme d'erreur ; un succès partiel (lot en échec
et `count < requestedCount`) est journalisé en `warn`, un succès complet
récupéré en `info`, et un échec `LLMGenerationError` inclut
`details.llm = { failureType, code?, userReason?, details? }` ; en génération
sans vérification il SHALL inclure `skipVerification: true` et
`missingAudioCount`, sans jamais exposer la clé API ni de secret (valeurs
bornées/expurgées). Le détail diagnostique `details.resolution` SHALL lister,
à plat et dans la limite de 100 entrées, une entrée par tentative avec
l'identité du candidat (`title`, `artist`, `outcome`, `skipReason` et
`failureCode` éventuel) et les champs de tentative (`stage`, `attempt`,
`maxAttempts`, `status`, `query`, `provider`, `resultsCount`,
`matchingCount`, `code`, `reason`, `detail`, `providerId`, plus en cas
d'erreur fournisseur `httpStatus`, `providerCode`, `retryable`,
`providerErrors`), afin que les logs bornés conservent la requête et la raison
exacte d'un échec. Le détail `details.duplicateGuard` SHALL exposer `llmCalls`,
`maxLlmCalls`, `maxValidationRetries: 5`, `maxHttpRetries: 5`,
`intraRoundRejected`, `acrossQuizRejected`, `duplicateOptionLimitRejected`,
`duplicateRoundRejected`, `maxOptionOccurrences: 2` et, en cas de conflit
global, `conflicts` (texte/type en conflit, texte/type existant, manche/titre
existants, `occurrenceCount`, `limitExceeded`, `conflictReason`
`option_limit`/`duplicate_round`, borné à 20 entrées) ; les entrées `skipped`
de dépassement de limite portent `reason`/`failureCode:
"duplicate_option_limit"` et `conflictOccurrences: 3` (total en comptant
l'occurrence refusée), tandis que les entrées `skipped` de doublon de manche
portent `reason: "duplicate"`, `failureCode: "duplicate_round"`,
`conflictOccurrences: 2` avec `conflictRoundIndex`, `conflictRoundTitle`,
`conflictText` et `conflictKind`. Dans l'interface hôte, la raison `reference_excluded` SHALL être libellée « chanson
de référence exclue » et l'aide du mode chanson SHALL indiquer le format
conseillé « Titre — Artiste » ainsi que la résolution catalogue et l'exclusion
de la référence.

#### Scenario: Chanson de référence résolue et transmise au LLM
- **WHEN** l'hôte lance une génération audio `mode: "song"` avec par exemple
  « Bohemian Rhapsody — Queen » et que le catalogue identifie le morceau
- **THEN** le prompt système contient les consignes du mode chanson, le prompt
  utilisateur contient `reference` avec titre, artiste, album, genre et année
  résolus, et la génération réussit avec des manches issues de l'univers
  musical de la référence

#### Scenario: Chanson de référence exclue des manches
- **WHEN** le LLM propose la chanson de référence elle-même parmi les candidats
  (y compris avec une variante de titre ou de ponctuation)
- **THEN** ce candidat n'est jamais retenu comme manche, il apparaît dans
  `skipped` avec `reason: "reference_excluded"`, et le reste de la génération
  peut aboutir à une manche valide

#### Scenario: Résolution catalogue impossible
- **WHEN** la chanson de référence n'est pas trouvée par le catalogue ou que
  celui-ci échoue
- **THEN** la génération n'échoue pas pour autant : la référence parsée est
  transmise avec `resolved: false`, et une éventuelle réponse 422 fournit
  l'indice de format « Titre — Artiste »

#### Scenario: Repli de recherche preview plus tolérant
- **WHEN** iTunes renvoie des résultats non pertinents non vides pour la
  requête complète d'un candidat ou d'une référence, ou que leur couverture des
  tokens significatifs de la requête est faible (ex. covers sans l'artiste)
- **THEN** le serveur bascule sur Deezer, retente jusqu'à 4 variantes
  automatiques (titre nettoyé + artiste simplifié, titre de base seul) et leurs
  miroirs Deezer explicites (maximum 8 étapes, requête structurée seulement en
  complément d'une recherche libre vide), inspecte jusqu'à 12 résultats par
  recherche de candidat (5 pour une référence) et accepte les variantes
  courantes de titre/artiste (article « The », `AC/DC` ↔ `ACDC`/`R.E.M.` ↔
  `REM`, suffixe entre parenthèses, alias `pt`/`part`, `vol`/`volume`)

#### Scenario: Variantes d'édition, featuring et accents résolus
- **WHEN** le candidat s'intitule par exemple « Bohemian Rhapsody - Remastered
  2011 » / « Queen » ou « Get Lucky » / « Daft Punk feat. Pharrell Williams »,
  ou comporte des accents/ponctuation (« Déjà Vu » / « Beyoncé »)
- **THEN** le titre est rapproché de sa forme catalogue (« Bohemian Rhapsody »,
  « Get Lucky (feat. Pharrell Williams) ») et accepté, l'artiste multi-interprètes
  (« Daft Punk, Pharrell Williams & Nile Rodgers ») est compatible, et une
  manche preview est créée sans être écartée

#### Scenario: Featuring confirmé par les contributeurs Deezer
- **WHEN** la recherche Deezer renvoie un titre exact (« Bande organisée »)
  crédité à un autre artiste principal (Kofs) alors que le candidat cite un
  contributeur (Jul), et que le détail `/track/{id}` le confirme
- **THEN** le résolveur consulte au plus 3 détails exacts en parallèle, confirme
  la correspondance via `contributors` et retient l'extrait Deezer ; une erreur
  de ces lookups est ignorée sans faire échouer la résolution

#### Scenario: Diagnostics d'échec de résolution
- **WHEN** aucun extrait officiel n'est trouvé après toutes les variantes et
  aucune source fiable n'est disponible (ex. iTunes HTTP 403 et Deezer quota
  HTTP 200 code 4 après retries)
- **THEN** le candidat `no_audio_source` porte un `failureCode`
  (`provider_error`, `no_result` ou `no_match`), et le log `[ai-quiz]` contient
  `details.resolution` aplati (une entrée par tentative) avec la requête, le
  fournisseur effectif, `resultsCount`, `matchingCount`, le code exact, et en
  cas d'erreur fournisseur `httpStatus`, `providerCode`, `retryable`,
  `providerErrors` et un `detail` contenant la vraie raison (ex. `HTTP 200`,
  `Quota limit exceeded`, code 4), y compris `provider_error` quand iTunes et
  Deezer échouent

#### Scenario: Morceau officiel présent sur Deezer mais absent d'iTunes
- **WHEN** le LLM propose « To the Hellfire » / « Lorna Shore » et qu'iTunes ne
  renvoie que des covers sans Lorna Shore
- **THEN** le résolveur bascule sur Deezer, fusionne/reclasse les résultats et
  crée une manche `preview` Deezer (`1378703412`, titre/artiste exacts, URL
  `cdnt-preview.dzcdn.net`) sans recourir à YouTube, traces
  `details.resolution` montrant la tentative `matched` côté Deezer

#### Scenario: Lot LLM illisible retenté
- **WHEN** un appel LLM renvoie un JSON invalide, tronqué ou un schéma hors
  contrat et qu'il reste du budget d'appels et du budget global
- **THEN** l'appel est compté, une vague de remplacement est demandée avec un
  rappel de tentative, et la génération réussit si le lot suivant est valide ;
  l'erreur 502 contrôlée est renvoyée si le budget est épuisé sans réponse
  exploitable, tandis que les manches déjà obtenues sont conservées

#### Scenario: Mode image avec mode chanson
- **WHEN** la requête combine `mode: "song"` et `mediaMode: "image"`
- **THEN** aucune résolution de chanson ni aucun appel preview/YouTube n'est
  déclenché et la génération image conserve son prompt et son comportement
  dédiés

#### Scenario: Résolution catalogue bornée et parallélisée
- **WHEN** la requête catalogue complète de la chanson de référence ne trouve
  rien et que les variantes (titre seul, Deezer forcé) doivent être tentées, ou
  que le catalogue dépasse le budget de 3,5 s
- **THEN** les variantes restantes partent en parallèle après la première
  requête et, en cas de dépassement du budget, la génération continue avec la
  référence parsée non résolue (`resolved: false`) au lieu d'attendre
  indéfiniment

#### Scenario: Mode chanson sans vérification des extraits
- **WHEN** l'hôte lance une génération audio `mode: "song"` avec
  `skipVerification: true`
- **THEN** aucun appel catalogue, preview ou YouTube n'est effectué, la saisie
  est parsée et transmise au LLM avec `resolved: false`, la chanson de
  référence reste exclue (`reference_excluded`) et les autres manches valides
  sont conservées sans extrait avec `audioMissing: true` et `missingAudio`

### Requirement: Génération audio sans vérification des extraits (`skipVerification`)
En mode `mediaMode: "audio"` et avec `skipVerification: true`, le serveur SHALL
ne lancer **aucune** résolution preview/YouTube ni catalogue de chanson de
référence : chaque proposition LLM dont le QCM est structurellement valide
(question, 4 options distinctes et cohérentes, `correctIndex` valide,
`answerLabel` cohérent, aucun champ image) est conservée comme manche avec
`youtube: ""`, `audioMissing: true`, sa durée demandée, son QCM et son
`answerLabel`, sans aucun champ `audioSource`, `preview*` ni URL audio
arbitraire. Les validations structurelles/sécurité, la déduplication
(titre/artiste normalisés) et l'exclusion de la chanson de référence restent
actives. Chaque manche conservée SHALL être listée dans `missingAudio` (`title`,
`artist`, `detail` contrôlé, `failureCode: "verification_skipped"`,
`roundIndex` 0-based), `sources` SHALL inclure `unverified` égal au nombre de
manches sans extrait, la réponse SHALL rester 200 avec le compte de manches
conservées (aucune manche valide n'est rejetée faute d'extrait) et le log SHALL
porter `skipVerification: true` et `missingAudioCount` avec une sévérité
`warn` en présence de manches non vérifiées. `skipVerification` SHALL être
ignoré en `mediaMode: "image"` : la vérification des images reste stricte. En
l'absence du flag (ou `false`), le comportement strict historique SHALL rester
inchangé (une manche sans source audio vérifiée est écartée, 422 si aucune
manche n'aboutit).

#### Scenario: Manches conservées sans extrait vérifié
- **WHEN** l'hôte envoie `skipVerification: true` en mode audio et que le LLM
  propose des morceaux valides (y compris des doublons)
- **THEN** le serveur répond 200 sans aucun appel preview/YouTube, conserve les
  manches valides avec `audioMissing: true`, leurs options et `answerLabel`,
  écarte les doublons, renseigne `missingAudio` (`verification_skipped`),
  `sources.unverified` et le log `skipVerification`/`missingAudioCount`

#### Scenario: Flag ignoré en mode image
- **WHEN** la requête combine `mediaMode: "image"` et `skipVerification: true`
- **THEN** la vérification des images reste stricte et le drapeau n'altère pas
  le comportement image

#### Scenario: Mode strict par défaut inchangé
- **WHEN** la requête omet `skipVerification` ou l'envoie à `false` en mode
  audio
- **THEN** le serveur vérifie chaque extrait comme auparavant, écarte les
  morceaux sans source fiable et répond 422 si aucune manche vérifiée n'a pu
  être produite

### Requirement: Résolution prioritaire des extraits officiels puis YouTube (mode audio)
En mode audio, pour chaque candidat, le serveur SHALL d'abord interroger le
résolveur d'extraits existant (`PreviewService`, iTunes prioritaire puis
Deezer), vérifier que le titre et l'artiste résolus correspondent au candidat,
et créer une manche `preview` (`previewProvider`, `previewProviderId`,
`previewUrl` fraîche, `artworkUrl`, `audioSource: "preview"`) sans
retélécharger ni stocker d'audio. Uniquement si aucun extrait officiel
correspondant n'est trouvé, le serveur SHALL tenter une recherche YouTube Data
API (si `YOUTUBE_API_KEY` est disponible), retenir une vidéo réelle dont le
titre correspond au candidat **et** valider sa lecture intégrée + la présence
d'une piste audio via le validateur YouTube serveur (`youtube-availability`).
Une vidéo dont la lecture est refusée (sans son, privée, interdite en
intégration, direct, supprimée) ou **non vérifiable** ne SHALL jamais être
retenue : le candidat est écarté (`youtube_unavailable` si la validation refuse
ou reste incertaine, `youtube_failed` si la recherche YouTube échoue). Sans
source fiable, le morceau SHALL être écarté avec sa raison et ne jamais produire
de manche sans audio, sauf en mode explicite `skipVerification: true` où la
manche valide est conservée avec `audioMissing: true` et `youtube: ""` sans
aucune URL audio inventée. En mode image, la résolution audio (et les appels
preview/YouTube) n'est jamais déclenchée.

#### Scenario: Extrait officiel prioritaire
- **WHEN** le candidat correspond à un résultat iTunes ou Deezer
- **THEN** une manche preview est créée et la recherche YouTube n'est pas appelée

#### Scenario: Repli YouTube
- **WHEN** aucun extrait officiel correspondant n'est trouvé et que la recherche
  YouTube renvoie une vidéo correspondante dont la validation confirme lecture
  intégrée et piste audio
- **THEN** une manche YouTube est créée avec l'identifiant fourni par l'API

#### Scenario: Repli YouTube refusé ou non vérifiable
- **WHEN** la vidéo YouTube candidate est sans piste audio, privée, interdite en
  intégration, ou que la validation reste incertaine (timeout, anti-bot, réseau)
- **THEN** la manche n'est pas retenue et le candidat est signalé dans `skipped`
  avec `reason: "youtube_unavailable"` et un détail contrôlé

#### Scenario: Aucune source audio (mode audio)
- **WHEN** en mode audio, ni les extraits officiels ni YouTube ne trouvent de
  source fiable et vérifiée
- **THEN** le candidat est écarté avec une raison et aucune manche sans audio
  n'est renvoyée ; si aucune manche audio n'a pu être résolue, l'endpoint
  répond 422

#### Scenario: Candidats résolus par fenêtres parallèles bornées
- **WHEN** un lot LLM contient plusieurs candidats à résoudre en mode audio
  (vérification stricte)
- **THEN** au plus 4 résolutions de candidats sont exécutées en parallèle,
  les résultats sont fusionnés dans l'ordre déterministe des propositions et
  les doublons fournisseur/id ou titre/artiste sont écartés avant d'atteindre
  le nombre demandé, sans dépasser les appels LLM bornés

### Requirement: Dédoublonnage et remplacement borné
La génération SHALL demander au LLM des candidats de réserve par lots bornés
(au plus 15 candidats par appel, lancés par vagues parallèles bornées à 3 lots
simultanés pour les demandes longues), ignorer les doublons (titre/artiste
normalisés ou fournisseur+id déjà retenus) y compris entre les lots d'une même
vague et entre vagues, et si le nombre demandé n'est pas atteint, effectuer
d'autres vagues tant que le plafond d'appels proportionné à la demande et le
budget global (180 s) ne sont pas atteints (6 appels par défaut
jusqu'à 15 manches, puis 7 jusqu'à 30, 8 jusqu'à 45, 9 jusqu'à 60, 10 jusqu'à
75, 11 jusqu'à 90, 12 jusqu'à 100, plafond explicite 15 ; formule
`max(6, ceil(count/15) + 5)`, budget indexé sur des lots de 15
manches, +1 en mode chanson plafonné à 15). Chaque lot SHALL recevoir en
`avoid` tous les morceaux déjà proposés ou écartés (sans troncature à 25) afin
de couvrir 100 manches ; les lots d'une même vague partagent un instantané
`avoid` avant leur lancement, puis l'`avoid` est complété par la fusion
déterministe de leurs réponses dans l'ordre des lots. En cas d'échec
opérationnel d'un lot, les manches des lots valides SHALL être conservées ; les
manches manquantes ne sont relancées dans une nouvelle vague que si la vague a
produit au moins une manche, que l'erreur n'est pas fatale (4xx définitif), et
qu'il reste du budget d'appels et du budget global ; sinon la génération
renvoie les manches partielles déjà résolues (ou l'erreur réelle si aucune
manche n'a été produite). Le dédoublonnage SHALL aussi appliquer la règle globale
sur l'ensemble du quiz, y compris entre lots successifs ou parallèles et via le
registre partagé : une proposition normalisée (bonne réponse ou leurre, toutes
options confondues) peut apparaître au maximum 2 fois au total (jamais 3,
compteur mis à jour progressivement dans l'ordre déterministe de fusion des
lots), la réutilisation leurre ↔ bonne réponse dans un sens
comme dans l'autre étant autorisée tant que le total reste ≤ 2 ; deux manches ne
peuvent jamais partager le même titre canonique et le même artiste
(`duplicate_round`). Une
manche résolue SHALL porter titre/artiste (artiste facultatif pour une manche
image), question, 4 options distinctes cohérentes et homogènes (titres seuls en
mode audio), `correctIndex` valide, `answerLabel` cohérent et une durée ≤ 30 s.
Pour les manches image, l'identité de dédoublonnage est normalisée sur
`${title} ${artist}` (titre seul quand l'artiste est absent).

#### Scenario: Doublon dans la playlist
- **WHEN** deux candidats correspondent au même morceau ou au même identifiant
  fournisseur
- **THEN** un seul morceau est retenu et l'autre est écarté comme doublon

#### Scenario: Remplacement borné
- **WHEN** les premiers candidats ne peuvent pas être résolus
- **THEN** le serveur consomme les candidats suivants puis redemande des
  remplaçants au LLM par vagues de lots bornés dans le plafond d'appels et le
  budget global prévus ; il renvoie les manches résolues (même partielles,
  notamment après timeout ou échec fatal d'un lot) ou une erreur 422 si aucune
  ne l'est

### Requirement: Manches image sans audio et résolution sûre des images
En mode `mediaMode: "image"`, le serveur SHALL demander au LLM des manches
visuelles SANS AUDIO : chaque candidat SHALL fournir au moins un champ
`imageUrl` (URL directe http(s), alias `image`) ou `imageQuery` (requête de
recherche d'image libre bornée à 200 caractères), `artist` étant facultatif, et
respecter le même contrat QCM strict (question, 4 options distinctes, options
cohérentes avec la bonne réponse, `correctIndex` valide, `answerLabel` cohérent
avec le titre, aucun champ audio). Le prompt système dédié SHALL imposer des
manches image sans fuite de la réponse (l'image ne doit pas contenir le texte de
la réponse, le titre ni `answerLabel`) et SHALL reprendre la consigne de
propositions distinctes et sans ambiguïté de franchise (pas deux déclinaisons
d'une même franchise ni un titre et son préfixe/sous-titre, une seule
proposition de la franchise de la bonne réponse).

Chaque proposition d'image SHALL être vérifiée côté serveur avant d'être
renvoyée au navigateur :
- URL directe : uniquement `http(s)://`, longueur ≤ 500 caractères, hôte non
  local et non lié aux métadonnées cloud, rejet de `localhost`, des noms
  `.local`/`.internal`, des IP littérales privées/loopback/link-local/CGNAT/
  multicast/réservées et de toute IP illisible ; résolution DNS contrôlée pour
  refuser toute adresse bloquée ; redirections suivies (maximum 3) et
  revérifiées à chaque saut ; timeout de 5 secondes ; réponse 2xx avec
  `Content-Type: image/*` et corps ≤ 5 Mo ; image accessible et lisible.
- Recherche libre `imageQuery` : résolue via Wikimedia Commons puis Openverse
  (API publiques sans clé, `fetch` natif, timeout borné, aucun SDK), puis l'URL
  candidate subit la même validation sûre. La recherche est fiabilisée sans
  jamais affaiblir ces contrôles : espacement minimal entre appels aux
  fournisseurs, tentatives bornées (2 à 3) avec backoff exponentiel et respect
  de `Retry-After` sur HTTP 429, HTTP 5xx, timeouts et erreurs réseau/d'enveloppe
  (dont l'erreur Wikimedia `cirrussearch-too-busy-error` renvoyée en HTTP 200),
  variantes de requête de la plus précise à la plus simple (requête du LLM,
  titre seul, titre sans ponctuation complexe, `titre film`), puis bascule sur
  le fournisseur alternatif (Wikimedia Commons ↔ Openverse) ; cache mémoire
  borné des résultats et des échecs avec TTL, et mise en quarantaine
  temporaire (cooldown/backoff) d'un fournisseur limité pour éviter les boucles
  d'appels. Le quota anonyme Openverse très bas (10 recherches/jour) est pris
  en compte en limitant les variantes qui lui sont adressées lorsque Wikimedia
  est disponible. Le résolveur distingue une limitation fournisseur
  (`rate_limited`) d'une absence de résultat (`no_result`) dans ses détails
  contrôlés.

Une manche image dont le QCM est valide et qui fournit au moins un champ image
SHALL être conservée même si l'image reste introuvable, non-image, trop
volumineuse, en timeout, limitée par le fournisseur ou refusée par l'anti-SSRF :
la manche est renvoyée avec son QCM complet (question, 4 options, `correctIndex`,
`answerLabel`, titre/artiste), SANS champ `image` et avec `imageMissing: true`,
et l'échec est signalé dans `missingImages` (`title`, `artist`, `detail`
contrôlé, `failureCode` distinguant par exemple `rate_limited`, `no_result`,
`blocked_url`, `timeout` et `roundIndex` 0-based) ainsi que dans les logs. Elle
n'est pas ajoutée à `skipped` comme `image_unavailable` et le brouillon n'est
jamais bloqué : l'admin peut ajouter/modifier l'image plus tard dans l'éditeur
ou enregistrer la manche sans image (quiz pur). Seules les propositions dont
le QCM est invalide, sans champ image ou en doublon restent écartées
(`invalid_llm_round`, `duplicate`) — le QCM étant validé avant toute résolution
réseau inutile. Le prompt image SHALL demander des `imageQuery` courtes et
simples (2 à 5 mots, sans réalisateur ni année ni ponctuation complexe, par
exemple « Terminator film »). En mode image, aucune API audio (preview/YouTube)
n'est appelée et une manche avec image vérifiée porte `youtube: ""`, `image:
"<url vérifiée>"`, aucun `audioSource` ni champ `preview*` ; une manche sans
image sûre porte `youtube: ""`, `imageMissing: true` et aucun champ
`audioSource`/`preview*`. `sources` vaut `{ preview: 0, youtube: 0, image: n }`
(où `n` est le nombre d'images vérifiées, éventuellement 0). L'endpoint SHALL
répondre 422 `no_rounds_generated` uniquement si aucune manche image valide n'a
pu être produite (par exemple tous les QCM invalides ou aucun candidat), sans
jamais renvoyer de manche avec une image non vérifiée. En mode audio (défaut),
toute proposition comportant un champ image SHALL être écartée comme
`invalid_llm_round` sans appel au résolveur d'images.

#### Scenario: Manche image vérifiée sans audio
- **WHEN** le LLM propose une manche avec une URL directe valide ou une
  `imageQuery` résolue par Wikimedia Commons/Openverse
- **THEN** l'image passe la validation sûre, la manche est renvoyée avec
  `youtube: ""`, `image`, les 4 options et `answerLabel` cohérents, sans aucun
  appel preview/YouTube ni métadonnée audio, et `sources.image` est incrémenté

#### Scenario: Image refusée ou indisponible conservée sans image
- **WHEN** l'image est introuvable, n'est pas de type `image/*`, dépasse 5 Mo,
  dépasse le timeout, est temporairement limitée par le fournisseur ou cible
  une adresse locale/privée/métadonnées cloud, avec un QCM valide
- **THEN** la manche est conservée sans image (`imageMissing: true`, aucun
  champ `image`) avec son QCM complet, l'échec est listé dans `missingImages`
  avec un détail contrôlé, `failureCode` et `roundIndex`, `skipped` ne la
  contient pas, `sources.image` ne la compte pas et l'endpoint répond 200 ;
  l'éditeur affiche un badge/avertissement « Image manquante » non bloquant et
  permet d'ajouter l'image ou d'enregistrer la manche sans image

#### Scenario: Recherche d'image fiabilisée malgré 429 et requêtes complexes
- **WHEN** le fournisseur répond HTTP 429 (avec ou sans `Retry-After`), HTTP
  5xx, timeout, ou une enveloppe d'erreur « too busy » en HTTP 200, ou que la
  requête `imageQuery` combinant titre et réalisateur/année ne renvoie rien
- **THEN** le résolveur respecte l'espacement entre appels, réessaie de façon
  bornée avec backoff (et `Retry-After`), essaie les variantes simplifiées
  (titre seul puis `titre film`) et bascule sur Wikimedia Commons/Openverse
  selon le fournisseur en échec, avec cache et quarantaine temporaire ; si une
  image sûre est finalement trouvée la manche porte `image`, sinon la manche
  est conservée sans image avec `imageMissing: true` et un détail contrôlé
  (`failureCode`) sans jamais contourner l'anti-SSRF, le contrôle de type ou la
  limite de taille

#### Scenario: Mode audio rétrocompatible
- **WHEN** la requête omet `mediaMode` ou fournit `mediaMode: "audio"` et que le
  LLM propose une manche image
- **THEN** le mode reste `audio`, la manche image est écartée comme
  `invalid_llm_round` et `sources` conserve la forme `{ preview, youtube }`
  sans propriété `image`

### Requirement: Brouillon éditable dans le constructeur existant
L'interface hôte SHALL proposer un panneau « Générer un quiz par IA » (mode
thème ou chanson de référence, sélecteur accessible de type de manches
`#ai-media-mode` près du nombre de manches avec « Extraits audio (défaut) » et
« Images sans audio », case à cocher `#ai-skip-verify` « Ne pas vérifier les
extraits (génération plus rapide) » visible en mode audio et masquée/décochée
en mode image avec une aide `#ai-skip-verify-hint` indiquant que les manches
sont conservées avec un badge « Extrait à compléter » à compléter dans
l'éditeur, libellés/aides/durée adaptés au mode choisi, nombre de
manches de 5 à 100 par pas de 5 (défaut 10, maximum 100 indiqué), durée 5–30 s,
état de chargement, erreurs, indisponibilité sans clé). La requête envoyée
contient toujours `mediaMode` (`audio` par défaut) et `skipVerification: true`
uniquement lorsque la case est cochée en mode audio (jamais de `false`
explicite). Le résultat SHALL
pré-remplir le constructeur existant (titre, questions, options, bonne réponse,
extrait officiel ou lien YouTube et sources/lecture en mode audio ; champ Image
`.r-img`, aperçu `.r-img-preview` avec texte alternatif, question, options et
réponse en mode image) sans enregistrer automatiquement, afin que l'hôte
relise/ajuste puis enregistre via le flux `POST /api/quizzes` existant (qui
persiste `imageUrl` et aucun champ audio/preview pour une manche image). Une
manche `imageMissing` SHALL être pré-remplie avec son QCM complet, le champ
Image vidé, le volet Image ouvert, un badge visible dans le rail
(« Image manquante »), une pastille/avertissement dans le volet d'édition
(« ⚠ Image manquante » / texte non bloquant), sans bloquer l'enregistrement ;
saisir une URL d'image `http(s)` valide retire immédiatement le badge et
l'avertissement. Une manche `audioMissing` SHALL être pré-remplie avec son QCM
complet, `youtube` vide, le volet Source YouTube ouvert, un badge visible dans
le rail (« Extrait à compléter »), une pastille/avertissement dans le volet
d'édition (« ⚠ Extrait à compléter » / texte non bloquant), sans bloquer
l'enregistrement ; sélectionner un extrait officiel, saisir un lien YouTube ou
une image valide retire immédiatement le badge et l'avertissement. Le résumé
de génération et la note du brouillon SHALL indiquer le nombre d'extraits à
compléter et les numéros de manche (« N extrait(s) à compléter (manche(s) …) »).
Le résumé de génération et la note du brouillon SHALL indiquer
le nombre d'images vérifiées et, le cas échéant, les numéros des manches sans
image (`N image(s) manquante(s) (manche(s) …)`) ; l'enregistrement d'une manche
sans image ou sans audio reste autorisé, avec un toast d'avertissement listant
les manches concernées et une manche persistée sans `imageUrl` (quiz pur
jouable) ou sans audio (`youtubeId: ""`, sans champ preview, jouable comme
question sans son).

#### Scenario: Parcours de génération vers l'éditeur
- **WHEN** l'hôte saisit un thème et lance la génération
- **THEN** le constructeur s'ouvre avec les manches pré-remplies, les sources
  (iTunes/Deezer ou YouTube) visibles, les extraits officiels écoutables, et
  l'enregistrement crée un quiz avec les champs preview/YouTube persistés

#### Scenario: Parcours de génération image vers l'éditeur
- **WHEN** l'hôte choisit « Images sans audio », saisit un thème et lance la
  génération
- **THEN** la requête porte `mediaMode: "image"`, le résumé indique les images
  vérifiées et les images manquantes avec leurs numéros de manche, le
  constructeur s'ouvre avec le champ Image (`.r-img`), l'aperçu
  (`.r-img-preview`), les 4 options et la réponse de chaque manche image sans
  extrait audio, et l'enregistrement persiste `imageUrl` sans `audioSource` ni
  champ preview

#### Scenario: Manche sans image (imageMissing) éditée ou enregistrée sans blocage
- **WHEN** la génération renvoie une ou plusieurs manches `imageMissing` (image
  introuvable après retries) et l'hôte complète l'une dans l'éditeur ou
  enregistre en laissant une manche sans image
- **THEN** chaque manche concernée affiche un badge « Image manquante » dans le
  rail et une pastille/avertissement dans le volet, la saisie manuelle d'une
  URL d'image valide retire immédiatement badge et avertissement, la barre
  d'enregistrement signale l'avertissement sans bloquer, et l'enregistrement
  aboutit (201) en persistant les images saisies et une manche sans `imageUrl`
  pour celles restées vides, avec un toast mentionnant la manche manquante

#### Scenario: Manche sans extrait (audioMissing) éditée ou enregistrée sans blocage
- **WHEN** l'hôte active « Ne pas vérifier les extraits », lance la génération
  audio et reçoit des manches `audioMissing`, puis complète l'une ou enregistre
  en laissant des manches sans extrait
- **THEN** la requête porte `skipVerification: true`, le résumé et la note du
  brouillon indiquent les extraits à compléter avec leurs numéros de manche,
  chaque manche concernée affiche un badge « Extrait à compléter » dans le rail
  et un avertissement/pastille dans le volet avec les champs QCM éditables, la
  barre d'enregistrement signale l'avertissement sans bloquer, et
  l'enregistrement aboutit (201) en persistant une manche sans audio (toast
  mentionnant les manches) ; ajouter un extrait officiel, un lien YouTube ou
  une image retire l'avertissement

#### Scenario: Erreur de génération
- **WHEN** l'API renvoie une erreur (503, 422, 502, réseau)
- **THEN** un message clair est affiché dans le panneau, l'état de chargement
  est réinitialisé et le constructeur n'est pas modifié

### Requirement: Prompts compatibles QCM 4 choix homogènes et mode écrit
Les prompts système de génération audio et image SHALL imposer explicitement :
(a) exactement 4 propositions strictement distinctes, sans doublon ni
quasi-doublon de titre/variante d'édition (par exemple jamais « Blue Bird »
répété ni « Blue Bird » avec « Blue Bird (Live) » ou « Blue Bird - Remastered
2011 »), homogènes et de même format (sans mélange titre seul / « Artiste —
Titre »), avec une seule bonne réponse apparaissant une seule fois parmi les
propositions et `correctIndex` entre 0 et 3 ; (b) un champ `title` égal au
titre complet et exact du morceau ou de l'œuvre, sans troncature ni sous-titre
seul ; (c) un champ `artist` fiable et complet (artiste/compositeur) quand il
s'applique ; (d) un `answerLabel` non ambigu, complet et cohérent avec
`title`/`artist`, utilisable comme réponse attendue en mode écrit ; (e) aucune
réponse multiple possible (une seule graphie acceptée, pas de variantes
ambiguës) ; (f) pour le mode audio, des durées d'extrait et des questions
cohérentes avec le déroulement automatique ; (g) une position variée de la
bonne réponse (jamais systématiquement la première) avec la mention que le
serveur mélange ensuite uniformément les 4 propositions et remappe
`correctIndex` ; (h) la règle inter-manches explicite « aucune proposition ne doit
apparaître plus de 2 fois sur l'ensemble du quiz, jamais 3 fois ; privilégie
des propositions uniques », en précisant que toutes les options (bonnes
réponses et leurres) comptent dans la limite de 2 occurrences totales, qu'une
proposition peut être réutilisée jusqu'à 2 fois au total comme leurre → bonne
réponse ou bonne réponse → leurre mais jamais 3 fois, et que deux manches ne
doivent jamais porter le même morceau/œuvre (même titre canonique et même
artiste). Les morceaux/œuvres générés SHALL rester exploitables
en QCM 4 choix comme en saisie écrite « Artiste + Titre » grâce aux métadonnées
`previewTitle`/`previewArtist` (ou `title`/`artist`) conservées.

#### Scenario: Assertions sur les prompts générés
- **WHEN** la génération audio ou image construit le prompt système
- **THEN** le prompt contient les consignes explicites de 4 propositions
  homogènes et strictement distinctes (aucun doublon ni quasi-doublon de
  titre/variante, exemple « Blue Bird », bonne réponse présente une seule fois),
  de titre complet exact, d'artiste fiable, de `answerLabel` non ambigu et
  compatible avec la validation écrite, de position variée de la bonne réponse
  et de mélange serveur avec remappage de `correctIndex`, ainsi que de la règle
  inter-manches « aucune proposition ne doit apparaître plus de 2 fois sur
  l'ensemble du quiz, jamais 3 fois ; privilégie des propositions uniques »
  (toutes options confondues, bonnes réponses et leurres, réutilisation
  autorisée jusqu'à 2 occurrences totales dans un sens comme dans l'autre, et
  interdiction de deux manches avec le même titre canonique et le même
  artiste)

#### Scenario: Manches générées compatibles avec les deux modes
- **WHEN** une manche est générée par IA puis enregistrée
- **THEN** elle comporte 4 options homogènes, un titre/artiste complet et des
  métadonnées `previewTitle`/`previewArtist` (ou `title`/`artist`) permettant de
  valider une réponse écrite en artiste + titre
