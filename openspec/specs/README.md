# Specs courantes (état livré v1)

Ces specs décrivent l'**application réellement livrée** (v1). Elles ont été
écrites lors de la revue de code (`.planning/CODE_REVIEW.md`) pour réaligner
OpenSpec sur la réalité.

## Capacités

- **host-auth** — comptes hôte par identifiant (username), inscription libre
  multi-comptes, sessions par cookie signé, isolation des playlists.
- **quiz-authoring** — création/édition de playlists, manches via lecteur YouTube
  embarqué (pas d'extraction serveur en v1), QCM, aperçu, import de playlist.
- **audio-previews** — extraits officiels 30 s iTunes/Deezer : recherche dans
  l'éditeur, écoute native chez l'hôte (déverrouillage autoplay, secours, mute,
  minuteur), rafraîchissement des URL Deezer, pochette au résultat.
- **ai-quiz-generation** — génération d'un brouillon de quiz éditable à partir
  d'un thème ou d'une chanson (LLM OpenAI-compatible validé strictement), avec
  résolution prioritaire des extraits officiels iTunes/Deezer puis repli
  YouTube, et jamais de manche sans source audio vérifiée.
- **ai-quiz-chat** — édition conversationnelle d'un brouillon dans le
  constructeur : assistant en français, opérations structurées strictement
  validées (ajout, retrait, remplacement, modification QCM, titre,
  réordonnancement), résolution serveur des morceaux (extraits officiels puis
  repli YouTube), préservation des manches intactes, déduplication et
  sauvegarde toujours manuelle ; conversation persistée par portée
  (`quiz:<id>` / `draft:<id>`) avec API session authentifiée, restauration,
  `pendingTurn`, effacement et migration brouillon → quiz.
- **ui-ux** — éditeur de quiz en 3 volets (rail / édition / assistant) sur
  desktop, tiroir assistant 1024–1279, onglets ARIA et savebar unique sur
  mobile, avec zéro débordement horizontal et conservation d'état.
- **gameplay** — salles, arrivée des joueurs, déroulé de manche, scoring
  serveur-autoritaire, combo, solo/équipes, contrôles hôte, mode automatique, son
  sur les téléphones, écran public, reconnexion.

## Rapport avec le change `phase-1-host-quiz-authoring`

Le change `openspec/changes/phase-1-host-quiz-authoring` est **partiellement
superseded** :

- Son volet **auth par e-mail** est remplacé par `host-auth` (auth par identifiant).
- Son volet **extraction serveur yt-dlp/ffmpeg + upload manuel** n'a pas été
  construit en v1 (choix assumé : lecteur YouTube embarqué). Il reste la **cible
  future** et devrait faire l'objet d'un **nouveau change** (« extraction audio +
  stockage R2 + upload de secours »), voir la section « Évolution future » de
  `quiz-authoring`.

Voir `.planning/CODE_REVIEW.md` pour la revue complète et la proposition de refactor.
