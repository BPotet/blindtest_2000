# ui-ux

_Spec de l'interface hôte et joueur livrée : coque à sidebar desktop / drawer
mobile, éditeur de quiz en 3 volets (structure, édition, assistant IA) avec
variantes 1024–1279 et mobile, et accessibilité transverse. Les contrats DOM et
les chaînes testées restent stables._

## Requirements

### Requirement: Éditeur de quiz en 3 volets sur desktop ≥ 1280
Sous la sidebar hôte conservée (240 px), le constructeur SHALL occuper tout
l'espace restant avec trois volets internes qui défilent indépendamment :
rail « Structure & quiz » (`~244–300 px`), édition de la manche sélectionnée
(`minmax(0, 1fr)`) et assistant IA (`~332–440 px`). Les largeurs indicatives
SHALL être 244/464/332 px à 1280, 298/942/440 px à 1920 et 300/1580/440 px à
2560. Le volet central SHALL passer en 2 colonnes (média + formulaire) à partir
de 1760 px et rester en 1 colonne en dessous.

Le rail SHALL contenir le retour « Mes quiz », l'état brouillon, le titre, le
champ de titre du quiz, les compteurs (manches/prêtes/à compléter), les actions
« Générer avec l'IA » / « Importer une playlist », la liste `.round-item` des
manches avec sélection active, le bouton « Ajouter une manche » et une savebar
unique (`#editor-savebar`) collante en bas du rail (`position: sticky`). Le
volet d'édition SHALL conserver tous les champs et hooks existants (preview
iTunes/Deezer, lecteur, départ/durée, YouTube replié avec vérification, image
repliée, question, 4 propositions avec radios, réponse révélée, navigation
précédente/suivante) et n'afficher que la manche sélectionnée ; les autres
cartes restent dans le DOM mais masquées. Le volet assistant SHALL conserver
les contrôles et états de conversation existants (en-tête, contexte LLM
`n / 20`, badge de reprise, fil, statut/erreur, composer, Effacer).

Les panneaux Générer/Importer SHALL s'ouvrir en superposition dans l'éditeur
sans perdre le brouillon ; après génération, le panneau/résultat reste visible
en volet docké à droite pendant que l'éditeur reste interactif. Fermer
l'éditeur SHALL refermer les panneaux superposés. Les thèmes sombre/clair, les
jetons existants et le comportement de la sidebar restent inchangés.

#### Scenario: Layouts 1280, 1920 et 2560
- **WHEN** l'hôte ouvre l'éditeur à 1280, 1920 ou 2560 px de large
- **THEN** la sidebar fait 240 px, les trois volets sont visibles aux largeurs
  attendues, le document ne déborde pas horizontalement, le scroll reste
  interne aux volets et la savebar collante reste dans le rail, visible dans le
  viewport ; l'éditeur passe en 2 colonnes à 1920 et 2560

#### Scenario: Panneaux Générer et Importer superposés
- **WHEN** l'hôte ouvre Générer ou Importer depuis le rail puis les ferme
- **THEN** le panneau s'affiche en overlay au-dessus de l'éditeur sans perdre
  son état, et Échap/fermeture rend l'éditeur interactif ; une génération
  réussie laisse le résultat docké visible à droite du constructeur

### Requirement: Tiroir assistant 1024–1279
Entre 1024 et 1279 px, le rail et l'édition SHALL rester visibles côte à côte
et l'assistant IA SHALL s'ouvrir dans un tiroir overlay à droite depuis le
bouton du rail (`#rail-open-chat`, `aria-expanded`). Le tiroir SHALL piéger le
focus, se fermer par Échap, clic sur le backdrop ou bouton dédié, et restituer
le focus au bouton d'ouverture sans perdre l'état de conversation ni le texte
du composer. Le tiroir se ferme automatiquement au changement de breakpoint.

#### Scenario: Ouverture, focus et fermeture du tiroir
- **WHEN** l'hôte ouvre le tiroir à 1100 px, tape un message, navigue au
  clavier puis ferme par Échap, backdrop ou bouton
- **THEN** le tiroir devient visible avec `aria-expanded="true"`, le focus
  entre dans son premier contrôle et boucle avec Tab/Maj+Tab, la fermeture
  restitue le focus à `#rail-open-chat` et rouvrir retrouve le texte saisi

### Requirement: Mobile < 1024 : onglets ARIA et une seule pane
Sous 1024 px (vérifié à 375×812), l'éditeur SHALL afficher un en-tête compact
(retour, titre du quiz, pastille brouillon) sous la top bar hôte, puis trois
onglets ARIA `Manches / Édition / Assistant` avec roving tabindex, navigation
par flèches gauche/droite, Home et End. Une seule pane SHALL être visible à la
fois ; l'état du brouillon et de la conversation SHALL survivre aux changements
d'onglets. Sélectionner une manche dans le rail SHALL basculer automatiquement
sur l'onglet Édition. La savebar unique `#editor-savebar` SHALL être placée en
pied d'écran, hors du rail, avec les mêmes textes et le même bouton
`#save-quiz`.

#### Scenario: Conservation d'état entre onglets
- **WHEN** l'hôte mobile ajoute/sélectionne une manche, modifie sa question,
  ouvre l'assistant, envoie un message, change d'onglet puis revient
- **THEN** la manche sélectionnée et ses champs sont conservés, la conversation
  et le brouillon du composer restent présents, et l'ajout/sélection d'une
  manche ramène sur Édition

#### Scenario: Navigation clavier et accessibilité mobile
- **WHEN** l'hôte navigue dans les onglets au clavier
- **THEN** seul l'onglet actif porte `tabindex="0"` et `aria-selected="true"`,
  les flèches/Home/End déplacent le focus et la sélection, chaque cible
  principale fait au moins 44 px, le focus reste visible et
  `prefers-reduced-motion` neutralise les transitions

#### Scenario: Zéro débordement mobile
- **WHEN** l'éditeur mobile est ouvert à 375×812
- **THEN** ni le document ni le constructeur ne présentent de débordement
  horizontal

### Requirement: Indice visuel progressif fluide sur mobile et PC
Sur les trois vues (hôte, joueur, écran public), l'indice visuel d'une manche
image SHALL être composé de deux couches superposées : un calque flou statique
pré-flouté une seule fois dans un `<canvas>` basse résolution (bord le plus
long ≤ 512 px, dessiné avec `ctx.filter: blur(...)` ; repli `filter: blur(...)`
statique si `ctx.filter` est indisponible) et l'image nette dont seule
l'opacité progresse. Le rayon de flou initial SHALL être proportionnel à la
diagonale affichée de l'image (~5,5 %, bornes 6–96 px ; rayon canvas mis à
l'échelle) pour que le flou relatif soit le même sur mobile 375 (~20 px) et PC
1920 (~53 px) ; un rayon fixe de 20 px rendait le flou 2,7× plus faible sur PC
et le dé-floutage perçu plus lent. Le filtre de l'image nette SHALL rester
`none` pendant toute la manche (aucune animation de `filter: blur()`, coûteuse
sur mobile à DPR élevé) et le calque flou SHALL couvrir exactement l'image dans
son cadre (`position: relative`). La progression de l'opacité de la couche
nette SHALL être pilotée par une animation Web Animations linéaire
(`element.animate([{opacity}, {opacity: 1}], {duration: temps restant,
easing: 'linear', fill: 'forwards'})`), sans transition CSS d'opacité : elle
suit l'horloge réelle (insensible aux ticks/jank du minuteur et à la règle
globale `prefers-reduced-motion` sur les transitions), démarre au premier
tick/snapshot/reprise depuis le temps déjà écoulé, se met en pause avec la
manche (`pause()`/`currentTime`) et à 0 restant l'animation est annulée pour
figer la couche nette à opacité 1. Le snapshot/reconnexion d'un joueur en cours
de manche SHALL porter le temps restant serveur autoritaire (`remainingSeconds`)
pour que le minuteur et l'indice reprennent au même point que l'hôte, avec la
durée pleine de la manche comme total de référence. Les barres de progression
hôte, joueur et écran public SHALL être animées par `transform: scaleX(...)`
(`transform-origin: left`, `will-change: transform`), jamais par `width`, afin
que chaque tick du minuteur n'invalide ni ne rastérise la page ou les couches
de l'indice (en particulier sur grand écran PC à DPR élevé). Le rythme du
dé-floutage SHALL être identique sur mobile, PC et en mouvement réduit. En cas
d'échec de chargement, l'indice SHALL être masqué sans afficher le texte
alternatif.

#### Scenario: Progression fluide à 375×812 et netteté à 0 restant
- **WHEN** une manche image se déroule sur une vue joueur 375×812
- **THEN** le calque flou canvas pré-flouté (sans `filter: blur` CSS plein
  format) recouvre exactement l'image, l'opacité de la couche nette part de 0,
  progresse entre 0 et 1 via une animation Web Animations linéaire (aucune
  transition CSS d'opacité) sans jamais animer le filtre de l'image nette, et à
  0 restant les trois vues affichent la couche nette à opacité 1, animation
  annulée

#### Scenario: Grand écran PC 1920×1080 et barres composites
- **WHEN** une manche image se déroule sur une vue hôte 1920×1080 avec des
  joueurs mobiles 375×812 (normal et `prefers-reduced-motion: reduce`)
- **THEN** le canvas flou reste plafonné à 512 px de bord le plus long (pas de
  raster de `filter: blur(20px)` 1600×900), le flou initial est proportionnel à
  l'image affichée, les trois vues suivent la même courbe d'opacité aux mêmes
  instants jusqu'à opacité 1 animation annulée à 0 restant, et les barres de
  progression avancent par `transform: scaleX(...)` sans modifier leur largeur
  CSS de layout

#### Scenario: Mouvement réduit et image cassée
- **WHEN** `prefers-reduced-motion: reduce` est actif ou que l'URL de l'image
  échoue
- **THEN** le dé-floutage garde la même animation linéaire et le même rythme
  (aucune transition CSS à neutraliser) et une image cassée est masquée (cadre,
  calque flou et image nette retirés) sans alt visible

#### Scenario: Reprise en cours de manche (snapshot / reconnexion)
- **WHEN** un joueur rejoint, rafraîchit ou se reconnecte pendant une manche
  déjà lancée (ou après une pause)
- **THEN** le snapshot inclut `remainingSeconds` (temps serveur, figé en pause)
  et le joueur aligne son minuteur et son indice visuel sur ce temps restant,
  avec la durée pleine de la manche comme total

### Requirement: Accessibilité et cohérence transverse
L'application SHALL conserver les cibles tactiles ≥ 44 px, les focus visibles
avec `--focus-ring`, les contrastes AA/AAA des deux thèmes, les rôles ARIA
(`tablist`/`tab`/`tabpanel`, `role="log"`, `status`, `alert`, `alertdialog`) et
la réduction des animations via `prefers-reduced-motion`. Les fonctionnalités
et contrats existants (accueil, sidebar/drawer, lobby, jeu hôte/joueur,
résultats, import, génération, chat, aperçus, validation YouTube, thèmes)
restent disponibles.

#### Scenario: Non-régression des contrats existants
- **WHEN** la suite e2e existante (hôte, sidebar, aperçus, validation YouTube,
  génération IA, chat IA, UI/UX) s'exécute après introduction des 3 volets
- **THEN** tous les parcours passent, y compris avec le DOM replié (détails
  YouTube/image) et les cartes de manches non sélectionnées masquées

### Requirement: Choix du mode de réponse et UI écrite accessible
La modale de configuration de salle SHALL proposer un choix explicite du mode
de réponse : « QCM (4 choix) » (défaut) ou « Écrit (artiste + titre) », avec
résumé dans la modale et le récapitulatif du lobby. Le mode SHALL être visible
sur les écrans hôte, joueur et public. En mode écrit, l'écran joueur SHALL
remplacer les boutons de propositions par deux champs étiquetés (Artiste, Titre
ou le champ adapté) avec consignes claires, cibles ≥ 44 px, focus visible,
compatible mobile 375×812, soumission par bouton (et Entrée), verrouillage
explicite de la réponse, et affichage de la réponse correcte au résultat. Le
mode QCM existant SHALL rester inchangé. Les commandes de pause et de reprise
en main de la partie automatique SHALL être accessibles au clavier avec des
libellés explicites et rester visibles sur mobile.

#### Scenario: Configuration du mode de réponse
- **WHEN** l'hôte ouvre la configuration de salle et choisit « Écrit »
- **THEN** le résumé affiche le mode écrit et la salle créée transmet ce mode au
  lobby, aux joueurs et à l'écran public

#### Scenario: Écran joueur en mode écrit sur mobile 375×812
- **WHEN** un joueur rejoint une salle en mode écrit et qu'une manche démarre
  à 375×812
- **THEN** il voit les champs Artiste et Titre (ou le champ adapté), les
  consignes, un bouton de validation ≥ 44 px, aucun débordement horizontal, et
  après envoi la réponse est verrouillée puis la réponse correcte est révélée au
  résultat

#### Scenario: Pause et reprise en main accessibles en partie automatique
- **WHEN** l'hôte joue une partie automatique au clavier ou sur mobile
- **THEN** les boutons de pause/reprise et de reprise en main sont visibles,
  focalisables, avec `aria-pressed` ou libellé explicite, et permettent de
  reprendre le contrôle manuel

### Requirement: Autocomplétion écrite accessible (clavier, lecteur d'écran, mobile)
Les champs Artiste et Titre du mode écrit SHALL exposer un motif combobox
accessible lorsqu'ils disposent de suggestions : `role="combobox"`,
`aria-autocomplete="list"`, `aria-expanded`, `aria-controls` vers la listbox des
options (`role="listbox"` / `role="option"`) et
`aria-activedescendant` sur l'option active. Le panneau SHALL s'ouvrir à partir
de 2 caractères (debounce 250 ms), se positionner sous le champ ou au-dessus si
l'espace inférieur est insuffisant (clavier mobile / petit viewport), rester dans
le viewport sans débordement horizontal ni vertical, et défiler à l'intérieur si
besoin. Les options SHALL être sélectionnables au clavier (↑/↓ déplacent
l'option active, Entrée choisit **sans soumettre** le formulaire, Échap ferme le
panneau sans vider le champ) et au clic/tap avec des cibles ≥ 44 px, sans que la
fermeture du panneau fasse retomber le tap sur le bouton de validation. Un clic
ou un focus dans le champ après Échap SHALL réafficher les suggestions en cache.
Les états chargement, vide et erreur SHALL être discrets, annoncés via une zone
`role="status"` / `aria-live`, sans modale ni alerte bloquante. Le focus clavier
SHALL rester visible, les champs conserver une police ≥ 16 px, le rendu rester
lisible dans les thèmes sombre et clair, et les animations respecter
`prefers-reduced-motion`. Le panneau SHALL rester au-dessus de la couche de jeu
(z-index supérieur) sans casser les modes QCM et automatique.

#### Scenario: Navigation clavier et lecteur d'écran
- **WHEN** un joueur au clavier ouvre les suggestions d'un champ puis navigue
  avec ↑/↓ et valide avec Entrée
- **THEN** l'option active est annoncée via `aria-activedescendant`, le champ est
  rempli et le formulaire n'est pas soumis ; Échap referme le panneau en gardant
  la saisie

#### Scenario: Autocomplétion sur mobile 375×812
- **WHEN** un joueur tape dans un champ en mode écrit sur mobile 375×812 (thèmes
  sombre et clair)
- **THEN** le panneau reste entièrement dans le viewport sans débordement
  horizontal, les options mesurent au moins 44 px, un tap choisit la suggestion
  sans soumettre, et une panne catalogue affiche un état discret sans bloquer la
  saisie libre

### Requirement: Annulation de partie et départ du lobby (confirmation accessible)
Le lobby hôte SHALL proposer une action visible et explicite « Annuler la
partie », et l'écran d'attente joueur une action « Quitter la salle d'attente »
visible uniquement tant que la salle est au lobby (masquée dès qu'une manche
démarre ou hors lobby). Ces actions destructrices SHALL passer par une modale de
confirmation partagée (`role="dialog"`, `aria-modal="true"`,
`aria-labelledby`/`aria-describedby`), avec focus initial sur l'action sûre
« Rester dans la salle », piège de Tab, fermeture par Échap ou clic sur le fond
sans effet de bord, focus restitué au déclencheur, cibles ≥ 44 px et bouton de
confirmation destructif distinct. Les messages de retour SHALL être honnêtes et
cohérents : hôte renvoyé au menu, joueur renvoyé à la connexion avec
« L'hôte a annulé la partie. » (fermeture) ou un toast de départ, écran public
en attente avec statut annulé (`role="status"`, `aria-live="polite"`), code et QR
invalidés. Le tout SHALL rester sans débordement sur mobile 375×812 (boutons de
confirmation empilés en pleine largeur) dans les thèmes sombre et clair.

#### Scenario: Modale de confirmation clavier et Échap
- **WHEN** l'hôte ou un joueur ouvre la confirmation puis appuie sur Tab/Escape,
  ou clique sur le fond
- **THEN** le focus reste piégé entre les deux actions, Échap ou le fond ferme
  sans émettre d'événement serveur, le focus revient sur le bouton déclencheur
  et la salle reste inchangée

#### Scenario: Annulation confirmée par l'hôte (desktop et mobile)
- **WHEN** l'hôte confirme « Oui, annuler la partie »
- **THEN** la salle est fermée, l'hôte revient sur l'accueil avec un toast, son
  stockage `bt_host` est nettoyé, et le bouton « Annuler la partie » reste
  accessible (≥ 44 px) à 375×812 sans débordement horizontal

#### Scenario: Joueur après annulation ou départ volontaire
- **WHEN** la salle est annulée par l'hôte ou que le joueur confirme « Quitter
  la salle »
- **THEN** le joueur revient à l'écran de connexion avec le message adapté,
  `bt_player` est nettoyé, et le bouton « Quitter la salle d'attente » est masqué
  hors salle d'attente (notamment pendant une manche)

#### Scenario: Écran public annulé
- **WHEN** l'hôte ferme la salle depuis le lobby
- **THEN** l'écran public revient sur la scène d'attente et affiche « L'hôte a
  annulé la partie. » dans un statut accessible annoncé poliment

#### Scenario: Non-régression du lancement normal
- **WHEN** un joueur rejoint une salle toujours ouverte et que l'hôte démarre
  la partie
- **THEN** la manche se lance normalement côté hôte et joueur, sans bouton de
  départ du lobby résiduel

### Requirement: Passe mobile transversale (375×812, 320×568 et paysage)
Tous les écrans hôte, joueur et public SHALL rester utilisables sans
débordement horizontal ni contrôle tronqué sur mobile portrait (320×568,
360×640, 375×812, 390×844, 430×932) et paysage (667×375), dans les thèmes
sombre et clair. Les pages hôte, joueur et publique SHALL déclarer
`viewport-fit=cover` et respecter `env(safe-area-inset-*)` sur les barres
collantes, la barre mobile hôte (hauteur 56 px + safe-area, alignée sur le haut
du constructeur), la savebar de l'éditeur, les onglets, les feuilles modales et
le bas des écrans joueur. Les cibles tactiles principales (boutons, onglets,
icônes de barre, résumés de menu, contrôles de manche, case de vérification
IA via son libellé) SHALL mesurer au moins 44 px, y compris aux largeurs
mobiles sans pointeur `coarse`, et les champs de l'éditeur et du formulaire
écrit SHALL rester à 16 px minimum pour éviter le zoom iOS. La case native
`#ai-skip-verify` SHALL conserver sa taille compacte (reset des contrôles
`checkbox`/`radio`) sans jamais devenir un bloc géant.

#### Scenario: Panneau IA et brouillon docké sur mobile
- **WHEN** l'hôte ouvre le panneau IA puis lance une génération sur mobile
  (375×812 ou 320×568), avec ou sans case « Ne pas vérifier les extraits »
- **THEN** les réglages s'empilent sans troncature, le champ thème ne reçoit
  pas le focus automatiquement (pas de clavier qui masque les réglages), les
  états chargement/erreur/succès restent lisibles et sans débordement, puis le
  brouillon s'ouvre dans le constructeur avec le panneau docké en feuille basse
  compacte : introduction longue masquée, en-tête collant avec fermeture
  toujours visible, panneau défilé jusqu'au récapitulatif, et toast de succès
  placé au-dessus de la savebar (z-index supérieur au panneau, coins arrondis
  multi-lignes) sans recouvrir le bouton d'enregistrement

#### Scenario: Modales et configuration de salle sur mobile
- **WHEN** l'hôte ouvre la modale de configuration de salle ou une autre
  modale sous 560 px
- **THEN** la modale s'affiche en feuille basse dans le viewport avec padding
  safe-area, le footer d'actions de configuration de salle est collant et le
  CTA principal reste visible et pleine largeur quelle que soit la position de
  défilement, y compris avec les modes équipes, écrit et automatique

#### Scenario: Fin de partie joueur lisible sur petit écran
- **WHEN** la partie se termine en mode individuel ou équipes sur 320–430 px
- **THEN** le score et l'équipe sont deux lignes distinctes (points jamais
  coupés au milieu du nombre, nom d'équipe en plus petit et sur plusieurs
  lignes si nécessaire), les confettis et cartes de classement ne provoquent
  aucun débordement horizontal

#### Scenario: Écran public et en-tête joueur sur 320 px
- **WHEN** une manche sans extrait (ou en mode écrit) s'affiche sur l'écran
  public à 320×568 ou en paysage 667×375
- **THEN** l'égaliseur et son libellé s'empilent sous 560 px sans texte en
  colonne, l'en-tête de marque reste compact et cliquable, et les trois vues
  respectent le viewport sans overflow horizontal

#### Scenario: Non-régression desktop 1280/1920/2560
- **WHEN** les mêmes correctifs sont actifs sur desktop
- **THEN** la sidebar 240 px et les trois volets du constructeur conservent
  leurs largeurs attendues, les modales restent centrées, le panneau IA docké
  affiche ses réglages sur deux colonnes sans champs écrasés et le toast
  remonte au-dessus de la savebar sans masquer les contrôles

### Requirement: Couverture e2e mobile dédiée
La suite e2e SHALL inclure `e2e/mobile.spec.ts` (Chromium, 375×812 et
320×568) couvrant sans réseau externe : connexion/accueil/panneau IA (case
compacte, pas d'autofocus, thème clair), modale de salle avec CTA collant,
éditeur mobile (onglets ARIA, génération IA avec `skipVerification`, état de
chargement, brouillon docké, toast au-dessus de la savebar, chat IA long),
partie QCM complète hôte + joueur jusqu'à la fin de partie, et écrans clés à
320×568 avec zéro débordement horizontal, cibles ≥ 44 px et champs ≥ 16 px.

#### Scenario: Exécution de la suite mobile
- **WHEN** `npx playwright test e2e/mobile.spec.ts --project=chromium` s'exécute
- **THEN** chaque écran visité vérifie l'absence de débordement horizontal et
  de cibles sous 44 px (tolérance sous-pixel) ainsi que les comportements
  spécifiques ci-dessus, tous les scénarios passant
