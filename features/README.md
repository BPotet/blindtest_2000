# Features BDD — Blindtest 2000

Ce dossier contient la documentation comportementale de l'application réelle
`BPotet/blindtest_2000`, rédigée en français avec les mots-clés Gherkin
standards en anglais (`Feature`, `Background`, `Scenario`, `Scenario Outline`,
`Examples`, `Given`, `When`, `Then`, `And`, `But`).

Les fichiers `.feature` décrivent le code, les tests et les spécifications
OpenSpec v1 tels qu'implémentés. Ils ne sont **pas encore branchés sur un
exécutable BDD** (pas de step definitions Cucumber/Playwright-BDD) : ils
servent de contrat documentaire et de base de traçabilité. Les tests réels
restent `src/**/*.test.ts` (Vitest) et `e2e/*.spec.ts` (Playwright).

## Vue d'ensemble des capacités

| Fichier | Capacité couverte |
|---|---|
| `host-auth.feature` | Comptes hôte, sessions signées, cookies, limitation de débit |
| `quiz-authoring.feature` | Création, édition, duplication et validation des quiz |
| `youtube-import.feature` | Import de playlist YouTube (métadonnées uniquement) |
| `rooms-lobby.feature` | Salles, lobby, codes, QR, exclusion, isolement |
| `gameplay-rounds.feature` | Déroulé des manches et contrôles hôtes |
| `scoring-leaderboard.feature` | Points, combo, classement, répartition, palmarès |
| `teams-mode.feature` | Vote, verrouillage et score par équipe |
| `auto-mode.feature` | Enchaînement automatique et écran hôte |
| `media-audio-hints.feature` | Son sur téléphone, indices visuels, écran public |
| `reconnect-resilience.feature` | Reconnexion joueur/hôte, snapshots, minuteur de secours |
| `concurrency-load.feature` | Concurrence, courses, charge et isolation |
| `ux-onboarding.feature` | Validation client, constructeur, toasts, thème, accessibilité |
| `storage-persistence.feature` | Dépôts mémoire/PostgreSQL, démos, démarrage résilient |

## Journal de relecture

Un passage de relecture a été effectué après la génération initiale (commit
`9d57190`, relecture `7d428a2`), sans changer le nombre de scénarios (102).
Problèmes trouvés et corrigés :

1. **Mots-clés français non standards** (`Fonctionnalité`, `Contexte`,
   `Scénario`, `Étant donné`, etc. et directive `# lang: fr`) : remplacés par
   les mots-clés Gherkin anglais standards, les titres et descriptions restant
   en français.
2. **Nom de clé localStorage erroné** : `bt_theme` remplacé par `bt-theme`,
   clé réellement utilisée par le client.
3. **Mode équipes / mode solo** : le verrouillage d'équipe en solo est ignoré
   silencieusement côté socket mais refusé par le moteur avec
   « Pas en mode équipes. » — formulations alignées sur le code.
4. **Effectif et totalPlayers** : clarification que `totalPlayers` représente
   le nombre d'unités répondantes (joueurs en solo, équipes en mode équipes),
   pas systématiquement le nombre de personnes.
5. **Mode automatique** : précisé que l'hôte rejoint la partie sur son
   téléphone comme un joueur, avec vocabulaire et rappel de lobby corrigés.
6. **Son sur téléphone** : reformulation du bloc audio et de l'exposition de
   `audioYoutubeId`/`audioStartSeconds` uniquement en opt-in.
7. **Révélation manuelle** : timing clarifié (clôture des réponses à
   l'échéance, révélation ensuite par l'hôte).
8. **Titres et terminologie** : scénarios renommés pour être explicites,
   accents/typos corrigés, doublons de formulation et ambiguïtés supprimés.
9. **Portée v1** : suppression de toute description laissant croire que
   l'extraction audio yt-dlp, R2 ou l'upload manuel existent — ces éléments
   sont hors v1.

Un alignement complémentaire a été effectué après les évolutions UX et
accessibilité de `main` (jusqu'à `c15a5b9`) : reprise des libellés et messages
exacts des toasts typés, des états de chargement, des boutons bascule et de
l'aide accessible au clavier ; correction de la limite désormais résolue sur
`imageUrl` à l'édition (conservée via `BT_quizForm.fromApiRound`) ; ajout de la
couverture du nettoyage visuel entre manches, du verrouillage désactivé et de
la classe `timer--low`. Cet alignement ajoute 4 scénarios (180 → 184).

## Traçabilité

| Feature | OpenSpec | Code source principal | Tests existants |
|---|---|---|---|
| `host-auth` | `openspec/specs/host-auth/spec.md` | `src/server.ts`, `src/auth.ts`, `src/startup.ts`, `src/validation.ts` | `src/auth.test.ts`, `src/server.integration.test.ts`, `src/validation.test.ts` |
| `quiz-authoring` | `openspec/specs/quiz-authoring/spec.md` | `src/server.ts`, `src/validation.ts`, `src/game/store.ts`, `src/game/youtube.ts`, `public/js/host.js`, `public/js/quiz-form.js` | `src/server.integration.test.ts`, `src/quiz-form.test.ts`, `src/validation.test.ts`, `src/game/youtube.test.ts` |
| `youtube-import` | `openspec/specs/quiz-authoring/spec.md` (import), spec gameplay | `src/server.ts`, `src/game/youtube-import.ts`, `src/validation.ts` | `src/game/youtube-import.test.ts`, `src/server.integration.test.ts` |
| `rooms-lobby` | `openspec/specs/gameplay/spec.md` | `src/server.ts`, `src/game/room.ts`, `src/game/codes.ts`, `public/js/host.js`, `public/js/common.js` | `src/game/room.test.ts`, `src/server.integration.test.ts`, `src/game/codes.test.ts` |
| `gameplay-rounds` | `openspec/specs/gameplay/spec.md` | `src/server.ts`, `src/game/room.ts`, `src/validation.ts`, `public/js/host.js` | `src/game/room.test.ts`, `src/server.integration.test.ts` |
| `scoring-leaderboard` | `openspec/specs/gameplay/spec.md` | `src/game/scoring.ts`, `src/game/room.ts`, `src/server.ts` | `src/game/scoring.test.ts`, `src/game/room.test.ts` |
| `teams-mode` | `openspec/specs/gameplay/spec.md` | `src/game/room.ts`, `src/server.ts`, `public/js/player.js` | `src/game/room.test.ts`, `src/game/room.concurrency.test.ts`, `src/server.integration.test.ts` |
| `auto-mode` | `openspec/specs/gameplay/spec.md` | `src/game/room.ts`, `src/server.ts`, `public/js/host.js`, `public/js/player.js`, `public/js/present.js` | `src/game/room.test.ts`, `src/server.integration.test.ts`, `e2e/game.spec.ts` |
| `media-audio-hints` | `openspec/specs/gameplay/spec.md` | `src/server.ts`, `public/js/player.js`, `public/js/host.js`, `public/js/present.js`, `public/js/common.js` | `src/server.integration.test.ts`, `src/validation.test.ts`, `e2e/game.spec.ts` |
| `reconnect-resilience` | `openspec/specs/gameplay/spec.md` | `src/server.ts`, `src/game/room.ts`, `public/js/host.js`, `public/js/player.js` | `src/game/room.reconnect.test.ts`, `src/reconnect.test.ts`, `src/server.integration.test.ts` |
| `concurrency-load` | `openspec/specs/gameplay/spec.md` | `src/game/room.ts`, `src/server.ts`, `src/game/scoring.ts` | `src/game/room.concurrency.test.ts`, `src/concurrency.test.ts`, `src/load.test.ts` |
| `ux-onboarding` | `openspec/specs/*` (parcours client) | `public/js/host.js`, `public/js/player.js`, `public/js/present.js`, `public/js/common.js`, `public/*.html` | `e2e/host-ux.spec.ts`, `e2e/game.spec.ts`, `src/quiz-form.test.ts` |
| `storage-persistence` | `openspec/specs/quiz-authoring/spec.md`, `host-auth` | `src/game/store.ts`, `src/game/store.postgres.ts`, `src/game/quizzes.ts`, `src/startup.ts`, `src/server.ts` | `src/game/store.test.ts`, `src/startup.test.ts` |

## Couverture par fichier

Comptage au niveau des blocs `Scenario:` et `Scenario Outline:` (les lignes
`Examples:` ne sont pas comptées comme des scénarios distincts).

| Fichier | Génération initiale (`9d57190`) | Après relecture (`7d428a2`) | Après extension (`8e0bdeb`) | Après alignement UX |
|---|---:|---:|---:|---:|
| `auto-mode.feature` | 6 | 6 | 11 | 11 |
| `concurrency-load.feature` | 7 | 7 | 11 | 11 |
| `gameplay-rounds.feature` | 11 | 11 | 17 | 17 |
| `host-auth.feature` | 8 | 8 | 14 | 14 |
| `media-audio-hints.feature` | 7 | 7 | 12 | 13 |
| `quiz-authoring.feature` | 8 | 8 | 14 | 14 |
| `reconnect-resilience.feature` | 7 | 7 | 13 | 13 |
| `rooms-lobby.feature` | 8 | 8 | 14 | 14 |
| `scoring-leaderboard.feature` | 7 | 7 | 13 | 13 |
| `storage-persistence.feature` | 7 | 7 | 13 | 13 |
| `teams-mode.feature` | 8 | 8 | 15 | 15 |
| `ux-onboarding.feature` | 9 | 9 | 18 | 21 |
| `youtube-import.feature` | 9 | 9 | 15 | 15 |
| **Total** | **102** | **102** | **180** | **184** |

## Ce qu'a ajouté l'extension de couverture

Les scénarios existants ont été complétés par des scénarios
nominaux, d'erreur, de validation, de limites, de permissions, d'isolation,
de concurrence, de résilience et d'invariants :

- **Authentification** : routes protégées et sessions invalides, attributs du
  cookie (dont `Secure` en production et `Max-Age=0`), limitation des
  inscriptions, identifiants inconnus/incomplets, normalisation et bornes,
  format scrypt et empreinte corrompue.
- **Quiz** : bornes exactes du schéma Zod, formes d'URL YouTube, réponse
  révélée nettoyée avec repli, codes d'erreur distincts `not_found` /
  `not_found_or_forbidden`, mise à jour invalide sans effet de bord, forme de
  la liste, duplication privée indépendante.
- **Import YouTube** : `401` sans session, bornes du payload, parsing de
  playlist et rejets, défauts/bornage/personnalisation du constructeur de
  manches, titre par défaut, nettoyage défensif (repli, 100 caractères,
  déduplication, filtrage), mapping exhaustif des erreurs API, pagination
  bornée et éléments incomplets.
- **Salles et lobby** : options par défaut, payload invalide, exclusion et
  nettoyage des réponses/votes, normalisation codes/pseudos/équipes, messages
  d'erreur exacts, health check, précédence d'URL du QR, état du bouton de
  démarrage et mises à jour du lobby.
- **Manches** : décompte `3·2·1`, protection de toutes les actions hôtes,
  idempotence pause/reprise/skip et reprise avec payload invalide, replay
  après `timeUp`, motifs exacts de refus, lancement hors état, fin sans manche
  jouée.
- **Scoring** : temps négatif, fenêtre nulle, arrondi, distribution en direct
  réservée à l'hôte, invariants de répartition/effectif, ex æquo à zéro,
  combo partagé en équipes, seuils exacts du palmarès.
- **Équipes** : normalisation/unicité des noms, observateur isolé et sortie
  d'observation, déconnexion/reconnexion d'un membre, équipe sans vote,
  départage par vote précoce, unicité des pseudos entre équipes, limite
  connue de `lockTeam`.
- **Mode automatique** : bornage exact du délai, persistance/restauration de
  `bt_host` et nettoyages, manche passée, bornes de `autoNext`, annulation du
  dévoilement anticipé.
- **Médias** : cycle de vie du son sur téléphone et repli à 1,5 s, aucun bloc
  audio sans vidéo, resynchronisation `ready` de l'écran public, messages
  invalides, affichage d'une manche passée, révélation manuelle et pause.
- **Reconnexion** : reconnexion au lobby, messages d'erreur exacts, snapshots
  hôte selon l'état, joueur exclu, nettoyage de `localStorage`, annulation et
  idempotence des clôtures/minuteur de secours.
- **Concurrence** : inscriptions simultanées du même nom, verrouillage
  d'équipe face aux votes et à la révélation, création concurrente de salles,
  arrivées simultanées avec le même pseudo.
- **UX** : validation client connexion/inscription, interface d'import et
  toasts, constructeur (ajout/réordonnancement/suppression/édition),
  messages d'enregistrement, erreurs des actions quiz, écrans joueur,
  accessibilité thème/son/toasts, échappement HTML, modale de configuration.
- **Stockage** : règles SSL et pool PostgreSQL, `withTimeout`, copies profondes
  des démos, seuil exact du nettoyage et période de 15 minutes, défaillances
  dépôt/handlers, choix du dépôt et tolérance de l'index unique.

## Alignement sur les évolutions UX et accessibilité

L'alignement final (184 scénarios) documente les comportements introduits ou
corrigés sur `main` après l'extension :

- **Édition** : `fromApiRound` mappe `youtubeId` vers `youtube` et conserve
  `imageUrl`, copie le tableau d'options et fournit des valeurs neutres pour
  une manche incomplète.
- **Toasts et chargements** : toasts typés `toast--success` / `toast--error`
  avec `role="status"`, chargements désactivés avec libellés dédiés
  (« Connexion… », « Création… », « 💾 Enregistrement… »), boutons bascule
  avec `aria-expanded` et `aria-controls`, bouton « 🔄 Réessayer » sur erreur
  de liste, messages exacts (« Quiz supprimé. », « Impossible de charger le
  quiz. », etc.).
- **Accessibilité** : modales `role="dialog"` avec focus piégé, Échap et
  restitution du focus ; libellés et `aria-describedby` des formulaires ;
  `aria-pressed` sur onglets, puces d'équipe, options joueur, boutons de mode
  et bouton de son ; `aria-live` sur les statuts ; `prefers-reduced-motion`
  pour les confettis et palmarès masqué lorsqu'il est vide.
- **Manche côté client** : `resetQuestionVisuals` efface image, audio,
  verrouillage et `timer--low` au chargement ou au décompte suivant ;
  verrouillage d'équipe désactivé en pause, au temps écoulé et à la reprise
  sans vote ; classe `timer--low` sur les cinq dernières secondes côté hôte,
  joueur et écran public.

## Lacunes et limites restantes

- **Pas de liaison BDD exécutable** : aucun parseur/runner Gherkin n'est
  installé ; les scénarios ne sont pas vérifiés automatiquement en tant que
  tels. La vérité d'exécution reste la pyramide Vitest + Playwright.
- **PostgreSQL réel non couvert par les tests automatisés** : le code
  `store.postgres.ts` est décrit depuis sa lecture et le contrat
  `QuizRepository`, mais aucun test d'intégration ne démarre une vraie base
  PostgreSQL (pas de service base dans l'environnement de test).
- **Fonctionnalités hors v1 non implémentées** : extraction audio yt-dlp,
  stockage Cloudflare R2, upload manuel de secours et Redis multi-instances
  sont des évolutions futures et ne sont donc pas décrites comme acquises.
- **Snapshot hôte incomplet** : `host:snapshot` ne transmet ni `paused`, ni
  `answersClosed`, ni `clipStarted` ; en reconnexion pendant une manche, le
  client hôte affiche l'écran de reprise générique et ne resynchronise pas
  l'état fin de minuteur.
- **Garde de `lockTeam` incomplète** : le verrouillage d'équipe ne vérifie ni
  la pause, ni `answersClosed`, ni `clipStarted` (seuls mode, état de manche,
  équipe, verrouillage existant et présence de votes sont contrôlés).
- **`manualReveal` non renvoyé dans `host:roomCreated`** : l'option est
  appliquée côté salle et utilisée par le serveur, mais pas répétée dans le
  payload de création.
- **`DELETE /api/quizzes/:id` sans capture d'erreur** : contrairement aux
  autres routes, une défaillance du dépôt lors d'une suppression n'est pas
  enveloppée dans un `try/catch` renvoyant `500 server_error`.
- **Tests e2e limités à deux fichiers** (`game.spec.ts`, `host-ux.spec.ts`) :
  le mode équipes complet, la reconnexion et le mode automatique ne sont pas
  couverts par Playwright ; leur vérification repose sur Vitest et les tests
  d'intégration Socket.IO. Plusieurs comportements client décrits ici
  (`timer--low`, réinitialisation visuelle entre manches, modales clavier
  autres que l'aide, ARIA des formulaires) reposent sur la lecture du code et
  les tests unitaires de logique pure plutôt que sur un test navigateur dédié.
- **Disponibilité des navigateurs e2e** : les projets `chromium`, `firefox` et
  `webkit` sont configurés ; si tous les binaires ne sont pas installés, seuls
  les projets disponibles peuvent être exécutés (par ex. `--project=chromium`),
  et `LOCAL_CHROMIUM` permet de pointer Chromium vers un binaire existant.
