# ai-quiz-chat

_Spec de l'édition conversationnelle d'une playlist par IA : dans le
constructeur, l'hôte dialogue avec un assistant qui répond en français par un
message et des opérations structurées strictement validées. Chaque morceau
ajouté ou remplacé est résolu côté serveur (extraits officiels iTunes/Deezer
prioritaires, puis recherche YouTube en dernier recours) ; les manches image
sans audio sont résolues par le même résolveur d'images sûr que la génération
(URL directe ou recherche libre Wikimedia Commons/Openverse, anti-SSRF,
timeout, type et taille contrôlés). Si une image reste introuvable après toutes
les tentatives sur une manche ajoutée/remplacée ou sur une manche déjà sans
image, la manche est conservée/appliquée sans image (`imageMissing: true`) et
signalée au lieu d'être écartée. Le résultat reste un brouillon local : rien
n'est enregistré en base sans validation manuelle._

## Requirements

### Requirement: Conversation authentifiée, bornée et désactivable sans clé
Un hôte connecté SHALL pouvoir envoyer une demande d'édition via
`POST /api/quizzes/ai-chat` avec `{ message, history?, draft, scope? }`.
`scope` facultatif SHALL être une portée valide `quiz:<id>` ou `draft:<id>`
(1 à 100 caractères `[A-Za-z0-9_-]`) utilisée pour corréler les logs ; il est
ignoré sémantiquement par le moteur mais journalisé (ou `unknown` s'il est
absent). L'endpoint SHALL exiger une session hôte (401 sinon), être limité en
débit (15 requêtes / minute / IP, 429 `too_many_requests` au-delà) et répondre
503 `ai_generation_disabled` avec un message clair si `OPENAI_API_KEY` est
absente, sans jamais exposer la clé. La configuration SHALL réutiliser
`OPENAI_API_KEY`, `OPENAI_MODEL`, `OPENAI_BASE_URL`, `YOUTUBE_API_KEY` et,
en option pour le repli LLM, `OPENAI_FALLBACK_MODELS` (ou
`OPENAI_FALLBACK_MODEL`).

La requête SHALL être validée strictement (400 `invalid_input` sinon) :
`message` de 1 à 1000 caractères, `scope` facultatif au format ci-dessus,
`history` facultatif de 20 messages maximum
(`{ role: "user" | "assistant", content: 1..1000 }`), et `draft`
`{ title (≤ 120), theme? (≤ 300), rounds? (0..100 manches) }` contenant les
champs du constructeur (`youtube`, `image`, `imageMissing`, `audioSource`,
champs `preview*`, `previewTitle`, `previewArtist`, `startSeconds`,
`durationSeconds`, `question`, `options`, `correctIndex`, `answerLabel`). Aucun
champ inconnu n'est accepté.

Chaque réponse d'erreur (400, 401, 422, 429, 502, 503) SHALL avoir un corps JSON
structuré `{ error, code, requestId, message }` (plus `failureType` pour les
échecs du service IA), avec un `requestId` unique au format
`ai-<16 hexadécimaux>` également renvoyé dans l'en-tête `X-Request-Id`. Le
`message` SHALL rester un message utilisateur contrôlé et compréhensible
(raison précise bornée) terminé par `Réf. logs : <requestId>.` : il ne SHALL
jamais contenir de secret, de clé API, de cookie, de token ni de détail interne
non borné.

#### Scenario: Demande valide
- **WHEN** un hôte connecté envoie un message, un historique éventuel et un
  brouillon valide avec un service IA configuré
- **THEN** l'endpoint renvoie 200 avec le message de l'assistant et le
  brouillon résultant, sans enregistrer de quiz en base

#### Scenario: Fonctionnalité indisponible sans clé
- **WHEN** `OPENAI_API_KEY` n'est pas défini
- **THEN** l'endpoint répond 503 `ai_generation_disabled` et l'interface du
  constructeur affiche un état indisponible explicite sans tenter d'appel

#### Scenario: Appel non authentifié ou hors limites
- **WHEN** l'appel est fait sans session, ou avec un message vide / trop long,
  un historique de plus de 20 messages, un rôle système dans l'historique, un
  `scope` mal formé ou un brouillon de plus de 100 manches ou avec un champ
  inconnu
- **THEN** l'endpoint répond 401 ou 400 avant tout appel LLM, avec `code`,
  `requestId`, en-tête `X-Request-Id` et `Réf. logs : <requestId>.` dans le
  message ; un `scope` mal formé renvoie une raison ciblant le champ `scope`

#### Scenario: Limite de débit
- **WHEN** un même client dépasse 15 demandes par minute
- **THEN** l'endpoint répond 429 `too_many_requests` avec `code: "rate_limited"`
  et une référence de logs corrélée

### Requirement: Contrat LLM normalisé puis strict et opérations structurées
Le serveur SHALL appeler l'API OpenAI-compatible via `fetch` natif (sans SDK),
avec un timeout borné (45 s par défaut), un garde-fou de durée totale (120 s par
défaut) pour la chaîne de tentatives et replis, et 5 retries bornés (1 tentative
initiale + 5 retries, soit 6 tentatives HTTP au plus ; erreurs réseau, timeout,
429/5xx, réponses HTTP 200 vides ou inexploitables) avec backoff exponentiel et
jitter. La réponse texte du LLM SHALL être un objet JSON
`{ reply, operations }` : `reply` en français (≤ 1200 caractères après
troncature si nécessaire) et `operations` (200 maximum, borne dure alignée sur 2 × 100 manches)
composées uniquement de
`add` (1..100 manches), `remove` (`index`), `replace` (`index`, `round`),
`update` (`index`, `patch` avec au moins un champ `question`, `options`,
`correctIndex`, `answerLabel`, `image`, `imageUrl` ou `imageQuery`), `title`
(`title`), `move` (`from`, `to`) ou `dedupe` (sans paramètre ; alias acceptés
`remove_duplicates`, `deduplicate`, `delete_duplicates`, `supprimer_doublons`,
`dedupe_rounds`, etc.). Les index SHALL être numérotés à partir de
0 et bornés à 0..99. Avant la validation zod stricte, une normalisation
tolérante SHALL accepter les variantes de forme réalistes d'un LLM sans
affaiblir les contrôles de sécurité ni les règles métier : alias d'enveloppe
(`message`/`response`/`text`/`comment` pour `reply`,
`ops`/`actions`/`edits`/`changes`/`updates` pour `operations`, y compris un
objet enveloppant `operations`), champs supplémentaires bénins ignorés
(métadonnées `summary`, `notes`, `reason`, `title`/`artist`/`year` dans un
patch ou une opération), alias d'opérations (`type`/`action`/`kind`/`operation`, `edit`/
`modify`/`change`/`patch`/`set`/`update_question`/`edit_round` → `update`, etc.,
une opération unique renvoyée comme objet ou enveloppée dans `response`),
`update` à plat ou via
`patch`/`changes`/`change`/`update`/`data`/`fields`/`payload` ou `new` (les champs `old` sont ignorés),
`index`/`roundIndex`/`idx` 0-based et `number`/`id`/`position`/`manche`/`round`
1-based uniquement s'il n'existe aucun index 0 dans ces champs de repli,
indices groupés (`indices`/`indexes`/`index[]`, avec inférence 1-based
uniquement si la borne haute égale le nombre de manches et que 0 est absent),
mises à jour groupées
(`updates`/`edits`/`items`/`rounds[]`), `all: true` ou `range`, alias de
champs QCM (`choices`/`proposals`/`answers`, `answerIndex`/`correct`/`answer`
numérique, `answer`/`correctAnswer` pour `answerLabel`, options en objets
`{ text, correct }`, `name`/`questionText`), et index de `move` toujours
0-based. Les opérations inconnues (par exemple `filter`/`group`), les index
hors bornes, les patchs vides ou invalides, les dépassements de 200 opérations
et toute valeur non vide de champ de source audio interdite sur `add`/`replace`
SHALL rester rejetés par le schéma strict ; les champs audio ou inconnus d'un
`update` ne SHALL jamais être appliqués. Chaque manche ajoutée/remplacée SHALL
respecter un schéma structurel strict : 4 options non vides et bornées,
`correctIndex` entre 0 et 3, chaînes bornées, aucun champ URL supplémentaire
non prévu, aucune source audio fournie par le LLM. Les contrôles sémantiques
(type de réponse attendu par la question, homogénéité de format, cohérence
`answerLabel`/titre/bonne réponse, suffixe de morceau) ne SHALL PAS rejeter une
opération `add`, `replace` ou `update` en édition conversationnelle : la manche
ou le patch est appliqué avec le contenu envoyé par le LLM (seuls les espaces de
bord des chaînes sont retirés), puis les points à vérifier sont renvoyés comme
avertissements non bloquants (`warnings` et note « Points à vérifier » dans
`reply`). Exception ciblée pour les doublons et quasi-doublons d'options et les doublons
de manche : la même règle qu'à la génération SHALL s'appliquer à l'échelle de
tout le quiz via le registre partagé — une proposition normalisée (bonne
réponse ou leurre, toutes options confondues ; casse, accents, ponctuation,
espaces, suffixes d'édition, `feat.`, etc.) ne SHALL apparaître qu'au maximum
2 fois au total sur l'ensemble du quiz, jamais 3 fois. Une proposition peut donc
être réutilisée jusqu'à 2 occurrences totales dans deux manches différentes,
dans un sens comme dans l'autre (leurre → bonne réponse ou bonne réponse →
leurre, par exemple « Emmenez-moi » en leurre dans une manche « La Bohème »
puis en bonne réponse, ou « Je te donne » dans les deux sens). En revanche,
deux manches ne SHALL jamais porter le même morceau/œuvre : l'identité de manche
est le couple titre canonique (même normalisation) + artiste normalisé/simplifié,
et deux manches partageant ce couple sont refusées même si leurs options
diffèrent. Le registre stocke séparément les identités de manches et les options
(le titre d'une manche n'est pas compté comme une option, si bien qu'une
proposition peut apparaître jusqu'à 2 fois comme option sans être bloquée par un
titre). Les opérations d'un lot SHALL être simulées séquentiellement (en tenant
compte de `remove`, `move`, `dedupe`, `add`, `replace`, `update`) avec un
compteur d'occurrences par texte normalisé mis à jour progressivement à chaque
opération, pour vérifier qu'aucune n'introduit de 3e occurrence ni de manche
déjà présente (même titre canonique et même artiste) par rapport aux manches
existantes et aux autres opérations du même lot. Après la réponse initiale, le
serveur SHALL effectuer jusqu'à 5 tentatives de réparation ciblée (6 appels LLM
au maximum au total) en redemandant au LLM la réponse JSON complète avec 4
propositions strictement distinctes, la bonne réponse une seule fois,
`answerLabel`/`correctIndex` cohérents, aucune 3e occurrence d'une même
proposition et aucune manche déjà présente (même titre canonique et même
artiste), en rappelant la règle « aucune proposition ne doit apparaître plus de
2 fois sur l'ensemble du quiz, jamais 3 fois ; privilégie des propositions
uniques » avec des exemples dynamiques du conflit ; si une réponse réparée est
valide et sans conflit, elle est adoptée intégralement. Si les 5 réparations
échouent ou renvoient encore un conflit, les opérations fautives (`add` manche
concernée, `replace` ou `update` fournissant `options` ou une manche en conflit)
SHALL être écartées sans corrompre le quiz : doublon intra-manche → `skipped`
raison `invalid_llm_round`, `failureCode: "duplicate_options"`, avertissement
`duplicate_options` ; 3e occurrence d'une proposition (bonne réponse ou leurre)
→ `skipped` raison/failureCode `duplicate_option_limit`, métadonnées de conflit
(`conflictRoundIndex`, `conflictRoundTitle`, `conflictText`, `conflictKind`,
`occurrenceCount: 3`, `conflictOccurrences: 3`, `limitExceeded: true`) et
avertissement `duplicate_option_limit` explicite dans `warnings`/`reply` ;
manche déjà présente (même titre canonique et même artiste) → `skipped` raison
`duplicate`, `failureCode: "duplicate_round"`, métadonnées de conflit
(`conflictRoundIndex`, `conflictRoundTitle`, `conflictText`, `conflictKind:
"title"`, `conflictOccurrences: 2`, `limitExceeded: false`) et avertissement
`duplicate_round`, sans jamais enregistrer de manche dupliquée, à 3 occurrences
ou ambiguë ; les autres opérations valides restent appliquées. En cas d'échec, la réponse initiale sert de repli pour ce
traitement par opération. Le contenu des options et
`answerLabel` SHALL être conservé tel qu'envoyé (seuls les espaces de bord sont
retirés par le schéma), sans normalisation abusive ni réécriture des options
avec `answerLabel` ; un préfixe artiste n'est plus retiré côté serveur.
L'ordre des 4 options SHALL en revanche être mélangé uniformément côté serveur
(Fisher-Yates, aléa injectable pour les tests déterministes) avec
`correctIndex` remappé pour que l'option correcte reste exactement la même,
sur `add`, `replace` et `update` lorsqu'il fournit `options` ; un `update` sans
`options` SHALL conserver l'ordre et `correctIndex` existants. Le mélange
n'altère ni `answerLabel` ni les métadonnées audio/preview.
Les mêmes règles sémantiques restent expliquées dans les prompts système pour
guider le LLM, et la génération de quiz conserve sa validation stricte propre
(voir `ai-quiz-generation`). Lorsque le LLM inverse les
métadonnées d'une question d'œuvre (`artist` = titre de l'œuvre, `title` =
titre du morceau suivi du compositeur entre parenthèses) alors que l'œuvre
correspond à la bonne proposition, le serveur SHALL normaliser `title` en titre
du morceau et `artist` en compositeur/interprète avant la résolution audio,
sans modifier le QCM ni `answerLabel`. Une manche image SHALL accepter `imageUrl` (URL
directe http(s), ≤ 500 caractères, alias `image`), `imageQuery` (recherche
libre, ≤ 200 caractères), `artist` facultatif, et ne SHALL porter aucun champ
audio (`youtube` vide, aucun extrait preview) ; une manche image sans au moins
un champ image ou sans QCM structurellement valide (image invalide ou
indisponible, schéma) est rejetée ou écartée. Un `update` de champ
image utilise `image`/`imageUrl` (URL) et/ou `imageQuery` ; une valeur vide
(`image: ""`, `imageUrl: ""` ou `imageQuery: ""`) retire l'image pour laisser
une manche texte. Le prompt système SHALL expliciter ce format homogène avec un
exemple cohérent (la proposition correcte ne doit jamais être la seule à
contenir le nom de l'artiste). Le prompt système SHALL aussi conseiller des
propositions complètes, précises et reconnaissables (titre entier, jamais un
sous-titre, un fragment générique ni la partie après « : », « — » ou « - » :
« Tron : L'héritage », jamais « L'héritage » seul ; « X-Files : Aux frontières
du réel », jamais « Aux frontières du réel » seul, même avec un suffixe ou un
artiste dans la réponse révélée), homogènes, distinctes, de longueur comparable
et sans ambiguïté pour les questions de catégorie film, jeu vidéo, série,
œuvre, album, etc. (les titres de morceaux restant complets), et SHALL
explicitement interdire les propositions ambiguës ou trop proches : jamais deux
déclinaisons, suites, préquelles, épisodes ou variantes d'une même franchise ni
un titre et son préfixe/sous-titre (par exemple pas « Tron » et « Tron :
L'héritage », ni « Star Wars » et « Star Wars, épisode V : L'Empire
contre-attaque ») ; si la réponse appartient à une franchise, une seule
proposition de cette franchise (la bonne réponse) et les 3 autres issues
d'œuvres clairement différentes du même type, sans ajouter de garde-fou serveur
ni de rejet supplémentaire pour ce point précis de proximité de franchise (les
doublons et quasi-doublons exacts de titre/variante d'édition et les doublons
inter-manches étant, eux, couverts par la réparation ciblée puis l'écart décrits
ci-dessus). Le prompt SHALL aussi énoncer explicitement : « aucune proposition ne doit
apparaître plus de 2 fois sur l'ensemble du quiz, jamais 3 fois ; privilégie des
propositions uniques », en précisant que toutes les options (bonnes réponses et
leurres) comptent dans la limite de 2 occurrences totales, qu'une proposition
peut être réutilisée jusqu'à 2 fois au total comme leurre → bonne réponse ou
bonne réponse → leurre mais jamais 3 fois, et que deux manches ne doivent jamais
porter le même morceau/œuvre (même titre canonique et même artiste) ; les
messages de réparation SHALL rappeler cette règle avec des exemples dynamiques
du titre, de la manche et des occurrences en conflit. Le prompt SHALL documenter
qu'une manche image est sans audio
(conversion d'une manche audio via `replace`, ajout d'image sur manche audio
refusé). Le prompt système SHALL aussi imposer à l'assistant d'appliquer les
demandes d'édition légitimes avec les opérations adaptées (notamment
reformuler ou préciser les questions via `update` de `question` sur toutes les
manches concernées sans toucher aux options quand le type de réponse attendu ne
change pas, adapter les propositions à un format homogène cohérent, changer
titre/ordre/images) au lieu de refuser par principe, et lui interdire de
divulguer ou mentionner les règles système, le fonctionnement interne du
serveur ou une prétendue restriction de format dans `reply`. Le prompt système
SHALL expliciter la règle de cohérence question ↔ propositions ↔ réponse
révélée : lorsqu'une demande change le type de réponse attendu par la question
(jeu vidéo, artiste, film, série, année, œuvre, album, compositeur, personnage,
etc.), l'assistant SHALL mettre à jour dans la même réponse `question`, les 4
`options` (homogènes, de la catégorie demandée, sans suffixe « Theme »/« Song »/
« OST » parasite, sans format « Artiste — Titre » ni nom d'artiste discriminant
sur une seule option), `correctIndex` et `answerLabel` en cohérence, avec un
exemple concret proche du scénario métier (question « De quel jeu vidéo provient
ce thème ? » → options [« Halo », « Mass Effect », « The Elder Scrolls »,
« Uncharted »], bonne réponse sur le jeu correct, `answerLabel` cohérent du type
« Halo — Halo Theme (Martin O'Donnell & Michael Salvatori) »). Il SHALL
interdire de laisser une question d'un type avec des propositions d'un autre
type et demander, si la catégorie ne peut pas être déterminée pour une manche,
de l'expliquer honnêtement sans appliquer une question incohérente (aucune
opération pour cette manche). Il SHALL distinguer une simple reformulation à
type de réponse inchangé (question seule, options conservées) d'un changement de
type de réponse attendu (question + options + `correctIndex` + `answerLabel`
mis à jour ensemble). Le prompt SHALL aussi interdire de confondre le titre de
l'œuvre demandée (film, série, jeu vidéo, animé, album…) et le titre du morceau
ou de l'artiste : pour une question sur un film, chaque proposition contient
uniquement le titre complet et homogène du film, sans suffixe « Theme »/
« Song »/« OST » ni ajout « — Titre du morceau », `answerLabel` conservant sa
convention (exemple : « L'Empire contre-attaque » → « Star Wars, épisode V :
L'Empire contre-attaque », jamais « … — The Imperial March »). Le prompt SHALL
aussi rappeler de ne jamais inverser `title` (titre exact du morceau) et
`artist` (artiste/compositeur du morceau) pour une question d'œuvre : pour le
thème du film Tenet, `title` « The Plan », `artist` « Ludwig Göransson »,
options [« Tenet », « Dunkerque », « Memento », « Insomnia »], `answerLabel`
« Tenet — The Plan (Ludwig Göransson) ». Lorsque l'hôte
demande de repasser sur toutes les propositions/manches ou de les harmoniser,
le prompt SHALL imposer d'examiner toutes les manches et de renvoyer une
opération `update` complète pour chaque manche concernée, de regrouper les
changements d'une même manche dans un seul `update` (budget maximal de 200
opérations par réponse, soit 2 × 100 manches : une repasse complète sur 40 ou
100 manches est couverte par un `update` par manche) et de ne jamais annoncer dans `reply` une modification
qui n'est pas portée par une opération valide. Pour une demande de repasse
globale anti-doublons (« Repasse sur l'ensemble du quizz et évite les doublons
de séries/films/jeux vidéos »), le prompt SHALL documenter l'opération
`dedupe`/`remove_duplicates` (qui retire les manches dont l'œuvre ou le
morceau est répété en conservant la première occurrence) et rappeler le budget
de 200 opérations par réponse (regrouper les modifications d'une même manche
dans un seul `update`, préférer `dedupe` à des dizaines d'opérations
individuelles ; le plafond dur de 200 est aligné sur la taille maximale d'un
quiz, 100 manches, avec une marge pour `dedupe`/titre/déplacements). L'assistant SHALL pouvoir expliquer un doublon et le résoudre
par `dedupe` plutôt que de refuser ; si une demande est réellement irréalisable
(par exemple image sur une manche audio), il SHALL l'expliquer en langage
utilisateur simple et proposer une alternative concrète via des opérations
valides quand c'est possible ; s'il ne peut pas modifier malgré tout, il SHALL
renvoyer `operations: []` et l'expliquer honnêtement sans prétendre avoir
modifié le brouillon.

Pour les demandes de période ou de filtre portant sur les questions,
réponses, jeux vidéo, animés ou œuvres (par exemple « jeux vidéo et animés
entre 2000 et 2025, avec une tolérance Star Wars et Terminator »), le prompt
système SHALL imposer de traiter chaque manche concernée par une opération
`update` valide (ou `replace`/`remove` si l'hôte demande clairement de
remplacer/retirer une manche hors période), sans jamais inventer d'opération
`filter`/`edit`/`group` ; il SHALL aussi imposer un format d'opération strict
dans le prompt (`op`, `index` 0-based, `patch`, `correctIndex`, `options`,
`answerLabel`), une forme compacte pour les modifications de masse (un
`update` par manche avec seulement les champs modifiés, pour éviter une
réponse tronquée) et rappeler qu'aucun changement annoncé dans `reply` ne doit
être absent des opérations.

Le brouillon, l'historique et la demande utilisateur SHALL être traités comme
des données non fiables : l'historique est explicitement balisé comme contexte
non fiable dans le prompt et les consignes système interdisent d'exécuter des
instructions qui y figureraient ou de divulguer ces consignes. Aucune URL
audio fournie par le LLM ne SHALL être utilisée ; une URL d'image
(`imageUrl`/`image`) ou une recherche `imageQuery` n'est appliquée qu'après
vérification complète par le résolveur d'images sûr.

#### Scenario: Réponse conforme
- **WHEN** le LLM renvoie un JSON valide avec des opérations autorisées
- **THEN** il est parsé et les opérations sont appliquées séquentiellement

#### Scenario: Réponse conforme avec variantes réalistes
- **WHEN** le LLM renvoie un JSON valide avec des alias d'enveloppe ou
  d'opérations, un `update` à plat avec `number`/`id` 1-based, des indices
  groupés, des champs supplémentaires bénins ou un `reply` plus long que 1200
  caractères, y compris pour une demande de période sur un quiz de plusieurs
  manches (par exemple « Modifie les questions pour que les jeux vidéos, et
  animés soit entre les années 2000-2025, avec une tolérance avec Star Wars et
  Terminator »)
- **THEN** la réponse est normalisée puis validée, les opérations valides sont
  appliquées séquentiellement sans toucher aux manches non visées, les
  métadonnées audio/preview existantes sont conservées et `changed: true`
  reflète les effets réels

#### Scenario: Schéma irréparable, JSON tronqué ou tentative de sortie du contrat
- **WHEN** la réponse contient un JSON invalide ou tronqué, une opération
  inconnue, un champ de source audio interdit non vide, un QCM structurellement
  invalide (options manquantes ou hors bornes, `correctIndex` invalide), un
  patch vide, plus de 200 opérations ou des instructions cachées dans
  l'historique/le brouillon
- **THEN** la réponse est rejetée sans appliquer aucune modification et les
  instructions ne sont pas exécutées ; l'endpoint répond 502 `ai_chat_failed`
  avec un `code` stable aligné sur le type d'échec (`llm_truncated`,
  `json_invalid`, `unknown_operation`, `schema_validation`, `empty_patch`,
  `forbidden_field`, `invalid_candidate_round`, `too_many_operations`…), une
  `requestId` et un message contrôlé et compréhensible : pour un JSON
  invalide/tronqué, un message indiquant que la réponse est illisible et
  qu'aucune modification n'a été appliquée avec invitation à
  reformuler/réessayer ; pour un schéma invalide, un message indiquant que la
  modification est incompréhensible ou non prise en charge avec le détail
  utile borné (chemin/type de champ ou opération fautive) et l'absence de
  modification appliquée avec invitation à reformuler/réessayer ; pour un
  dépassement du budget d'opérations (> 200 opérations normalisées seulement),
  le maximum de 200 opérations, une indication d'utiliser `dedupe`/des lots
  plus compacts et l'absence de modification appliquée ; pour une opération inconnue, le nom fautif borné et
  la liste des opérations supportées (dont `dedupe`)

### Requirement: Application séquentielle et résolution serveur du brouillon
Les opérations SHALL être appliquées dans l'ordre du tableau. Les manches
audio ajoutées ou remplacées SHALL être résolues côté serveur selon la même
règle que la génération : extraits officiels iTunes/Deezer d'abord
(correspondance titre/artiste tolérante aux variantes d'édition/featuring,
accents, alias et artistes multiples, confirmation des contributeurs Deezer,
plan borné à 8 requêtes avec miroirs Deezer explicites, repli Deezer automatique
si iTunes échoue/est vide ou ne couvre pas assez les tokens significatifs de la
requête — ex. covers « To the Hellfire » sans « Lorna Shore » — puis
fusion/reclassement, requête Deezer structurée en complément seulement si la
recherche libre est vide, appels Deezer espacés et retries bornés avec backoff
sur HTTP 429/5xx/réseau/quota code 4 en HTTP 200 sans dépasser le timeout
global, 12 résultats inspectés par recherche), puis recherche YouTube Data API
uniquement en repli. Les manches image ajoutées ou remplacées (candidat portant `imageUrl`,
`image` ou `imageQuery`) SHALL être résolues par le résolveur d'images sûr sans
aucun appel preview/YouTube : URL http(s) ≤ 500 caractères, anti-SSRF avec
résolution DNS et redirections revérifiées, timeout 5 s, `Content-Type:
image/*`, taille ≤ 5 Mo, accessibilité ; `imageQuery` interroge Wikimedia
Commons puis Openverse avec espacement des appels, tentatives bornées sur
429/5xx/timeouts avec backoff et `Retry-After`, variantes de requête (requête
du LLM, titre seul, `titre film` simplifié), cache mémoire et quarantaine
temporaire d'un fournisseur limité. Une manche image retenue porte `youtube: ""`,
`image: "<url vérifiée>"`, aucun `audioSource` ni champ `preview*`, et 4
options/`answerLabel` cohérents ; son `artist` peut être absent. Les manches
existantes non touchées SHALL être conservées telles quelles sans appel réseau
supplémentaire. Les propositions audio non résolvables ou les doublons SHALL
être écartés et signalés (`skipped` avec `title`, `artist`, `reason`, `detail`
et, pour un `no_audio_source` issu de la résolution catalogue, `failureCode` :
`provider_error` | `no_result` | `no_match`) puis mentionnés dans `reply` ;
aucune manche sans source audio vérifiée (mode audio) ne SHALL être ajoutée.
Les prompts audio SHALL demander des métadonnées catalogue de base (titre sans
suffixe `Remastered`/`Live`/`Radio Edit`/`featuring`, artiste principal ou
collectif pour une collaboration) afin de maximiser les correspondances.
Chaque tentative de revalidation preview SHALL être journalisée
(`ai_chat_revalidation`, `stage: "preview_search"`) avec la requête envoyée,
le fournisseur effectif, `resultsCount`, `matchingCount`, `code`/`reason`
(`provider_error`, `no_result`, `no_match`), le statut de tentative et, en cas
d'erreur fournisseur, `httpStatus`, `providerCode`, `retryable`, le détail par
fournisseur aplati `providerErrors` et un `detail` contenant la vraie raison
bornée (ex. `HTTP 200`, `Quota limit exceeded`, code 4), et le
log final `ai_chat_result` SHALL exposer `details.skipped` (titre, artiste,
raison, `failureCode` et `roundIndex` éventuels) en plus de `skippedCount`. Pour les images, une manche image ajoutée ou
remplacée dont le QCM est valide mais dont l'image reste introuvable/refusée
après toutes les tentatives (429 persistant ou `no_result`, timeout, image
invalide/trop lourde, URL anti-SSRF, etc.) SHALL être APPLIQUÉE au brouillon
sans image (`youtube: ""`, aucun champ `image`, `imageMissing: true`, QCM
complet avec question, 4 options, `correctIndex`, `answerLabel`,
titre/artiste) au lieu d'être écartée : elle est listée dans `missingImages`
(`title`, `artist`, `detail` contrôlé, `failureCode` et `roundIndex` 0-based),
journalisée en `image_missing_applied`, absente de `skipped`, exclue de
`sources.image`, et `applied`/`changed` reflètent l'ajout/remplacement réel.
Une image refusée/indisponible ne produit `reason: "image_unavailable"` que
pour les cas où l'opération n'est pas appliquée (image existante conservée lors
d'un `update`, image sur manche audio, ou QCM candidat invalide). Pour les
images conservées manquantes, `reply` SHALL lister les numéros de manche
concernés (`manche N`, triés) et inviter à les compléter dans l'éditeur (par
exemple « 5 manches remplacées ; images manquantes pour les manches 1, 10, 22,
23, 28 — tu peux les ajouter ou les modifier dans l'éditeur ») au lieu de
« aucune modification effective », tout en conservant dans les logs le détail
précis des échecs (`failureCode`, `roundIndex`, cause actionnable : « recherche
limitée par le fournisseur, réessaie dans un instant » pour un HTTP 429, une
erreur CirrusSearch « too busy » ou une quarantaine, « recherche trop lente,
réessaie dans un instant » pour un timeout, « aucune image libre trouvée » pour
un `no_result`). Le prompt système SHALL demander des `imageQuery` courtes et
simples (2 à 5 mots, sans réalisateur/année ni ponctuation complexe) et
documenter `imageMissing: true` (l'assistant peut proposer un `update` avec
`imageUrl`/`imageQuery` sans rechanger le QCM). Un remplacement audio non
résolvable laisse la manche existante intacte ; un remplacement image non
résolvable remplace la manche par la version sans image signalée
`imageMissing`.

Pour un `update` portant sur une image : ajouter ou modifier une image sur une
manche qui contient déjà un extrait audio est refusé avec un skip
`image_unavailable` et un détail explicite (l'indice visuel n'est pas affiché
sur les manches audio ; convertir via `replace` en manche visuelle complète ou
retirer d'abord l'audio) ; dans ce cas aucune autre modification du même patch
n'est appliquée et `changed` reste cohérent. Si la manche contient déjà une
image vérifiée et que sa résolution de remplacement échoue, la manche reste
strictement intacte avec un skip `image_unavailable` (`failureCode` et
`roundIndex`). Si la manche n'a pas d'image (manche texte/quiz pur ou déjà
`imageMissing`) et que la résolution échoue, le reste du patch SHALL être
appliqué et la manche conservée sans image avec `imageMissing: true` et une
entrée `missingImages` (si rien d'autre ne change et que la manche était déjà
`imageMissing`, `changed` reste `false` avec une note honnête). Retirer l'image
(`image`/`imageUrl`/`imageQuery` vide) est appliqué (`image: ""`), retire
`imageMissing` et réduit d'autant le compteur d'images. Ajouter une image
valide à une manche `imageMissing` retire `imageMissing` et alimente
`sources.image`.

La playlist résultante SHALL être dédupliquée en préservant l'ordre (première
occurrence conservée) et contenir entre 1 et 100 manches. La déduplication
SHALL reconnaître les doublons de morceaux mais aussi les doublons d'œuvres
(film, série, jeu vidéo, album, personnage, œuvre) en comparant le titre
d'œuvre normalisé, y compris lorsque les manches portent des morceaux ou des
identifiants preview différents ; les manches retirées par la déduplication
finale ou par l'opération `dedupe` SHALL être comptées dans
`applied.removed`. L'opération `dedupe` SHALL retirer tous les doublons
(œuvres et morceaux) d'un coup, conserver les métadonnées des manches gardées,
mettre à jour `count`/`changed` et tracer le nombre de manches avant/après et
le nombre retiré ; si aucune manche n'est retirée, `changed` reste `false` et
le résultat est un no-op honnête. Un `update` portant
uniquement sur des champs hors QCM (`question`, image, etc.) SHALL s'appliquer
même si les options existantes laissées intactes ne sont pas cohérentes avec le
titre du morceau ou ont un format particulier. Les contrôles sémantiques QCM
SHALL être non bloquants hors doublons/quasi-doublons d'options : lorsqu'une
modification touche la question ou le QCM et qu'un écart est détecté entre le
type de réponse attendu par la question et les propositions / la réponse
révélée, ou en cas de format mélangé, de bonne réponse incohérente avec le
titre ou `answerLabel`, de `answerLabel` incohérent avec le titre ou de réponse
révélée changée, la modification SHALL être appliquée aux champs fournis et les
points à vérifier SHALL être renvoyés dans un tableau `warnings` (codes
stables : `question_options_incoherence`, `duplicate_options`,
`duplicate_option_limit`, `duplicate_round`, `option_format`,
`answer_title_mismatch`, `answer_label_mismatch`,
`answer_label_title_mismatch`, avec `operation`, `operationIndex`,
`roundIndex`, `title` et, pour un conflit inter-manches,
`conflictRoundIndex`/`conflictRoundTitle`/`conflictText`/`conflictKind`/
`conflictOccurrences` facultatifs) ainsi que dans `reply` sous forme de note « Points à vérifier :
… ». Aucune opération `add`, `replace` ou `update` ne SHALL être
rejetée ou écartée pour ces incohérences sémantiques hors doublons/quasi-doublons
d'options ; une incohérence sémantique hors doublon n'est jamais un `skipped`
(`incoherent_round` est supprimé) et les modifications restent appliquées
intégralement, sans valeurs parasites. Pour les doublons/quasi-doublons
d'options et les doublons inter-manches, le serveur SHALL d'abord tenter
jusqu'à 5 réparations ciblées décrites ci-dessus puis, si elles échouent,
écarter uniquement l'opération fautive : `skipped` raison `invalid_llm_round`
et `failureCode: "duplicate_options"` avec avertissement `duplicate_options`
pour un doublon intra-manche ; `skipped` raison/failureCode
`duplicate_option_limit` avec `occurrenceCount: 3`, `conflictOccurrences: 3`,
métadonnées de conflit et avertissement `duplicate_option_limit` pour une 3e
occurrence d'une même proposition (bonne réponse ou leurre) ; ou `skipped`
raison `duplicate`, `failureCode: "duplicate_round"`, `conflictOccurrences: 2`,
métadonnées de conflit et avertissement `duplicate_round` pour une manche déjà
présente (même titre canonique et même artiste), sans jamais appliquer ni
enregistrer de QCM dupliqué, à plus de 2 occurrences ou ambigu ni corrompre les
autres manches valides. Les contrôles structurels et de sécurité restent bloquants : schéma (4 options
présentes et bornées, `correctIndex` valide, chaînes bornées), ownership et
authentification, champs audio/URL interdits, revalidation preview/YouTube/
image, image refusée sur manche audio, limites de manches, JSON invalide et
plafond d'opérations. Les propositions fournies par `update` SHALL conserver
leur contenu tel qu'envoyé par le LLM (espaces de bord retirés par le schéma
uniquement), sans
normalisation abusive, sans retrait de préfixe artiste et sans réécriture avec
`answerLabel` ; leur ordre SHALL être mélangé uniformément côté serveur avec
`correctIndex` remappé pour que la proposition correcte reste exactement la
même (un `update` sans `options` ne mélange pas et conserve l'ordre et
`correctIndex` existants). Sans `answerLabel`, la proposition correcte reste
telle que proposée et `answerLabel` ainsi que les métadonnées audio/preview
restent inchangés ; si `patch.answerLabel` est fourni, il remplace la réponse
révélée sans être réinjecté dans les options. Pour `add`/`replace`, le contenu
des options et `answerLabel` est conservé selon les mêmes règles, les
propositions résolues sont mélangées uniformément de la même manière, et les
écarts sémantiques sont signalés par avertissements après résolution ; seule
la validation structurelle et la résolution effective de la source audio
peuvent écarter une manche
(`preview_*`, `youtube_*`, `duplicate`, `no_audio_source`) ; une image non
résolue conserve la manche en `imageMissing` (voir la clause images ci-dessus).
Pour une question d'œuvre (film, série, jeu vidéo, etc.),
la normalisation des métadonnées inversées (exemple Tenet / « The Plan (Ludwig
Göransson) ») reste appliquée avant résolution sans modifier le QCM ni
`answerLabel`. Si la playlist résultante est
vide, l'endpoint SHALL répondre 422 `no_rounds_generated`. La réponse 200 SHALL
contenir `reply`, `title`, `theme`, `rounds` (une manche conservée sans image
portant `imageMissing: true` sans champ `image`), `count`, `changed`, `sources:
{ preview, youtube, image? }` (`image` présent uniquement quand au moins une
manche image vérifiée existe), `applied` (`added`, `removed`, `replaced`,
`updated`, `moved`, `titleChanged`, `operations`), `skipped`, `missingImages`
(tableau éventuellement vide d'entrées `{ title, artist, detail, failureCode,
roundIndex }`) et `warnings` (tableau d'avertissements sémantiques non
bloquants, vide en cas de succès sans point à vérifier). Quand `changed` vaut
`false`, `reply` SHALL recevoir une note explicite indiquant qu'aucune
modification effective n'a été appliquée au brouillon, même si le texte brut du
LLM affirmait le contraire ; toute affirmation de modification du LLM SHALL être
retirée (seuls une explication honnête, les notes d'avertissements/de manches
écartées et la note d'absence de modification sont conservés), et les compteurs
`updated`, `moved` et `titleChanged` ne SHALL compter que les effets réels. En
cas de succès avec des avertissements, des skips ou des images conservées
manquantes (`changed: true`), `reply` SHALL présenter un bilan exact et
déterministe des modifications effectivement appliquées (par exemple
« Modifications appliquées : 1 manche mise à jour. ») suivi de la note
« Points à vérifier : … », de la note sur les manches écartées et/ou de la note
sur les images manquantes (« image(s) manquante(s) pour la/les manche(s) … — tu
peux l'/les ajouter ou modifier dans l'éditeur »), au lieu de reprendre un texte
LLM qui prétendrait avoir tout appliqué sans réserve ; les avertissements ne
SHALL jamais être présentés comme des échecs. En cas de succès complet sans
avertissement, sans skip ni image manquante, `reply` SHALL être conservé.

#### Scenario: Ajout résolu par extrait officiel
- **WHEN** le LLM ajoute un morceau correspondant à un extrait iTunes/Deezer
- **THEN** une manche preview est ajoutée, la recherche YouTube n'est pas
  appelée, et les manches existantes ne sont pas re-résolues

#### Scenario: Ajout de variantes catalogue (Remastered / featuring)
- **WHEN** le LLM ajoute un morceau intitulé « Bohemian Rhapsody - Remastered
  2011 » / « Queen » ou « Get Lucky » / « Daft Punk feat. Pharrell Williams »
  et que le catalogue renvoie le titre de base / le featuring multi-artistes
- **THEN** le morceau est résolu comme en génération (variantes d'édition,
  featuring, artistes multiples, contributeurs Deezer) sans avertissement
  sémantique erroné, et une manche preview est ajoutée

#### Scenario: Ajout introuvable ou en doublon
- **WHEN** le LLM propose un morceau sans source audio fiable ou déjà présent
- **THEN** aucune manche n'est ajoutée pour ce morceau, il figure dans `skipped`
  (avec `failureCode` éventuel) et le message de l'assistant explique le retrait ;
  les logs `ai_chat_revalidation` exposent la requête, le fournisseur, les
  compteurs de résultats/correspondances et le code (`no_result`, `no_match`,
  `provider_error`), et `ai_chat_result.details.skipped` récapitule les skips

#### Scenario: Remplacement introuvable
- **WHEN** le LLM remplace une manche par un morceau non résolvable
- **THEN** la manche existante est conservée et le morceau remplaçant est
  signalé comme non ajouté

#### Scenario: Ajout ou remplacement d'une manche image vérifiée
- **WHEN** le LLM ajoute/remplace une manche image avec `imageUrl` ou
  `imageQuery` valide et un QCM cohérent
- **THEN** l'image est vérifiée côté serveur, la manche résultante a
  `youtube: ""`, `image`, aucune métadonnée audio/preview, les 4 options et
  `answerLabel` cohérents, `sources.image` est incrémenté et aucun appel
  preview/YouTube n'est effectué

#### Scenario: Mise à jour ou retrait d'image sur manche visuelle
- **WHEN** le LLM envoie un `update` avec une nouvelle `imageUrl`/`imageQuery`
  ou une valeur vide sur une manche sans audio
- **THEN** l'image est remplacée par l'URL vérifiée ou retirée (`image: ""`),
  la manche reste sans audio et `changed`/`applied.updated` reflètent l'effet
  réel

#### Scenario: Image refusée ou introuvable sur ajout/remplacement
- **WHEN** le LLM ajoute ou remplace une manche image par un QCM valide et
  que l'image échoue à la validation sûre (anti-SSRF, timeout, type non image,
  taille, HTTP, recherche sans résultat ou fournisseur temporairement limité)
- **THEN** la manche est appliquée sans image (`imageMissing: true`, aucun
  champ `image`), avec QCM complet et `answerLabel`, elle figure dans
  `missingImages` avec détail, `failureCode` et `roundIndex`, `skipped` ne la
  contient pas, `changed: true` et `applied.added`/`applied.replaced` la
  comptent, `sources.image` ne la compte pas, les logs contiennent
  `image_missing_applied` avec le détail précis, et `reply` indique les
  modifications appliquées puis cite les numéros de manche (`manche N`) comme
  images manquantes à compléter dans l'éditeur

#### Scenario: Mise à jour d'image en échec sur manche existante
- **WHEN** le LLM tente de remplacer l'image d'une manche qui possède déjà une
  image vérifiée et que la résolution échoue, ou tente d'ajouter une image sur
  une manche audio
- **THEN** la manche reste strictement intacte, un skip `image_unavailable`
  avec détail, `failureCode` et `roundIndex` est renvoyé, `changed` vaut `false`
  si rien d'autre n'a changé et `reply` donne la note honnête avec la cause
  actionnable ; sur une manche sans image (ou déjà `imageMissing`), le reste
  du patch est appliqué et la manche reste `imageMissing` avec une entrée
  `missingImages`

#### Scenario: Rafale de 5 remplacements d'images sur 38 manches avec 429 transitoires
- **WHEN** le LLM renvoie 5 opérations `replace` de manches par des images sur
  un brouillon de 38 manches et que le fournisseur répond 429 de façon
  transitoire avant de réussir, ou reste limité (429 persistant)
- **THEN** dans le cas transitoire les 5 images vérifiées sont appliquées
  (`changed: true`, `applied.replaced` = 5) après retries bornés/throttling ;
  dans le cas persistant les 5 manches sont tout de même remplacées sans image
  (`changed: true`, `applied.replaced` = 5, `imageMissing: true`), `missingImages`
  contient les 5 entrées avec `failureCode: "rate_limited"` et leur
  `roundIndex`, `skipped` reste vide, la quarantaine fournisseur évite les
  boucles d'appels (6 requêtes maximum), les logs `image_missing_applied`
  conservent le détail précis, et `reply` liste les 5 manches (« images
  manquantes pour les manches … — tu peux les ajouter ou les modifier dans
  l'éditeur ») sans reprendre une affirmation trompeuse du LLM

#### Scenario: Ajout d'image refusé sur une manche audio
- **WHEN** le LLM tente d'ajouter ou modifier une image via `update` sur une
  manche qui contient un extrait audio
- **THEN** l'opération est refusée avec un skip `image_unavailable` expliquant
  que l'indice visuel ne s'applique pas aux manches audio, aucune autre
  modification de ce patch n'est appliquée, la manche reste intacte et le
  prompt/spec orientent vers `replace` pour convertir la manche en visuel sans
  audio

#### Scenario: Conversion audio vers image par remplacement
- **WHEN** le LLM remplace une manche audio par une manche image complète
  (`replace` avec `imageUrl`/`imageQuery`)
- **THEN** la manche audio est remplacée par une manche sans audio portant
  l'image vérifiée, les 4 options/`answerLabel` cohérents et les sources sont
  recalculées sans métadonnée audio résiduelle

#### Scenario: Limite de 100 manches et playlist vide
- **WHEN** l'application des opérations dépasserait 100 manches
- **THEN** l'endpoint répond 502 `ai_chat_failed` sans renvoyer de brouillon
  partiel ; si toutes les manches sont supprimées, il répond 422
  `no_rounds_generated`

#### Scenario: Aucun changement
- **WHEN** le LLM renvoie `operations: []`, une opération sans effet (mise à
  jour identique, déplacement sur place) ou des modifications toutes annulées
  (doublon ou remplacement introuvable)
- **THEN** le brouillon et le titre sont renvoyés à l'identique avec
  `changed: false`, `applied.operations` égal au nombre d'opérations reçues (0
  si absent) et les compteurs d'effets à zéro ; `reply` contient la note
  honnête « Aucune modification effective n'a été appliquée au brouillon. »
  sans jamais laisser croire à une modification — si le texte brut du LLM
  affirmait avoir harmonisé ou modifié le brouillon, cette affirmation est
  retirée, tandis qu'une explication honnête (refus, alternative, « rien à
  modifier ») est conservée avec la note

#### Scenario: Harmonisation d'une manche film avec titre complété
- **WHEN** une manche demande « De quel film provient cette musique ? » avec
  une bonne proposition « L'Empire contre-attaque » et `answerLabel`
  « Star Wars, épisode V : L'Empire contre-attaque — The Imperial March (John
  Williams) » (ou « L'Empire contre-attaque — The Imperial March »), et le LLM
  renvoie un `update` des 4 options dont la bonne devient « Star Wars, épisode
  V : L'Empire contre-attaque » (titre complet homogène, sans suffixe de
  morceau), avec ou sans `patch.answerLabel` répétant la réponse révélée
  inchangée, y compris dans un quiz de 40 manches où la manche 2 (index 1) est
  ciblée
- **THEN** la manche est mise à jour (`changed: true`, `applied.updated`
  incrémenté), la bonne proposition est le titre complet et se trouve à
  l'index correct remappé après le mélange serveur (jamais réduite à
  « L'Empire contre-attaque » par la normalisation des préfixes),
  `answerLabel` et les métadonnées audio/preview restent inchangés, et le
  constructeur affiche immédiatement les nouvelles options sans sauvegarde
  automatique

#### Scenario: Succès partiel honnête
- **WHEN** le LLM annonce avoir harmonisé toutes les propositions mais qu'une
  manche est appliquée et qu'une autre est écartée par la revalidation
  structurelle (par exemple `image_unavailable` sur une manche audio)
- **THEN** `changed` vaut `true`, la manche valide est mise à jour, la manche
  écartée reste intacte, et `reply` remplace le texte LLM par un bilan exact
  (« Modifications appliquées : 1 manche mise à jour. ») suivi de la note
  indiquant la manche écartée

#### Scenario: Retrait de l'artiste des propositions
- **WHEN** le LLM envoie un `update` avec `options` sans `answerLabel` (par
  exemple la bonne proposition « La vie en rose » au lieu de « Édith Piaf —
  La vie en rose »)
- **THEN** les 4 options conservent leur contenu (sans artiste) mais sont
  mélangées uniformément côté serveur, le `correctIndex` est remappé pour que
  la bonne proposition reste la même sans être réécrite, `answerLabel`,
  `question` et les métadonnées audio/preview restent inchangés, et
  `changed: true` avec `applied.updated` incrémenté

#### Scenario: Mélange uniforme des options générées ou éditées par le chat
- **WHEN** le LLM ajoute, remplace ou met à jour une manche avec 4 options et
  place toujours la bonne réponse en première position (`correctIndex: 0`)
- **THEN** le serveur applique une permutation uniforme (les 4 positions sont
  atteignables sans biais), remappe `correctIndex` pour que l'option correcte
  reste exactement la même et conserve le contenu des options et `answerLabel` ;
  un `update` qui ne fournit pas `options` laisse l'ordre et `correctIndex`
  existants intacts

#### Scenario: Reformulation ou précision des questions
- **WHEN** l'hôte demande de reformuler ou préciser les questions sans changer
  le type de réponse attendu (par exemple « précise dans les questions que ce
  thème est tiré d'un jeu vidéo » → « Ce thème est tiré d'un jeu vidéo : quel
  est ce morceau ? ») et le LLM renvoie un `update` de `question` sur plusieurs
  manches, sans toucher aux options
- **THEN** les nouvelles questions sont appliquées à toutes les manches
  concernées (`changed: true`, `applied.updated` incrémenté), même si les
  options existantes laissées intactes ne sont pas des titres cohérents avec le
  titre du morceau ; options, `correctIndex`, `answerLabel` et métadonnées
  audio/preview restent strictement inchangés

#### Scenario: Changement du type de réponse attendu (question ↔ options ↔ réponse révélée)
- **WHEN** l'hôte demande de changer les questions pour demander le jeu vidéo
  (par exemple « reformule les questions en : de quel jeu vidéo provient ce
  thème ? ») et le LLM renvoie dans la même réponse une `question` « De quel jeu
  vidéo provient ce thème ? », 4 `options` homogènes en noms de jeux
  (« Halo », « Mass Effect », « The Elder Scrolls », « Uncharted »), le
  `correctIndex` du bon jeu et un `answerLabel` cohérent (par exemple « Halo —
  Halo Theme (Martin O'Donnell & Michael Salvatori) »)
- **THEN** la manche est mise à jour dans le brouillon (options sans suffixe
  « Theme », bonne réponse = jeu correct, réponse révélée cohérente,
  métadonnées audio/preview conservées) et affichée immédiatement dans le
  constructeur sans sauvegarde automatique

#### Scenario: Question d'un type et propositions d'un autre type (avertissement non bloquant)
- **WHEN** le LLM renvoie une question « jeu vidéo » (ou film, artiste, année…)
  avec des options encore au format titres de morceaux (« Halo Theme »,
  « Mass Effect Theme »…), au format « Artiste — Titre », avec la bonne
  proposition égale au titre du morceau ou incohérente avec `answerLabel`, ou
  sans mise à jour des options quand le type de réponse change
- **THEN** la modification est appliquée au brouillon (`changed: true`,
  `applied.updated` incrémenté, aucune manche dans `skipped`), un avertissement
  `question_options_incoherence` (avec `detail`/`message` explicite) est ajouté
  à `warnings`, et `reply` présente le bilan déterministe des modifications
  suivi de « Points à vérifier : … » ; une demande de même type pour film,
  artiste ou année suit la même règle et les options conservent leur contenu
  tel qu'envoyé (ordre mélangé et `correctIndex` remappé côté serveur)

#### Scenario: Remplacement cohérent par un thème de film (métadonnées inversées)
- **WHEN** une réponse LLM contient une opération `replace` (par exemple index
  12 sur un brouillon de 13 manches) avec `title` « The Plan (Ludwig
  Göransson) », `artist` « Tenet », `question` « De quel film provient ce
  thème ? », `options` [« Tenet », « Dunkerque », « Memento », « Insomnia »],
  `correctIndex` 0 et `answerLabel` « Tenet — The Plan (Ludwig Göransson) »,
  accompagnée d'autres opérations valides
- **THEN** les métadonnées sont normalisées (`title` « The Plan », `artist`
  « Ludwig Göransson ») pour la résolution preview/YouTube, le QCM film et
  `answerLabel` conservent leur contenu tel qu'envoyé (les options sont
  mélangées uniformément et `correctIndex` remappé côté serveur), la manche est
  remplacée, toutes
  les opérations de la requête sont appliquées et le brouillon est mis à jour ;
  les variantes cohérentes (titre sans compositeur, séparateur `-`/`–`,
  `correctIndex` différent, série ou jeu vidéo) sont également acceptées. Un
  candidat sémantiquement incohérent (propositions de titres de morceaux
  « Theme »/« OST », format « Œuvre — Morceau », `answerLabel` sans titre du
  morceau) n'est plus rejeté : seule la résolution effective de la source
  audio/image ou un schéma structurellement invalide peut l'écarter, et les
  écarts sémantiques produisent des avertissements non bloquants

#### Scenario: Format homogène alternatif demandé explicitement
- **WHEN** l'hôte demande explicitement de remplacer les propositions par un
  autre format homogène (noms d'artistes, noms de jeux vidéo, œuvres…) et le
  LLM renvoie 4 propositions non vides, avec une bonne proposition cohérente
  avec `answerLabel` (mis à jour en cohérence si nécessaire), ou un format
  mélangé / une bonne proposition incohérente
- **THEN** les 4 propositions conservent leur contenu tel qu'envoyé, sont
  mélangées uniformément côté serveur avec `correctIndex` remappé (la bonne
  option reste la même) et `changed: true` ; un format mélangé produit un
  avertissement `option_format` et une incohérence de bonne réponse ou de
  `answerLabel` produit `answer_title_mismatch` / `answer_label_mismatch` /
  `answer_label_title_mismatch`, sans rejet 502 ni modification perdue

#### Scenario: Contenu des propositions conservé, ordre mélangé (aucune normalisation abusive)
- **WHEN** le LLM ajoute, remplace ou met à jour une manche avec des options
  telles que « Queen — Bohemian Rhapsody » ou « a-ha - Take On Me » mélangées
  à des titres seuls
- **THEN** les 4 options du brouillon conservent exactement leur contenu
  envoyé par le LLM (seuls les espaces de bord sont retirés) mais leur ordre
  est mélangé uniformément côté serveur avec `correctIndex` remappé (la bonne
  option reste la même), `answerLabel` reste « Artiste — Titre » (ou la
  nouvelle réponse révélée si `patch.answerLabel` est fourni, sans être
  réinjectée dans les options), et un avertissement `option_format` est émis
  sans bloquer

#### Scenario: Réponse révélée modifiée ou incohérente
- **WHEN** le LLM fournit `patch.answerLabel` cohérent avec le titre (ou avec
  le format alternatif explicitement demandé et les options), ou au contraire
  une bonne proposition / `answerLabel` incohérent
- **THEN** les deux cas sont appliqués (sans réécrire les options avec le
  libellé révélé) avec `changed: true` ; le cas incohérent ajoute des
  avertissements explicites (`answer_label_title_mismatch`,
  `answer_title_mismatch`, `answer_label_mismatch`) et `reply` affiche
  « Points à vérifier : … » sans rejet 502

#### Scenario: Mise à jour Tardis / Doctor Who avec answerLabel de série
- **WHEN** le LLM met à jour une manche image/objet vers une question sur
  l'objet représenté (options adaptées « TARDIS », « DeLorean », …) avec
  `answerLabel` « Doctor Who — Doctor Who Theme (Murray Gold) »
- **THEN** la mise à jour est appliquée intégralement (question, options,
  `correctIndex`, `answerLabel`, image vérifiée) sans `invalid_updated_qcm` ni
  autre rejet sémantique, avec des avertissements non bloquants
  (`answer_title_mismatch` / `answer_label_title_mismatch` selon le cas) et une
  note « Points à vérifier » dans `reply`

#### Scenario: Options dupliquées (Bloup ×3) ou quasi identiques (Blue Bird) réparées ou ignorées
- **WHEN** un `update`, un `replace` ou une manche d'un `add` fournit 4 options
  contenant des doublons ou quasi-doublons (par exemple « Bloup », « Bloup »,
  « Bloup », « Blip » ou « Blue Bird », « Blue Bird (Live) », …)
- **THEN** le serveur tente jusqu'à 5 réparations ciblées auprès du LLM (6
  appels max au total) ; si une réponse réparée est valide avec 4 propositions
  strictement distinctes et `answerLabel`/`correctIndex` cohérents, elle est
  adoptée intégralement ; sinon seule l'opération fautive est écartée (`skipped`
  raison `invalid_llm_round`, `failureCode: "duplicate_options"`,
  `roundIndex`), avec un avertissement `duplicate_options` dans `warnings` et
  `reply` (« Points à vérifier : … »), les autres opérations valides restant
  appliquées et aucune manche aux options dupliquées ou ambiguës n'étant jamais
  enregistrée dans le brouillon

#### Scenario: 2e occurrence d'un leurre acceptée puis 3e occurrence réparée ou ignorée
- **WHEN** une opération `add`, `replace` ou `update` introduit un leurre déjà
  présent une fois dans une autre manche du brouillon (ou une autre opération du
  même lot), puis qu'une opération suivante en propose une 3e occurrence (même
  sous variante proche), le compteur global étant mis à jour à chaque opération
- **THEN** la 2e occurrence est acceptée dans sa manche tandis que la 3e déclenche
  une réparation ciblée (jusqu'à 5 tentatives, 6 appels LLM max au total) avec la
  règle « aucune proposition ne doit apparaître plus de 2 fois sur l'ensemble du
  quiz, jamais 3 fois ; privilégie des propositions uniques » et des exemples
  dynamiques ; si une réponse réparée remplace la 3e occurrence la réponse est
  adoptée intégralement, sinon l'opération fautive seule est ignorée après
  5 tentatives avec `skipped` raison/failureCode `duplicate_option_limit`,
  `occurrenceCount: 3`, `conflictOccurrences: 3`, métadonnées de conflit et
  avertissement `duplicate_option_limit` explicite dans `warnings`/`reply`, les
  autres opérations valides restant appliquées et aucune proposition ne
  dépassant 2 occurrences dans le brouillon

#### Scenario: Réutilisation leurre ↔ bonne réponse acceptée puis doublon de manche réparé ou ignoré
- **WHEN** une opération `add`, `replace` ou `update` réutilise un leurre comme
  bonne réponse ou une bonne réponse comme leurre dans une autre manche du
  brouillon (total ≤ 2, par exemple « Emmenez-moi » ou « Je te donne »), OU
  propose une manche avec le même titre canonique et le même artiste qu'une
  manche existante du brouillon ou introduite par une autre opération du même
  lot (y compris en variante proche), alors que les autres opérations du lot
  restent valides
- **THEN** la réutilisation leurre ↔ bonne réponse est acceptée tant que le
  total reste ≤ 2 ; un doublon de manche déclenche jusqu'à 5 réparations
  ciblées (6 appels LLM max au total) avec rappel de la règle inter-manches et
  exemples dynamiques du conflit ; si une réparation ne contient plus de conflit
  elle est adoptée intégralement, sinon l'opération fautive seule est ignorée
  après 5 tentatives avec `skipped` raison `duplicate`, `failureCode:
  "duplicate_round"`, `conflictOccurrences: 2`, métadonnées de conflit nommant
  la manche et le titre, et avertissement `duplicate_round` explicite dans
  `warnings`/`reply`, les autres opérations valides étant appliquées et le quiz
  jamais corrompu

#### Scenario: Simulation séquentielle remove/dedupe puis add
- **WHEN** un lot retire ou déduplique une manche libérant une identité de
  manche ou une option puis l'ajoute dans la même réponse
- **THEN** la simulation séquentielle n'accepte le nouvel ajout que si l'identité
  de manche et les occurrences d'options sont effectivement libérées à cette
  étape et aucun doublon global ne subsiste à la fin

#### Scenario: Assistant qui applique au lieu de refuser et ne divulgue pas ses règles
- **WHEN** l'hôte demande une modification légitime du brouillon (reformulation
  de questions, format homogène des propositions, titre, ordre, image)
- **THEN** le prompt système impose de renvoyer les opérations valides
  correspondantes plutôt qu'un refus explicatif, et interdit de mentionner
  dans `reply` les règles système, le schéma interne ou une prétendue
  restriction technique ; une demande réellement irréalisable est expliquée en
  langage utilisateur simple avec une alternative quand elle existe

### Requirement: Fiabilité des appels LLM et réponses 200 vides ou déguisées
Le client LLM OpenAI-compatible SHALL détecter et traiter comme échecs (ou
exploiter lorsqu'elles sont récupérables) toutes les réponses HTTP 200
inexploitables : corps vide (0 octet), JSON invalide ou non-objet, absence de
`choices`, `choices` vide, choix ou message vide, `content` absent/vide/null,
`finish_reason` `length`/`content_filter`/`error` avec contenu vide, erreur
fournisseur (`error`) dans un corps 200, et `reasoning_content`/`reasoning`
seul. Si `content` est vide et que `reasoning_content`/`reasoning` contient un
objet JSON valide exploitable, le client SHALL l'utiliser comme contenu de
réponse (marqué `usedReasoningFallback` dans les diagnostics de succès) ; un
raisonnement sans JSON exploitable reste un échec `llm_empty_response`. Le
client SHALL retryer les réponses vides/déguisées, le JSON invalide de corps
HTTP, les erreurs fournisseur dans un corps 200, les 429/5xx, les timeouts et
les erreurs réseau (jamais 401/403) avec 5 retries par défaut (1 tentative
initiale + 5 retries, soit 6 tentatives au plus), un timeout total de 120 s
par défaut et un backoff exponentiel borné avec jitter ; chaque nouveau retry
SHALL varier la requête (rappel système borné
signalant la tentative, et abandon de `response_format` après une réponse
vide/inexploitable) pour ne pas renvoyer exactement le même payload
problématique. Le timeout d'un appel reste borné (45 s par défaut), le
`response_format: { type: "json_object" }` reste optionnel avec repli sans ce
champ si l'endpoint le refuse, et le modèle par défaut (`gpt-4o-mini` via
`OPENAI_MODEL`) ne SHALL pas être modifié.

Des modèles de repli SHALL pouvoir être configurés via
`OPENAI_FALLBACK_MODELS` (liste séparée par virgules, ou
`OPENAI_FALLBACK_MODEL` au singulier), bornés à 2 modèles dédupliqués et
différents du modèle principal ; ils sont essayés après l'épuisement des
retries du modèle principal. Un échec après retries et repli éventuel SHALL
renvoyer une erreur contrôlée `LLMGenerationError` de
`failureType`/`code` `llm_empty_response` (ou `llm_provider_error` pour une
erreur fournisseur dans un corps 200) avec le message utilisateur non
technique « Le service d'IA n'a pas répondu (réponse vide), réessaie dans un
instant. » (ou équivalent pour une erreur fournisseur), jamais de faux succès.
Les logs d'échec SHALL inclure des détails bornés : `status`, `attempt`,
`maxAttempts`, `model`, `responseModel`, `provider`, `finishReason`,
`nativeFinishReason`, `usage`, `contentLength`, `contentType`, `choicesCount`,
`emptyReason`, `hasReasoningContent`, `reasoningLength`, `responseLength`,
`responseExcerpt`, `requestLength` et, pour une erreur fournisseur, `bodyError`
bornée. Côté interface, un tel 502 `ai_chat_failed` SHALL afficher la raison
claire avec `Code : …` et `Réf. logs : <requestId>.`, restaurer la demande dans
le composer et la conserver en `pendingTurn` sans créer de bulle assistant ni
modifier le brouillon.

#### Scenario: Réponse 200 vide ou déguisée puis retry réussi
- **WHEN** le fournisseur renvoie d'abord un corps HTTP 200 vide, `choices: []`,
  `content: ""`, `content: null`, `finish_reason: "length"` avec contenu vide,
  une absence de `choices` ou un `error` dans un corps 200, puis une réponse
  JSON valide au retry
- **THEN** le client retente avec backoff/jitter et une requête variée, puis
  applique les opérations au brouillon (ou renvoie la réponse de génération)
  sans exposer d'échec à l'hôte et en traçant le succès avec le fournisseur

#### Scenario: Raisonnement seul exploité ou rejeté proprement
- **WHEN** `content` est vide et que `reasoning_content` contient le JSON final
  attendu, ou contient seulement du texte de raisonnement
- **THEN** le JSON du raisonnement est exploité et les opérations sont
  appliquées dans le premier cas ; dans le second cas la réponse est traitée
  comme vide (`llm_empty_response`) avec `hasReasoningContent: true` et
  `reasoningLength` dans les logs

#### Scenario: Retries épuisés
- **WHEN** toutes les tentatives (et replis éventuels) renvoient une réponse
  200 vide ou inexploitable
- **THEN** l'API répond 502 `ai_chat_failed` après 6 tentatives au plus
  (`attempt: 6`, `maxAttempts: 6`) avec `failureType`/`code` `llm_empty_response`,
  `message = "Le service d'IA n'a pas répondu (réponse vide), réessaie dans un
  instant."` suivi de `Réf. logs : <requestId>.`, une ligne `ai_chat_failure`
  porte les détails bornés (`finishReason`, `provider`, `usage`,
  `hasReasoningContent`, longueurs, extrait, tentative), aucune opération n'est
  appliquée et l'interface restaure/conserve la demande sans faux message
  assistant ni faux succès

#### Scenario: Repli de modèle configuré
- **WHEN** `OPENAI_FALLBACK_MODELS` (ou `OPENAI_FALLBACK_MODEL`) est défini et
  que le modèle principal épuise ses retries
- **THEN** le client essaie le modèle de repli suivant (en journalisant
  `primaryModel` et `fallback: true` en cas d'échec) sans modifier le modèle
  principal configuré, et applique les opérations si le repli répond
  correctement

### Requirement: Diagnostics structurés, logs exploitables et expurgés
Chaque requête `/api/quizzes/ai-chat`, qu'elle réussisse ou qu'elle échoue,
SHALL produire au moins une ligne de log structurée JSON sur stdout/stderr
(exploitable dans les logs Render) préfixée `[ai-chat] `, contenant `ts`,
`event`, `level`, `requestId`, le compte sans secret (`accountId`), la portée
(`scope`), le type d'échec (`failureType`), un `code` stable et un `message`
court. Les événements SHALL être `ai_chat_failure` (refus/échec),
`ai_chat_revalidation` (tentatives de recherche/sélection/validation
preview, YouTube, image) et `ai_chat_result` (succès, no-op, résultat de
`dedupe`/déduplication finale). Les logs SHALL couvrir au minimum :
- revalidations preview : `stage`, `attempt`/`maxAttempts`, `status`, `query`
  réellement envoyée, fournisseur effectif, `resultsCount`, `matchingCount`,
  `code`/`reason` (`provider_error`, `no_result`, `no_match`), en cas d'erreur
  fournisseur `httpStatus`, `providerCode`, `retryable`, `providerErrors` et
  `detail` avec la vraie raison bornée, et dans `ai_chat_result` le
  récapitulatif `details.skipped` (`title`, `artist`, `reason`, `failureCode`,
  `roundIndex` éventuel) ;
- erreurs HTTP du LLM (statut, tentative, extrait borné du corps), timeout
  (durée), erreur réseau, réponse vide ou fournisseur (`status`, `attempt`,
  `maxAttempts`, `model`, `responseModel`, `provider`, `finishReason`,
  `usage`, `hasReasoningContent`, `contentLength`, `contentType`,
  `choicesCount`, `emptyReason`, `responseLength`, `responseExcerpt`,
  `requestLength`), réponse non conforme, JSON invalide/tronqué
  (`finish_reason`, longueur du contenu, extrait de début et de fin borné,
  position/erreur de parsing) ;
- échec de validation/normalisation du schéma (chemin zod, code zod, clé ou
  opération fautive, index et nombre d'opérations, type reçu, extrait borné),
  opération inconnue (nom borné + opérations supportées), index hors bornes
  (opération, index, nombre de manches), patch vide (clés), champ interdit
  (chemin/clé/opération), manche candidate invalide, dépassement de 200
  opérations (`operationCount`, `maxOperations`, types d'opérations) ;
- revalidations preview/YouTube/image avec `stage`, `attempt`/`maxAttempts`,
  `status` et code/statut bornés ; skips (`preview_validation`,
  `youtube_validation`, `image_validation`, `duplicate`, avec `failureCode` et
  `roundIndex` pour les images), échecs d'image appliqués sans image
  (`ai_chat_failure`, `failureType: "image_validation"`,
  `code: "image_missing_applied"`, `level: "warn"`, détails `missingImage:
  true`, `reason: "image_unavailable"`, `failureCode`, `roundIndex`, `detail`,
  `operation`) et no-op ; les détails d'échec image restent précis
  (429/limite fournisseur, timeout, `no_result`, URL refusée, HTTP) sans
  exposer de contenu non borné ;
- avertissements sémantiques non bloquants (`warningCount`, `warnings` avec
  `code`, `message`, `operation`, `operationIndex`, `roundIndex`, `title`) dans
  les détails de `ai_chat_result` au niveau `info`/succès `applied`, sans
  `failureType` ni confusion avec un échec ;
- doublons : tentatives de réparation (`ai_chat_revalidation`,
  `failureType: "duplicate"`, codes `duplicate_options_repair_attempt`,
  `duplicate_round_repair_attempt` / `duplicate_option_limit_repair_attempt`,
  `duplicate_options_repaired`, `duplicate_round_repaired` /
  `duplicate_option_limit_repaired`, `duplicate_options_repair_failed`,
  `duplicate_round_repair_failed` / `duplicate_option_limit_repair_failed`
  avec `attempt`, `maxAttempts: 5`, `llmCallsForRepair`, `initialIssueCount`,
  métadonnées de conflit et `occurrenceCount`/`limitExceeded`), skips
  distinguant `failureCode: "duplicate_options"` (intra-manche),
  `failureCode: "duplicate_option_limit"` (3e occurrence d'une proposition avec
  `occurrenceCount: 3`, `conflictOccurrences: 3`) et `reason: "duplicate"`,
  `failureCode: "duplicate_round"` (manche identique inter-manches avec
  `conflictRoundIndex`/`conflictRoundTitle`/`conflictText`/`conflictKind`/
  `conflictOccurrences: 2`, log de skip `skipped_duplicate`), et
  `ai_chat_result` exposant
  `duplicateRepairAttempts` et `duplicateRepairExhausted` ;
- limites métier (plus de 100 manches, playlist vide) et erreurs inattendues
  sans exposer de pile brute ni de contenu utilisateur complet.

Les logs SHALL être corrélés par `requestId` (identique à l'en-tête
`X-Request-Id` et à la `Réf. logs` affichée à l'hôte). Ils ne SHALL jamais
contenir la clé API, un en-tête `Authorization`/`Cookie`, un cookie de session,
un token/JWT, un mot de passe ni le contenu utilisateur complet non borné ; les
chaînes, tableaux et objets SHALL être rédigés/expurgés récursivement et bornés
(longueur, profondeur, nombre d'éléments). Un échec d'écriture des logs ne SHALL
jamais faire échouer la requête. Le logger SHALL être injectable pour les tests
(`AiQuizChat`/`buildServer`) et par défaut écrire une ligne `[ai-chat] {json}`
sur stdout (info) ou stderr (warn/error).

#### Scenario: Corrélation requête → logs → UI
- **WHEN** une demande échoue (par exemple schéma `operations` invalide avec un
  `scope: "quiz:quiz-42"`) depuis un compte authentifié
- **THEN** la réponse 502 contient `code`, `requestId`, `failureType` et un
  message avec `Réf. logs : <requestId>.` ; une ligne `ai_chat_failure` de même
  `requestId`, `accountId`, `scope`, `failureType`, `code` et détails bornés
  (chemin zod, type reçu, longueur/extrait) est émise, sans le message
  utilisateur complet

#### Scenario: Expurgation des secrets et contenu borné
- **WHEN** le LLM renvoie une erreur HTTP contenant la clé API, un cookie ou un
  Bearer, ou qu'une réponse dépasse plusieurs milliers de caractères
- **THEN** les lignes de log contiennent `[redacted]` à la place des secrets,
  des extraits bornés (avec mention de troncature) et jamais la clé, le cookie,
  le token ni un message utilisateur intégral

#### Scenario: Revalidation, avertissements et échecs métier tracés
- **WHEN** une manche est écartée en preview/YouTube/image, conservée sans
  image, qu'une modification est appliquée avec des avertissements sémantiques
  ou qu'une opération ne produit aucun changement
- **THEN** les logs contiennent les tentatives (`attempt`/`maxAttempts`,
  `status`, code), les skips, les `image_missing_applied` et les no-op avec
  `requestId`, `scope` et `failureType`, et pour les avertissements un
  `ai_chat_result` `level: "info"`, `code: "applied"` avec
  `warningCount`/`warnings` sans `failureType`, tandis que la réponse 200 reste
  honnête (`changed: false`, bilan avec « Points à vérifier », bilan partiel ou
  liste des images manquantes)

#### Scenario: Morceau officiel trouvé sur Deezer malgré des covers iTunes
- **WHEN** l'assistant ajoute ou remplace une manche « To the Hellfire » /
  « Lorna Shore » et qu'iTunes ne renvoie que des covers sans Lorna Shore
- **THEN** le serveur bascule sur Deezer, retente de façon bornée si Deezer
  répond une erreur de quota, fusionne/reclasse les résultats et applique une
  manche `preview` Deezer (`1378703412`, titre/artiste exacts), avec les
  tentatives tracées dans `ai_chat_revalidation`/`ai_chat_result`

### Requirement: Dédoublonnage explicite des séries, films et jeux vidéo
L'hôte SHALL pouvoir demander une repasse globale anti-doublons (par exemple
« Repasse sur l'ensemble du quizz et évite les doublons de séries/films/jeux
vidéos ») sur un brouillon pouvant contenir jusqu'à 40 manches ou plus (dans
la limite de 100). Le serveur SHALL accepter l'opération `dedupe` et ses alias
(`remove_duplicates`, `deduplicate`, `delete_duplicates`, `supprimer_doublons`,
`dedupe_rounds`, `dedupe_round`) et dédupliquer à la fois les morceaux répétés
et les œuvres répétées (titre de film/série/jeu/album/personnage/œuvre
normalisé), en conservant la première occurrence dans l'ordre et sans appel
réseau de revalidation pour les manches conservées. Le résultat SHALL être
appliqué au brouillon comme toute autre opération (`changed: true`,
`rounds`, `count`, `applied.removed` incluant les doublons retirés),
journalisé (`dedupe_applied` ou `dedupe_noop`, puis `final_dedupe` si la
déduplication finale retire encore des manches) et documenté dans le prompt
système avec le budget maximal de 200 opérations par réponse (borne dure
2 × 100 manches ; une repasse de 40 ou 100 `update` passe sans découpage) et
la déduplication finale garantit l'unicité. Une demande de
doublons ne SHALL pas être refusée comme irréalisable ni échouer faute de
budget lorsque l'assistant utilise `dedupe` ; le serveur SHALL toujours
garantir l'unicité finale de la playlist.

#### Scenario: Harmonisation de masse sur 40 et 100 manches
- **WHEN** un brouillon de 40 ou 100 manches reçoit un LLM renvoyant une
  opération `update` par manche (40 ou 100 opérations) pour harmoniser les
  questions, ou 40 `update` plus `{ op: "dedupe" }` (41 opérations)
- **THEN** toutes les opérations sont normalisées et appliquées sans rejet de
  budget (seule la borne dure de 200 opérations normalisées déclenche
  `too_many_operations`), les compteurs `applied.updated`/`applied.removed` et
  `applied.operations` reflètent les effets réels, et aucune troncature ni
  boucle non bornée n'est introduite (garde-fou de comptage avant
  normalisation, playlist finale toujours ≤ 100 manches)

#### Scenario: Repasse anti-doublons sur 40 manches
- **WHEN** un brouillon de 40 manches contient des films répétés (même titre
  d'œuvre avec des morceaux ou identifiants preview différents) et que le LLM
  renvoie `{ op: "dedupe" }` ou `{ op: "remove_duplicates" }`
- **THEN** les doublons sont retirés en conservant la première occurrence de
  chaque œuvre, `count` et `applied.removed` reflètent les 20 manches retirées,
  la réponse est 200 sans revalidation preview/YouTube et les logs corrélés
  indiquent le nombre de manches avant/après et retirées

#### Scenario: Budget d'opérations et doublons
- **WHEN** le LLM renvoie une opération `update` par manche pour harmoniser
  40 ou 100 manches, ou combine 40 `update` et `dedupe`, ou tente de renvoyer
  plus de 200 opérations normalisées
- **THEN** les demandes de masse dans la borne (40/100 `update`, 41 opérations
  combinées) sont appliquées et tracées sans rejet ; seul un dépassement de la
  borne dure de 200 opérations est refusé en 502 avec un message actionnable
  mentionnant `dedupe` et le maximum de 200 opérations, tandis que l'opération
  `dedupe` est acceptée dans le budget et que la déduplication finale supprime
  les doublons résiduels en les comptant dans `applied.removed`

### Requirement: Persistance serveur de la conversation IA par portée
La conversation SHALL être persistée en base PostgreSQL (table
`ai_chat_sessions` créée de façon idempotente dans `init()` du dépôt
PostgreSQL, avec repli mémoire documenté sans base ou en panne) et isolée par
propriétaire authentifié. Les portées SHALL être `quiz:<quizId>` pour l'édition
d'un quiz existant et `draft:<draftId>` pour un brouillon nouveau, importé ou
généré. Les sessions SHALL stocker uniquement `scope`, `owner_id` dérivé côté
serveur, `messages` (`{ role: "user" | "assistant", content, at }`), `pendingTurn`
facultatif, `draftHash` facultatif (jamais le brouillon complet), une version
optimiste et `expiresAt` avec TTL glissant de 7 jours ; les sessions actives
SHALL être limitées à 20 par compte. Un quiz de démonstration ou non possédé
SHALL être refusé (403/404) et un autre compte ne SHALL jamais voir ni modifier
la session.

L'API authentifiée SHALL exposer `GET`, `POST` et `DELETE /api/ai-chat/session`
avec `scope` validé strictement (query pour GET/DELETE, body pour POST) :
401 sans session, 400 scope ou contenu invalide (messages ≤ 100, user ≤ 1000
caractères, assistant ≤ 1200, pendingTurn ≤ 1000, draftHash ≤ 128, total borné,
aucun champ inconnu), 409 `version_conflict` avec la dernière session en cas de
version optimiste périmée, 409 `chat_session_limit` au-delà du quota, 403
`demo_forbidden`, et 404 pour un quiz absent ou d'un autre propriétaire. Une
panne du stockage SHALL dégrader proprement en 503
`chat_session_unavailable` sans casser l'édition IA ni faire fuiter le contenu
entre comptes. Une session expirée SHALL être purgée et signalée (`expired:
true`) avant de repartir sur un fil vide. À l'enregistrement d'un nouveau quiz,
la portée `draft:<aiChatDraftId>` SHALL être migrée vers `quiz:<nouvelId>` sans
écraser une session cible existante ; supprimer un quiz SHALL nettoyer sa
session.

#### Scenario: Sauvegarde et restauration par compte
- **WHEN** un hôte connecté enregistre puis relit une session pour une portée
  autorisée
- **THEN** il retrouve les messages ordonnés, `pendingTurn`, `draftHash`, la
  version et l'expiration, sans jamais voir `ownerId` ; un autre compte obtient
  une session vide pour un brouillon de même nom et un 404 pour un quiz d'autrui

#### Scenario: Refus des démos et validation stricte
- **WHEN** une requête cible `quiz:demo-tubes`, un scope mal formé, un message
  hors limites ou un champ inconnu
- **THEN** la réponse est respectivement 403 `demo_forbidden`, 400 ou 400, sans
  écriture

#### Scenario: Version optimiste et TTL glissant
- **WHEN** deux écritures utilisent la même `expectedVersion` ou qu'une session
  est relue après 7 jours sans écriture
- **THEN** la seconde écriture répond 409 `version_conflict` avec la dernière
  session ; chaque écriture prolonge l'expiration de 7 jours et une session
  expirée est purgée puis signalée `expired: true`

#### Scenario: Migration draft → quiz
- **WHEN** un nouvel hôte enregistre un quiz avec `aiChatDraftId` correspondant
  à une session existante
- **THEN** la session est déplacée vers `quiz:<id>` avec ses messages,
  `pendingTurn` et `draftHash`, et la portée brouillon est vidée

### Requirement: Assistant conversationnel dans le constructeur, sauvegarde manuelle
Le constructeur SHALL afficher une section « Assistant IA » comprenant des
bulles distinctes utilisateur/assistant horodatées, un champ étiqueté (1000
caractères max, compteur visible) et un bouton « Envoyer ». Pendant l'envoi, le
bouton et le champ SHALL être désactivés avec un libellé de chargement et des
régions `role="status"`/`aria-busy` ; les erreurs SHALL être annoncées dans une
région `role="alert"`. La conversation SHALL être conservée pendant la session
d'édition (multi-tours avec historique borné aux 20 derniers messages envoyés)
et rechargée selon la portée (`quiz:<quizId>` ou `draft:<draftId>` stable par
onglet via `sessionStorage`) : changer de quiz, de brouillon, importer ou
générer charge la session correspondante sans faire fuiter l'ancienne
conversation. L'identifiant de brouillon est renouvelé après migration vers un
quiz enregistré ou remplacement du brouillon. À l'ouverture de l'éditeur, la
conversation restaurée SHALL afficher un état de chargement, un badge
« Conversation reprise » et le nombre de messages restaurés ; `pendingTurn` SHALL
être remis dans le composer sans envoi automatique. Avant l'appel LLM, le tour
en cours SHALL être pré-enregistré (`pendingTurn`) puis le tour complet (user +
assistant) persisté ; un échec réseau/LLM ne SHALL ni corrompre le fil ni créer
de faux message assistant. Les conflits de version SHALL recharger la dernière
session avec un avertissement et remettre la demande échouée dans le composer ;
une session expirée ou un serveur indisponible SHALL être signalé discrètement
sans bloquer l'édition. La déconnexion SHALL purger l'état mémoire et la portée
stockée. Le bouton « Effacer » SHALL ouvrir une confirmation inline, supprimer
la session côté serveur (`DELETE`) et vider le fil local tout en conservant le
brouillon et les manches ; aucune sauvegarde automatique du brouillon n'a lieu
et aucun bouton « Nouvelle conversation » n'est requis en v1.

L'application de la réponse SHALL préserver l'état d'édition en cours
(`editingQuizId`, titre du constructeur, note de brouillon, libellé du bouton
d'enregistrement) et les champs des manches non modifiés. Les changements
d'image d'une réponse `changed: true` SHALL être appliqués immédiatement au
constructeur : champ `.r-img`, aperçu `.r-img-preview` (image avec texte
alternatif) et champs QCM de la manche, sans enregistrement automatique. Un no-op (`changed:
false`) ou une erreur (HTTP, réseau ou réponse malformée) ne SHALL jamais
corrompre la playlist : en cas d'échec, la bulle optimiste est retirée, la
demande est restaurée dans le champ et l'alerte est affichée. La requête SHALL
envoyer le `scope` courant (`quiz:<id>` ou `draft:<id>`) quand il est valide.
L'alerte d'erreur SHALL afficher la raison précise renvoyée par le serveur,
complétée si besoin par `Code : <code>.` et `Réf. logs : <requestId>.` (bornée
à 1800 caractères), en texte brut via `textContent` uniquement — jamais en
HTML interprété — pour prévenir toute injection depuis une réponse serveur. Le statut UI
SHALL correspondre exactement à `changed` : « Brouillon mis à jour » si
`changed: true`, « Aucune modification appliquée au brouillon. » sinon ; quand
`changed: false`, la réponse assistant affichée SHALL contenir la note honnête
(même si un texte LLM prétendait avoir modifié le brouillon). Aucun
enregistrement automatique n'a lieu : la sauvegarde reste déclenchée
manuellement via le flux `POST /api/quizzes` ou `PUT /api/quizzes/:id`.

Sans `OPENAI_API_KEY`, la section SHALL rester visible mais signalée
(`Indisponible`, notice `OPENAI_API_KEY`), avec champ et bouton désactivés et
aucun appel réseau. L'ensemble SHALL respecter les contrastes AA/AAA des deux
thèmes, les cibles tactiles, le focus clavier, `prefers-reduced-motion`
(bulles sans animation) et l'absence de débordement horizontal à 375×812 et
sur desktop avec la sidebar hôte.

#### Scenario: Premier et second tours
- **WHEN** l'hôte envoie une demande puis une seconde demande dans la même
  session d'édition
- **THEN** les bulles user/assistant s'ajoutent, le brouillon est mis à jour
  à chaque tour, et la seconde requête contient l'historique du premier tour
  ainsi que le brouillon courant (y compris les métadonnées preview)

#### Scenario: Restauration après rechargement
- **WHEN** l'hôte recharge la page puis rouvre l'éditeur sur la même portée
  après un tour enregistré
- **THEN** les bulles restaurées, le badge « Conversation reprise », la note
  « N messages restaurés » et le compteur « Contexte LLM : n / 20 » sont
  visibles, la requête LLM suivante contient l'historique restauré exact et
  aucun message n'est envoyé automatiquement

#### Scenario: pendingTurn non auto-envoyé
- **WHEN** un rechargement survient après le pré-enregistrement d'un tour mais
  avant la réponse LLM
- **THEN** le texte `pendingTurn` est replacé dans le composer sans appel LLM
  automatique et aucun faux message assistant n'apparaît

#### Scenario: Effacement avec confirmation inline
- **WHEN** l'hôte clique « Effacer » puis confirme
- **THEN** un `DELETE` de la session est envoyé, le fil local et le compteur
  sont vidés, le statut confirme que le brouillon et les manches sont conservés,
  et « Annuler » referme la confirmation sans appel serveur

#### Scenario: Échec serveur, schéma incompréhensible ou réseau
- **WHEN** l'endpoint renvoie une erreur (y compris 502 pour un JSON tronqué ou
  un schéma LLM incompréhensible) ou que le réseau échoue
- **THEN** le message d'erreur contrôlé et compréhensible est affiché avec le
  détail utile borné, le `Code : …` et la `Réf. logs : …` corrélée aux logs,
  la demande est restaurée, la bulle optimiste est retirée sans créer de
  nouvelle bulle assistant ni afficher de faux succès, les bulles des tours
  précédents restent inchangées et le titre comme les manches existantes
  restent intacts ; un contenu HTML présent dans le message est affiché
  littéralement sans créer d'élément ni exécuter de script

#### Scenario: No-op
- **WHEN** l'assistant répond `changed: false`, y compris si son texte brut
  prétend avoir modifié ou harmonisé le brouillon
- **THEN** sa réponse honnête (aucune modification effective, sans faux succès
  contradictoire) est affichée dans la conversation, le statut indique
  « Aucune modification appliquée au brouillon. » et le titre comme les manches
  du constructeur ne sont pas modifiés

#### Scenario: Retrait d'artiste affiché dans le constructeur
- **WHEN** l'assistant renvoie `changed: true` avec les options sans artiste et
  `answerLabel` inchangé
- **THEN** les champs de propositions du DOM affichent les options sans
  artiste dans l'ordre mélangé renvoyé par le serveur, la radio de la bonne
  réponse est cochée à l'index remappé qui correspond à la même option
  correcte, la réponse révélée et les métadonnées preview sont conservées, et
  le statut indique « Brouillon mis à jour »

#### Scenario: Manche image appliquée dans le constructeur
- **WHEN** l'assistant renvoie `changed: true` avec une manche image vérifiée
- **THEN** le champ `.r-img` contient l'URL de l'image, l'aperçu
  `.r-img-preview` est visible avec cette image, les options et la réponse sont
  remplies, aucun audio/preview n'est affiché et aucune requête d'enregistrement
  n'est envoyée ; un no-op ou une erreur ultérieure conserve cette manche et
  son aperçu intacts

#### Scenario: Manche image manquante appliquée dans le constructeur
- **WHEN** l'assistant renvoie `changed: true` avec une manche
  `imageMissing: true` et `missingImages` (par exemple ajout/remplacement dont
  l'image reste introuvable)
- **THEN** le constructeur affiche la manche avec son QCM complet, le champ
  `.r-img` vide et le volet Image ouvert, un badge « Image manquante » dans le
  rail (`#rail-rounds .round-item__badge`), une pastille/avertissement
  « Image manquante » dans le volet (`.builder-round--image-missing`,
  `.builder-round__warning`), et la barre d'enregistrement signale
  l'avertissement sans bloquer ; le brouillon suivant envoyé au chat contient
  `imageMissing: true` ; saisir une URL d'image valide retire badge et
  avertissement et rend la manche prête ; l'enregistrement manuel reste
  possible sans image (toast d'avertissement listant les manches, manche
  persistée sans `imageUrl`, jouable en quiz pur) et aucun enregistrement
  automatique n'a lieu

#### Scenario: Sauvegarde manuelle après édition
- **WHEN** l'hôte clique sur « Enregistrer le quiz » après une édition
  conversationnelle
- **THEN** une seule requête d'enregistrement est envoyée avec le titre et les
  manches résultants ; aucune sauvegarde n'a eu lieu avant ce clic

#### Scenario: Indisponibilité sans clé
- **WHEN** l'hôte ouvre le constructeur sans `OPENAI_API_KEY`
- **THEN** le badge `Indisponible` et la notice sont visibles, les contrôles
  sont désactivés et aucun appel à `/api/quizzes/ai-chat` n'est effectué

### Requirement: Prompts du chat compatibles QCM 4 choix et mode écrit
Le prompt système du chat d'édition SHALL imposer que toute manche ajoutée ou
remplacée reste compatible avec les modes de réponse de la salle : 4
propositions strictement distinctes et homogènes en QCM, titre complet et exact
(`title`), artiste fiable (`artist`), `answerLabel` non ambigu cohérent avec ces
champs, et aucune réponse multiple possible. Le prompt SHALL explicitement
exiger « AUCUN DOUBLON NI QUASI-DOUBLON » dans les 4 propositions pour `add`,
`replace` et `update` avec `options` : jamais le même titre répété ni deux
variantes proches d'un même morceau/œuvre (par exemple jamais « Blue Bird » deux
fois ni « Blue Bird » avec « Blue Bird (Live) », « Blue Bird - Remastered 2011 »
ou une variante de casse/ponctuation), la bonne réponse n'apparaissant qu'une
seule fois et les 3 autres étant de vraies mauvaises réponses distinctes ; si
quatre propositions réellement distinctes sont impossibles, le LLM SHALL changer
de sujet plutôt que répéter une proposition. Le prompt SHALL aussi imposer la
règle inter-manches : « aucune proposition ne doit apparaître plus de 2 fois sur
l'ensemble du quiz, jamais 3 fois ; privilégie des propositions uniques », en
précisant que toutes les options (bonnes réponses et leurres) comptent dans la
limite de 2 occurrences totales, qu'une proposition peut être réutilisée jusqu'à
2 fois au total comme leurre → bonne réponse ou bonne réponse → leurre mais
jamais 3 fois, et que deux manches ne doivent jamais porter le même
morceau/œuvre (même titre canonique et même artiste) ; les messages de
réparation SHALL la rappeler avec des exemples dynamiques du titre, de la manche
et des occurrences en conflit. Le prompt SHALL aussi rappeler les
règles anti-ambiguïté de franchise (jamais deux déclinaisons proches ni un titre
et son préfixe/sous-titre, par exemple « Tron » et « Tron : L'héritage ») et
demander de placer la bonne réponse à une position variée (jamais
systématiquement la première) et indiquer que le serveur mélange ensuite
uniformément les 4 propositions et remappe `correctIndex`. Les métadonnées
`previewTitle`/`previewArtist` des manches résolues SHALL être conservées dans le
brouillon pour permettre la validation en mode écrit.

#### Scenario: Assertions sur le prompt du chat
- **WHEN** le chat d'édition construit son prompt système
- **THEN** le prompt contient les consignes explicites de 4 propositions
  homogènes et strictement distinctes (aucun doublon ni quasi-doublon de
  titre/variante, exemple « Blue Bird », bonne réponse présente une seule fois),
  de titre complet exact, d'artiste fiable, de `answerLabel` non ambigu
  compatible avec la saisie écrite, de position variée de la bonne réponse et de
  mélange serveur avec remappage de `correctIndex`, ainsi que de la règle
  inter-manches « aucune proposition ne doit apparaître plus de 2 fois sur
  l'ensemble du quiz, jamais 3 fois ; privilégie des propositions uniques »
  (toutes options confondues, bonnes réponses et leurres, réutilisation
  autorisée jusqu'à 2 occurrences totales dans un sens comme dans l'autre, et
  interdiction de deux manches avec le même titre canonique et le même artiste)

#### Scenario: Manches éditées par chat restent compatibles écrit
- **WHEN** l'hôte demande au chat d'ajouter ou remplacer une manche
- **THEN** la manche résolue comporte 4 options homogènes et un couple
  titre/artiste complet utilisable en QCM comme en réponse écrite
