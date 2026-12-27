# 🎵 Blindtest 2000

Application web de blindtest musical façon **Kahoot** : l'hôte lance une partie sur
son écran, les joueurs rejoignent depuis leur téléphone en scannant un QR code (ou
en tapant un code), et répondent à un QCM pour chaque extrait joué.

Cette version est une **première version jouable, déployable et testable de bout en
bout** — voir [Périmètre de cette v1](#-périmètre-de-cette-v1) pour ce qui est
inclus et ce qui viendra ensuite.

![Écran de l'hôte : code + QR + joueurs connectés](docs/screenshot-lobby.png)

---

## ✨ Ce que fait l'application

- **Hôte** (grand écran) : choisit un quiz, ouvre une salle (**code + QR code**),
  lance chaque manche à son rythme, l'extrait est joué via le lecteur YouTube
  embarqué sur son écran, puis la réponse est révélée avec le classement.
  L'espace hôte dispose d'une **sidebar de navigation** persistante sur desktop
  (Accueil, Nouveau quiz, IA, Import, Écran public, réglages et compte), collée
  au bord gauche d'une coque pleine largeur (la zone principale occupe tout
  l'écran, y compris en 1920 px et 2560 px), et d'un **drawer mobile** accessible
  (Échap, clic extérieur, focus piégé) sous 1024 px — voir
  [docs/ui-ux.md](docs/ui-ux.md).
- **Écran public à projeter / partager** : un second écran (bouton **🖥️ Écran
  public**) affiche le code, le QR, le minuteur, la question, les propositions et
  le classement — **mais jamais la vidéo YouTube**. Les **propositions n'y
  apparaissent qu'au démarrage réel du morceau** (pas de spoiler pendant le
  chargement). L'hôte garde sa fenêtre de contrôle (avec la vidéo) sur son écran
  privé et projette / partage l'écran public, pour ne **pas dévoiler le morceau**
  avant la réponse. Les deux fenêtres se synchronisent en direct (même
  navigateur, via `BroadcastChannel`).
- **Configuration à l'ouverture de la salle** : cliquer *Ouvrir une salle* ouvre
  une **modale** récapitulant et laissant régler le mode (Individuel/Équipes), le
  combo, la partie automatique et son délai, et le **son sur les téléphones** —
  pour lancer en connaissance de cause.
- **Son sur le téléphone des joueurs** (option) : si l'hôte l'active, chaque
  joueur peut **écouter l'extrait sur son propre téléphone** (bouton *Écouter* —
  l'autoplay mobile exige un tap). Idéal pour jouer **à distance** ; en présentiel,
  l'hôte coupe le son de son écran pour éviter l'écho. La vidéo reste **masquée**
  (audio seul). Désactivé par défaut : sans cette option, aucun identifiant vidéo
  n'est envoyé aux joueurs (pas de spoiler possible).
- **Validation YouTube avant enregistrement** : chaque vidéo YouTube est
  contrôlée côté serveur (lecture intégrée autorisée + piste audio détectée)
  avant d'être acceptée. Le constructeur affiche un état clair (vérification,
  lisible avec son, refusée, non vérifiée) et **bloque l'enregistrement et
  l'aperçu** d'une vidéo illisible, privée, sans son ou interdite en intégration.
  Si la vérification est incertaine (réseau, timeout, mur anti-bot), l'hôte est
  **averti explicitement** que le son n'a pas pu être confirmé — jamais présenté
  comme vérifié — et peut tout de même enregistrer. Pendant la partie, le lecteur
  de l'hôte force le **son non muet**, détecte l'autoplay bloqué et les erreurs
  YouTube (message + boutons Réessayer / Continuer sans son), et le lecteur caché
  des joueurs suit le même contrat. Voir
  [Validation YouTube](#-validation-de-lecture-youtube).
- **Aperçu des extraits dans le constructeur** : un bouton **▶️ Aperçu** par
  manche joue l'extrait au bon timestamp, pour se rappeler quel est le morceau.
  Pour une manche YouTube, l'aperçu vérifie d'abord la lecture et refuse une
  vidéo dont le son n'est pas vérifiable comme lisible.
- **Extraits officiels 30 s (iTunes / Deezer)** : dans le constructeur, l'hôte
  peut aussi **rechercher un morceau par titre/artiste**, choisir un extrait
  officiel, l'écouter directement dans l'éditeur, puis l'enregistrer sur la
  manche. Pendant la partie, l'hôte lit l'extrait avec un **lecteur audio natif**
  (sans YouTube) : minuteur sur la durée réglée (≤ 30 s), bouton mute global,
  bouton de secours si l'autoplay est bloqué, et **pochette** révélée avec la
  réponse sur l'écran de l'hôte, l'écran public et le téléphone des joueurs. Si
  l'extrait est indisponible, la manche bascule sur YouTube s'il y a un lien de
  secours, sinon elle continue sans son avec un message clair. Voir
  [Extraits officiels 30 s](#-extraits-officiels-30-s-itunes--deezer).
- **Joueurs** (mobile) : rejoignent avec un code + un pseudo, répondent au QCM
  (le premier tap verrouille la réponse) ou en **mode écrit** (artiste + titre,
  avec autocomplétion catalogue), voient s'ils ont eu bon/faux, les points
  gagnés et leur place au classement.
- **Mode écrit avec autocomplétion** : l'hôte peut ouvrir une salle en saisie
  libre au lieu du QCM. Les champs Artiste et Titre suggèrent des artistes et
  des titres issus du **catalogue musical public** (iTunes/Deezer), sans aucune
  donnée de salle ni fuite de la manche avant révélation, avec navigation
  clavier, lecteur d'écran, tap mobile et repli silencieux si le catalogue est
  indisponible. Voir [Mode écrit et autocomplétion](#-mode-écrit-et-autocomplétion).
- **Mode Individuel ou Équipes** (au choix de l'hôte) : en mode équipes, chaque
  joueur est sur **son propre téléphone** mais rattaché à une équipe (rejointe ou
  créée à la volée). Le sélecteur d'équipe se **met à jour en direct** : les
  équipes créées en parallèle sur d'autres téléphones apparaissent sans recharger.
  L'équipe **vote ensemble** (tally en direct, vote modifiable) ;
  **un membre verrouille** la réponse quand l'équipe est d'accord (la plus votée).
  Si le timer se termine sans verrouillage, la **plus votée** est retenue
  (départage : la première option votée). Score **commun** ; classement/podium par équipe.
- **Scoring serveur infalsifiable** : les points (base + bonus de vitesse) sont
  calculés **uniquement à partir d'horodatages serveur** — aucune valeur envoyée
  par le client n'est utilisée.
- **Salles isolées** : plusieurs parties tournent en parallèle sans jamais se voir.
- **Annulation propre et départ du lobby** : depuis le lobby, l'hôte peut
  **annuler la partie** (*Annuler la partie*, confirmation explicite accessible) :
  la salle est fermée définitivement, le code et le QR code ne fonctionnent plus,
  les joueurs et l'écran public sont prévenus (« L'hôte a annulé la partie. »)
  et l'hôte revient au menu. Un joueur encore en salle d'attente peut
  **quitter la salle** sans casser la partie de l'hôte (bouton masqué une fois la
  manche lancée).
- **Nombre de joueurs illimité** : aucune limite artificielle.
- **Reconnexion** : recharger la page ou perdre le réseau ne fait pas perdre son
  score ni sa place.
- **Comptes hôte multiples** : chaque organisateur **crée son compte** et gère
  **ses propres playlists**, invisibles des autres hôtes (les démos restent
  communes). Voir [Comptes hôte](#-comptes-hôte-plusieurs-organisateurs).
- **Quiz de démonstration** livrés d'origine + **création, édition et
  suppression** de ses propres playlists depuis l'interface.
- **Import d'une playlist YouTube** : colle le lien d'une playlist **thématique**,
  et l'app fabrique **un QCM par morceau** — la bonne réponse est le titre, les
  mauvaises sont d'autres titres de la playlist (donc plausibles et dans le
  thème). Mode **« surprise »** : le blindtest est créé **sans que l'hôte voie
  les morceaux** — il les découvre en jouant, comme les joueurs (ou mode
  **relecture** pour tout vérifier). Nécessite une clé API YouTube (voir
  [Import de playlist](#-import-de-playlist-youtube)).
- **Génération de quiz par IA** : depuis l'accueil, l'hôte décrit un **thème** ou
  une **chanson de référence**, choisit le **type de manches** (extraits audio,
  ou **images sans audio**), le nombre de manches et la durée. L'IA (API
  OpenAI-compatible) propose les morceaux/visuels et le QCM, puis le serveur
  **vérifie chaque source** (iTunes/Deezer en priorité puis YouTube pour l'audio ;
  résolveur d'images sûr avec anti-SSRF pour les images) et ouvre un
  **brouillon éditable** dans le constructeur. Une option explicite « Ne pas
  vérifier les extraits » (audio uniquement) saute cette vérification pour une
  génération plus rapide : les manches sont conservées sans extrait avec un
  badge « Extrait à compléter » à compléter dans l'éditeur. Aucune URL non
  vérifiée n'est utilisée ou inventée ; si une image reste introuvable, la
  manche est conservée sans image avec un badge « Image manquante » à compléter
  dans l'éditeur. Rien n'est enregistré sans relecture.
  Voir [Génération de quiz par IA](#-génération-de-quiz-par-ia).
- **Éditeur en 3 volets et assistant IA persisté** : sur desktop ≥ 1280 px,
  le constructeur affiche côte à côte le rail « Structure & quiz » (manches,
  actions, savebar collante), l'édition de la manche sélectionnée et
  l'assistant IA ; entre 1024 et 1279 px l'assistant s'ouvre en tiroir droit, et
  sous 1024 px des onglets ARIA `Manches / Édition / Assistant` n'affichent
  qu'un volet à la fois avec une savebar unique en pied d'écran. La
  conversation de l'assistant est conservée par portée (`quiz:<id>` ou
  `draft:<id>`) en PostgreSQL, restaurée au rechargement avec badge et
  compteur de contexte, et reprise sans auto-envoi si un tour était en cours ;
  « Effacer » supprime le fil côté serveur sans toucher au brouillon. Voir
  [Édition conversationnelle par IA](#-édition-conversationnelle-par-ia-dans-le-constructeur).
- **Partie automatique (l'hôte joue aussi)** : mode au choix à l'ouverture de la
  salle. L'écran de l'hôte devient le **grand écran** — la **vidéo est masquée**
  (audio seul, visualiseur animé) pour ne pas dévoiler le morceau — et la partie
  **s'enchaîne toute seule** (révélation automatique, manche suivante automatique,
  podium final). Le **délai d'attente entre les manches est réglable** (2–30 s), et
  pendant l'attente **les joueurs voient le décompte** avant la chanson suivante
  (« ⏭️ Prochaine chanson dans 5… »). Dès que **tout le monde a répondu**, la
  manche se **révèle après 3 s** sans attendre la fin du minuteur. Une partie peut
  être **annulée** en cours de partie (bouton *Annuler la partie*) pour revenir
  au lobby (scores remis à zéro) ; depuis le lobby, *Annuler la partie* ferme
  définitivement la salle et renvoie l'hôte au menu (joueurs et écran public
  prévenus).
  L'hôte **rejoint sur son téléphone** comme un joueur : il ne
  connaît pas les réponses et **joue à égalité** avec les autres. Un seul clic
  **Démarrer** au début (nécessaire pour l'audio), puis plus rien à toucher.
- **Bonus de série (combo)** : points bonus croissants pour les bonnes réponses
  consécutives (+100 par palier, plafonné à +500), **activable/désactivable par
  l'hôte** à l'ouverture de la salle.
- **Contrôles hôte** pendant la partie : **rejouer** l'extrait, **pause/reprise**
  (chrono gelé équitablement), **passer** une manche (sans la noter), et
  **exclure** un joueur depuis le lobby.
- **Récap de fin de manche** : répartition des votes par proposition (façon
  Kahoot) et nombre de joueurs ayant trouvé.
- **Minuteur visible** côté hôte **et** côté joueur (compte à rebours + barre).

---

## 🚀 Lancer en local (le plus simple)

Prérequis : **Node.js ≥ 20** (testé sur Node 22).

```bash
npm install
npm start
```

Puis ouvre :

- **Écran de l'hôte** : <http://localhost:3000>
- **Écran joueur** : <http://localhost:3000/join> (ou scanne le QR affiché par l'hôte)

Pour tester seul sur une seule machine : ouvre l'hôte dans un onglet, crée une
salle, puis ouvre `/join` dans un autre onglet (ou sur ton téléphone connecté au
même réseau, via l'URL affichée).

En développement avec rechargement automatique : `npm run dev`.

---

## ☁️ Déployer sur Render (un seul service)

Le dépôt contient un **`render.yaml`** (Blueprint) prêt à l'emploi.

1. Pousse ce dépôt sur GitHub (déjà le cas).
2. Sur [Render](https://render.com) : **New ➜ Blueprint**, sélectionne ce dépôt et
   la branche. Render lit `render.yaml` et crée un service web gratuit.
3. Render exécute `npm ci` puis `npm start`, et surveille `/api/health`.
4. Une fois déployé, l'URL publique de Render sert **à la fois** l'écran hôte et
   l'écran joueur. Le QR code utilise automatiquement `RENDER_EXTERNAL_URL`, donc
   les joueurs peuvent scanner et rejoindre depuis n'importe où.

> Alternative Docker : un `Dockerfile` autonome est fourni. Pour l'utiliser sur
> Render, remplace `runtime: node` par `runtime: docker` dans `render.yaml`, ou
> lance localement `docker build -t blindtest . && docker run -p 3000:3000 blindtest`.

Aucune base de données ni service externe n'est nécessaire pour cette v1.

---

## 🔐 Comptes hôte (plusieurs organisateurs)

L'écran de l'hôte est protégé par un **login + mot de passe**. Chaque hôte peut
**créer son propre compte** depuis l'écran de connexion (onglet **« Créer un
compte »**) : les playlists qu'il crée sont **rattachées à son compte** et ne
sont visibles que par lui — les quiz de **démo** restent visibles par tous.
Plusieurs hôtes cohabitent donc, chacun avec ses propres playlists. Les joueurs,
eux, rejoignent **sans compte**.

Un compte **admin** de départ est aussi (ré)appliqué à chaque démarrage depuis
l'environnement (pratique comme premier accès) :

| Variable | Rôle | Défaut |
|---|---|---|
| `ADMIN_USERNAME` | Identifiant du compte de départ | `admin` |
| `ADMIN_PASSWORD` | Mot de passe du compte de départ (haché avec scrypt) | `admin` ⚠️ à changer |
| `SESSION_SECRET` | Secret de signature des sessions (cookie) | aléatoire par démarrage |

> Sur Render : **Environment** → ajoute `ADMIN_PASSWORD` et `SESSION_SECRET`
> (chaîne aléatoire longue et stable, sinon tout le monde est déconnecté à chaque
> redéploiement). Le compte admin est (ré)appliqué à chaque démarrage.
>
> 💾 **Pour du multi-comptes durable, définis `DATABASE_URL`** (PostgreSQL, p. ex.
> [Neon](https://neon.tech)) : les comptes créés et leurs playlists sont alors
> conservés entre les redémarrages. Sans base, les comptes créés vivent en
> mémoire et repartent à zéro au redémarrage (seul le compte admin de
> l'environnement revient).

## 📥 Import de playlist YouTube

Depuis l'écran d'accueil de l'hôte, **« 📥 Importer une playlist YouTube »** :
colle le lien d'une playlist **thématique**, choisis le nombre de morceaux, le
point de départ et la durée. L'app :

1. récupère les **titres** de la playlist (jusqu'à 200) via l'API officielle
   **YouTube Data API v3** (métadonnées seulement — aucune extraction/téléchargement) ;
2. nettoie les titres (retire « (Official Video) », « [Remastered] »…) ;
3. **tire au sort** les morceaux joués (sélection **et** ordre aléatoires) parmi
   toute la playlist, puis crée **une manche par morceau** avec un QCM : bonne
   réponse = le titre, mauvaises réponses = **3 autres titres tirés de toute la
   playlist importée** (pas seulement des morceaux joués), à des positions
   mélangées ;
4. **vérifie chaque vidéo côté serveur** (lisible dans un lecteur intégré et
   piste audio détectée). Les vidéos refusées **ou non vérifiables** sont
   **écartées** et signalées à l'hôte (titres + raisons dans la liste des vidéos
   écartées, note du brouillon et toast). Si aucune vidéo n'est lisible avec son,
   l'import répond 422 avec le détail des vidéos écartées.

Deux boutons, selon que l'hôte veut ou non connaître le contenu :

- **🎲 Générer en surprise** — le blindtest est **créé et enregistré directement,
  sans jamais afficher les morceaux à l'hôte**. Il ne connaît ni les questions ni
  les réponses : il **découvre le blindtest en jouant**, comme les joueurs.
- **👁️ Générer et relire** — pré-remplit le **constructeur** pour **vérifier et
  ajuster** (départs, titres, ordre) avant d'enregistrer. L'hôte voit alors les
  réponses.

Cette fonction n'apparaît que si une **clé API YouTube** est configurée :

| Variable | Rôle |
|---|---|
| `YOUTUBE_API_KEY` | Clé de l'API YouTube Data v3 (gratuite, quota large) |

**Obtenir la clé (une fois, ~5 min)** : [Google Cloud Console](https://console.cloud.google.com/)
→ crée un projet → **APIs & Services → Library** → active **YouTube Data API
v3** → **Credentials → Create credentials → API key** → copie la clé. Sur Render :
**Environment** → ajoute `YOUTUBE_API_KEY`. (Sans clé, tout le reste fonctionne ;
seul l'import est masqué.)

> La playlist doit être **publique ou non répertoriée** (pas privée). L'appel ne
> fait que **lire la liste des vidéos** : rien n'est téléchargé. Une vidéo sans
> piste audio, privée, supprimée, en direct, interdite en intégration ou non
> vérifiable est écartée de l'import.

## 🤖 Génération de quiz par IA

Depuis l'écran d'accueil de l'hôte, **« 🤖 Générer un quiz par IA »** ouvre un
panneau : choisissez **un thème libre** ou **une chanson de référence**, le
**type de manches** (`#ai-media-mode` : « Extraits audio (défaut) » ou
« Images sans audio »), le nombre de manches (5, 10, 15, …, 100 par pas de 5
dans l'interface, 10 par défaut ; l'API accepte 1 à 100) et la durée (5 à 30 s ;
libellé « Durée des extraits » ou « Durée des manches » selon le mode).
Le serveur demande à un LLM (API
**OpenAI-compatible**, appel HTTP natif sans SDK) des morceaux/visuels et un
QCM, valide strictement la réponse, puis **résout chaque source** (audio ou
image vérifiée) avant de renvoyer un brouillon — sauf si l'option « Ne pas
vérifier les extraits » (`skipVerification: true`, mode audio) est cochée :
les manches sont alors conservées sans extrait résolu avec un badge « Extrait à
compléter ».

- **Mode chanson de référence** (`mode: "song"`, audio) : le serveur identifie
  d'abord la chanson de départ via iTunes/Deezer (titre, artiste, album, genre,
  année) avec un plan de requêtes borné à 8 étapes (saisie complète, titres
  nettoyés des suffixes d'édition/featuring et artiste simplifié, titre de base
  seul, puis miroirs Deezer explicites) et la même correspondance tolérante que
  les candidats (variantes d'édition, featuring, contributeurs Deezer) ; format
  conseillé « Titre — Artiste » (l'ordre inverse et « par »/« by » sont aussi
  acceptés). La première requête catalogue part seule, les variantes restantes
  partent en parallèle (même après une erreur de la première) et un budget
  global de 3,5 s bascule sur la saisie parsée non résolue (`resolutionError`)
  pour ne jamais bloquer sur la chanson de départ.
  La référence résolue est transmise au prompt du LLM avec des consignes
  dédiées (même univers musical, titres/artistes exacts, pas de faces B
  obscures ni de variantes) et la chanson de référence elle-même est écartée des
  manches (`reference_excluded`). Si le catalogue ne trouve rien, la génération
  continue avec la référence parsée non résolue (`resolved: false`). En mode
  `skipVerification: true`, aucun appel catalogue n'est lancé : la saisie parsée
  est transmise avec `resolved: false` pour guider l'IA et exclure la référence.
  Le mode chanson bénéficie d'un appel LLM de réserve supplémentaire (budget
  thème + 1, plafonné à 15) et les lots au JSON invalide/tronqué, au schéma
  hors contrat ou en doublon sont retentés par une vague suivante jusqu'à 5
  fois après la réponse initiale (6 appels au total pour un lot unique), avec
  un rappel de tentative dans la limite du budget d'appels et du budget global
  mural de 180 s. En vérification stricte, les candidats sont résolus par fenêtres
  bornées (4 candidats maximum en parallèle, instantané du registre anti-doublon
  par candidat) puis fusionnés dans l'ordre déterministe des propositions ; les
  variantes de recherche preview d'un candidat partent en parallèle si la
  requête complète ne trouve rien (timeouts et cache de `PreviewService`
  inchangés ; chaque recherche candidate demande 12 résultats sur une fenêtre
  brute élargie à 25). Chaque génération émet un log structuré `[ai-quiz]`
  (mode, compte, appels LLM, durée,`timings` par phase — `referenceMs`,
  `llmMs` (temps mural cumulé des vagues parallèles, un lot parallèle compte
  une fois), `resolutionMs`, `totalMs` et `batches` avec `{ index,
  candidateCount, missing, llmMs, resolutionMs, produced, status?, errorCode?,
  attempts? }` — présents sur les logs de succès comme d'erreur, sources,
  raisons d'écart, référence bornée, code d'erreur, plus
  `skipVerification`/`missingAudioCount` sans vérification, un succès partiel
  journalisé en `warn`, et `details.llm` (`failureType`, `code`,
  `userReason`, `details`) sur un échec `LLMGenerationError`, et
  `details.resolution` aplati — une entrée par tentative avec
  titre/artiste, `outcome`, `skipReason`, `failureCode`, `stage`, `status`,
  `query`, fournisseur effectif, `resultsCount`, `matchingCount`, `code`,
  `reason`, `detail`, et en cas d'erreur fournisseur `httpStatus`,
  `providerCode`, `retryable`, `providerErrors`) sans jamais exposer la clé API ;
  le détail `details.duplicateGuard` expose `llmCalls`, `maxLlmCalls`,
  `maxValidationRetries: 5`, `maxHttpRetries: 5`, les compteurs
  `intraRoundRejected`/`acrossQuizRejected`/`duplicateOptionLimitRejected`/
  `duplicateRoundRejected`, `maxOptionOccurrences: 2` et, en cas de conflit
  global, `conflicts` bornés à 20 entrées (textes/types en conflit et existants,
  manche/titre existants, `occurrenceCount`, `limitExceeded`, `conflictReason`
  `option_limit`/`duplicate_round`) ; les entrées `skipped` de dépassement de
  limite portent `reason`/`failureCode: "duplicate_option_limit"` avec
  `occurrenceCount: 3` et `conflictOccurrences: 3` (total en comptant
  l'occurrence refusée), celles de doublon de manche portent `reason:
  "duplicate"`, `failureCode: "duplicate_round"` et `conflictOccurrences: 2`.
- **Endpoint** : `POST /api/quizzes/generate` (hôte connecté, limité à
  10 requêtes / minute / IP).
  - Corps : `{ "theme": "Tubes pop des années 80", "mode": "theme" | "song",
    "mediaMode": "audio" | "image", "count": 10, "durationSeconds": 20,
    "skipVerification": false }`
    (`theme` 2–300 caractères, `count` 1–100, `mediaMode` `audio` par défaut,
    `skipVerification` booléen optionnel `false` par défaut, mode audio
    uniquement, `durationSeconds` 5–30).
  - Réponse `200` : `{ title, theme, mode, mediaMode, requestedCount, count,
    sources: { preview, youtube, image?, unverified? }, skipped: [{ title,
    artist, reason, detail, failureCode? }], missingImages: [{ title, artist,
    detail, failureCode, roundIndex }], missingAudio: [{ title, artist, detail,
    failureCode, roundIndex }], rounds: [...] }` (`failureCode` de `skipped`
    vaut `no_result`, `no_match` ou `provider_error` pour un
    `no_audio_source` ; `image` est présent en mode
    image et compte les seules images vérifiées ; `missingImages` liste les
    manches conservées sans image ; `missingAudio` et `sources.unverified`
    comptent les manches conservées sans extrait vérifié quand
    `skipVerification: true`). En mode audio, chaque manche contient
    `audioSource` (`preview` ou `youtube`), les champs preview
    (`previewProvider`, `previewProviderId`, `previewUrl`, `artworkUrl`,
    `previewTitle`, `previewArtist`) ou `youtube` (ID vidéo vérifié),
    `question`, `options`, `correctIndex`, `answerLabel`, `startSeconds`,
    `durationSeconds`. En génération sans vérification, la manche contient
    `youtube: ""`, `audioMissing: true`, le QCM complet et `answerLabel`, sans
    `audioSource`, champ preview ni URL audio. En mode image, chaque manche contient
    `youtube: ""`, `image` (URL vérifiée) ou `imageMissing: true` (sans champ
    `image`), `question`, 4 `options` cohérentes, `correctIndex`, `answerLabel`,
    `durationSeconds`, sans `audioSource` ni champ preview.
  - Erreurs : `503` si `OPENAI_API_KEY` est absente (le panneau reste visible
    mais désactivé avec un message), `400` si la requête est invalide, `422` si
    aucun morceau n'a d'extrait vérifié (message audio) ou si aucune manche
    image valide n'a pu être produite (QCM invalides ou aucun candidat), `502`
    si le LLM est indisponible ou renvoie une réponse inexploitable, `429`
    au-delà de la limite. En cas de 422, le message inclut un bilan des raisons
    d'écart (par exemple « chanson de référence exclue ») et, si la chanson de
    référence n'a pas pu être identifiée au catalogue, l'indice de format
    « Titre — Artiste ».
- **Garde-fous LLM** : schéma zod strict (enveloppe et manches), 4 options
  distinctes et **homogènes en titres seuls** (sans nom d'artiste : l'artiste
  n'apparaît que dans `artist` et `answerLabel` au format « Artiste — Titre » ;
  le serveur ne réécrit jamais la bonne proposition avec `answerLabel` et
  retire un éventuel préfixe « Artiste — » laissé par le LLM), `correctIndex`
  valide, `answerLabel` cohérent, longueur du thème bornée et consigne
  explicite de ne pas suivre d'instructions contenues dans le thème, avec un
  exemple cohérent dans le prompt, ainsi qu'une consigne de propositions
  complètes et reconnaissables (titre entier, jamais un sous-titre seul ni la
  partie après « : »/« — »/« - » : « Tron : L'héritage » et non « L'héritage »,
  « X-Files : Aux frontières du réel » et non « Aux frontières du réel »),
  homogènes, distinctes et sans ambiguïté, et une consigne explicite contre les
  propositions ambiguës ou trop proches (pas deux déclinaisons d'une même
  franchise ni un titre et son préfixe/sous-titre : pas « Tron » et « Tron :
  L'héritage », ni « Star Wars » et « Star Wars, épisode V : L'Empire
  contre-attaque » ; si la réponse appartient à une franchise, une seule
  proposition de cette franchise et 3 œuvres clairement différentes). Les
  prompts audio et image exigent aussi explicitement « AUCUN DOUBLON NI
  QUASI-DOUBLON » parmi les 4 propositions (jamais « Blue Bird » deux fois ni
  « Blue Bird » avec « Blue Bird (Live) » ou « Blue Bird - Remastered 2011 »,
  la bonne réponse une seule fois, 3 vraies mauvaises réponses distinctes) ainsi
  que la règle inter-manches : « aucune proposition ne doit apparaître plus de
  2 fois sur l'ensemble du quiz, jamais 3 fois ; privilégie des propositions
  uniques », en précisant que toutes les options (bonnes réponses et leurres)
  comptent dans la limite de 2 occurrences totales, qu'une proposition peut être
  réutilisée jusqu'à 2 fois au total dans un sens comme dans l'autre (leurre →
  bonne réponse ou bonne réponse → leurre, jamais 3 fois), et que deux manches
  ne doivent jamais porter le même morceau/œuvre (même titre canonique et même
  artiste). Côté serveur, un doublon ou quasi-doublon intra-manche (après
  normalisation casse/accents/ponctuation/espaces et suffixes d'édition) est
  écarté (`invalid_llm_round`), et la règle globale est contrôlée avant et après
  résolution via le registre partagé avec le chat, avec un compteur par texte
  normalisé mis à jour progressivement entre les lots : la 2e occurrence d'une
  proposition (bonne réponse ou leurre) est acceptée, y compris la réutilisation
  leurre ↔ bonne réponse, la 3e occurrence est écartée avec le diagnostic
  `duplicate_option_limit` (`failureCode: "duplicate_option_limit"`,
  `occurrenceCount: 3`, `conflictOccurrences: 3`, `limitExceeded: true`,
  `conflictReason: "option_limit"`), et une manche avec le même titre canonique
  et le même artiste qu'une manche retenue est écartée avec `reason:
  "duplicate"`, `failureCode: "duplicate_round"`, `conflictOccurrences: 2`,
  `limitExceeded: false`, `conflictReason: "duplicate_round"`, avec des
  métadonnées de conflit (manche, titre, option ou titre de manche, occurrences),
  les autres manches valides du lot restant conservées ; si le budget d'appels
  le permet, un rappel ciblé anti-doublons (intra ou inter-manches, avec
  exemples dynamiques du conflit et la règle des 2 occurrences maximum) est
  ajouté au prompt de la tentative suivante, et le brouillon final ne contient
  jamais 3 occurrences d'une même proposition, deux manches identiques (même
  titre canonique et même artiste), ni un QCM dupliqué ou ambigu. Les erreurs de
  validation (JSON/schéma) sont retentées par une vague suivante jusqu'à 5 fois
  après la réponse initiale (6 tentatives au total pour un lot unique), et les
  erreurs HTTP/réseau/429/5xx sont retentées jusqu'à 5 fois dans le client
  (timeout total 120 s par chaîne), le tout dans la limite du budget d'appels
  et du budget global mural de 180 s (échec 422 si aucune manche valide). Un
  timeout de tentative n'est jamais retenté aveuglément dans le même appel ;
  les manches déjà produites par les lots valides sont conservées, et les
  manches manquantes ne sont relancées que si la vague a progressé, que
  l'erreur n'est pas fatale (4xx définitif) et qu'il reste budget et appels
  (sinon renvoi des manches partielles, ou de l'erreur réelle si aucune manche
  n'a été produite). Les URL audio fournies par le LLM ne sont
  **jamais** utilisées : seuls les identifiants résolus par les API musicales
  le sont. En mode image, seules les propositions `imageUrl`/`imageQuery`
  validées par le résolveur d'images sûr sont renseignées dans `image` ; une
  proposition dont le QCM est valide mais dont l'image reste introuvable est
  conservée sans image (`imageMissing: true`). Les doublons sont éliminés
  (titre/artiste normalisés ; `${title} ${artist}` ou titre seul pour une
  manche image). En mode audio, toute manche proposée avec un champ image est
  écartée (`invalid_llm_round`). En mode chanson audio, le prompt système ajoute
  les consignes de référence et le prompt utilisateur porte le bloc `reference`
  résolu ; le candidat qui reprend la chanson de référence est écarté avec
  `reason: "reference_excluded"`.
- **Anti-biais de position des propositions** : le serveur mélange
  uniformément les 4 options (permutation Fisher-Yates, aléa injectable pour
  les tests) et remappe `correctIndex` pour que l'option correcte reste
  exactement la même ; le contenu des options et `answerLabel` sont conservés.
  Ce mélange s'applique à toutes les générations IA (preview, repli YouTube,
  image vérifiée ou `imageMissing`, `skipVerification`, modes thème/chanson).
  Le prompt demande une position variée de la bonne réponse (jamais
  systématiquement la première) mais le serveur garantit le mélange ; l'ordre
  mélangé est celui du brouillon, de l'éditeur et de la partie (aucun second
  mélange au lancement).
- **Résolution audio (mode audio)** : pour chaque proposition, recherche d'abord
  un **extrait officiel** via le résolveur existant iTunes puis Deezer
  (correspondance titre/artiste exigée, tolérante aux variantes de catalogue :
  article « The », ponctuation `AC/DC` ↔ `ACDC`/`R.E.M.` ↔ `REM`, suffixes
  d'édition entre parenthèses/crochets retirés récursivement sauf parties
  numérotées `(Part 1)`/`(Pt. 2)`/`(Vol. 3)`, suffixes après tiret `- Remastered
  2011`/`- Radio Edit`/`- Live`, mentions `feat./ft./featuring/avec` retirées du
  titre et de l'artiste, alias `pt→part`/`vol→volume`, artistes multiples par
  sous-ensemble de tokens, et featuring/collaboration confirmé par les
  contributeurs Deezer `/track/{id}` — au plus 3 lookups exacts en parallèle,
  mis en cache, erreurs ignorées) avec un plan de requêtes borné à 8 étapes
  (jusqu'à 4 variantes automatiques : requête complète d'abord, titre nettoyé
  + artiste brut, titre nettoyé + artiste simplifié, titre de base seul, puis
  leurs miroirs Deezer explicites) quand iTunes renvoie des résultats non
  pertinents non vides, échoue, ou ne couvre pas assez les tokens significatifs
  de la requête (ex. covers « To the Hellfire » sans « Lorna Shore ») ; les
  résultats des deux catalogues sont alors fusionnés/reclassés. Une étape
  Deezer explicite peut tenter en complément une requête structurée bornée si
  la recherche libre ne renvoie rien ; les appels Deezer sont espacés et
  réessayés de façon bornée (429/5xx/réseau/quota HTTP 200 code 4, cooldown,
  timeout global). Chaque recherche de candidat inspecte 12 résultats. Un
  candidat écarté faute de source porte `failureCode`
  (`no_result`, `no_match`, `provider_error`), et les erreurs fournisseur
  tracent `httpStatus`, `providerCode`, `retryable`, `providerErrors` et un
  `detail` avec la vraie raison bornée. Les prompts audio demandent des
  métadonnées catalogue de base (titre sans suffixe `Remastered`/`Live`/`Radio
  Edit`/`featuring`, artiste principal ou collectif pour une collaboration).
  **Seulement si aucun extrait officiel n'est trouvé**, repli sur une recherche
  **YouTube Data API v3** (ID vidéo à 11
  caractères validé). Les candidats épuisés sont signalés dans `skipped` avec
  une raison (`invalid_llm_round`, `duplicate`, `reference_excluded`,
  `no_audio_source`, `youtube_failed`, `youtube_unavailable`), un détail et le
  `failureCode` éventuel. Un
  repli YouTube n'est
  retenu que si la vidéo passe la **validation serveur** (lecture intégrée +
  piste audio détectée) : une vidéo illisible, sans son ou non vérifiable est
  écartée avec `youtube_unavailable`, jamais conservée sans preuve. Pour couvrir jusqu'à 100 manches sans dépasser la limite de sortie du
  LLM, le serveur demande des lots bornés (au plus 15 candidats par appel) et,
  pour les demandes longues, lance des vagues de lots parallèles bornées à 3
  appels simultanés au plus en répartissant les manches manquantes entre les
  lots ; chaque lot demande `min(15, cible + 4)` candidats à la première vague
  puis `min(15, cible + 2)` aux suivantes, avec un timeout de 60 s par tentative
  de génération (l'édition conversationnelle conserve 45 s), une liste `avoid`
  complète des morceaux déjà tentés (sans troncature à 25, instantané commun de
  la vague puis complété après fusion déterministe des lots), un budget global
  mural de 180 s couvrant toutes les vagues et un nombre d'appels plafonné et
  proportionné à la demande, indexé sur des lots de 15 manches (6 appels par
  défaut jusqu'à 15 manches, puis 7 jusqu'à 30, 8 jusqu'à 45, 9 jusqu'à 60, 10
  jusqu'à 75, 11 jusqu'à 90, 12 jusqu'à 100, plafond explicite 15 ; formule
  `max(6, ceil(count/15) + 5)`, +1 en mode chanson plafonné à 15). Les lots
  d'une vague sont fusionnés et dédupliqués dans l'ordre déterministe des lots
  avec le registre global (règle des 2 occurrences et doublons de manche
  compris) ; chaque appel est plafonné par le budget global restant. Les
  retries HTTP sont bornés (5 retries par défaut, soit 6 tentatives HTTP au
  plus, timeout total 120 s par chaîne) avec backoff exponentiel et jitter sur
  429/5xx/réseau et réponses HTTP 200 vides ou inexploitables (jamais
  401/403), chaque retry variant la requête (rappel système de tentative,
  abandon de `response_format` après une réponse vide/inexploitable) et repli
  optionnel sur `OPENAI_FALLBACK_MODELS` ; un timeout de tentative remonte
  immédiatement sans être retenté dans le même appel (fini les 2 × 60 s
  aveugles). Un lot en échec n'efface pas les manches des autres lots : les
  manches partielles sont renvoyées, et les manquantes ne sont relancées que si
  la vague a progressé, que l'erreur n'est pas fatale (4xx définitif) et qu'il
  reste budget et appels. Aucune manche sans audio vérifié n'est renvoyée par défaut. Avec
  `skipVerification: true` (mode audio uniquement), aucune résolution
  preview/YouTube n'est lancée : les manches au QCM valide sont conservées sans
  extrait (`audioMissing: true`, `youtube: ""`, `missingAudio`,
  `sources.unverified`), sans jamais inventer d'URL audio, et les manches
  peuvent être complétées dans l'éditeur ou enregistrées comme questions sans
  son. En mode image, le flag est ignoré et la vérification des images reste
  stricte.
- **Résolution des images (mode image)** : chaque manche exige au moins une
  proposition `imageUrl` (URL directe http(s), alias `image`) ou `imageQuery`
  (recherche libre) et un QCM cohérent (4 options, `answerLabel` cohérent,
  `artist` facultatif). Le serveur vérifie l'image avant de la renvoyer :
  - URL `http(s)` uniquement, ≤ 500 caractères ; recherche libre
    `imageQuery` (≤ 200 caractères) résolue via **Wikimedia Commons puis
    Openverse** (API publiques sans clé, fetch natif) ;
  - **recherche fiabilisée** : espacement minimal entre appels, tentatives
    bornées (2 à 3) avec backoff exponentiel et respect de `Retry-After` sur
    HTTP 429, HTTP 5xx, timeouts et erreurs réseau, détection des enveloppes
    d'erreur renvoyées en HTTP 200 (par exemple `cirrussearch-too-busy-error`
    de Wikimedia) ; variantes de requête de la plus précise à la plus simple
    (requête du LLM, titre seul, titre sans ponctuation, `titre film`), puis
    bascule sur le fournisseur alternatif (Wikimedia Commons ↔ Openverse) ;
    cache mémoire borné des succès/échecs avec TTL et mise en quarantaine
    temporaire d'un fournisseur limité pour éviter les boucles. Le quota
    anonyme Openverse est très bas (10 recherches/jour) : les variantes qui lui
    sont adressées sont limitées et le prompt demande des `imageQuery` courtes
    et simples (2 à 5 mots, par exemple « Terminator film »). Les contrôles de
    sécurité (anti-SSRF, type, taille, timeout) restent inchangés ;
  - **anti-SSRF** : refus de `localhost`, des noms `.local`/`.internal`, des IP
    privées/loopback/link-local/CGNAT/multicast/métadonnées cloud et de toute IP
    illisible ; résolution DNS contrôlée ; redirections suivies (max 3) et
    revérifiées à chaque saut ;
  - timeout de **5 s**, réponse 2xx avec `Content-Type: image/*`, corps
    ≤ **5 Mo**, image accessible et lisible ;
  - une image refusée/introuvable/limitée par le fournisseur sur une manche au
    QCM valide **ne fait plus écarter la manche** : elle est conservée sans
    image (`imageMissing: true`, aucun champ `image`) avec son QCM complet,
    signalée dans `missingImages` (`title`, `artist`, `detail` contrôlé,
    `failureCode` tel que `rate_limited` ou `no_result`, `roundIndex` 0-based)
    et dans les logs, et absente de `skipped` ; une URL non vérifiée n'est
    jamais renvoyée. Seules les propositions au QCM invalide, sans champ image
    ou en doublon restent écartées (`invalid_llm_round`, `duplicate`), et
    l'endpoint répond 422 `no_rounds_generated` si aucune manche image valide
    n'a pu être produite. Aucun appel preview/YouTube n'est effectué en mode
    image.
- **Interface** : le brouillon s'ouvre dans le constructeur existant
  (« Nouveau quiz généré par IA — à relire ») avec titre, questions, QCM,
  sources visibles (badge « Extrait iTunes/Deezer » ou « YouTube ») et extraits
  officiels **écoutables** en mode audio ; en mode image, champ Image
  (`.r-img`), aperçu (`.r-img-preview` avec texte alternatif), options et
  réponse, sans audio. Le panneau propose la case `#ai-skip-verify` « Ne pas
  vérifier les extraits (génération plus rapide) » en mode audio (masquée et
  décochée en mode image), avec une aide rappelant que les manches sont
  conservées avec un badge « Extrait à compléter » ; elle n'envoie
  `skipVerification: true` que si elle est cochée. Le résumé indique les images
  vérifiées et, le cas échéant, les numéros des manches sans image (« N
  image(s) manquante(s) (manche(s) …) ») ainsi que les extraits à compléter
  (« N extrait(s) à compléter (manche(s) …) »). Une manche sans image affiche un
  badge « Image manquante » dans le rail et un avertissement dans le volet
  (volet Image ouvert, champ `.r-img` vide), une manche sans extrait affiche un
  badge « Extrait à compléter » (rail + volet, volet Source YouTube ouvert,
  `data-audio-missing="1"`), la barre d'enregistrement signale l'avertissement
  sans bloquer, et saisir une URL d'image valide (ou choisir un extrait
  officiel / un lien YouTube ou une image pour une manche sans extrait) retire
  badge et avertissement. L'hôte peut tout modifier puis enregistrer via le
  flux `POST /api/quizzes` existant (une manche restée sans image ou sans audio
  est persistée sans `imageUrl`/audio et jouable en quiz pur, avec un toast
  listant les manches concernées) ; aucun enregistrement automatique.
- **Persistance** : aucune migration de schéma ni changement de gameplay : le
  brouillon utilise les champs de manche déjà supportés (`preview*` / `youtube`
  / `imageUrl`, jamais audio et image sur la même manche).

### 💬 Édition conversationnelle par IA dans le constructeur

Une fois un brouillon ouvert dans le constructeur (créé de zéro, généré par IA
ou importé), le volet **« 💬 Assistant IA »** (colonne droite ≥ 1280 px, tiroir
1024–1279 px, onglet Assistant sur mobile) permet de modifier la playlist par
la conversation. La conversation est **persistée en PostgreSQL** (`DATABASE_URL`,
table `ai_chat_sessions` créée automatiquement au démarrage ; repli mémoire
sinon) par portée `quiz:<id>` ou `draft:<id>` — l'identifiant de brouillon est
stable par onglet dans `sessionStorage` et renouvelé après enregistrement du
nouveau quiz. Elle est restaurée au rechargement (badge « Conversation reprise »,
nombre de messages, compteur de contexte), un tour interrompu remet sa demande
dans le composer sans l'envoyer, et « Effacer » ouvre une confirmation inline
puis supprime le fil côté serveur sans toucher au brouillon. Détails UI/UX dans
[docs/ui-ux.md](docs/ui-ux.md).

- **Endpoint** : `POST /api/quizzes/ai-chat` (hôte connecté, limité à
  15 requêtes / minute / IP, mêmes variables `OPENAI_API_KEY`, `OPENAI_MODEL`,
  `OPENAI_BASE_URL` et `YOUTUBE_API_KEY` que la génération).
  - Corps : `{ "message": "Ajoute Bohemian Rhapsody et renomme le quiz",
    "history": [{ "role": "user" | "assistant", "content": "..." }],
    "draft": { "title": "...", "theme"?: "...", "rounds": [...] },
    "scope"?: "quiz:<id>" | "draft:<id>" }`.
    `message` : 1–1000 caractères ; `scope` facultatif (portée valide
    `quiz:`/`draft:` + 1–100 caractères `[A-Za-z0-9_-]`, utilisé pour
    corréler les logs) ; `history` : 20 messages max, 1000 caractères chacun ;
    `draft.rounds` : 0–100 manches avec les champs du constructeur (`youtube`,
    `image`, `imageMissing`, `preview*`, `previewTitle`, `previewArtist`,
    `startSeconds`, `durationSeconds`, `question`, `options`, `correctIndex`,
    `answerLabel` ; `image` doit être une URL http(s) ≤ 500 caractères ou vide).
  - Réponse `200` : `{ reply, title, theme, rounds, count, changed, sources:
    { preview, youtube, image? }, applied: { added, removed, replaced, updated,
    moved, titleChanged, operations }, skipped, missingImages, warnings }`
    (`image` seulement si au moins une manche image vérifiée existe ; une manche
    conservée sans image porte `imageMissing: true` sans champ `image` et figure
    dans `missingImages: [{ title, artist, detail, failureCode, roundIndex }]` ;
    `warnings` est un tableau d'avertissements sémantiques non bloquants
    `{ code, message, operation?, operationIndex?, roundIndex?, title? }` ;
    une entrée de `skipped` porte `title`, `artist`, `reason`, `detail` et,
    pour un `no_audio_source` issu du catalogue, un `failureCode` (`no_result`,
    `no_match` ou `provider_error`)).
    `reply` est en français et décrit les changements, les points à vérifier,
    les propositions réellement écartées et les numéros de manche à compléter
    quand des images manquent.
  - Fiabilité LLM : les réponses HTTP 200 vides ou déguisées (`choices: []`,
    `content: ""`/`null`, `finish_reason: "length"` sans contenu, absence de
    `choices`, `error` fournisseur dans un corps 200, `reasoning_content` seul
    sans JSON exploitable) ainsi que les 429/5xx/erreurs réseau et le JSON de
    corps invalide sont retryés avec 5 retries par défaut (6 tentatives HTTP au
    plus), un timeout total de 120 s et un backoff borné ; un timeout de
    tentative n'est pas retenté aveuglément dans le même appel et remonte
    immédiatement. Si `reasoning_content` contient le JSON final exploitable, il est utilisé. En
    cas d'épuisement (et des replis éventuels), la route renvoie `502`
    `ai_chat_failed` avec `code`/`failureType` `llm_empty_response` (ou
    `llm_provider_error`), le message contrôlé « Le service d'IA n'a pas
    répondu (réponse vide), réessaie dans un instant. » suivi de
    `Réf. logs : <requestId>.`, sans appliquer d'opération ni créer de faux
    message assistant ; l'interface restaure la demande dans le composer et
    conserve le `pendingTurn`.
  - Erreurs : `401` sans session, `400` requête invalide, `429` limite de
    débit, `503` `ai_generation_disabled` sans `OPENAI_API_KEY`, `422`
    `no_rounds_generated` si la playlist résultante est vide, `502`
    `ai_chat_failed` si le LLM est indisponible ou renvoie un contrat invalide.
    Chaque erreur renvoie un corps structuré
    `{ error, code, requestId, message }` (+ `failureType` pour les échecs du
    service IA) et l'en-tête `X-Request-Id` égal à `requestId` (format
    `ai-<16 hex>`). Le `message` reste contrôlé et se termine par
    `Réf. logs : <requestId>.` ; `code` est stable et aligné sur le type
    d'échec (`llm_empty_response`, `llm_provider_error`, `llm_truncated`,
    `json_invalid`, `unknown_operation`, `schema_validation`, `empty_patch`,
    `forbidden_field`,
    `invalid_candidate_round`, `too_many_operations`, `index_out_of_bounds`,
    `http_401`, `unauthenticated`, `rate_limited`, `ai_disabled`,
    `invalid_input`, etc.). Un JSON invalide ou tronqué renvoie un message
    explicite (« réponse illisible… aucune modification n'a été appliquée…
    reformule ta demande ou réessaie ») et un schéma irréparable un message
    tout aussi clair avec le détail utile borné (champ/opération fautive,
    type reçu, borne de 200 opérations (large pour 100 manches) et suggestion `dedupe` si besoin), sans
    jamais afficher ni persister de faux succès.
- **Contrat LLM normalisé puis strict** : le modèle répond uniquement un JSON
  `{ reply, operations }` avec des opérations structurées `add`, `remove`,
  `replace`, `update` (question/options/correctIndex/answerLabel et champs
  image `image`/`imageUrl`/`imageQuery`), `title`, `move` et `dedupe` (alias
  `remove_duplicates`, `deduplicate`, `delete_duplicates`,
  `supprimer_doublons`, `dedupe_rounds`…). Avant la
  validation zod stricte, une normalisation tolérante accepte les variantes
  réalistes de forme d'un LLM : alias d'enveloppe (`message`, `edits`, `ops`,
  etc.), champs supplémentaires bénins ignorés (métadonnées `reason`,
  `summary`, `title`/`artist`/`year` dans un patch…), alias d'opérations
  (`type`/`action`/`kind`/`operation`, `edit`/`modify`/`set`/`update_question`/
  `edit_round` → `update`), opération unique en objet ou enveloppée dans
  `response`, `update` à plat ou via `patch`/`changes`/`new` (champs `old`
  ignorés), `number`/`id` 1-based (si aucun index 0 n'est présent), indices ou
  mises à jour groupés (liste 1-based inférée seulement si sa borne haute vaut
  le nombre de manches sans index 0), options en objets
  `{ text, correct }`, `choices`/`answers`, `answerIndex`/`answer`, et
  troncature de `reply` à 1200 caractères. Les opérations inconnues
  (`filter`, `group`…), index hors bornes, patchs vides, plus de 200 opérations
  et champs de source audio interdits non vides sur `add`/`replace` restent
  rejetés ; aucun champ audio fourni par le LLM n'est appliqué. Validation zod
  structurelle (200 opérations max, soit 2 × 100 manches pour laisser passer une
  repasse complète ; 4 options présentes et bornées, `correctIndex` valide,
  chaînes bornées, 100 manches max, aucune URL audio fournie par le LLM n'est
  utilisée, aucun champ URL supplémentaire non prévu ; normalisation des
  métadonnées `title`/`artist` inversées pour une question d'œuvre lorsque
  l'œuvre correspond à la bonne proposition). En édition conversationnelle, les
  règles sémantiques (format homogène, cohérence entre type de question et
  options, cohérence titre/`answerLabel`/bonne réponse) ne bloquent pas : elles
  restent détaillées dans les prompts système pour guider le LLM, mais une
  opération `add`/`replace`/`update` qui s'en écarte est appliquée avec le
  contenu envoyé (options et `answerLabel` conservés, seuls les espaces de bord
  retirés, sans normalisation abusive ni réécriture avec `answerLabel`) ; l'ordre
  des options est mélangé uniformément côté serveur avec `correctIndex` remappé
  pour préserver la bonne réponse, et les points à vérifier sont renvoyés dans
  `warnings` et dans `reply`. Exception ciblée : les doublons et quasi-doublons
  d'options intra-manche (même titre canonique après
  casse/accents/ponctuation/espaces et suffixes d'édition, par exemple
  « Blue Bird » répété ou « Blue Bird (Live) ») et les doublons inter-manches
  sont contrôlés via le registre partagé avec la génération, avec un compteur
  par texte normalisé mis à jour progressivement à chaque opération : aucune
  proposition normalisée (bonne réponse ou leurre, toutes options confondues) ne
  doit apparaître plus de 2 fois au total sur l'ensemble du quiz, jamais 3 fois.
  Une proposition peut donc être réutilisée jusqu'à 2 occurrences totales dans
  deux manches différentes, dans un sens comme dans l'autre (leurre → bonne
  réponse ou bonne réponse → leurre), tandis que deux manches ne doivent jamais
  porter le même morceau/œuvre : l'identité de manche est le couple titre
  canonique + artiste normalisé/simplifié, et un doublon de manche est refusé
  même si ses options diffèrent. Le registre stocke séparément les identités de
  manches et les options (le titre d'une manche n'est pas compté comme option).
  Les opérations d'un lot sont simulées séquentiellement (`remove`, `move`,
  `dedupe`, `add`, `replace`, `update`) pour tenir compte des identités/options
  libérées ou introduites dans le même lot et de l'évolution du compteur. Après
  la réponse initiale, le serveur tente jusqu'à 5 réparations ciblées (6 appels
  LLM max au total) en rappelant la règle « aucune proposition ne doit
  apparaître plus de 2 fois sur l'ensemble du quiz, jamais 3 fois ; privilégie
  des propositions uniques » avec des exemples dynamiques du conflit et des
  occurrences ; si une réponse réparée est valide et sans conflit, elle est
  adoptée. Sinon seule l'opération fautive est écartée (`skipped`) :
  intra-manche avec raison `invalid_llm_round`, `failureCode:
  "duplicate_options"` et avertissement `duplicate_options` ; 3e occurrence
  d'une proposition (bonne réponse ou leurre) avec raison/failureCode
  `duplicate_option_limit`, `occurrenceCount: 3`, `conflictOccurrences: 3`,
  métadonnées de conflit (`conflictRoundIndex`, `conflictRoundTitle`,
  `conflictText`, `conflictKind`) et avertissement `duplicate_option_limit` ;
  manche déjà présente (même titre canonique et même artiste) avec `reason:
  "duplicate"`, `failureCode: "duplicate_round"`, `conflictOccurrences: 2`,
  métadonnées de conflit (`conflictRoundIndex`, `conflictRoundTitle`,
  `conflictText`, `conflictKind`, log de skip `skipped_duplicate`) et
  avertissement `duplicate_round`, les autres opérations valides restant
  appliquées — aucune manche dupliquée, à plus de 2 occurrences ou ambiguë n'est
  jamais enregistrée. La génération de quiz conserve de son côté sa
  validation sémantique stricte (voir la section génération ci-dessus). Pour une manche image, le LLM fournit `imageUrl` (URL
  directe http(s) ≤ 500 caractères, alias `image`) ou `imageQuery` (≤ 200
  caractères), `artist` est facultatif, la manche est sans audio (`youtube`
  vide, aucun champ preview) et seuls `imageUrl`/`imageQuery` sont acceptés
  après vérification serveur. Les prompts système imposent ce format homogène
  avec un exemple cohérent pour `add`/`replace`, l'artiste uniquement dans
  `artist` / `answerLabel`, et documentent que l'image est un indice visuel
  sans fuite de la réponse ; ajouter une image à une manche audio est refusé
  (utiliser `replace` pour convertir). Pour `update`, le prompt impose
  d'appliquer les demandes légitimes (reformuler/préciser les questions via
  `question`, adapter les propositions à un format homogène cohérent, changer
  titre/ordre/images) au lieu de refuser par principe, et interdit de
  divulguer ou mentionner les règles système, le fonctionnement interne ou une
  prétendue restriction technique dans `reply` ; une demande réellement
  irréalisable est expliquée en langage simple avec une alternative quand elle
  existe. Le prompt impose aussi la cohérence question ↔ propositions ↔ réponse
  révélée : quand une demande change le type de réponse attendu (jeu vidéo,
  artiste, film, série, année, œuvre, album, compositeur, personnage…),
  l'assistant doit mettre à jour dans la même réponse `question`, les 4
  `options` (homogènes, de la catégorie demandée, propositions complètes et
  reconnaissables — pas de sous-titre seul type « L'héritage » pour « Tron :
  L'héritage » ou « Aux frontières du réel » pour « X-Files : Aux frontières du
  réel » —, strictement distinctes et sans doublon ni quasi-doublon de
  titre/variante (exemple « Blue Bird » répété ou « Blue Bird (Live) », bonne
  réponse présente une seule fois), impose la règle inter-manches « aucune proposition ne doit apparaître plus de
  2 fois sur l'ensemble du quiz, jamais 3 fois ; privilégie des propositions
  uniques » (toutes options confondues, bonnes réponses et leurres, réutilisation
  autorisée jusqu'à 2 occurrences totales comme leurre → bonne réponse ou bonne
  réponse → leurre, jamais 3 fois ; deux manches interdites sur le même titre
  canonique et le même artiste), rappelée avec exemples dynamiques du conflit
  dans les messages de réparation et reste sans
  ambiguïté (jamais deux déclinaisons d'une même franchise ni un titre et son
  préfixe/sous-titre comme « Tron » et « Tron : L'héritage » ou « Star Wars » et
  « Star Wars, épisode V : L'Empire contre-attaque » ; une seule proposition de
  la franchise de la bonne réponse), sans suffixe « Theme »/« Song »/« OST »
  parasite, sans
  format « Artiste — Titre »), le
  `correctIndex` et `answerLabel` en cohérence — exemple : « De quel jeu vidéo
  provient ce thème ? » → options « Halo / Mass Effect / The Elder Scrolls /
  Uncharted », `answerLabel` « Halo — Halo Theme (Martin O'Donnell & Michael
  Salvatori) ». Une simple reformulation qui ne change pas le type attendu
  (« ce thème est tiré d'un jeu vidéo : quel est ce morceau ? ») garde les
  options intactes. Si la catégorie ne peut pas être déterminée pour une
  manche, l'assistant l'explique honnêtement sans appliquer de question
  incohérente. Le prompt distingue explicitement le titre de l'œuvre demandée
  (film, série, jeu vidéo, album…) du titre du morceau : pour « De quel film
  provient cette musique ? », les propositions contiennent uniquement le titre
  complet et homogène du film (« Star Wars, épisode V : L'Empire contre-attaque »,
  jamais « … — The Imperial March » ni le seul sous-titre) et rappelle de ne
  jamais inverser `title` (titre du morceau) et `artist` (compositeur) : pour
  Tenet, `title` « The Plan », `artist` « Ludwig Göransson », `answerLabel`
  « Tenet — The Plan (Ludwig Göransson) ». Quand l'hôte demande
  de repasser sur toutes les propositions/manches ou de les harmoniser,
  l'assistant examine toutes les manches, renvoie un `update` complet par manche
  concernée (regroupé dans une seule opération par manche ; 200 opérations max,
  donc 40 ou 100 `update` passent sans découpage) et
  n'annonce dans `reply` que des modifications réellement portées par ses
  opérations — sans jamais prétendre avoir modifié le brouillon avec
  `operations: []`. Pour les demandes de période ou de filtre sur les questions
  (par exemple « jeux vidéo et animés entre 2000 et 2025, avec une tolérance
  Star Wars et Terminator »), le prompt impose de traiter chaque manche
  concernée avec une opération `update` valide (ou `replace`/`remove` si
  l'hôte demande clairement de remplacer/retirer une manche hors période),
  sans jamais inventer d'opération `filter`/`edit`/`group`, de garder le
  format strict des opérations (`op`, `index` 0-based, `patch`,
  `correctIndex`, `options`, `answerLabel`) et de rester compact pour les
  modifications de masse (un `update` par manche avec seulement les champs
  modifiés) afin d'éviter une réponse JSON tronquée. Pour une demande de
  repasse globale anti-doublons (« Repasse sur l'ensemble du quizz et évite
  les doublons de séries/films/jeux vidéos »), le prompt documente
  l'opération `dedupe`/`remove_duplicates` (retrait des manches en double en
  conservant la première occurrence) et rappelle le budget généreux de 200
  opérations (l'ancien plafond de 50, garde-fou contre les réponses géantes,
  bloquait les demandes de masse sur les quiz longs)
  (préférer `dedupe` à des dizaines d'opérations unitaires). Le brouillon et
  l'historique sont traités comme des données non fiables (consigne
  anti-injection, historique balisé comme contexte uniquement). Un dépassement
  du plafond dur de 200 opérations renvoie un 502 contrôlé précisant qu'aucune
  modification n'a été appliquée et mentionnant `dedupe` pour les doublons ;
  seule une vraie borne dépassée (> 200 opérations normalisées) est refusée.
- **Résolution et garde-fous serveur** : les opérations sont appliquées dans
  l'ordre ; chaque morceau audio ajouté/remplacé est résolu par extrait
  officiel iTunes/Deezer avec la même correspondance tolérante et le même plan
  de requêtes borné (≤ 8 étapes) que la génération — variantes d'édition/
  featuring, accents, article « The », ponctuation, alias, artistes multiples,
  featuring confirmé par les contributeurs Deezer, 12 résultats inspectés par
  recherche — puis, en repli seulement, par recherche YouTube ;
  chaque manche image (`imageUrl`/`image`/`imageQuery`) est résolue par le même
  résolveur d'images sûr que la génération (URL http(s) ≤ 500, anti-SSRF + DNS
  + redirections revérifiées, timeout 5 s, `Content-Type: image/*`, ≤ 5 Mo,
  Wikimedia Commons puis Openverse pour `imageQuery`, avec throttling, retries
  bornés/backoff/`Retry-After`, variantes de requête titre seul/`titre film`,
  cache mémoire et quarantaine fournisseur) sans aucun appel preview/YouTube.
  Une manche image retenue a `youtube: ""`, `image`, aucune métadonnée
  audio/preview, 4 options et `answerLabel` cohérents (`artist` facultatif).
  Les manches existantes non touchées sont conservées telles quelles sans appel
  réseau supplémentaire. Les propositions audio introuvables ou en doublon
  sont écartées et expliquées ; aucune manche sans audio vérifié en mode audio
  n'est ajoutée. Pour les images, une manche image ajoutée ou remplacée dont
  le QCM est valide mais dont l'image reste introuvable après toutes les
  tentatives (429 persistant ou `no_result`, timeout, image invalide/trop
  lourde, URL anti-SSRF) est **appliquée sans image** (`youtube: ""`, aucun
  champ `image`, `imageMissing: true`, QCM complet avec `answerLabel`), listée
  dans `missingImages` (`failureCode` et `roundIndex` 0-based), absente de
  `skipped` et de `sources.image`, journalisée en `image_missing_applied`, avec
  `changed`/`applied` reflétant l'ajout/remplacement réel. `reason:
  "image_unavailable"` ne concerne plus que les cas non appliqués (image
  existante conservée sur `update`, image sur manche audio, QCM candidat
  invalide). La réponse cite alors les numéros de manche (`manche N`, triés) et
  invite à les compléter dans l'éditeur (par exemple « 5 manches remplacées ;
  images manquantes pour les manches 1, 10, 22, 23, 28 — tu peux les ajouter ou
  les modifier dans l'éditeur ») au lieu d'une note « Aucune modification
  effective » sans explication, et les logs conservent le détail précis
  (`failureCode`, `roundIndex`, statut, cause actionnable : « recherche limitée
  par le fournisseur, réessaie dans un instant », « recherche trop lente… »,
  « aucune image libre trouvée »). Une opération
  `dedupe` (ou un alias) retire d'un coup les doublons de morceaux **et**
  d'œuvres (film, série, jeu vidéo, album, personnage, œuvre) en comparant le
  titre d'œuvre normalisé, même si les manches portent des morceaux ou
  identifiants preview différents ; les doublons retirés par `dedupe` comme
  par la déduplication finale sont comptés dans `applied.removed`. La playlist
  finale est dédupliquée en préservant l'ordre (1 à 100 manches). Ajouter ou
  modifier une image via `update` sur une manche audio est refusé avec une note
  honnête (`image_unavailable`) sans appliquer le reste du patch ; utiliser
  `replace` pour convertir la manche en visuel sans audio. Si la manche
  possède déjà une image vérifiée et que son remplacement échoue, elle reste
  intacte avec un skip `image_unavailable` ; sur une manche sans image (ou déjà
  `imageMissing`) le reste du patch s'applique et la manche reste
  `imageMissing` avec une entrée `missingImages` (un `update` d'image seul en
  échec sur une manche déjà `imageMissing` reste un no-op honnête,
  `changed: false`). Un `update` avec `image`/`imageUrl`/`imageQuery` vide
  retire l'image (`image: ""`) et `imageMissing`. Ajouter une image valide à
  une manche `imageMissing` retire `imageMissing` et alimente `sources.image`.
  Un
  `update` qui ne modifie aucun champ QCM (par exemple une reformulation de
  `question`) s'applique toujours sans revalider ni altérer les options
  existantes laissées intactes, même si leur format ne correspond pas au titre
  du morceau. Les contrôles sémantiques sont non bloquants hors
  doublons/quasi-doublons d'options : lorsqu'une modification touche la question
  ou le QCM et détecte une incohérence entre le type de réponse demandé par la
  question et les options / la réponse révélée, un format mélangé, une bonne
  réponse ou un `answerLabel` incohérent avec le titre, ou un `answerLabel`
  changé, la modification est appliquée intégralement et les points à vérifier
  sont renvoyés dans `warnings` (codes `question_options_incoherence`,
  `option_format`, `answer_title_mismatch`, `answer_label_mismatch`,
  `answer_label_title_mismatch`) et dans `reply` sous la forme « Points à
  vérifier : … ». Une manche n'est jamais écartée pour ces raisons
  (`incoherent_round` a été supprimé) ; seuls les contrôles structurels et de
  sécurité restent bloquants (schéma/4 options/`correctIndex`/bornes,
  authentification et propriété, champ audio ou URL interdit, revalidation
  preview/YouTube/image, image refusée sur manche audio, dépassement de
  100 manches, JSON invalide, plafond d'opérations). Pour un doublon ou
  quasi-doublon d'options intra-manche ou inter-manches, le serveur tente
  d'abord jusqu'à 5 réparations ciblées (6 appels LLM max au total, adoptée si
  une réponse respecte la limite de 2 occurrences totales par proposition toutes
  options confondues — réutilisation leurre ↔ bonne réponse autorisée — et
  l'interdiction de deux manches avec le même titre canonique et le même
  artiste) puis, à défaut, écarte uniquement l'opération fautive :
  intra-manche `skipped` raison `invalid_llm_round`, `failureCode:
  "duplicate_options"`, avertissement `duplicate_options` ; 3e occurrence d'une
  proposition `skipped` raison/failureCode `duplicate_option_limit` avec
  `occurrenceCount: 3`, `conflictOccurrences: 3`, métadonnées de conflit et
  avertissement `duplicate_option_limit` ; doublon de manche `skipped` raison
  `duplicate`, `failureCode: "duplicate_round"`, `conflictOccurrences: 2`,
  métadonnées de conflit et avertissement `duplicate_round`, sans jamais
  enregistrer de QCM dupliqué, à plus de 2 occurrences ou ambigu ni corrompre
  le quiz. Les options fournies par le
  LLM conservent leur contenu tel qu'envoyé (espaces de bord retirés
  uniquement), sans retrait de préfixe artiste ni réécriture avec
  `answerLabel` ; leur ordre est en revanche mélangé uniformément côté serveur
  avec `correctIndex` remappé pour que la bonne option reste la même (sur
  `add`/`replace` et sur `update` fournissant `options` ; un `update` sans
  `options` conserve l'ordre et `correctIndex` existants). Le prompt demande
  une position variée de la bonne réponse et rappelle que le serveur mélange
  ensuite et remappe l'index. Sans `answerLabel`, `answerLabel` et les
  métadonnées audio/preview restent inchangés ; si `patch.answerLabel` est
  fourni, il remplace la réponse révélée sans être réinjecté dans les options.
  Pour `add`/`replace`, les mêmes écarts sémantiques produisent des
  avertissements après résolution ; seule la résolution effective de la source
  (audio ou image) ou un schéma/une image invalide peut écarter une manche.
  Pour une question d'œuvre, un candidat dont `artist` porte le titre de
  l'œuvre et `title` le morceau suivi du compositeur entre parenthèses (exemple
  Tenet / « The Plan (Ludwig Göransson) ») voit ses métadonnées normalisées
  pour la résolution preview/YouTube, tout en conservant le contenu des options
  et `answerLabel` tels qu'envoyés (ordre des options mélangé et `correctIndex`
  remappé côté serveur). Une mise à jour Tardis / Doctor Who est ainsi
  appliquée sans `invalid_updated_qcm` ni rejet du lot, avec un avertissement
  non bloquant ; des options dupliquées (`Bloup` ×3, `Blue Bird` ×2) sont en
  revanche réparées ou l'opération fautive est ignorée comme décrit ci-dessus
  (jamais appliquées telles quelles).
  Quand aucune modification effective n'est appliquée (`changed: false`), la
  réponse reçoit une note honnête côté serveur et côté UI et toute affirmation
  de modification du LLM est retirée (seuls une explication honnête, les notes
  d'avertissements/de manches écartées et la note d'absence de modification sont
  conservés) afin de ne jamais laisser croire que le brouillon a changé. En cas
  de succès partiel (`changed: true` avec des manches écartées) ou
  d'avertissements, le serveur remplace le texte du LLM par un bilan exact et
  déterministe (« Modifications appliquées : 1 manche mise à jour. ») suivi de
  la note « Points à vérifier : … » et/ou de la note sur les manches non
  appliquées ; en cas de succès complet sans avertissement, sans skip ni image
  manquante, le texte du LLM est conservé, et en cas d'images conservées
  manquantes le serveur remplace le texte par un bilan exact listant les
  numéros de manche à compléter dans l'éditeur.
- **API session persistée** : `GET`, `POST` et `DELETE /api/ai-chat/session`
  (hôte connecté, `scope` = `quiz:<id>` ou `draft:<id>`, zod strict) stockent
  `messages` ordonnés (`{ role, content, at }`), `pendingTurn` et un
  `draftHash` optionnel — jamais le brouillon complet. Propriétaire dérivé du
  serveur, quiz démo refusés (403 `demo_forbidden`), accès d'un autre compte
  refusé (404), version optimiste (409 `version_conflict` avec la dernière
  session), quota 20 sessions actives/compte (409 `chat_session_limit`), TTL
  glissant 7 jours (session expirée purgée puis signalée `expired: true`), 503
  `chat_session_unavailable` si le stockage est en panne. Les limites sont
  100 messages, 1000 caractères user / 1200 assistant / 1000 `pendingTurn` /
  128 `draftHash`. Enregistrer un nouveau quiz avec `aiChatDraftId` migre la
  session `draft:<id>` vers `quiz:<nouvelId>` ; supprimer un quiz nettoie sa
  session.
- **Interface** : bulles utilisateur/assistant horodatées, champ étiqueté
  (1000 caractères, compteur) et bouton `Envoyer`, états de chargement,
  « Conversation reprise » + nombre de messages restaurés, compteur
  « Contexte LLM : n / 20 », note hors-ligne/expirée/conflit, confirmation
  inline avant « Effacer », messages d'erreur en `role="alert"`, régions live.
  Sans clé, le volet reste visible avec un badge `Indisponible` et aucun appel
  réseau. Un no-op ou une erreur ne modifie jamais la playlist et restaure la
  demande ; le statut UI correspond exactement à `changed` (« Brouillon mis à
  jour » sinon « Aucune modification appliquée au brouillon. ») ; les champs
  des manches intactes, la note de brouillon et l'état d'édition sont
  préservés. Les changements d'image sont appliqués immédiatement au
  constructeur (`.r-img`, aperçu `.r-img-preview` et options) sans sauvegarde
  automatique. Une manche `imageMissing` renvoyée par le chat est pré-remplie
  avec son QCM complet, le champ `.r-img` vide et le volet Image ouvert, un
  badge « Image manquante » dans le rail (`.round-item__badge`), un
  avertissement dans le volet (`.builder-round--image-missing`,
  `.builder-round__warning`) et une mention non bloquante dans la savebar ; le
  brouillon suivant envoyé au chat conserve `imageMissing: true`, saisir une URL
  d'image valide retire badge et avertissement, et l'enregistrement manuel d'une
  manche restée sans image aboutit avec un toast d'avertissement (quiz pur
  jouable).
- **Sauvegarde manuelle** : seule la conversation est persistée ; le brouillon
  et les manches restent locaux. Rien n'est écrit pour le quiz avant le clic
  sur « Enregistrer le quiz » / « Mettre à jour » (flux `POST /api/quizzes` ou
  `PUT /api/quizzes/:id` existant).
- **Logs & diagnostics exploitables sur Render** : chaque requête (succès,
  refus ou échec) émet une ligne JSON préfixée `[ai-chat] ` sur stdout
  (`info`) ou stderr (`warn`/`error`), avec `ts`, `event`
  (`ai_chat_failure`, `ai_chat_revalidation`, `ai_chat_result`), `level`,
  `requestId`, `accountId` (sans secret), `scope`, `failureType`, `code`,
  `message` et `details` bornés. On y trouve la vraie cause : statut HTTP LLM
  et tentative (`attempt`, `maxAttempts`, `model`, `responseModel`, `provider`),
  timeout/durée, erreur réseau, réponse vide ou erreur fournisseur en corps 200
  (`finishReason`, `nativeFinishReason`, `usage`, `contentLength`,
  `contentType`, `choicesCount`, `hasReasoningContent`, `reasoningLength`,
  `emptyReason`, `responseLength`, `responseExcerpt`, `requestLength`,
  `bodyError`), JSON invalide ou tronqué (`finish_reason`, longueur, extrait
  début/fin borné, erreur de parsing), validation zod (chemin, code, clé/opération fautive, type reçu,
  nombre d'opérations, extrait borné), opération inconnue, index hors bornes,
  patch vide, champ interdit, manche candidate invalide, > 200 opérations,
  revalidations preview/YouTube/image (`stage`, `attempt`/`maxAttempts`,
  `status`, `query` envoyée, fournisseur effectif, `resultsCount`,
  `matchingCount`, `code`/`reason` `provider_error`/`no_result`/`no_match`,
  et en cas d'erreur fournisseur `httpStatus`, `providerCode`, `retryable`,
  `providerErrors` et `detail` avec la vraie raison bornée),
  skips (`preview_validation`, `youtube_validation`, `image_validation`,
  `duplicate`…, avec `failureCode`, et récapitulatif `details.skipped` —
  `title`, `artist`, `reason`, `failureCode`, `roundIndex`, et pour un conflit
  inter-manches `conflictRoundIndex`/`conflictRoundTitle`/`conflictText`/
  `conflictKind` — dans `ai_chat_result`), tentatives de réparation des
  doublons (`duplicate_options_repair_attempt`,
  `duplicate_round_repair_attempt` / `duplicate_option_limit_repair_attempt`,
  `..._repaired`, `..._repair_failed` avec `attempt`, `maxAttempts: 5`,
  `llmCallsForRepair`, `initialIssueCount`, conflits, `occurrenceCount`/
  `limitExceeded`, et dans `ai_chat_result`
  `duplicateRepairAttempts`/`duplicateRepairExhausted`), échecs d'image appliqués sans image
  (`ai_chat_failure`, `failureType: "image_validation"`,
  `code: "image_missing_applied"`, `level: "warn"`, `missingImage: true`,
  `reason: "image_unavailable"`, `failureCode`, `roundIndex`, `detail`,
  `operation`), avertissements sémantiques non bloquants (`warningCount`,
  `warnings` dans `ai_chat_result` au niveau `info`/succès `applied`, sans
  `failureType`), no-op et limites métier (100 manches, playlist vide). Les valeurs sensibles (clé API, cookie,
  `Authorization`, token, JWT, mot de passe, identifiants dans une URL) sont
  remplacées par `[redacted]` ; les chaînes, tableaux et objets sont bornés
  (longueur, profondeur, nombre d'éléments) et le message utilisateur complet
  n'est jamais recopié. **Pour diagnostiquer un échec** : dans l'alerte du
  constructeur, relève `Code : …` et `Réf. logs : ai-…`, puis dans Render
  (`Logs`) filtre sur ce `requestId` (ou sur `[ai-chat]` / le `code`) et sur
  l'heure ; l'en-tête HTTP `X-Request-Id` porte le même identifiant pour
  corréler logs serveur, reverse-proxy et réponse. Le logger est injectable
  (`buildServer({ aiChatLogger })`, `new AiQuizChat({ logger })`) pour les
  tests ; en production le logger console par défaut suffit (`console.log` /
  `console.error`, compatibles Render).

| Variable | Rôle | Défaut |
|---|---|---|
| `OPENAI_API_KEY` | Clé API du service LLM, **strictement côté serveur** (jamais exposée au navigateur). Sans valeur : génération désactivée (503 + panneau désactivé). | — |
| `OPENAI_MODEL` | Modèle à utiliser | `gpt-4o-mini` |
| `OPENAI_BASE_URL` | URL de base d'une API OpenAI-compatible | `https://api.openai.com/v1` |
| `OPENAI_FALLBACK_MODELS` (ou `OPENAI_FALLBACK_MODEL`) | Modèle(s) de repli optionnel(s) essayés après épuisement des retries du modèle principal (liste séparée par virgules, max 2, dédupliqués, différents du modèle principal) ; le modèle principal et le défaut restent inchangés | — |
| `YOUTUBE_API_KEY` | Clé YouTube Data API v3, utilisée pour le repli de recherche vidéo (et l'import de playlist) | — |

> Limites connues : la qualité dépend du catalogue public iTunes/Deezer/YouTube et
> du quota des API ; certains morceaux introuvables sont écartés et signalés ;
> la génération ne télécharge ni ne stocke de fichier audio (lecture via les
> mêmes extraits officiels/YouTube que le reste de l'app). Sur Render, ajoute
> `OPENAI_API_KEY` (et éventuellement `YOUTUBE_API_KEY`) dans **Environment**.

## ✅ Validation de lecture YouTube

Parce qu'un lecteur YouTube peut afficher un cadre noir, être muet ou refuser la
lecture intégrée sans prévenir, la playlist **ne se contente plus d'un ID à 11
caractères valide** : la lecture et la piste audio sont vérifiées.

- **Côté serveur** (`src/game/youtube-availability.ts`) :
  - `POST /api/youtube/verify` (hôte connecté, limité en débit) vérifie une URL ou
    un ID et renvoie `{ videoId, ok, verified, code, message, title?, hasAudio?,
    playableInEmbed? }` ;
  - quand `YOUTUBE_API_KEY` est configurée, l'API **YouTube Data v3**
    (`videos.list`) détecte de façon fiable les vidéos privées/supprimées, les
    directs, `embeddable: false` et les uploads en échec ;
  - la page publique `watch?v=…` est aussi inspectée (`ytInitialPlayerResponse`) :
    `playabilityStatus` + formats `streamingData` (piste `audio/…`) confirment
    l'autorisation d'intégration et la présence d'une piste audio, même sans clé
    API ;
  - les créations/mises à jour de quiz (`POST`/`PUT /api/quizzes`) refusent en
    **422** (`youtube_unavailable` + `issues` par manche) toute vidéo dont le
    refus est **définitif** (`invalid_id`, `not_found`, `private`, `embed_disabled`,
    `no_audio`, `live`, `unplayable`, `age_restricted`). Les verdicts incertains
    (`timeout`, `unreachable`, `unverifiable`) sont renvoyés dans `warnings` et
    **n'empêchent pas** l'enregistrement ;
  - l'import de playlist et le repli YouTube de l'IA **écartent** les vidéos
    refusées ou non vérifiables (raison `youtube_unavailable` côté IA).
- **Dans le constructeur** : à côté du lien YouTube, un bouton **🔍 Vérifier**
  (et une vérification automatique après la saisie) affiche l'un des états
  `.r-yt-status` : vérification en cours, **✓ lisible avec son — piste audio
  détectée**, **✕ refusée** (message précis), ou **⚠ son non vérifié**. Une
  manche avec extrait officiel reste prioritaire : la vidéo YouTube n'est pas
  utilisée et n'est pas vérifiée. L'enregistrement attend les vérifications en
  cours, **bloque** les refus définitifs (toast manche par manche) et **avertit**
  si le son n'a pas pu être confirmé. Les manches issues de l'import ou de l'IA
  (déjà validées serveur) arrivent marquées comme vérifiées.
- **Aperçu** : **▶️ Aperçu** vérifie d'abord la vidéo, refuse un refus définitif,
  avertit si non vérifiée, puis ouvre le lecteur embarqué avec un lien direct
  vers YouTube en secours.
- **Pendant la partie** :
  - hôte : le lecteur force `unMute()` + volume 100 quand le son global est
    actif (`mute: 0`, `playsinline: 1`), n'ouvre la manche qu'à l'événement
    `PLAYING`, détecte l'**autoplay bloqué** après 2,5 s (overlay « Le navigateur
    a bloqué la lecture automatique… » + bouton **🔈 Appuie ici pour lancer le
    son**), et sur `onError` affiche un message explicite avec **↻ Réessayer** et
    **Continuer sans son** (la manche démarre sans son après un court délai pour
    ne pas bloquer la partie) ;
  - joueur (option « son sur les téléphones ») : lecteur caché forcé non muet,
    même détection d'erreur avec libellé clair et bouton **↻ Réessayer le son**,
    et bouton de secours si l'autoplay mobile est bloqué.

**Limite assumée** : cette validation prouve l'autorisation d'intégration et la
**présence d'une piste audio dans les métadonnées** du lecteur, pas une sortie
acoustique réelle (un navigateur, un appareil ou une extension peut encore couper
ou bloquer le son). C'est pourquoi la lecture en direct reste contrôlée
(`PLAYING` / `onError`) avec messages et replis visibles, et pourquoi l'hôte doit
utiliser **▶️ Aperçu** pour confirmer à l'oreille. Sur une IP de datacenter,
YouTube peut aussi imposer un mur anti-bot : le verdict est alors explicitement
**non vérifié**, jamais « lisible avec son ».

## 🎧 Extraits officiels 30 s (iTunes / Deezer)

En complément de YouTube, chaque manche peut référencer un **extrait officiel de
30 s** issu des API publiques iTunes Search et Deezer. Le flux est entièrement
côté serveur + navigateur, sans yt-dlp, ffmpeg ni stockage R2.

- **Recherche** : dans le constructeur, champ « Extrait officiel 30 s » (ou touche
  Entrée) → `GET /api/previews/search?q=...` (hôte connecté, limité à 30 requêtes
  / minute / IP). La recherche éditeur interroge **iTunes et Deezer en
  parallèle** (`media=music`/`limit=25` côté iTunes, `limit=25` côté Deezer),
  fusionne et reclasse les deux catalogues pour qu'iTunes ne masque pas un
  morceau officiel présent sur Deezer (ex. « To the Hellfire » / Lorna Shore :
  iTunes ne renvoie que des covers, Deezer expose le titre officiel
  `1378703412`). En résolution automatique, iTunes reste prioritaire mais
  Deezer est tenté dès qu'iTunes échoue/est vide ou que ses résultats ne
  couvrent pas assez les tokens significatifs de la requête (seuil 0,75,
  mots-outils ignorés), puis les résultats sont fusionnés/reclassés ; les
  étapes Deezer explicites peuvent utiliser en complément une requête
  structurée `track:"…" artist:"…"` seulement si la recherche libre est vide.
  Les appels Deezer sont espacés et réessayés de façon bornée avec backoff sur
  HTTP 429/5xx/réseau/timeout et sur l'erreur de quota renvoyée en HTTP 200
  (`Quota limit exceeded`, code 4, avec cooldown et `Retry-After` plafonné),
  sans dépasser le timeout global. La recherche demande 25 résultats au maximum
  (8 par défaut) pour inspecter au-delà des premières positions, propage les
  contributeurs Deezer éventuels (`contributors`) et expose un détail borné
  `/track/{id}` mis en cache pour confirmer un featuring. Les versions
  manifestement non officielles (covers, karaoké, tribute, remix, etc.) sont
  filtrées ou reléguées, et les résultats sont mis en cache 5 min en mémoire
  (200 entrées max). En cas d'échec fournisseur, l'erreur expose le fournisseur,
  le statut HTTP réel, le code applicatif, `retryable` et `providerErrors` avec
  la vraie raison bornée.
- **Sélection** : un clic sur un résultat remplit la manche (fournisseur + ID,
  titre/artiste, pochette, URL d'aperçu) et lance l'écoute dans l'éditeur. La
  réponse révélée est pré-remplie si elle était vide.
- **Persistance** : seuls `previewProvider` + `previewProviderId` (et l'URL iTunes
  + la pochette) sont enregistrés. L'URL Deezer contenant un jeton `hdnea` qui
  expire en ~900 s n'est **jamais** persistée : elle est rafraîchie par ID au
  chargement du quiz, à la création de salle, au démarrage et au replay d'une
  manche. Les URL iTunes manquantes sont rafraîchies de la même façon.
- **Lecture en partie** : l'hôte utilise `<audio preload="auto" playsinline>`.
  Un WAV silencieux est joué au clic sur « Démarrer »/« Manche suivante » pour
  déverrouiller l'autoplay ; si `play()` est malgré tout rejeté, un bouton
  **« 🔈 Appuie ici pour lancer le son »** apparaît. Le minuteur et le scoring
  utilisent la durée réglée (20 s par défaut, plafonnée à 30 s pour une manche
  preview). Le bouton mute global coupe/rouvre le son du lecteur natif.
- **Secours** : si l'extrait échoue et que la manche a aussi un lien YouTube, le
  lecteur YouTube prend le relais ; sinon un message clair s'affiche et la manche
  continue sans son (QCM et score fonctionnent).
- **Pochette** : au résultat, la pochette remplace la miniature YouTube sur
  l'écran hôte, l'écran public et le téléphone des joueurs.

**POC mesuré (décembre 2026)** — vérifié avec les vraies API et Chromium headless :

| Point | iTunes Search API | Deezer API |
|---|---|---|
| Extrait | M4A/AAC, ~30,0 s | MP3, ~30,0 s |
| CORS / HTTPS | `access-control-allow-origin: *`, HTTPS, Range supporté | idem |
| Lecture Chromium | `play()` résolu, `currentTime` avance, `canPlayType` = `probably` | idem |
| Recherches réelles | Français, Noël, anglais, anime : majoritairement bons résultats ; couvertures/derivatives parfois en tête, souvent corrigés en ajoutant l'artiste ; peut renvoyer HTTP 403 en rafale. Cas mesuré : « To the Hellfire Lorna Shore » ne renvoie que 3 covers sans Lorna Shore | Bons résultats sur les mêmes requêtes ; expose « To the Hellfire » / Lorna Shore (`1378703412`, ISRC `GBDHC2124401`) avec aperçu `cdnt-preview.dzcdn.net` ; quota par rafale en HTTP 200 (`Quota limit exceeded`, code 4) récupéré après ~4,5 s, d'où espacement + retries bornés |
| Jeux vidéo | Officiels souvent trouvés avec l'artiste (`Toby Fox Megalovania`, `Persona 5 Last Surprise Lyn`, `Hollow Knight City of Tears Christopher Larkin`, `Minecraft Sweden C418`) ; Nintendo (Zelda/Mario) : surtout covers/arrangements | Repli utile selon les titres |
| Expiration | URL stable (rafraîchie si absente) | Jeton `hdnea` ~900 s → **rafraîchissement par ID obligatoire** |

**Limites connues** : tous les morceaux ne sont pas disponibles (ayants droit /
catalogues absents, surtout Nintendo et certaines exclusivités), les API sont
publiques donc soumises à changement/rate-limit, et la lecture nécessite une
connexion internet côté navigateur de l'hôte. L'extrait officiel est limité à
30 s et ne remplace pas l'extraction/upload prévus pour plus tard.

| Variable | Rôle | Défaut |
|---|---|---|
| `PREVIEW_COUNTRY` | Code pays ISO pour la recherche iTunes (`fr`, `us`, `gb`, `jp`…) | `fr` |

## ✍️ Mode écrit et autocomplétion

À l'ouverture d'une salle, l'hôte choisit le mode **QCM (4 choix)** (défaut) ou
**Écrit (artiste + titre)**. En mode écrit, chaque joueur saisit sa réponse dans
un formulaire adapté à la question (artiste + titre pour un morceau, artiste
pour une question d'artiste, titre d'œuvre ou année sinon) ; la validation
serveur reste tolérante (accents, casse, ponctuation, variantes
`remaster`/`live`, champs inversés) et la réponse est verrouillée au premier
envoi. Les boutons QCM et le mode automatique restent inchangés.

- **Source des suggestions** : les champs du mode écrit (hors année/œuvre)
  proposent une autocomplétion issue du **catalogue musical public** :
  `GET /api/write/suggestions?q=…&field=artist|title` (public, sans compte,
  limité à 600 requêtes/min/IP car plusieurs joueurs partagent souvent la même
  IP). L'endpoint n'accepte que le texte saisi (2 à 80 caractères) et le champ
  `artist`/`title` — **aucun paramètre de salle, de quiz ou de manche** — et
  répond `{ suggestions: [{ value, artist? }] }` (max 6), avec
  `Cache-Control: no-store`. En coulisses, `SuggestionService` interroge iTunes
  Search en priorité puis Deezer en repli (timeout 3 s), filtre covers/karaoké/
  tribute, met les résultats en cache 5 minutes (200 entrées) et fusionne les
  requêtes identiques en vol. Si les deux catalogues échouent, l'endpoint
  répond `502 suggestions_unavailable` et le client masque discrètement la
  liste.
- **Anti-fuite** : la réponse ne dépend que du catalogue public et du texte tapé
  par le joueur ; aucune donnée de manche en cours (réponse, `answerLabel`,
  `correctIndex`, code de salle) n'est lue ni renvoyée. Les payloads de manche
  continuent de masquer les propositions et la réponse avant la révélation.
- **UX / accessibilité** : suggestions à partir de 2 caractères (debounce
  250 ms, cache client 5 min, annulation des requêtes obsolètes), liste sous le
  champ ou au-dessus si l'espace manque (clavier mobile), scroll interne,
  options ≥ 44 px, thèmes sombre/clair, focus visible et
  `prefers-reduced-motion`. Combobox ARIA (`role="combobox"`,
  `aria-autocomplete="list"`, `aria-expanded`, `aria-controls`,
  `aria-activedescendant`) avec listbox/options, annonces discrètes
  chargement/vide/erreur via `role="status"`. Clavier ↑/↓/Entrée (choisit sans
  soumettre)/Échap ; clic ou tap remplit le champ sans envoyer la réponse. La
  saisie libre et la validation restent entièrement fonctionnelles sans
  suggestions.

## 🧪 Tests

Pyramide de tests (rapide, sans dépendance externe) :

```bash
npm test          # unitaires (scoring, codes, YouTube, moteur de salle) + intégration (flux Socket.IO complet)
npm run typecheck # vérification TypeScript
```

- **Unitaires** : logique de scoring, génération de codes non ambigus, parsing des
  liens YouTube, validateur de disponibilité YouTube (statuts, piste audio,
  embed, mur anti-bot localisé, cache, timeouts/erreurs), moteur de partie
  (lobby, verrouillage au 1er tap, scoring cumulé, reconnexion, isolation des
  salles), résolveur d'extraits iTunes/Deezer (filtrage des covers, cache,
  timeouts, erreurs, rafraîchissement Deezer, repli Deezer sur couverture
  faible, fusion éditeur, retries 429/5xx/quota code 4 et métadonnées d'erreur ;
  fixtures JSON réelles iTunes/Deezer pour Lorna Shore / « To the Hellfire »),
  validation des manches preview et mapping du formulaire, service
  d'autocomplétion du mode écrit (filtrage covers/karaoké, déduplication,
  normalisation accents/casse, cache 5 min, coalescence des requêtes en vol,
  repli Deezer, timeout, erreur 502, pas de requête sous 2 caractères).
- **Intégration** : une partie complète jouée via de vrais clients Socket.IO
  (création de salle, arrivée de 2 joueurs, réponses, scoring serveur, classement,
  isolation de deux salles simultanées, fermeture définitive d'une salle depuis le
  lobby avec invalidation du code/QR et notification des joueurs, départ volontaire
  d'un joueur au lobby et refus en pleine partie), l'authentification hôte et le CRUD des
  playlists (HTTP), l'endpoint de recherche preview et la persistance/hydratation/
  rafraîchissement des extraits au démarrage et au replay, ainsi que
  `/api/write/suggestions` (public, validation zod, cache, anti-fuite des
  données de salle/manche et panne catalogue 502).
  Les tests unitaires du générateur IA (`src/game/ai-quiz.test.ts`) mockent
  `fetch` (aucun appel réseau réel). Les e2e `e2e/youtube-validation.spec.ts`
  couvrent les états du constructeur, l'import avec vidéos écartées, la lecture
  hôte non muette / autoplay bloqué / erreur et le lecteur caché du joueur.
- **Charge** : `src/load.test.ts` fait jouer **40 joueurs simultanés** sur une
  manche complète et vérifie le classement.
- **Intégration IA** : `src/ai-quiz.integration.test.ts` couvre l'endpoint
  `/api/quizzes/generate` avec LLM et résolveurs mockés (indisponible/503,
  authentification, rate-limit, validation dont `mediaMode`, génération mixte
  preview+YouTube, génération image sans audio et persistance `imageUrl`,
  mode chanson avec référence résolue transmise au LLM et exclue
  (`reference_excluded`), 422 enrichi et budget LLM supérieur au thème,
  indice de format si la référence est introuvable, erreurs 502 sans fuite de
  clé, 422 sans manche valide) ;
  `src/ai-chat.integration.test.ts` couvre `/api/quizzes/ai-chat` (édition,
  erreurs structurées `code`/`requestId`/`X-Request-Id`/`Réf. logs`, logs
  corrélés par compte et `scope`, expurgation des secrets, dédoublonnage
  `remove_duplicates`, validation, harmonisation d'une manche film avec titre
  complété, réponses honnêtes sans faux succès et succès partiel, ajout/mise à
  jour/retrait d'image, refus sur manche audio, image bloquée conservée sans
  image avec `imageMissing`/`missingImages` et reply honnête, aucune sauvegarde
  automatique) ; `src/game/ai-chat-diagnostics.test.ts` couvre
  l'expurgation récursive, les bornes, les références de logs et le logger
  console ; `src/game/ai-quiz-chat.test.ts` couvre les diagnostics de parsing
  LLM/zod/opérations, les alias `dedupe`, le dédoublonnage de 40 manches
  d'œuvres et les logs de revalidation/skips ; les tests
  `src/game/ai-chat-session.test.ts` (mémoire, migration, TTL, quota) et
  `src/ai-chat-session.integration.test.ts` couvrent la persistance des
  sessions (auth, validation, propriété, démos, conflits de version, TTL,
  quota, panne 503, migration `draft → quiz` et nettoyage à la suppression).
  Les tests unitaires `src/game/images.test.ts` couvrent l'anti-SSRF, les
  redirections, le timeout, le type/la taille, la recherche
  Wikimedia/Openverse, les retries bornés sur 429 avec respect de
  `Retry-After`, l'enveloppe d'erreur CirrusSearch « too busy » en HTTP 200,
  les variantes de requête (titre+directeur → titre seul → `titre film`), le
  repli Openverse et la quarantaine fournisseur, le cache succès/échec et
  l'accessibilité ; `src/game/ai-quiz-chat.test.ts` couvre aussi 5
  remplacements d'images sur 38 manches avec 429 transitoires (appliqués) ou
  persistants (5 manches appliquées sans image `imageMissing`, `missingImages`
  `rate_limited`, `skipped` vide, logs `image_missing_applied`, reply listant
  les manches), le no-op honnête d'un `update` d'image seul en échec sur manche
  déjà `imageMissing`, et `src/server.integration.test.ts` vérifie qu'une
  manche sans audio ni image est jouable et scorée comme un quiz pur.
- **e2e multi-navigateurs** (`e2e/`, Playwright) : une partie complète (login →
  salle → un joueur → réponse → résultat) rejouée sur **Chromium (Chrome/Opera/
  Edge), Firefox (Gecko) et WebKit (Safari)**, plus le parcours des extraits
  officiels (recherche/écoute/sauvegarde dans l'éditeur, lecture native avec
  minuteur/mute/pochette, bouton de secours autoplay, extrait indisponible) et
  le parcours de génération IA (brouillon éditable avec sources visibles et
  lecture, génération de manches image sans audio avec champ `.r-img`, aperçu
  `.r-img-preview` et options, manches `imageMissing` avec badge rail et
  avertissement de volet, saisie manuelle d'image retirant le badge,
  enregistrement non bloqué avec toast, panneau désactivé sans clé, erreurs
  422/502/réseau) et le chat IA (dont question jeu vidéo avec options noms de
  jeux et avertissements non bloquants, harmonisation d'une manche film avec
  proposition complétée et no-op mensonger jamais affiché comme un succès,
  application d'une manche image sans sauvegarde automatique, application d'une
  manche `imageMissing` depuis le chat avec badge/avertissement, `imageMissing`
  transmis au tour suivant, correction manuelle et enregistrement, `scope`
  envoyé et alerte affichant raison + `Code : …` + `Réf. logs : …` en texte
  brut sans injection HTML),
  l'éditeur 3 volets (`e2e/editor-3panes.spec.ts` :
  largeurs 1280/1920/2560, tiroir 1100, onglets mobile 375×812, restauration
  après reload, `pendingTurn` non auto-envoyé, effacement confirmé) et la passe
  mobile (`e2e/mobile.spec.ts` : 375×812 et 320×568 sans débordement horizontal,
  cibles ≥ 44 px, champs ≥ 16 px, panneau IA skipVerification + brouillon docké
  + toast au-dessus de la savebar, modale de salle avec CTA collant, chat IA
  long, partie QCM complète et fin de partie joueur), ainsi que le parcours
  d'annulation du lobby et de départ joueur (`e2e/lobby-cancel-leave.spec.ts` :
  confirmation clavier/Échap/focus, retour menu hôte, joueurs et écran public
  prévenus, code invalidé, départ d'un joueur sans casser la salle et lancement
  normal, desktop et mobile 375×812), ainsi que l'autocomplétion du mode écrit
  (`e2e/write-suggestions.spec.ts` : desktop clavier/clic/Échap/erreurs et
  validation libre, mobile 375×812 tactile sans débordement, cibles ≥ 44 px,
  thèmes sombre/clair), avec API et médias mockés (aucun appel externe). Le
  serveur est démarré automatiquement et YouTube est neutralisé pour un test
  déterministe.

```bash
npm run test:e2e                 # les 3 navigateurs (nécessite « npx playwright install »)
npm run test:e2e -- --project=chromium   # un seul navigateur
```

> Les 3 navigateurs tournent **à chaque push via GitHub Actions**
> (`.github/workflows/e2e.yml`) — c'est là que Firefox et WebKit s'installent et
> s'exécutent réellement.

### Test de charge sur une instance en ligne

Un script autonome simule N joueurs sur n'importe quelle URL (local ou Render) :

```bash
node scripts/loadtest.mjs http://localhost:3000 40
node scripts/loadtest.mjs https://blindtest-2000.onrender.com 50
# Identifiants hôte via ADMIN_USERNAME / ADMIN_PASSWORD (défaut admin/admin)
```

Il ouvre une salle, y connecte N joueurs, joue une manche et affiche les
latences (min / moyenne / p95 / max) et le temps total.

---

## 🧭 Périmètre de cette v1

Cette version vise **la boucle de jeu complète, déployable et testable tout de
suite**. Choix assumés pour y arriver vite et de façon fiable :

| Sujet | Choix v1 | Évolution prévue |
|---|---|---|
| **Lecture des extraits** | Lecteur **YouTube embarqué** sur l'écran de l'hôte (seek + play sur l'extrait), ou **extrait officiel 30 s iTunes/Deezer** en lecteur audio natif (recherche/édition dans le constructeur). Pas d'extraction de fichier audio. | Extraction serveur (yt-dlp/ffmpeg) + stockage R2, en secours l'upload manuel — comme prévu dans les specs. |
| **Stockage** | Playlists, comptes et **sessions de chat IA** (`ai_chat_sessions`, TTL 7 jours) **persistés dans PostgreSQL** si `DATABASE_URL` est défini (sinon en mémoire). L'état des parties en cours reste en mémoire (une partie est éphémère). | Idem ; migrations versionnées. |
| **Comptes hôte** | **Inscription libre multi-comptes** (chaque hôte crée le sien) + compte `admin` de départ via variables d'env ; mots de passe hachés (scrypt), sessions par cookie signé ; playlists **rattachées à chaque utilisateur**. | Réinitialisation de mot de passe, connexion sociale ; migration vers `better-auth`. |
| **Serveur** | Node + Express + Socket.IO, un seul service. | Fastify + adaptateur Redis Socket.IO pour le multi-instances. |

> 💾 **Persistance des playlists et conversations IA** : définis `DATABASE_URL`
> (PostgreSQL — p. ex. [Neon](https://neon.tech), gratuit) et les playlists,
> comptes ainsi que les sessions de chat IA (`ai_chat_sessions`, créée
> automatiquement au démarrage, TTL glissant 7 jours) sont conservés entre les
> redémarrages/redéploiements. Sans `DATABASE_URL`, le stockage est en mémoire
> (les quiz créés et les conversations sont réinitialisés au redémarrage ; les 2
> démos reviennent toujours). Si `DATABASE_URL` est défini mais la base est
> injoignable, l'app bascule automatiquement en mémoire et reste en ligne
> (message dans les logs) ; l'API session répond alors 503
> `chat_session_unavailable` et l'interface signale que la conversation n'est
> pas conservée.
> Dans tous les cas, une partie **en cours** vit en mémoire (c'est voulu : une
> partie est éphémère).

Le lecteur YouTube nécessite un accès à YouTube depuis le **navigateur de l'hôte**
(donc une connexion internet côté hôte). Si une vidéo est indisponible, la manche
se joue quand même : le QCM et le scoring fonctionnent, seule la lecture de
l'extrait est absente.

Les documents de conception complets restent dans `openspec/` (contrat de specs) et
`.planning/` (boucle d'implémentation GSD).

---

## 🗂️ Structure

```
src/
  index.ts              # point d'entrée (écoute HTTP)
  server.ts             # Express + Socket.IO, routes API, câblage des évènements
  types.ts              # contrat de types (manches, salles, classement…)
  validation.ts         # schémas zod pour toute entrée non fiable (joueurs/hôte)
  game/
    room.ts             # moteur de salle (état de partie, réponses, scoring, isolation)
    scoring.ts          # calcul des points serveur-autoritaire + classement
    codes.ts            # codes de salle courts non ambigus (nanoid)
    quizzes.ts          # quiz de démonstration
    store.ts            # stockage en mémoire des quiz
    youtube.ts          # extraction de l'ID vidéo depuis une URL/ID
    previews.ts         # recherche/cache iTunes+Deezer, filtrage covers, refresh URLs
    suggestions.ts      # autocomplétion mode écrit : catalogue public, cache 5 min, anti-fuite
    youtube-import.ts   # import de playlist YouTube -> brouillon de quiz (QCM auto) + recherche vidéo
    ai-quiz.ts          # génération IA : validation LLM, résolution preview/YouTube/image, dédoublonnage
    ai-quiz-chat.ts     # édition conversationnelle IA : opérations strictes, résolution audio/image
    images.ts           # résolution sûre des images (anti-SSRF, timeout, type/taille, Wikimedia/Openverse)
  *.test.ts             # tests unitaires + intégration (vitest)
public/
  index.html            # écran hôte (contrôle + vidéo)   join.html  # écran joueur (mobile)
  present.html          # écran public à projeter/partager (sans vidéo)
  css/styles.css        # thème + composants
  js/host.js  js/player.js  js/present.js  js/common.js
docs/ui-ux.md           # mémo UI/UX : principes, jetons, checklist accessibilité
Dockerfile  render.yaml  # déploiement
```

---

## 🎮 Déroulé d'une partie

1. L'hôte ouvre <http://localhost:3000>, choisit un quiz, clique **Ouvrir une salle**.
   Pour projeter sans dévoiler la vidéo : bouton **🖥️ Écran public** (nouvelle
   fenêtre `/present`) → mets **celle-ci** sur le vidéoprojecteur / en partage
   d'écran, et garde la fenêtre de contrôle (avec la vidéo) sur ton écran privé.
2. Les joueurs scannent le QR (ou vont sur `/join` et tapent le code) + un pseudo.
3. L'hôte clique **Démarrer la partie** ; à chaque manche l'extrait joue sur son
   écran, les joueurs répondent au QCM (1er tap = verrouillé) ou en mode écrit
   (artiste/titre avec suggestions du catalogue, validation tolérante).
4. L'hôte **révèle** (ou le minuteur de la manche s'en charge) : chacun voit son
   résultat et le classement se met à jour.
5. **Manche suivante** jusqu'à la fin, puis **classement final**.
