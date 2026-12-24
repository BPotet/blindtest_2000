# 🎨 Mémo UI/UX & accessibilité — Blindtest 2000

Ce mémo accompagne la refonte ciblée des écrans **hôte**, **éditeur de quiz**,
**lobby**, **écran public**, **mobile joueur** et **résultats / fin de partie**.
Il fixe les principes, les jetons de design et la checklist à respecter avant
toute contribution d'interface. Aucune dépendance ni changement de palette de
marque n'est introduit : on s'appuie sur les jetons CSS existants.

## Principes directeurs

1. **Une action principale par écran.** Lobby : `Démarrer la partie` ; manche
   hôte : `Révéler la réponse` ; éditeur : barre d'enregistrement collante ;
   fin de partie : `Rejouer ce quiz` / `Accueil` clairement séparés.
2. **Un état lisible à la fois (mobile joueur).** Attente, décompte, chargement
   et question ont chacun leur écran dédié. Entre deux manches, les médias,
   options, minuteur et verrou de la manche précédente sont nettoyés
   (`resetQuestionVisuals`).
3. **Le statut est au bon endroit.** Chaque carte de manche affiche sa source,
   sa durée et une pastille `✓ Prête` ou `⚠ À compléter` ; la barre collante
   résume la complétude et garde `Enregistrer` à portée de main. Le bouton reste
   cliquable pour conserver les toasts de validation précis.
4. **Couleur jamais seule.** Les propositions associent lettre (`A`, `B`…),
   forme (▲ ◆ ● ■ ★ ✚), couleur et coche `✓` pour le choix actif ; la
   répartition des réponses ajoute les libellés texte (« bonne réponse »,
   « ton choix »).
5. **Cohérence entre les trois vues.** L'écran hôte, l'écran public et le
   téléphone joueur partagent les mêmes composants (`renderPodium`,
   `renderAwards`, `renderDistribution`, `renderLeaderboard`) et le même
   vocabulaire de badges de manche (main la plus rapide, au buzzer, carton
   plein…).
6. **Mouvement au service du sens, jamais imposé.** Les confettis et les
   animations de podium respectent `prefers-reduced-motion: reduce`.

## Jetons de design (variables CSS)

Les jetons sont définis dans `public/css/styles.css` (`:root`, puis surchargés
dans `:root[data-theme="light"]`). Les composants utilisent les jetons plutôt
que des couleurs codées en dur, en particulier pour les bordures, surfaces et
textes colorés.

| Rôle | Sombre | Clair | Usage |
|---|---|---|---|
| `--bg` / `--bg-2` | `#0f0a1f` / `#1a1033` | `#f3f0fb` / `#e7e0f5` | Fond de page, dégradé |
| `--surface` / `--surface-2` | `#241748` / `#2f1e5c` | `#ffffff` / `#f1ecfb` | Cartes, rails, lignes de classement |
| `--text` / `--text-muted` | `#f5f3ff` / `#b8aede` | `#1c1330` / `#5f5578` | Texte principal / secondaire |
| `--accent` / `--accent-2` | `#7c3aed` / `#a855f7` | `#7c3aed` / `#9333ea` | Actions, dégradés de marque |
| `--accent-ink` | `#d8b4fe` | `#6d28d9` | Texte accentué (statuts, gagnants, podium « moi ») |
| `--success-solid` / `--danger-solid` | `#15803d` / `#dc2626` | `#15803d` / `#b91c1c` | Fonds de boutons pleins (texte blanc) |
| `--ok-text` / `--warn-ink` | `#86efac` / `#fde68a` | `#166534` / `#92400e` | Pastilles succès / avertissement |
| `--warning-text` | `#fbbf24` | `#92400e` | Minuteur bas, série, alertes texte |
| `--danger` | `#f87171` | `#b91c1c` | Texte d'erreur |
| `--focus-ring` | `#fde047` | `#6d28d9` | Anneau de focus clavier (3 px, offset 2 px) |
| `--rank-1` / `--rank-2` / `--rank-3` | `#fbbf24` / `#cbd5e1` / `#d97706` | `#92400e` / `#475569` / `#9a3412` | Podiums et classement (top 3) |
| `--line` / `--line-strong` | blanc 10 % / 20 % | encre 12 % / 24 % | Bordures de cartes, champs, boutons fantômes |
| `--opt-0` … `--opt-5` | `#e11d48`, `#2563eb`, `#b45309`, `#15803d`, `#9333ea`, `#0e7490` | idem | Propositions, pastilles et barres de répartition |

Les couples texte/fond sont vérifiés par `src/ui-theme.test.ts` (WCAG AA ≥ 4,5:1
pour tous les textes, AAA ≥ 7:1 pour le texte principal et l'encre d'accent sur
les surfaces).

## Composants clés

- **Coque hôte (sidebar desktop + drawer mobile)** : `.host-shell` occupe toute
  la largeur de la fenêtre sur desktop (pas de `max-width` ni de centrage) en
  grille `240px minmax(0, 1fr)` : la sidebar est collée au bord gauche et la
  zone principale utilise tout l'espace restant, y compris sur écrans
  ultra-larges (1920×1080, 2560×1440) ; les contenus internes (scène de manche,
  sections du constructeur) bornent leur largeur pour rester lisibles. Sur
  `screen-login`, la coque reste centrée et la carte de connexion compacte
  (≤ 440 px). La coque porte `<aside id="host-sidebar">`,
  `<nav aria-label="Navigation principale">` et `<main id="host-main">`.
  La sidebar collante pleine hauteur (`100dvh`) reste visible sur l'accueil, le
  constructeur, le lobby, la manche, les résultats et la fin de partie ; elle
  est masquée sur `screen-login`. Elle regroupe la marque compacte, la
  navigation (`#nav-home`, `#nav-new-quiz`, `#nav-ai`, `#nav-import`,
  `#open-present`), les contrôles existants (`#mute-btn`, `#theme-toggle`,
  `#help-btn`) et le compte (`#host-account`, `#host-avatar`, `#host-user`,
  `#logout-btn`). Une seule source de vérité par contrôle : les IDs et
  gestionnaires existants sont déplacés, jamais dupliqués. L'entrée active porte
  `aria-current="page"` (Accueil par défaut ; IA / Import quand leur panneau est
  ouvert ; Nouveau quiz quand le constructeur est ouvert ; aucune sur les écrans
  de partie). Les badges `#nav-ai-badge` / `#nav-import-badge` reprennent
  `Indisponible` selon la disponibilité serveur. Sous 1024 px, la sidebar
  devient un drawer hors écran (`min(300px, 86vw)`) ouvert par
  `#host-menu-btn` (`aria-controls`, `aria-expanded`) avec fond
  `#host-sidebar-backdrop`, bouton ✕, fermeture par Échap, clic extérieur ou
  action de navigation ; le focus entre dans le drawer à l'ouverture, boucle
  avec Tab/Maj+Tab et revient au bouton menu à la fermeture. Toutes les cibles
  font ≥ 44 px ; les transitions sont neutralisées par
  `prefers-reduced-motion: reduce`.
- **Accueil hôte** : `.home-layout` en deux colonnes : liste des quiz à gauche
  (`.quiz-group--personal` « Mes quiz » puis `.quiz-group--demo` « Démo », avec
  compteurs), bloc `.home-create-card#new-quiz` à droite. Chaque `.quiz-item`
  porte un titre, une pastille `.quiz-kind--personal` / `--demo`, un badge de
  manches, un CTA `.quiz-item__open` de largeur uniforme et un menu secondaire
  `<details class="quiz-menu">` (`Éditer`, `Dupliquer`, `Supprimer` ; démo :
  `Dupliquer` seul). États dédiés : `.home-state--loading`, `.home-state--error`
  (+ `#quiz-retry`) et `.home-empty-state` (+ `#empty-create-btn`) quand « Mes
  quiz » est vide.
- **Nouveau quiz** : `.creation-grid` avec trois `.creation-option` —
  `#toggle-builder` (primaire « Créer de zéro »), `#toggle-ai` (badge
  `Indisponible` si `OPENAI_API_KEY` manque, panneau toujours consultable ;
  le panneau IA propose `#ai-media-mode` près de `#ai-count` (options
  « Extraits audio (défaut) » et « Images sans audio », aide
  `#ai-media-mode-hint`, libellés/aides/durée adaptés au mode : thème du quiz
  visuel, durée des manches, rappel « sans image vérifiée » ; en mode
  « Chanson de référence » audio, l'aide `#ai-theme-hint` indique le format
  conseillé « Titre — Artiste », la résolution de la chanson dans le catalogue
  iTunes/Deezer et son exclusion des manches ; la case `#ai-skip-verify`
  « Ne pas vérifier les extraits (génération plus rapide) » avec l'aide
  `#ai-skip-verify-hint` n'est visible qu'en mode audio, est masquée/décochée
  en mode image et adapte l'aide `#ai-theme-hint` — les manches conservées sans
  extrait portent un badge « Extrait à compléter » dans le rail et un
  avertissement non bloquant dans le volet), `#ai-count` avec
  les valeurs de 5 à 100 par pas de 5, 10 par défaut et une aide indiquant le
  maximum de 100) et `#toggle-import` (désactivé avec
  description explicite si la clé API YouTube manque). Les panneaux `#ai-panel`,
  `#import-panel` et `#builder` sont des `.creation-panel` ; `.home--panel-open`
  masque la liste et passe les options sur une ligne. Quand le constructeur est
  ouvert, Générer/Importer s'affichent en overlay au-dessus de l'éditeur (voir
  ci-dessous) et un brouillon généré par IA laisse le panneau et son résumé
  visibles en volet docké à droite (`#builder-draft-note`).
- **Éditeur en 3 volets (desktop ≥ 1280)** : sous la sidebar hôte de 240 px,
  `#builder` occupe tout l'espace restant avec grille
  `--rail-w / minmax(0, 1fr) / --chat-w` (largeurs indicatives 1280 =
  244/464/332, 1920 = 298/942/440, 2560 = 300/1580/440). Le **rail**
  (`#pane-rounds`) contient « ‹ Mes quiz », pastille brouillon, titre
  « Nouveau quiz » / édition, champ `#quiz-title`, compteurs `N manches` /
  `N prêtes` / `N à compléter`, actions « Générer avec l'IA » / « Importer une
  playlist », liste `#rail-rounds` de `.round-item` (numéro, question, source,
  statut ✓/⚠, sélection active), bouton `#add-round` et la **savebar unique**
  `#editor-savebar` (métadonnées, `#save-quiz`, hint) déplacée dans le rail,
  collante (`position: sticky`) en bas. Le **volet édition**
  (`#pane-edit`) affiche la manche sélectionnée (`.builder-round.is-selected`,
  les autres restent dans le DOM masquées) avec en-tête « Manche X sur Y »,
  navigation `#builder-prev` / `#builder-next` / `#builder-position`, sections
  `Source audio` (preview iTunes/Deezer, lecteur, départ/durée), `Indice
  visuel` (replié en `<details class="fold fold--image">`, champ `.r-img`,
  aperçu `.r-img-preview` avec texte alternatif) et `Question et propositions`
  (pastille `.option-swatch`, radios) ; YouTube est replié
  (`<details class="fold fold--yt">`) et s'ouvre automatiquement si une valeur
  existe ou si la manche porte `audioMissing` (pas d'extrait résolu) ; à partir
  de 1760 px les blocs média/formulaire passent en 2
  colonnes. Le **volet assistant** (`#ai-chat`) occupe la colonne droite. Les
  panneaux `#ai-panel` / `#import-panel` s'ouvrent en overlay centré
  (`body.host-editor-panel-open`) sans perdre le brouillon ; après génération,
  le panneau reste docké à droite (`ai-panel--result-docked`) pendant que
  l'éditeur reste cliquable. Chaque volet défile en interne, le document ne
  défile pas (`body.host-editor-open { overflow: hidden }`). Un brouillon généré
  en mode image affiche l'image, son aperçu, les options et la réponse sans
  extrait audio ; les cartes restent accessibles avec leurs libellés explicites
  et ne débordent pas à 375×812.
- **Éditeur 1024–1279** : rail + édition visibles côte à côte ; l'assistant
  s'ouvre dans un **tiroir overlay droit** (`#builder.chat-open`, largeur
  `min(388px, 92vw)`) depuis `#rail-open-chat` (`aria-controls`,
  `aria-expanded`). `#chat-close` et `#chat-backdrop` ferment le tiroir, Échap
  aussi ; le focus entre dans le tiroir, boucle avec Tab/Maj+Tab et revient au
  bouton d'ouverture, sans démonter la conversation ni le composer. Le tiroir se
  ferme automatiquement si le breakpoint change.
- **Éditeur mobile < 1024 (vérifié 375×812)** : en-tête compact
  `.builder3__mobilehead` (retour `#mobile-back`, titre `#mobile-quiz-title`,
  pastille `#mobile-draft-pill`) sous la top bar hôte, puis onglets ARIA
  `Manches / Édition / Assistant` (`role="tablist"`, `role="tab"`,
  `aria-selected`, `aria-controls`, roving `tabindex`, flèches gauche/droite,
  `Home`/`End`) et une seule pane visible (`.pane.is-active`). La savebar
  unique `#editor-savebar` est déplacée dans `#builder` en pied d'écran (hors
  rail). Sélectionner une manche dans `#rail-rounds` bascule automatiquement
  sur l'onglet Édition ; les champs du brouillon, le fil de conversation et le
  texte du composer survivent aux changements d'onglet. Cibles ≥ 44 px, focus
  visible, `prefers-reduced-motion` neutralise les transitions, zéro
  débordement horizontal.
- **Validation YouTube (constructeur, aperçu, partie)** :
  - dans chaque carte de manche, la rangée `.r-yt-row` regroupe le champ
    `.r-yt`, le bouton `.r-yt-check` (**🔍 Vérifier**, ≥ 44 px, désactivé pendant
    la vérification, `aria-busy`) et **▶️ Aperçu** ; juste dessous,
    `.r-yt-status` (`role="status"`, `aria-live="polite"`) affiche un état
    explicite et coloré **jamais par la couleur seule** : `.r-yt-status--checking`
    (⏳ vérification en cours), `--ok` (✓ lisible avec son — piste audio
    détectée), `--rejected` (✕ message français précis), `--unverified`
    (⚠ son non vérifié : réseau, timeout ou mur anti-bot), `--idle` (non
    vérifiée / extrait officiel prioritaire) ; les textes restent lisibles dans
    les thèmes sombre et clair ;
  - l'import affiche `#import-skipped` (liste à puces des vidéos écartées avec
    titre + raison) sous `#import-error` en cas d'échec 422, et une note
    `#builder-draft-note` + toast résument les vidéos écartées en mode relecture ;
  - la modale d'aperçu `#preview-modal` affiche `#preview-note` (rappel autoplay /
    silence) et le lien de secours `#preview-open-youtube` ;
  - sur l'écran de manche hôte, `#yt-stage-overlay` (`role="status"`,
    `aria-live="assertive"`) superpose un message et jusqu'à trois actions
    explicites : `#yt-unlock-btn` (autoplay bloqué), `#yt-retry-btn` (réessayer),
    `#yt-continue-btn` (continuer sans son) ;
  - sur le téléphone joueur, l'option « son sur les téléphones » affiche
    `#player-audio-label` (état clair : « Son en cours… » ou message d'erreur
    ⚠️) et le bouton de secours/réessai `#player-audio-btn`
    (« 🔊 Appuie pour lancer le son » / « ↻ Réessayer le son », masqué quand le
    son joue réellement).
- **Assistant IA du constructeur** : volet `#ai-chat` (ou tiroir/onglet selon
  la largeur). En-tête `#ai-chat-title` + sous-titre `#chat-sub`
  (`Contexte LLM : n / 20 derniers messages` dès qu'un message existe) + badge
  `#ai-chat-badge` (`Conversation reprise`, ou `Indisponible` sans
  `OPENAI_API_KEY` avec notice `#ai-chat-unavailable` et contrôles désactivés
  sans aucun appel réseau) + bouton `#ai-chat-clear` (« Effacer », visible dès
  qu'un message existe) et `#chat-close` (tiroir). Journal `#ai-chat-log` en
  `role="log"` (`aria-live="polite"`, `aria-busy` pendant l'envoi) avec bulles
  `.ai-chat__bubble--user` (fond `--accent`, texte blanc) et
  `.ai-chat__bubble--assistant` (fond `--surface-2`, texte `--text`), en-têtes
  « Vous » / « Assistant IA » et horodatage, texte en `overflow-wrap: anywhere`.
  Champ étiqueté `#ai-chat-input` (1000 caractères max, compteur
  `#ai-chat-counter`, `Ctrl/⌘+Entrée` pour envoyer) et bouton `#ai-chat-send`
  « Envoyer » / « ⏳ Envoi… » ; statut `#ai-chat-status` (`role="status"`) et
  erreur `#ai-chat-error` (`role="alert"`). Pendant l'envoi, champ, bouton et
  effacement sont désactivés. Une erreur ou un no-op ne modifie jamais les
  manches ; en cas d'erreur la bulle optimiste est retirée et la demande
  restaurée. Pour un no-op (`changed: false`), la bulle assistant n'affiche
  jamais un faux succès du texte LLM : une affirmation de modification est
  remplacée par la note « Aucune modification effective n'a été appliquée au
  brouillon. » et le statut indique « Aucune modification appliquée au
  brouillon. » ; un succès partiel affiche le bilan exact des manches mises à
  jour et écartées. En cas de schéma LLM incompréhensible ou de JSON tronqué
  (502), l'alerte affiche le message contrôlé invitant à reformuler ou
  réessayer, avec la raison précise bornée, complétée si besoin par
  `Code : <code>.` et `Réf. logs : <requestId>.` (identifiant corrélé aux logs
  serveur `[ai-chat]` et à l'en-tête `X-Request-Id`), sans nouvelle bulle
  assistant ni faux succès ; les bulles précédentes restent visibles. Le texte
  de l'alerte est injecté uniquement via `textContent` (longueur max 1800
  caractères), jamais en HTML : un `<img onerror=…>` renvoyé par le serveur
  s'affiche littéralement sans créer d'élément ni exécuter de script. La
  requête envoie aussi le `scope` courant (`quiz:<id>`/`draft:<id>` valide)
  pour corréler les logs. L'application d'une réponse préserve `editingQuizId`, le titre du
  constructeur, la note de brouillon et le libellé de sauvegarde. Les
  changements d'image renvoyés par l'assistant (`changed: true`) sont appliqués
  immédiatement au constructeur : champ `.r-img`, aperçu `.r-img-preview`
  (image avec texte alternatif) et options de la manche, sans audio ni
  sauvegarde automatique ; un no-op ou une erreur laisse la manche image et son
  aperçu intacts. Aucun enregistrement automatique du brouillon : `#save-quiz`
  reste la seule sauvegarde. Sous 560 px, le textarea et le bouton s'empilent
  en pleine largeur ; `prefers-reduced-motion` coupe l'animation des bulles.
  **Persistance** : la conversation est enregistrée dans PostgreSQL
  (`ai_chat_sessions`, créée de façon idempotente dans `init()`, TTL glissant
  7 jours, quota 20 sessions/compte, repli mémoire sans `DATABASE_URL`) par
  portée `quiz:<id>` ou `draft:<id>` ; l'identifiant de brouillon est stable par
  onglet dans `sessionStorage` (`bt_ai_chat_draft_id`) et renouvelé après
  enregistrement/migration ou remplacement du brouillon. API authentifiée
  `GET/POST/DELETE /api/ai-chat/session?scope=…` (zod strict, propriétaire
  dérivé du serveur, démos refusées 403, version optimiste 409, panne 503
  `chat_session_unavailable`, migration `draft → quiz` à l'enregistrement via
  `aiChatDraftId`). À l'ouverture, un état « Chargement de la conversation… »
  précède la restauration : badge « Conversation reprise », note « N messages
  restaurés depuis ton compte », bulles et compteur de contexte ; `pendingTurn`
  est remis dans le composer **sans auto-envoi**. Avant l'appel LLM le tour est
  pré-enregistré (`pendingTurn`), puis le tour complet est persisté ; un échec
  réseau/LLM ne crée pas de faux message assistant, un conflit recharge la
  dernière session avec `#chat-conflict-note` et restaure la demande. « Effacer »
  ouvre une confirmation inline (`#chat-confirm`, compteur, Annuler/Effacer) :
  `DELETE` serveur + vidage local/statut, brouillon et manches conservés. Les
  notes discrètes `#chat-offline-note` / `#chat-expired-note` couvrent serveur
  indisponible et TTL expiré ; la déconnexion purge l'état mémoire et la portée
  stockée. Pas de bouton « Nouvelle conversation » en v1.
- **Lobby** : `.lobby-layout` deux colonnes ; à gauche `.lobby-hero` (code en
  très grand, QR, URL, copie) ; à droite `.lobby-side` (mur des joueurs ou
  cartes d'équipes, récap des réglages `#lobby-recap`, CTA unique
  `#start-game`, aide partie auto).
- **Manche mobile** : `.player-options .option` (≥ 56 px, 68 px sur petit
  écran), `.option__key` + `.option__shape` + `.option-check`, verrou
  `.player-lock-btn` pleine largeur, un seul message `#q-status`.
- **Mode écrit et autocomplétion** : formulaire `.write-answer` (champs ≥ 48 px
  et police ≥ 16 px), panneau `.write-suggest` en superposition au-dessus de la
  couche de jeu (`z-index: 120`), positionné sous le champ ou au-dessus via
  `.write-suggest--above` selon l'espace/clavier mobile, scroll interne et
  largeur bornée au champ. Options ≥ 48 px avec sous-titre artiste, combobox
  ARIA (`role="combobox"`, `aria-activedescendant`) reliée à une `role="listbox"`,
  états discrets annoncés en `role="status"` (`.sr-only`), cibles tactiles sans
  fermeture prématurée du panneau, thèmes sombre/clair.
- **Feedback joueur** : bannière résultat, carte réponse + pochette, carte
  rang/score (`#feedback-rank`, `#feedback-score`), répartition
  (`#feedback-correct-count`, `#feedback-distribution`), classement.
- **Résultats hôte** : héros de révélation, grille répartition/classement,
  actions (`Manche suivante`, `Terminer`, `Annuler` isolée).
- **Fin de partie** : podium 3 marches avec avatars, palmarès dédié
  (`#final-awards` / `#player-awards`), classement complet, méta
  (`N joueurs · N manches · N récompenses`), actions `Rejouer ce quiz` et
  `Accueil` côté hôte.

## Passe mobile (320–430 px portrait, 667×375 paysage)

- **Viewport et safe-areas** : `index.html`, `join.html` et `present.html`
  déclarent `viewport-fit=cover` ; la barre mobile hôte fait 56 px + zone sûre
  haute (le constructeur commence exactement à sa hauteur), la savebar de
  l'éditeur, les onglets, les feuilles modales et le bas des écrans joueur
  ajoutent `env(safe-area-inset-*)`. Les écrans sans top bar (connexion) et le
  drawer/sidebar mobile s'inclinent aussi dans les marges sûres.
- **Cibles tactiles et champs** : sous 1024 px (même sans `pointer: coarse`),
  boutons, onglets, boutons icônes de la barre hôte (46 px), résumés de menu,
  contrôles de manche et labels de case font ≥ 44 px ; les champs de l'éditeur
  et le formulaire écrit sont à 16 px minimum pour empêcher le zoom iOS.
  `#ai-skip-verify` garde une case native compacte grâce au reset global
  `input[type=checkbox], input[type=radio]`, son libellé servant de cible.
- **Panneau IA** : sur mobile, l'ouverture ne focalise plus `#ai-theme` (le
  clavier ne masque plus les réglages) ; les 4 réglages s'empilent sous 560 px,
  l'introduction longue est masquée quand le panneau est docké, l'en-tête
  « Fermer » reste collant et le panneau défile jusqu'au récapitulatif après
  génération. Le toast de succès est arrondi 16 px (plus de pilule géante),
  remonte au-dessus de la savebar (`bottom: 84px`) et passe au-dessus du
  panneau docké ; sur desktop le panneau docké dispose de réglages en 2
  colonnes pour ne plus écraser les champs.
- **Modale de salle** : sous 560 px, les modales deviennent des feuilles
  basses ; le footer de `#room-config-modal` est collant avec fond de surface
  et CTA pleine largeur toujours visible (safe-area basse), quelle que soit la
  position de défilement, modes équipes/écrit/auto compris.
- **Éditeur mobile** : les trois onglets ARIA `Manches / Édition / Assistant`
  restent la seule navigation, la savebar unique est collante en bas et les
  formulaires longs (chat IA compris) ne débordent jamais horizontalement ; le
  placeholder du chat est raccourci pour tenir à 320 px.
- **Écran public et joueur** : sous 560 px, l'égaliseur de `.present-audio`
  passe au-dessus de son libellé (fini le texte vertical « À vous de jouer ! »
  à 320 px) ; l'en-tête de marque est compacté à ≤ 560 px pour garder les
  boutons son/thème sur une seule ligne à 320 px. En fin de partie,
  `#final-score` sépare les points (`.final-score__points`, jamais coupés) et
  le nom d'équipe (`.final-score__team`, plus petit, multi-lignes propre).
- **Tests** : `e2e/mobile.spec.ts` couvre 375×812 et 320×568 (voir
  Vérifications) ; la passe d'audit visuelle a aussi vérifié 360×640, 390×844,
  430×932, 667×375 et les thèmes sombre/clair.

## Microcopie

- Vocabulaire unifié : **« quiz »** (et non « blindtest ») dans l'interface
  hôte : « Lance un quiz », « Titre du quiz », « le quiz est créé ».
- Libellés orientés action : `Démarrer la partie`, `Révéler la réponse`,
  `Rejouer ce quiz`, `Accueil`, `Enregistrer le quiz` / `Mettre à jour`.
- Accueil hôte : `Ouvrir une salle`, `Créer de zéro` / `Ouvrir le constructeur`,
  `Générer avec l'IA` (ou badge `Indisponible` + notice `OPENAI_API_KEY`),
  `Importer une playlist YouTube` (ou `Indisponible` si le serveur n'a pas de
  clé API), `Aucun quiz perso pour l'instant`, `Impossible de charger les
  quiz.` + `Réessayer`. Le menu « ⋯ » reste le seul point d'accès aux actions
  secondaires (contrat : premier bouton de la rangée = ouverture de salle).
- Ne pas modifier les chaînes contractuelles testées : toasts de validation
  (`Manche N : …`, `Il faut au moins une manche.`, `💾 Enregistrer le quiz`,
  `💾 Mettre à jour`, `💾 Enregistrement…`), `🎧 Son du blindtest`, décompte
  `Prochaine chanson dans N…`, question par défaut `Quel est ce morceau ?`.
- Validation YouTube : `✓ Lisible avec son — piste audio détectée.`,
  `⚠ Son non vérifié : …`, `✕ …`, `🔈 Le navigateur a bloqué la lecture
  automatique de la vidéo.`, `↻ Réessayer`, `Continuer sans son`,
  `↻ Réessayer le son`.
- Messages d'état courts, sans ponctuation superflue, avec un seul message
  actif à la fois sur le téléphone joueur.
- Résumé de génération IA : chaque candidat écarté est libellé avec sa raison
  (`proposition IA invalide`, `doublon`, `chanson de référence exclue`,
  `aucun extrait vérifié`, `recherche YouTube en échec`, `vidéo YouTube
  indisponible ou non vérifiée`, `image indisponible`), au plus trois détails
  affichés ; les manches conservées sans image ou sans extrait sont résumées
  avec leurs numéros (`N image(s) manquante(s) (manche(s) …)`,
  `N extrait(s) à compléter (manche(s) …)`), et un toast d'avertissement non
  bloquant les rappelle à l'enregistrement (« Image manquante — manche … » /
  « Extrait(s) à compléter — manches … »).

## Checklist accessibilité

- [ ] **Contraste** : tout nouveau couple texte/fond figure dans
      `src/ui-theme.test.ts` ou réutilise un jeton déjà testé (AA minimum).
- [ ] **Thème clair** : utiliser `--line` / `--line-strong` / `--surface*`,
      jamais `rgba(255,255,255,…)` pour les bordures ou textes ; vérifier les
      états hover/focus dans les deux thèmes.
- [ ] **Cibles tactiles** : ≥ 44 px pour boutons, liens et contrôles ;
      options joueur ≥ 56 px de hauteur (68 px sur mobile).
- [ ] **Focus clavier** : anneau `--focus-ring` visible (3 px, offset 2 px) sur
      boutons, liens, champs, options ; modales avec focus piégé et Échap.
- [ ] **Sémantique** : landmarks `<aside>` / `<nav>` / `<main>` avec labels
      explicites, `aria-live="polite"` sur les statuts qui changent,
      `role="alert"` sur les toasts d'erreur, `role="timer"` sur le minuteur,
      `aria-pressed` sur les choix, `aria-current="page"` sur la navigation
      active, `aria-label` explicites sur les boutons icônes.
- [ ] **Sidebar / drawer hôte** : une seule source de vérité par contrôle
      (pas de doublon d'ID), drawer mobile fermable par Échap, fond, bouton ✕
      ou navigation, focus piégé puis restitué au bouton menu, cibles ≥ 44 px,
      contenu principal jamais recouvert par la sidebar desktop.
- [ ] **Couleur jamais seule** : lettre + forme + coche sur les options,
      libellés texte sur les répartitions et pastilles de statut.
- [ ] **Mouvement** : `prefers-reduced-motion: reduce` coupe confettis
      (`common.js` + `.confetti-canvas`), animations de podium, flamme de
      série, spinner, transitions du drawer hôte et transitions décoratives ;
      l'information reste visible.
- [ ] **Responsive** : pas de débordement horizontal à 320 px, 360 px, 375 px,
      390 px, 430 px, 667×375 (paysage), 1280 px, 1920 px ni 2560 px, dans les
      deux thèmes ; cibles ≥ 44 px et champs ≥ 16 px sur mobile ; safe-areas
      `viewport-fit=cover` respectées ; coque hôte pleine largeur sur desktop
      (sidebar au bord gauche, zone principale sur le reste de l'écran) ; barre
      d'enregistrement accessible sans scroll infini ; sidebar desktop ≥ 1024 px
      (colonnes de partie repliées sous 1180 px pour garder de la place au
      contenu) et top bar compacte + drawer sous 1024 px ; éditeur en 3 volets
      ≥ 1280 px (244/464/332 à 1280, 298/942/440 à 1920, 300/1580/440 à 2560,
      éditeur 2 colonnes ≥ 1760), tiroir assistant 1024–1279 avec focus piégé et
      restitué, onglets ARIA mobiles avec une seule pane visible et état conservé.
- [ ] **Conversation IA persistée** : restauration après reload (badge, note,
      compteur de contexte, historique renvoyé), `pendingTurn` non auto-envoyé,
      Effacer avec confirmation inline + `DELETE` + brouillon conservé,
      isolation par compte et démos refusées côté API, migration
      `draft → quiz` à l'enregistrement.
- [ ] **Alertes IA diagnostiques** : raison précise + `Code : …` +
      `Réf. logs : …` visibles dans `#ai-chat-error` (`role="alert"`), bornées
      et rendues via `textContent` (aucune injection HTML), `scope` envoyé et
      logs `[ai-chat]` corrélés sans secret.
- [ ] **Nettoyage d'état** : aucune image, options, verrou ou message de la
      manche précédente ne subsiste sur les écrans attente/décompte/chargement.
- [ ] **Indice visuel / manches image** : le champ Image et l'aperçu
      `.r-img-preview` sont correctement étiquetés (`aria-label`, texte
      alternatif), l'image est affichée en deux couches — calque flou statique
      pré-flouté une seule fois dans un `<canvas>` basse résolution (≤ 512 px
      de bord le plus long, rayon initial proportionnel à la diagonale
      affichée ~5,5 %, bornes 6–96 px, rayon canvas mis à l'échelle ; repli
      `filter` statique) sous image nette dont seule l'opacité progresse via
      une animation Web Animations linéaire pilotée par le temps restant réel
      (aucune transition CSS d'opacité, aucune animation de `filter` coûteuse
      sur mobile) — couvre exactement l'image à 375×812 et 1920×1080 sans
      débordement, suit la même courbe sur hôte, joueur et écran public ainsi
      qu'en `prefers-reduced-motion`, se met en pause avec la manche, est nette
      animation annulée à 0 restant, et masque une image cassée sans alt
      visible ; le snapshot/reconnexion en cours de manche envoie
      `remainingSeconds` (serveur, figé en pause) pour que le minuteur et
      l'indice reprennent au même point que l'hôte ; les barres de progression
      hôte/joueur/public sont animées par `transform: scaleX(...)`
      (`transform-origin: left`, `will-change: transform`) et jamais par
      `width` pour ne pas repeindre la page à chaque tick ; le sélecteur
      `#ai-media-mode` reste accessible au clavier avec son aide
      `aria-describedby` aux deux thèmes et à 375×812.
- [ ] **Manches sans extrait (skipVerification)** : la case `#ai-skip-verify`
      n'est visible qu'en mode audio, est masquée/décochée en mode image et
      n'envoie `skipVerification: true` que cochée ; les manches `audioMissing`
      affichent un badge « Extrait à compléter » dans le rail et un
      avertissement non bloquant dans le volet (volet Source YouTube ouvert,
      `data-audio-missing="1"`), la barre d'enregistrement et le toast listent
      les manches concernées, et l'enregistrement reste possible sans blocage.
- [ ] **Sans spoiler** : les propositions restent masquées tant que l'extrait
      n'a pas réellement démarré (hôte/public), la pochette n'apparaît qu'à la
      révélation.

## Vérifications

```bash
npm test                                       # unitaires + intégration (dont src/ui-theme.test.ts)
npm run typecheck
npx playwright test --project=chromium         # dont e2e/mobile.spec.ts (375×812 + 320×568), e2e/ui-ux-v2.spec.ts, e2e/host-sidebar.spec.ts, e2e/ai-chat.spec.ts, e2e/editor-3panes.spec.ts et e2e/ai-quiz.spec.ts (modes image et sans vérification)
```

Captures de contrôle recommandées (375 px et 1280 px, thème sombre et clair) :
accueil hôte (liste vide, liste avec quiz perso + démos, constructeur ouvert,
drawer mobile ouvert/fermé), éditeur, assistant IA du constructeur (bulles
utilisateur/assistant, brouillon modifié, thème sombre et clair, 1280 px et
375 px), panneau IA mobile centré puis docké au-dessus de la savebar, modale
de salle en feuille basse avec CTA collant, lobby, manche hôte (après le
décompte), question mobile, feedback mobile, résultat hôte, fin de partie
hôte/joueur (320 px inclus).
