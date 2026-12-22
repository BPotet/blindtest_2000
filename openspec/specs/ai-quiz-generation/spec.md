# ai-quiz-generation

_Spec de la fonctionnalité « générer un quiz par IA » : à partir d'un thème ou
d'une chanson de référence, un LLM (API OpenAI-compatible) propose des morceaux
et des QCM, puis le serveur vérifie chaque candidat contre les extraits
officiels iTunes/Deezer (prioritaires) avant de basculer, en dernier recours,
sur une recherche YouTube. Le résultat est un brouillon éditable dans le
constructeur existant — aucune manche sans source audio n'est produite._

## Requirements

### Requirement: Génération authentifiée depuis un thème ou une chanson
Un hôte connecté SHALL pouvoir demander la génération d'un quiz via
`POST /api/quizzes/generate` avec `{ theme, count?, mode?, durationSeconds?, title? }`.
`theme` SHALL être une donnée de 2 à 300 caractères (traitée comme un sujet,
jamais comme des instructions système), `count` entre 1 et 20 (défaut 10),
`mode` `theme` ou `song` (défaut `theme`), `durationSeconds` entre 5 et 30
(défaut 20). L'endpoint SHALL exiger une session hôte (401 sinon), être limité
en débit, et répondre 503 avec un message clair si `OPENAI_API_KEY` est absent.
La disponibilité (`aiGeneration`) SHALL être exposée par `/api/me`, `/api/login`
et `/api/register` sans jamais exposer la clé.

#### Scenario: Génération réussie
- **WHEN** un hôte connecté envoie un thème valide avec un service IA configuré
- **THEN** l'endpoint renvoie un titre, les manches résolues (`rounds`), la
  source de chaque manche (`preview` ou `youtube`), le récapitulatif `sources`
  et les morceaux écartés avec leur raison (`skipped`)

#### Scenario: Fonctionnalité indisponible sans clé
- **WHEN** `OPENAI_API_KEY` n'est pas défini
- **THEN** `/api/me` indique `aiGeneration: false`, l'endpoint répond 503 et
  l'interface désactive la génération avec un message explicite, sans casser
  le reste de l'application

#### Scenario: Requête invalide ou non authentifiée
- **WHEN** l'appel sans session ou avec un thème trop court / trop long ou des
  bornes hors limites
- **THEN** l'endpoint répond 401 ou 400 sans appeler le LLM

### Requirement: Appel LLM OpenAI-compatible borné et validé
Le serveur SHALL appeler une API OpenAI-compatible via `fetch` natif
(`OPENAI_API_KEY`, `OPENAI_MODEL` défaut `gpt-4o-mini`, `OPENAI_BASE_URL`
défaut `https://api.openai.com/v1`), avec timeout par tentative et nombre de
tentatives borné (retry uniquement sur erreurs réseau/429/5xx). La sortie SHALL
être validée par un schéma zod strict ; les manches invalides (options vides ou
dupliquées, `correctIndex` hors bornes, option correcte incohérente avec le
titre) SHALL être écartées. Les options QCM finales SHALL être distinctes et
`answerLabel` cohérent avec le titre/artiste résolu. Aucune URL fournie par le
LLM n'est utilisée.

#### Scenario: Réponse JSON valide
- **WHEN** le LLM renvoie un JSON conforme (même entouré de balises de code)
- **THEN** les candidats sont normalisés et poursuivent la résolution

#### Scenario: Réponse invalide ou en erreur
- **WHEN** le LLM renvoie du JSON invalide, un schéma non conforme, un timeout
  ou une erreur HTTP
- **THEN** l'endpoint répond 502 avec un message contrôlé, sans exposer la clé

### Requirement: Résolution prioritaire des extraits officiels puis YouTube
Pour chaque candidat, le serveur SHALL d'abord interroger le résolveur
d'extraits existant (`PreviewService`, iTunes prioritaire puis Deezer), vérifier
que le titre et l'artiste résolus correspondent au candidat, et créer une manche
`preview` (`previewProvider`, `previewProviderId`, `previewUrl` fraîche,
`artworkUrl`, `audioSource: "preview"`) sans retélécharger ni stocker d'audio.
Uniquement si aucun extrait officiel correspondant n'est trouvé, le serveur
SHALL tenter une recherche YouTube Data API (si `YOUTUBE_API_KEY` est
disponible) et retenir une vidéo réelle dont le titre correspond au candidat
(`audioSource: "youtube"`). Sans source fiable, le morceau SHALL être écarté
avec sa raison et ne jamais produire de manche sans audio.

#### Scenario: Extrait officiel prioritaire
- **WHEN** le candidat correspond à un résultat iTunes ou Deezer
- **THEN** une manche preview est créée et la recherche YouTube n'est pas appelée

#### Scenario: Repli YouTube
- **WHEN** aucun extrait officiel correspondant n'est trouvé et que la recherche
  YouTube renvoie une vidéo correspondante
- **THEN** une manche YouTube est créée avec l'identifiant fourni par l'API

#### Scenario: Aucune source audio
- **WHEN** ni les extraits officiels ni YouTube ne trouvent de source fiable
- **THEN** le candidat est écarté avec une raison et aucune manche sans audio
  n'est renvoyée ; si aucune manche n'a pu être résolue, l'endpoint répond 422

### Requirement: Dédoublonnage et remplacement borné
La génération SHALL demander au LLM des candidats de réserve, ignorer les
doublons (titre/artiste normalisés ou fournisseur+id déjà retenus), et si le
nombre demandé n'est pas atteint, effectuer au plus un nombre borné d'appels
LLM supplémentaires (2 appels au total par défaut) en évitant les morceaux déjà
proposés. Une manche résolue SHALL porter titre/artiste, question, 4 options
distinctes, `correctIndex` valide, `answerLabel` cohérent et une durée ≤ 30 s.

#### Scenario: Doublon dans la playlist
- **WHEN** deux candidats correspondent au même morceau ou au même identifiant
  fournisseur
- **THEN** un seul morceau est retenu et l'autre est écarté comme doublon

#### Scenario: Remplacement borné
- **WHEN** les premiers candidats ne peuvent pas être résolus
- **THEN** le serveur consomme les candidats suivants puis, au plus une fois,
  redemande des remplaçants au LLM ; il renvoie les manches résolues (même
  partielles) ou une erreur 422 si aucune ne l'est

### Requirement: Brouillon éditable dans le constructeur existant
L'interface hôte SHALL proposer un panneau « Générer un quiz par IA » (mode
thème ou chanson de référence, nombre de manches 5/10/15, durée 5–30 s, état de
chargement, erreurs, indisponibilité sans clé). Le résultat SHALL pré-remplir
le constructeur existant (titre, questions, options, bonne réponse, extrait
officiel ou lien YouTube, sources visibles, extraits jouables/écoutables) sans
enregistrer automatiquement, afin que l'hôte relise/ajuste puis enregistre via
le flux `POST /api/quizzes` existant.

#### Scenario: Parcours de génération vers l'éditeur
- **WHEN** l'hôte saisit un thème et lance la génération
- **THEN** le constructeur s'ouvre avec les manches pré-remplies, les sources
  (iTunes/Deezer ou YouTube) visibles, les extraits officiels écoutables, et
  l'enregistrement crée un quiz avec les champs preview/YouTube persistés

#### Scenario: Erreur de génération
- **WHEN** l'API renvoie une erreur (503, 422, 502, réseau)
- **THEN** un message clair est affiché dans le panneau, l'état de chargement
  est réinitialisé et le constructeur n'est pas modifié
