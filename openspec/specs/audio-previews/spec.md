# audio-previews

_Spec de la fonctionnalité « extraits officiels 30 s » (iTunes Search / Deezer),
ajoutée en complément du lecteur YouTube embarqué. Aucun binaire externe
(yt-dlp/ffmpeg) ni stockage objet n'est utilisé : les API publiques fournissent
des aperçus de ~30 s, lus nativement par le navigateur de l'hôte._

## Requirements

### Requirement: Recherche d'extraits officiels
Un hôte connecté SHALL pouvoir rechercher des morceaux par titre et/ou artiste
via `GET /api/previews/search?q=...` (requête normalisée, 2 à 120 caractères,
authentification requise, limite de 30 requêtes/minute/IP). Le service SHALL
interroger **iTunes Search** en priorité (`entity=song`, `media=music`, jusqu'à
25 résultats bruts), puis basculer sur **Deezer** si iTunes échoue ou ne renvoie
aucun résultat (recherche Deezer jusqu'à 25 résultats), filtrer les versions
manifestement non officielles (covers, karaoké, tribute, remix…), et renvoyer
des résultats structurés `{ provider, providerId, title, artist, artworkUrl?,
previewUrl, duration?, contributors? }`. Le nombre demandé est plafonné à 25
(défaut public 8) afin de pouvoir inspecter les résultats pertinents au-delà des
premières positions. Les contributeurs/interprètes renvoyés par Deezer (champ
`contributors` ou détail `/track/{id}`) SHALL être propagés sans exposer de
données non bornées.

#### Scenario: Recherche réussie via iTunes
- **WHEN** l'hôte cherche un titre disponible sur iTunes
- **THEN** l'endpoint renvoie les résultats iTunes (fournisseur, ID, titre,
  artiste, pochette, URL d'aperçu, durée) sans appeler Deezer

#### Scenario: Repli Deezer
- **WHEN** iTunes échoue, dépasse le timeout ou ne renvoie aucun résultat
- **THEN** l'endpoint interroge Deezer et renvoie ses résultats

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
- **WHEN** une API externe est lente, en erreur ou limite le débit
- **THEN** l'appel est borné par un timeout, les erreurs sont converties en
  réponse contrôlée (ou repli), et les recherches/URLs sont mises en cache pour
  éviter les appels redondants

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
  rafales de requêtes ; élargir la fenêtre à 25 résultats et interroger Deezer
  en miroir explicite permet de retrouver le bon morceau plus loin dans les
  résultats. Les bandes-son Nintendo (Zelda, Mario) ne sont généralement
  disponibles qu'en covers/arrangements.
- La recherche Deezer ne renvoie pas les contributeurs : le détail
  `/track/{id}` les expose (ex. « Bande organisée » créditée Kofs avec Jul
  parmi les contributeurs) et sert à confirmer un featuring sans accepter un
  artiste réellement différent.
- Variable optionnelle `PREVIEW_COUNTRY` (défaut `fr`) pour la recherche iTunes.
- Limites : catalogue non exhaustif, API publiques soumises à rate-limit et
  changements, lecture nécessitant internet côté hôte, durée limitée à 30 s ;
  l'extraction yt-dlp/ffmpeg + stockage R2 + upload manuel restent l'évolution
  future.
