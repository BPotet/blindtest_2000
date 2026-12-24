# audio-previews

_Spec de la fonctionnalité « extraits officiels 30 s » (iTunes Search / Deezer),
ajoutée en complément du lecteur YouTube embarqué. Aucun binaire externe
(yt-dlp/ffmpeg) ni stockage objet n'est utilisé : les API publiques fournissent
des aperçus de ~30 s, lus nativement par le navigateur de l'hôte._

## Requirements

### Requirement: Recherche d'extraits officiels
Un hôte connecté SHALL pouvoir rechercher des morceaux par titre et/ou artiste
via `GET /api/previews/search?q=...` (requête normalisée, 2 à 120 caractères,
authentification requise, limite de 30 requêtes/minute/IP). La recherche
éditeur (`includeDeezer`) SHALL interroger **iTunes Search** (`entity=song`,
`media=music`, jusqu'à 25 résultats bruts) et **Deezer** (jusqu'à 25 résultats)
en parallèle, fusionner puis reclasser les résultats des deux catalogues afin
qu'un catalogue iTunes incomplet (covers d'un autre artiste, résultat non
pertinent, erreur ou réponse vide) ne masque pas le morceau officiel disponible
sur Deezer. La résolution automatique (candidats IA, chanson de référence)
reste prioritaire iTunes : elle n'interroge Deezer que si iTunes échoue, est
vide ou si les résultats iTunes ne couvrent pas assez les tokens significatifs
de la requête (seuil de couverture 0,75 sur titre+artiste+album, mots-outils
ignorés, ex. résultats « To the Hellfire » de covers sans « Lorna Shore »), puis
fusionne et reclasse les deux catalogues. Un fournisseur explicitement forcé
n'interroge que celui-ci. Une requête Deezer structurée de secours
(`track:"…" artist:"…"`) SHALL pouvoir être utilisée en complément uniquement
quand la recherche libre Deezer ne renvoie aucun résultat exploitable, car la
syntaxe avancée n'est pas universellement fiable. Le service SHALL filtrer les
versions manifestement non officielles (covers, karaoké, tribute, remix…), et
renvoyer des résultats structurés `{ provider, providerId, title, artist,
artworkUrl?, previewUrl, duration?, contributors? }`. Le nombre demandé est
plafonné à 25 (défaut public 8) afin de pouvoir inspecter les résultats
pertinents au-delà des premières positions. Les contributeurs/interprètes
renvoyés par Deezer (champ `contributors` ou détail `/track/{id}`) SHALL être
propagés sans exposer de données non bornées. Les appels Deezer SHALL être
espacés (régulation anti-burst), réessayés de façon bornée avec backoff sur
HTTP 429, HTTP 5xx, erreurs réseau/timeout et erreur applicative Deezer de quota
renvoyée en HTTP 200 (`{"error":{"message":"Quota limit exceeded","code":4}}`),
en respectant `Retry-After` plafonné et un cooldown de quota, sans dépasser le
timeout global de la requête. En cas d'échec, l'erreur SHALL exposer le
fournisseur, le statut HTTP réel, le code applicatif éventuel, le caractère
réessayable et le détail par fournisseur (`providerErrors`), avec un message
contenant la vraie raison (ex. `HTTP 200` + `Quota limit exceeded (code 4)`).

#### Scenario: Recherche éditeur fusionnée iTunes + Deezer
- **WHEN** l'hôte cherche un titre via `GET /api/previews/search`
- **THEN** l'endpoint interroge iTunes et Deezer en parallèle, fusionne et
  reclasse les résultats des deux catalogues, et renvoie le meilleur résultat
  (fournisseur, ID, titre, artiste, pochette, URL d'aperçu, durée) même si
  iTunes n'a renvoyé que des covers ou des résultats hors sujet

#### Scenario: Repli Deezer automatique
- **WHEN** iTunes échoue (dont HTTP 403), dépasse le timeout, ne renvoie aucun
  résultat, ou renvoie des résultats non vides mais qui ne couvrent pas assez
  les tokens significatifs de la requête (ex. « To the Hellfire Lorna Shore »
  avec uniquement des covers « To the Hellfire »)
- **THEN** le service interroge Deezer, fusionne et reclasse les deux
  catalogues, et renvoie le morceau officiel correspondant (ex. Deezer
  `1378703412` — Lorna Shore / To the Hellfire) devant les covers

#### Scenario: Requête Deezer structurée de secours
- **WHEN** une étape Deezer explicite reçoit une recherche libre sans résultat
  exploitable et dispose d'une requête structurée bornée
  `track:"…" artist:"…"`
- **THEN** la recherche libre reste prioritaire et la forme structurée n'est
  tentée qu'en complément, sans masquer un résultat libre ni dépasser le plan
  borné

#### Scenario: Fenêtre de résultats élargie et contributeurs Deezer
- **WHEN** l'hôte ou le résolveur demande jusqu'à 25 résultats (ou le défaut 8)
- **THEN** iTunes est interrogé avec `media=music` et `limit=25` (Deezer
  `limit=25`), la réponse est plafonnée à 25 résultats (8 par défaut), et les
  contributeurs Deezer éventuellement fournis sont conservés dans chaque
  résultat ; le détail `/track/{id}` peut être consulté de façon bornée et mise
  en cache pour confirmer un featuring absent du nom d'artiste principal

#### Scenario: Entrée invalide ou non authentifiée
- **WHEN** la requête est vide/trop courte ou l'hôte n'est pas connecté
- **THEN** l'endpoint répond avec une erreur 4xx (400/401), sans appel externe

#### Scenario: Résilience réseau
- **WHEN** une API externe est lente, en erreur ou limite le débit (HTTP 429,
  HTTP 5xx, erreur réseau, ou erreur de quota Deezer code 4 en HTTP 200)
- **THEN** l'appel est borné par un timeout global, les appels Deezer sont
  espacés et réessayés de façon bornée avec backoff (et `Retry-After` plafonné /
  cooldown de quota), les erreurs sont converties en réponse contrôlée (ou
  repli), et les recherches/URLs sont mises en cache pour éviter les appels
  redondants

#### Scenario: Diagnostic fournisseur précis en cas d'échec
- **WHEN** tous les fournisseurs échouent (ex. iTunes HTTP 403 et Deezer quota
  HTTP 200 code 4 après retries)
- **THEN** l'erreur contient un message avec la vraie raison
  (`Quota limit exceeded`, statut HTTP 200, code 4), le fournisseur, le statut
  HTTP, le code applicatif, `retryable` et la liste `providerErrors` par
  fournisseur, sans exposer de secret ni de corps non borné

### Requirement: Persistance d'une manche avec extrait officiel
Une manche SHALL pouvoir porter des champs optionnels `audioSource` (`youtube` |
`preview`), `previewProvider` (`itunes` | `deezer`), `previewProviderId`,
`previewUrl` et `artworkUrl`. Pour une manche preview, le fournisseur et
l'identifiant SHALL être requis, et la durée SHALL être comprise entre 5 et 30 s
(contre 5 à 60 s pour YouTube). Les quiz existants (YouTube, démo, sans son)
SHALL rester valides et inchangés.

#### Scenario: Enregistrement d'une manche preview
- **WHEN** l'hôte enregistre une manche avec fournisseur + ID d'extrait
- **THEN** la manche est persistée avec ses métadonnées d'extrait et sa durée
  ≤ 30 s

#### Scenario: Manche preview incomplète ou trop longue
- **WHEN** la manche déclare un extrait sans fournisseur/ID ou avec une durée
  > 30 s
- **THEN** la validation refuse la requête avec un message clair

#### Scenario: URL Deezer jamais persistée
- **WHEN** une manche Deezer est enregistrée
- **THEN** l'URL d'aperçu signée (jeton `hdnea` ~900 s) n'est pas stockée ; seuls
  le fournisseur et l'identifiant le sont

#### Scenario: Compatibilité des manches YouTube
- **WHEN** un quiz existant avec lien YouTube ou quiz de démonstration est relu
  ou modifié
- **THEN** son comportement et son format restent inchangés

### Requirement: Rafraîchissement des URLs d'aperçu
Les URL d'aperçu SHALL être hydratées côté serveur avant usage : chargement du
quiz pour l'éditeur, création de salle, démarrage de manche et replay. Une URL
Deezer SHALL être résolue à nouveau par ID ; une URL iTunes SHALL être conservée
si présente et rafraîchie si absente. Les copies hydratées ne SHALL pas réécrire
le stockage.

#### Scenario: Rafraîchissement Deezer au démarrage/replay
- **WHEN** une manche Deezer démarre ou est rejouée
- **THEN** le serveur résout une URL fraîche par fournisseur + ID et l'envoie à
  l'hôte, sans modifier l'URL persistée

#### Scenario: URL iTunes conservée
- **WHEN** une manche iTunes avec URL valide est rechargée
- **THEN** l'URL est conservée ; si elle manque, elle est résolue par ID

### Requirement: Recherche, sélection et écoute dans l'éditeur
Le constructeur SHALL proposer un panneau de recherche d'extrait officiel par
titre/artiste, affichant les résultats (pochette, titre, artiste, fournisseur,
durée), permettant de sélectionner un résultat, de l'écouter avec un lecteur
audio natif, de retirer la sélection et d'enregistrer la manche. Le flux YouTube
et les sélecteurs existants SHALL être préservés.

#### Scenario: Sélection d'un extrait
- **WHEN** l'hôte recherche puis cliques sur un résultat
- **THEN** la manche mémorise fournisseur/ID/URL/pochette, affiche l'extrait
  sélectionné, lance l'écoute dans l'éditeur et pré-remplit la réponse révélée
  si elle était vide

#### Scenario: Enregistrement après sélection
- **WHEN** l'hôte enregistre le quiz avec un extrait sélectionné
- **THEN** la manche est créée en mode preview (durée plafonnée à 30 s)

#### Scenario: Retrait de la sélection
- **WHEN** l'hôte retire l'extrait sélectionné
- **THEN** la manche redevient une manche YouTube / quiz pur sans champs preview

### Requirement: Lecture native d'une manche preview
Pendant une partie, une manche preview SHALL être lue sur l'écran de l'hôte
avec un élément `<audio preload="auto" playsinline>` (sans YouTube). Un geste
utilisateur (clic « Démarrer » / « Manche suivante ») SHALL déverrouiller
l'autoplay via un court WAV silencieux. Si `play()` est rejeté, un bouton
« 🔈 Appuie ici pour lancer le son » SHALL apparaître et relancer la lecture au
clic. Le minuteur et le scoring SHALL utiliser la durée réglée de la manche
(20 s par défaut, ≤ 30 s pour un extrait officiel). Le bouton mute global SHALL
piloter `audio.muted`. Pause, reprise, replay et arrêt en fin de manche SHALL
s'appliquer au lecteur natif.

#### Scenario: Lecture normale
- **WHEN** la manche preview démarre après le décompte
- **THEN** l'audio joue, le minuteur démarre à la durée configurée, et les
  joueurs reçoivent la question et les propositions

#### Scenario: Autoplay bloqué
- **WHEN** le navigateur rejette `play()` de l'extrait
- **THEN** le bouton de secours s'affiche ; un clic relance la lecture et
  démarre le minuteur

#### Scenario: Mute global
- **WHEN** l'hôte clique sur le bouton mute
- **THEN** `audio.muted` est mis à jour dans le même sens et l'état est
  conservé au lecteur

#### Scenario: Extrait indisponible
- **WHEN** l'URL d'aperçu échoue et que la manche possède aussi un `youtubeId`
- **THEN** le lecteur YouTube prend le relais ; sans `youtubeId`, un message
  clair s'affiche et la manche continue sans son (QCM, minuteur et révélation
  fonctionnent)

### Requirement: Pochette révélée au résultat
Au résultat d'une manche, la pochette `artworkUrl` SHALL être affichée à la
place de la miniature YouTube sur l'écran de l'hôte, l'écran public et le
téléphone des joueurs (sans spoiler avant la révélation). L'écran public SHALL
précharger l'image du payoff au démarrage de l'extrait.

#### Scenario: Révélation avec pochette
- **WHEN** une manche preview est révélée
- **THEN** la pochette est visible dans le résultat hôte, sur l'écran public et
  dans le retour joueur

## Notes de POC et limites

- iTunes renvoie des aperçus **M4A/AAC ~30 s**, Deezer des **MP3 ~30 s** ; les
  deux servent HTTPS avec CORS `*` et Range, et sont jouables dans Chromium
  (`play()` résolu, `currentTime` avance, `canPlayType` = `probably`).
- Les URL Deezer contiennent un jeton `hdnea` valable ~900 s : le rafraîchissement
  par ID (cache avec marge de 30 s, déduplication des appels en cours) est
  obligatoire.
- Les recherches réelles (français, Noël, anglais, anime, jeux vidéo) donnent de
  bons résultats, mais iTunes place parfois des covers/derivatives en tête
  (souvent corrigé en précisant l'artiste) et peut répondre HTTP 403 sur des
  rafales de requêtes ; élargir la fenêtre à 25 résultats, fusionner la
  recherche éditeur avec Deezer et basculer sur Deezer quand la couverture des
  tokens significatifs iTunes est faible permet de retrouver le bon morceau.
  Preuve réelle (décembre 2026) : iTunes pour « To the Hellfire Lorna Shore » ne
  renvoie que 3 covers (`1702669558`, `1714117496`, `1875057895`) sans Lorna
  Shore, tandis que Deezer expose le titre officiel (`1378703412`/`1378715952`,
  ISRC `GBDHC2124401`) avec aperçu `cdnt-preview.dzcdn.net`. Les bandes-son
  Nintendo (Zelda, Mario) ne sont généralement disponibles qu'en
  covers/arrangements.
- La recherche Deezer ne renvoie pas les contributeurs : le détail
  `/track/{id}` les expose (ex. « Bande organisée » créditée Kofs avec Jul
  parmi les contributeurs) et sert à confirmer un featuring sans accepter un
  artiste réellement différent.
- Quota Deezer : une rafale de requêtes (~60–80 requêtes rapprochées) renvoie
  des erreurs HTTP 200 `{"error":{"message":"Quota limit exceeded","code":4}}`
  avec récupération après ~4,5 s ; l'espacement des appels, les retries bornés
  avec backoff/cooldown et la fusion éditeur évitent d'afficher une panne
  silencieuse. La requête structurée Deezer (`track:`/`artist:`) n'est pas
  fiable pour tous les titres (ex. « Formidable » / Stromae renvoie vide) et
  reste donc seulement un complément.
- Variable optionnelle `PREVIEW_COUNTRY` (défaut `fr`) pour la recherche iTunes.
- Limites : catalogue non exhaustif, API publiques soumises à rate-limit et
  changements, lecture nécessitant internet côté hôte, durée limitée à 30 s ;
  l'extraction yt-dlp/ffmpeg + stockage R2 + upload manuel restent l'évolution
  future.
