# quiz-authoring

_Spec de l'état livré (v1). Remplace le volet extraction du change
`phase-1-host-quiz-authoring` : la v1 **ne fait pas d'extraction serveur** ni
d'upload manuel — l'extrait est joué par le **lecteur YouTube embarqué** sur
l'écran de contrôle de l'hôte (choix assumé, voir README « Périmètre v1 »).
L'extraction yt-dlp/ffmpeg + stockage R2 + upload de secours restent une
**évolution future** (change à créer)._

## Requirements

### Requirement: Création et gestion de playlists
Un hôte connecté SHALL pouvoir créer, éditer et supprimer ses propres playlists
(titre + manches), et réordonner/supprimer les manches.

#### Scenario: Création d'une playlist
- **WHEN** un hôte enregistre une playlist avec un titre et au moins une manche valide
- **THEN** le système la crée, rattachée à son compte, et l'affiche dans sa liste

#### Scenario: Édition/suppression réservées au propriétaire
- **WHEN** un hôte tente de modifier/supprimer une playlist qui ne lui appartient
  pas, ou une démo
- **THEN** le système refuse (HTTP 404)

### Requirement: Manche depuis un lien YouTube (sans extraction)
Une manche SHALL référencer une vidéo YouTube par ID + seconde de départ + durée
(5–60 s). L'extrait est **lu via le lecteur YouTube embarqué** côté hôte au
moment du jeu ; aucun fichier audio n'est extrait ni stocké.

#### Scenario: Lien YouTube valide accepté
- **WHEN** l'hôte fournit une URL YouTube (ou un ID) analysable, un départ et une durée
- **THEN** le système enregistre l'ID vidéo, le départ et la durée pour la manche

#### Scenario: Lien invalide rejeté avec message clair
- **WHEN** l'hôte fournit un lien YouTube non analysable
- **THEN** le système refuse et indique la manche fautive (« Manche N : lien
  YouTube invalide »)

### Requirement: Validation de lecture et de piste audio YouTube
Le serveur SHALL vérifier qu'une vidéo YouTube référencée par une manche est
lisible dans un lecteur intégré ET contient une piste audio avant de l'accepter
définitivement (API YouTube Data v3 `videos.list` si `YOUTUBE_API_KEY` est
disponible, et/ou inspection de la page publique `watch?v=…` :
`playabilityStatus`/`playableInEmbed` et formats `streamingData` dont une piste
`audio/…`). Cette vérification est exposée par
`POST /api/youtube/verify` (hôte connecté, limité en débit) qui renvoie
`{ videoId, ok, verified, code, message, title?, hasAudio?, playableInEmbed? }`.
Les vidéos privées, supprimées/introuvables, interdites en intégration, sans
piste audio, en direct, non lisibles ou réservées aux majeurs SHALL être
refusées avec un message français clair. Les verdicts incertains (timeout,
réseau, mur anti-bot) SHALL être marqués `verified: false` / `unverifiable`,
jamais présentés comme « lisibles avec son ».

Lors de la création ou de la mise à jour d'un quiz (`POST`/`PUT /api/quizzes`),
un refus définitif SHALL répondre HTTP 422 (`error: "youtube_unavailable"` avec
`issues` par manche) et bloquer l'enregistrement ; un verdict incertain SHALL
être renvoyé dans `warnings` sans bloquer l'enregistrement. Une manche avec
extrait officiel prioritaire n'est pas vérifiée par YouTube.

#### Scenario: Vidéo lisible avec son acceptée
- **WHEN** la vérification confirme une lecture intégrée autorisée et une piste audio
- **THEN** la réponse porte `ok: true`, `verified: true`, `code: "ok"` et la
  manche peut être enregistrée

#### Scenario: Vidéo sans piste audio ou interdite en intégration refusée
- **WHEN** la vidéo est sans piste audio, privée, supprimée, en direct, ou
  interdite en lecture intégrée
- **THEN** la vérification renvoie `ok: false`, `verified: true` avec un message
  explicite, et l'enregistrement du quiz répond 422 en désignant la manche fautive

#### Scenario: Vérification incertaine explicitement non vérifiée
- **WHEN** YouTube répond un mur anti-bot, un timeout ou une erreur réseau
- **THEN** la vérification renvoie `ok: false`, `verified: false` (code
  `unverifiable`, `timeout` ou `unreachable`) avec un message français ; le quiz
  peut être enregistré mais la réponse porte un avertissement et l'interface
  n'affirme jamais que le son est vérifié

### Requirement: QCM par manche
Chaque manche SHALL comporter une question, 2 à 6 propositions et exactement une
bonne réponse ; la réponse révélée est facultative (par défaut la bonne
proposition). Les propositions vides sont ignorées et l'index de la bonne réponse
est recalé sur les propositions réellement remplies.

#### Scenario: Manche complète enregistrée
- **WHEN** l'hôte fournit un lien valide, une question, ≥ 2 propositions et coche
  la bonne réponse
- **THEN** la manche est enregistrée et incluse dans la playlist

#### Scenario: Propositions vides tolérées sans casser l'index
- **WHEN** l'hôte laisse des cases de proposition vides, y compris avant la bonne
  réponse
- **THEN** le système ne garde que les propositions remplies et pointe la bonne
  réponse sur la bonne, sans erreur « quiz invalide »

### Requirement: Aperçu d'un extrait
L'hôte SHALL pouvoir écouter l'extrait d'une manche au timestamp réglé, depuis le
constructeur, pour vérifier le morceau avant d'enregistrer. Pour une manche
YouTube, l'aperçu SHALL vérifier d'abord la lecture et la piste audio, refuser un
refus définitif avec un toast explicite, avertir si la vérification est
incertaine, et proposer un lien direct vers YouTube en secours.

#### Scenario: Aperçu d'une manche
- **WHEN** l'hôte clique « Aperçu » sur une manche dont le lien est valide et vérifié
- **THEN** un lecteur YouTube embarqué joue l'extrait à partir du départ réglé

#### Scenario: Aperçu d'une vidéo refusée
- **WHEN** l'hôte clique « Aperçu » sur une manche YouTube sans piste audio ou
  interdite en intégration
- **THEN** la modale d'aperçu ne s'ouvre pas et un toast explique le refus

### Requirement: Extraits officiels 30 s (iTunes/Deezer)
En complément de YouTube, l'hôte SHALL pouvoir rechercher un morceau par
titre/artiste dans le constructeur, sélectionner un extrait officiel de 30 s,
l'écouter dans l'éditeur et l'enregistrer sur la manche (détail dans la spec
`audio-previews`).

#### Scenario: Recherche et sélection d'un extrait officiel
- **WHEN** l'hôte recherche « Queen Bohemian » puis sélectionne un résultat
- **THEN** la manche mémorise fournisseur/ID/URL/pochette et joue l'extrait dans
  l'éditeur ; l'enregistrement crée une manche preview (durée ≤ 30 s)

### Requirement: Import semi-automatique d'une playlist YouTube
Si une clé `YOUTUBE_API_KEY` est configurée, l'hôte SHALL pouvoir générer une
playlist à partir d'une playlist YouTube publique : titres récupérés via l'API
YouTube Data v3 (métadonnées seulement), nettoyés, tirés au sort, avec un QCM par
morceau dont les leurres proviennent de toute la playlist. Chaque vidéo retenue
SHALL passer la validation de lecture et de piste audio ; toute vidéo refusée
**ou non vérifiable** SHALL être écartée et signalée à l'hôte (titre + raison),
avec `skipped` dans la réponse. Si aucune vidéo n'est lisible avec son,
l'endpoint SHALL répondre 422 avec le détail des vidéos écartées.

#### Scenario: Génération « surprise » sans dévoiler les morceaux
- **WHEN** l'hôte lance l'import en mode surprise sur une playlist valide
- **THEN** le système crée la playlist directement, sans jamais renvoyer les
  morceaux/réponses à l'hôte, et signale le nombre de vidéos écartées

#### Scenario: Vidéos écartées de l'import
- **WHEN** une playlist contient des vidéos sans piste audio, privées, interdites
  en intégration ou non vérifiables
- **THEN** seules les vidéos lisibles avec son sont retenues ; l'interface liste
  les vidéos écartées avec leur raison (ou affiche le message 422 si aucune ne
  convient) et le brouillon/toast en résume le nombre

#### Scenario: Import indisponible sans clé API
- **WHEN** aucune `YOUTUBE_API_KEY` n'est configurée
- **THEN** la fonction d'import est masquée et l'endpoint répond HTTP 503

## Évolution future (hors v1, change à proposer)

- Extraction serveur (yt-dlp + ffmpeg) d'extraits audio, stockage Cloudflare R2.
- Upload manuel d'un fichier audio en secours quand l'extraction échoue.
- Re-cut serveur du timestamp avec remplacement de l'extrait.
