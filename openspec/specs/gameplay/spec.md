# gameplay

_Nouvelle spec : décrit le jeu en temps réel livré en v1, qui n'avait aucune
spec (le change phase-1 s'arrêtait à la création de quiz). Couvre les salles, le
déroulé d'une manche, le scoring, les modes solo/équipes, le mode automatique, le
son sur les téléphones et l'écran public._

## Requirements

### Requirement: Salle isolée avec code + QR
Un hôte connecté SHALL ouvrir une salle pour une de ses playlists, identifiée par
un code court non ambigu et un QR code. Les salles sont isolées : aucune donnée
d'une salle n'est visible depuis une autre.

#### Scenario: Ouverture d'une salle
- **WHEN** l'hôte confirme la configuration d'une salle pour une playlist
- **THEN** le système crée une salle avec un code + QR et place l'hôte dans le lobby

#### Scenario: Isolation de deux salles simultanées
- **WHEN** deux salles tournent en parallèle
- **THEN** les joueurs, réponses et classements de l'une ne sont jamais visibles
  dans l'autre

### Requirement: Arrivée des joueurs (sans compte)
Un joueur SHALL rejoindre une salle avec un code + un pseudo (unique dans la
salle), sans compte, uniquement tant que la salle est au lobby.

#### Scenario: Rejoindre au lobby
- **WHEN** un joueur soumet un code valide et un pseudo libre alors que la salle
  est au lobby
- **THEN** le joueur rejoint la salle et apparaît chez l'hôte

#### Scenario: Rejoindre une partie déjà lancée refusé
- **WHEN** un joueur tente de rejoindre une salle dont la partie a commencé
- **THEN** le système refuse

### Requirement: Départ d'un joueur depuis la salle d'attente
Un joueur présent au lobby SHALL pouvoir quitter volontairement la salle
d'attente (action confirmée côté client). Le serveur SHALL le retirer de la
salle, nettoyer sa session socket et prévenir l'hôte (compteur et liste des
joueurs), sans fermer la salle ni affecter les autres joueurs. Le départ SHALL
être refusé tant que la partie est en cours (`state !== lobby`), avec une erreur
non fatale laissant le joueur dans la partie.

#### Scenario: Départ volontaire au lobby
- **WHEN** un joueur confirme « Quitter la salle d'attente » alors que la salle
  est au lobby
- **THEN** il reçoit `player:left`, revient à l'écran de connexion avec un
  message honnête, sa session locale est nettoyée, l'hôte voit son compteur
  décrémenter et la salle reste ouverte avec le même code

#### Scenario: Retour possible dans la même salle
- **WHEN** le joueur qui vient de quitter le lobby ressaisit le code de la salle
  toujours ouverte
- **THEN** il peut la rejoindre à nouveau comme n'importe quel joueur

#### Scenario: Départ refusé pendant une partie
- **WHEN** un joueur tente de quitter la salle alors que la partie a commencé
- **THEN** le serveur refuse avec une erreur non fatale et le joueur reste dans
  la partie

### Requirement: Annulation de la partie depuis le lobby
Depuis le lobby, l'hôte SHALL pouvoir annuler la partie et fermer définitivement
la salle après une confirmation explicite. La fermeture SHALL supprimer la
salle, invalider son code et son QR, arrêter les minuteurs et dynamiques en
cours (manche, partie automatique, décompte), notifier tous les joueurs (y
compris ceux qui observent les équipes) et l'écran public, puis renvoyer l'hôte
au menu. L'action SHALL être idempotente (double clic ou événement tardif sans
effet) et strictement isolée des autres salles. Un joueur qui tente de rejoindre
ou de se reconnecter à une salle fermée SHALL recevoir un refus explicite.

#### Scenario: Fermeture définitive depuis le lobby
- **WHEN** l'hôte confirme « Annuler la partie » dans le lobby
- **THEN** le serveur émet `room:closed` vers la salle et le lobby, supprime la
  salle, nettoie le minuteur éventuel, invalide le code et le QR (API 404), et
  l'hôte revient au menu avec son état local (`bt_host`) effacé

#### Scenario: Joueurs et écran public prévenus
- **WHEN** la salle est fermée par l'hôte
- **THEN** chaque joueur revient à l'écran de connexion avec le message
  « L'hôte a annulé la partie. » et sa session locale nettoyée, et l'écran
  public affiche l'état d'attente annulé avec le même message, sans erreur JS

#### Scenario: Rejoindre ou se reconnecter à une salle annulée refusé
- **WHEN** un joueur tente de rejoindre, de se reconnecter ou que l'hôte tente de
  reprendre une salle fermée
- **THEN** le serveur répond par une erreur fatale explicite (salle inexistante
  ou introuvable)

#### Scenario: Double clic et fermeture pendant une manche
- **WHEN** l'hôte émet deux fermetures successives ou ferme une salle en cours
  de manche
- **THEN** la seconde fermeture est ignorée sans erreur, le minuteur serveur est
  nettoyé, et l'hôte peut rouvrir une nouvelle salle avec un nouveau code

#### Scenario: Isolation des autres salles
- **WHEN** une salle est fermée alors qu'une autre salle tourne en parallèle
- **THEN** l'autre salle et ses joueurs restent intacts et fonctionnels

### Requirement: Le minuteur ne démarre qu'au vrai départ de l'extrait
La fenêtre de réponse d'une manche SHALL ne s'ouvrir que lorsque l'extrait joue
réellement, pas au clic « démarrer » ni pendant le chargement, pour ne pas voler
de secondes aux joueurs.

#### Scenario: Chargement puis départ
- **WHEN** l'hôte lance une manche
- **THEN** les joueurs patientent pendant le chargement, puis reçoivent la question
  et le minuteur au moment où l'extrait démarre

### Requirement: Manche avec extrait officiel (lecteur audio natif)
Une manche portant un extrait officiel iTunes/Deezer SHALL être lue sur l'écran de
l'hôte par un lecteur audio natif (sans YouTube), avec déverrouillage autoplay au
clic de départ, bouton de secours si `play()` est rejeté, mute global, minuteur
sur la durée réglée (≤ 30 s), repli YouTube si un lien est fourni ou poursuite
sans son avec message clair, et pochette révélée au résultat. Détail complet dans
la spec `audio-previews`.

#### Scenario: Manche preview jouée puis révélée
- **WHEN** l'hôte démarre une manche avec extrait officiel
- **THEN** l'audio joue, le minuteur démarre à la durée configurée, et la
  pochette s'affiche au résultat sur l'hôte, l'écran public et le joueur

### Requirement: Lecture YouTube fiable et non muette
Pour une manche YouTube, le lecteur de l'hôte SHALL forcer le son explicite
(`unMute()` + volume 100 quand le son global est actif, `mute: 0`,
`playsinline: 1`), n'ouvrir la manche qu'au signal `PLAYING` réel, détecter
l'autoplay bloqué (overlay explicite avec bouton pour lancer le son) et les
erreurs du lecteur (`onError` : message clair + « Réessayer » + « Continuer sans
son »), avec un repli automatique de la manche sans son après un court délai
pour ne pas bloquer la partie. Le lecteur caché des joueurs (option « son sur les
téléphones ») SHALL appliquer le même son non muet et signaler une erreur avec un
bouton « Réessayer le son » ; si l'autoplay mobile est bloqué, un bouton de
secours reste visible.

#### Scenario: Démarrage non muet chez l'hôte
- **WHEN** l'hôte démarre une manche YouTube avec le son global actif
- **THEN** le lecteur est créé avec `mute: 0`/`playsinline: 1`, reçoit `unMute()`
  et un volume 100, et la manche ne démarre qu'au `PLAYING` effectif

#### Scenario: Autoplay bloqué visible
- **WHEN** le navigateur bloque la lecture automatique de la vidéo
- **THEN** un overlay explique le blocage, propose « Appuie ici pour lancer le
  son » et le minuteur reste en attente tant que la lecture n'a pas démarré

#### Scenario: Erreur YouTube avec poursuite de la partie
- **WHEN** le lecteur signale une erreur (`onError`)
- **THEN** un message explicite et les boutons « Réessayer » / « Continuer sans
  son » sont affichés, et la manche démarre sans son après un court délai

#### Scenario: Erreur du son caché chez le joueur
- **WHEN** le lecteur caché du joueur reçoit une erreur YouTube
- **THEN** un libellé clair et le bouton « Réessayer le son » sont affichés ;
  un nouvel essai réussi affiche « Son en cours… » et masque le bouton

### Requirement: Scoring serveur-autoritaire
Les points SHALL être calculés **uniquement à partir d'horodatages serveur**
(base + bonus de vitesse), jamais d'une valeur envoyée par le client.

#### Scenario: Bonne réponse rapide marque plus qu'une bonne réponse lente
- **WHEN** deux joueurs répondent juste, l'un plus tôt que l'autre
- **THEN** le plus rapide obtient plus de points, selon le temps mesuré côté serveur

### Requirement: Bonus de série (combo), activable par l'hôte
Le système SHALL, si l'hôte l'active à l'ouverture de la salle, ajouter un bonus
croissant pour les bonnes réponses consécutives (plafonné), remis à zéro à toute
mauvaise réponse.

#### Scenario: Combo désactivé
- **WHEN** l'hôte a désactivé le combo
- **THEN** aucun bonus de série n'est appliqué

### Requirement: Mode solo ou équipes (au choix de l'hôte)
En mode équipes, chaque joueur est sur son propre téléphone, rattaché à une
équipe. L'équipe vote (tally en direct, vote modifiable) ; un membre verrouille la
réponse la plus votée ; sans verrouillage, la fin du minuteur retient la plus
votée (départage : la première option votée). Le score est commun ; classement
par équipe.

#### Scenario: Sélecteur d'équipe en direct
- **WHEN** une équipe est créée sur un téléphone pendant que d'autres joueurs sont
  sur l'écran de choix d'équipe
- **THEN** la nouvelle équipe apparaît en direct chez ces joueurs

### Requirement: Contrôles hôte et annulation
L'hôte SHALL pouvoir, pendant la partie : rejouer l'extrait, mettre en pause /
reprendre (chrono gelé équitablement), passer une manche (sans la noter), exclure
un joueur, et **annuler la partie en cours** (retour au lobby, scores remis à
zéro). Depuis le lobby, l'annulation ferme définitivement la salle et renvoie
l'hôte au menu (voir « Annulation de la partie depuis le lobby »).

#### Scenario: Annulation d'une partie lancée
- **WHEN** l'hôte annule la partie en cours
- **THEN** tout le monde revient au lobby, les scores sont remis à zéro et la
  partie peut être relancée

### Requirement: Mode automatique (l'hôte joue aussi)
Le système SHALL proposer un mode où l'écran de l'hôte masque la vidéo (audio +
visualiseur) et où la partie s'enchaîne seule : révélation automatique, manche
suivante après un délai réglable, podium final. Dès que toutes les unités
(joueurs/équipes) ont répondu, la révélation intervient après un court délai sans
attendre le minuteur. Les joueurs voient le décompte avant la chanson suivante.

#### Scenario: Enchaînement sans intervention
- **WHEN** une manche se termine en mode automatique
- **THEN** le système enchaîne seul vers la manche suivante (ou le podium), après
  le délai réglé, avec un décompte visible côté joueurs

### Requirement: Son sur les téléphones (opt-in, sans fuite par défaut)
Si l'hôte l'active, chaque joueur SHALL pouvoir entendre l'extrait sur son
téléphone (lecteur caché, audio seul), la lecture étant tentée automatiquement.
Sans cette option, aucun identifiant vidéo n'est transmis aux joueurs.

#### Scenario: Pas de fuite quand l'option est désactivée
- **WHEN** l'option « son sur les téléphones » est désactivée
- **THEN** les payloads envoyés aux joueurs ne contiennent aucun identifiant vidéo

### Requirement: Écran public à projeter (sans dévoiler la vidéo)
Le système SHALL fournir un écran public (fenêtre séparée) affichant code, QR,
minuteur, question, propositions, résultats et classement, **mais jamais la
vidéo**. Les propositions n'y apparaissent qu'au vrai démarrage de l'extrait.

#### Scenario: Pas de spoiler avant le départ
- **WHEN** une manche se prépare (extrait pas encore lancé)
- **THEN** l'écran public affiche « prépare-toi » sans les propositions, qui
  n'apparaissent qu'au démarrage réel de l'extrait

### Requirement: Reconnexion
Recharger la page ou perdre le réseau SHALL ne pas faire perdre son score ni sa
place à un joueur, ni empêcher l'hôte de reprendre la main sur sa salle.

#### Scenario: Reconnexion d'un joueur
- **WHEN** un joueur recharge en cours de partie
- **THEN** il retrouve son score et l'état courant de la manche

### Requirement: Modes de réponse choisis à l'ouverture (QCM 4 choix ou écrit)
L'hôte SHALL choisir le mode de réponse de la salle à l'ouverture, parmi
`qcm` (défaut, QCM à 4 propositions) et `write` (saisie libre en deux champs
« Artiste » et « Titre »). Le mode SHALL être transmis aux joueurs, à l'hôte et
à l'écran public dès la création de la salle, appliqué à toutes les manches de
la partie, et reflété dans les snapshots de reconnexion. Le mode `qcm` SHALL
rester le comportement par défaut sans régression. En mode `write`, le serveur
SHALL NOT envoyer les propositions (`options`) aux joueurs avant la révélation,
et SHALL exposer un libellé d'attente adapté à la question (artiste + titre pour
un morceau, titre d'œuvre pour un film/série/jeu/album, année pour une question
d'année, artiste pour une question d'artiste). La réponse écrite SHALL être
validée côté serveur (source de vérité) avec une tolérance aux accents, à la
casse, à la ponctuation, aux articles, aux mentions `feat.`/`ft.` et aux suffixes
de variante (`remaster`, `live`, `remix`, `edit`, etc.), une petite tolérance aux
fautes de frappe, et l'acceptation des champs artiste/titre inversés. La réponse
écrite d'un joueur SHALL être verrouillée au premier envoi (solo) ; en équipes,
les votes écrits sont modifiables puis verrouillés par majorité (départage au
premier vote). La réponse révélée (`answerLabel`) SHALL toujours être affichée au
résultat, et le score SHALL être calculé à partir des horodatages serveur comme en
QCM.

#### Scenario: QCM 4 choix par défaut
- **WHEN** l'hôte ouvre une salle sans changer le mode de réponse
- **THEN** la salle fonctionne en QCM comme auparavant et les joueurs voient les
  propositions à 4 choix

#### Scenario: Salle en mode écrit
- **WHEN** l'hôte choisit « Écrit (artiste + titre) » et ouvre la salle
- **THEN** l'hôte, les joueurs et l'écran public affichent le mode écrit, les
  joueurs reçoivent deux champs Artiste et Titre (ou le champ adapté à la
  question) sans les propositions QCM, et aucune proposition n'est transmise
  aux joueurs pendant la manche

#### Scenario: Validation tolérante de la réponse écrite
- **WHEN** la réponse attendue est « Édith Piaf — La vie en rose » et qu'un
  joueur saisit « edith piaf » et « La Vie En Rose (Remastered) »
- **THEN** la réponse est acceptée comme correcte

#### Scenario: Champs inversés acceptés
- **WHEN** un joueur saisit le titre dans le champ Artiste et l'artiste dans le
  champ Titre
- **THEN** la réponse est acceptée si les deux valeurs correspondent aux
  réponses attendues

#### Scenario: Mauvaise réponse écrite refusée
- **WHEN** un joueur saisit un artiste ou un titre erroné
- **THEN** la réponse est comptée comme incorrecte et la réponse correcte est
  révélée au résultat

#### Scenario: Manche d'œuvre ou d'année en mode écrit
- **WHEN** la question demande un film, une série, un jeu, une œuvre ou une
  année en mode écrit
- **THEN** le joueur voit le libellé attendu adapté (titre de l'œuvre ou année)
  et sa réponse est validée contre la bonne proposition (artiste non requis)

#### Scenario: Repli sans métadonnées exploitables
- **WHEN** une manche n'a ni `previewTitle`/`previewArtist` ni libellé
  exploitable (image, YouTube, quiz pur)
- **THEN** la validation s'appuie sur `answerLabel` et la bonne proposition et
  la manche reste jouable en mode écrit

### Requirement: Autocomplétion du mode écrit (catalogue musical public)
En mode écrit, les champs de réponse d'une question de morceau SHALL proposer
une autocomplétion issue du **catalogue musical public** (iTunes Search en
primaire, Deezer en repli) via l'endpoint public
`GET /api/write/suggestions?q=…&field=artist|title` : champ Artiste → noms
d'artistes, champ Titre → titres avec l'artiste en sous-titre. L'endpoint SHALL
ne recevoir que le texte saisi (`q`, 2 à 80 caractères) et le champ
(`artist`/`title`), sans aucun paramètre de salle, de quiz ou de manche ; il
SHALL être en cache serveur (5 minutes, 200 entrées) et filtrer les versions
manifestement non officielles (covers, karaoké, tribute, etc.). Aucune donnée
de manche non révélée ne SHALL fuiter par ce chemin. Côté client, les
suggestions SHALL être demandées après 250 ms de debounce à partir de
2 caractères, mises en cache 5 minutes, et limitées à 6 résultats. Une question
d'artiste (champ unique) SHALL proposer des suggestions d'artistes ; une
question d'année ou d'œuvre (film/série/jeu/album) SHALL ne proposer aucune
suggestion. Une panne des catalogues SHALL être silencieuse et non bloquante
(liste masquée, état discret), la saisie libre et la validation tolérante
restant inchangées ; choisir une suggestion SHALL remplir le champ sans
soumettre la réponse.

#### Scenario: Suggestions artiste et titre pour un morceau
- **WHEN** un joueur tape au moins 2 caractères dans le champ Artiste ou Titre
  d'une question de morceau en mode écrit
- **THEN** une liste de suggestions issues du catalogue public s'affiche sous
  (ou au-dessus selon l'espace) le champ concerné, sans révéler la réponse de la
  manche ni envoyer de code de salle ou d'identifiant de manche à l'endpoint

#### Scenario: Sélection d'une suggestion sans envoi
- **WHEN** le joueur choisit une suggestion au clavier, au clic ou au tap
- **THEN** le champ est rempli avec la valeur du catalogue et la réponse n'est
  pas soumise automatiquement ; il peut encore la modifier ou valider le
  formulaire

#### Scenario: Catalogue indisponible
- **WHEN** les catalogues iTunes et Deezer échouent (ou l'endpoint répond 502)
- **THEN** la liste affiche un état discret « Suggestions indisponibles » sans
  bloquer la saisie libre ni la validation de la réponse

#### Scenario: Questions sans suggestions
- **WHEN** la question attend une année ou une œuvre (film, série, jeu, album)
- **THEN** aucun panneau de suggestions n'est ouvert et le champ reste une
  saisie libre

### Requirement: Partie automatique : pause et reprise en main par l'hôte
En partie automatique, l'enchaînement (révélation, manche suivante, fin de
partie) SHALL rester automatique et synchronisé entre l'hôte, les joueurs et
l'écran public. L'hôte SHALL pouvoir suspendre l'enchaînement en cours de manche
(pause/reprise) et reprendre la main à tout moment pendant le résultat pour
arrêter le décompte automatique et retrouver les contrôles manuels (« Manche
suivante », « Terminer la partie »), sans casser le déroulé manuel existant.

#### Scenario: Pause et reprise en partie automatique
- **WHEN** l'hôte met en pause pendant une manche automatique puis reprend
- **THEN** le minuteur et l'extrait sont gelés puis reprennent au même point et
  l'enchaînement automatique se poursuit

#### Scenario: Reprise en main pendant le décompte automatique
- **WHEN** l'hôte reprend la main pendant l'écran de résultat automatique
- **THEN** le décompte est annulé, les boutons manuels redeviennent visibles et
  l'hôte peut lancer la manche suivante ou terminer la partie

#### Scenario: Enchaînement automatique sans clic de validation
- **WHEN** une manche se termine en mode automatique (minuteur écoulé ou tous
  les joueurs ayant répondu)
- **THEN** la révélation puis la manche suivante (ou le podium) s'enchaînent
  sans clic de révélation supplémentaire, avec décompte visible côté joueurs
