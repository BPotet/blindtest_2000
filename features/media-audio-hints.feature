Feature: Médias, son sur les téléphones et indices visuels
  Chaque manche est un blindtest audio YouTube, une question avec indice image,
  ou une question texte sans média. Les données sensibles ne fuient jamais vers
  les joueurs ni vers l'écran public avant la révélation.

  Background:
    Les vues publiques envoyées aux joueurs ne contiennent jamais la bonne
    réponse ni l'identifiant vidéo, sauf activation explicite du son sur les
    téléphones.

  Scenario: Son sur les téléphones activé
    Given une salle ouverte avec playerAudio: true
    When l'extrait démarre sur une manche YouTube
    Then le player:joined indique playerAudio: true
    And la manche publique des joueurs contient audioYoutubeId et audioStartSeconds sans exposer la bonne réponse
    And le joueur tente la lecture automatique et affiche un bouton de secours si l'autoplay est bloqué
    And l'audio est lu sans vidéo visible côté joueur

  Scenario: Aucune fuite d'audio quand l'option est désactivée
    Given une salle ouverte avec le son sur les téléphones désactivé par défaut
    When l'extrait démarre
    Then les payloads envoyés aux joueurs ne contiennent ni audioYoutubeId ni audioStartSeconds

  Scenario: Exclusivité entre blindtest audio et indice image
    Given une manche qui possède à la fois un lien YouTube et une URL d'image
    When la manche publique est envoyée aux joueurs
    Then l'image n'est pas envoyée car la manche est audio
    And une manche sans audio mais avec une image transmet bien l'image comme indice visuel
    And une manche sans média reste une question texte avec QCM

  Scenario: Indice visuel progressif
    Given une manche avec une image affichée côté hôte, joueur ou écran public
    When le minuteur défile
    Then l'image démarre très floutée au début de la manche et se défloute progressivement en deux couches (calque flou canvas pré-flouté une fois en basse résolution ≤ 512 px sous l'image nette dont seule l'opacité progresse)
    And le flou initial est proportionnel à la diagonale affichée de l'image d'environ 5,5 % (bornes 6 à 96 px, rayon canvas mis à l'échelle)
    And l'opacité de la couche nette est animée par une animation Web Animations linéaire sur le temps restant réel, sans transition CSS d'opacité
    And le filtre flou de l'image nette n'est pas animé pendant la manche
    And la manche en pause fige l'animation et la reprise la relance depuis le temps restant
    And les barres de progression avancent par transform scaleX et jamais par width
    And le rythme du dé-floutage est identique sur mobile 375×812, PC 1920×1080 et en mouvement réduit
    And elle est nette à la fin du temps (opacité 1, animation annulée à 0 restant)
    And une image cassée est masquée au lieu d'afficher le texte alternatif

  Scenario: Reprise d'une manche en cours par un joueur
    Given une manche déjà lancée depuis plusieurs secondes ou mise en pause
    When un joueur rejoint, rafraîchit la page ou se reconnecte
    Then le snapshot serveur inclut remainingSeconds (fractionnaire, figé en pause)
    And le minuteur et l'indice visuel du joueur reprennent depuis ce temps restant avec la durée pleine de la manche comme total

  Scenario: Signal visuel des cinq dernières secondes du minuteur
    Given un minuteur de manche affiché côté hôte, joueur et écran public
    When le temps restant vaut 5, 4, 3, 2 ou 1 seconde
    Then la classe timer--low est appliquée au compteur sur les trois écrans
    And à 6 secondes ou à 0 seconde la classe est absente
    And elle est retirée au chargement d'une nouvelle manche, au temps écoulé et dans resetQuestionVisuals côté joueur

  Scenario: Écran public sans spoiler
    Given une manche en préparation sur l'écran public
    When l'hôte prépare l'extrait avant son vrai démarrage
    Then l'écran public affiche "Prépare-toi" sans les propositions
    And les propositions n'apparaissent qu'au signal roundGo correspondant au vrai démarrage
    And la miniature du morceau n'est préchargée qu'au démarrage et affichée qu'à la révélation
    And l'écran public affiche aussi le minuteur, le compteur de réponses, la pause et le temps écoulé en révélation manuelle

  Scenario: Repli quand YouTube est indisponible ou manche sans musique
    Given une manche avec un identifiant vidéo et un lecteur YouTube en erreur ou bloqué
    When l'hôte lance la manche
    Then la manche s'ouvre quand même via le repli du lecteur et le QCM ainsi que le scoring fonctionnent
    And une manche sans lien YouTube ouvre la manche immédiatement sans lecteur
    And l'extrait est mis en pause à la fin de sa durée pour ne pas déborder sur le reste de la vidéo

  Scenario: Écran public sans BroadcastChannel
    Given un navigateur qui ne supporte pas BroadcastChannel
    When l'écran public /present est ouvert
    Then il affiche un message d'incompatibilité au lieu de rester bloqué

  Scenario: Cycle de vie et repli du son sur téléphone
    Given une manche avec audioYoutubeId reçue par un joueur
    When la manche s'ouvre
    Then le bloc audio est affiché, le libellé revient à "🎧 Son du blindtest" et la lecture est tentée automatiquement
    And si rien ne joue après 1,5 seconde, le bouton "🔊 Appuie pour lancer le son" apparaît
    And quand le lecteur passe à l'état PLAYING le libellé affiche "🎧 Son en cours…" et le bouton de secours disparaît
    And un clic sur le bouton de secours relance la lecture de l'extrait à la seconde prévue
    And au chargement suivant, au skip, à l'annulation, à l'exclusion, au résultat ou à la fin, la lecture est arrêtée et le bouton de secours masqué

  Scenario: Aucun bloc audio pour une manche sans vidéo
    Given une salle avec playerAudio: true contenant une manche sans identifiant YouTube
    When la manche publique est envoyée aux joueurs
    Then la manche publique ne contient ni audioYoutubeId ni audioStartSeconds
    And le bloc audio du joueur est masqué même si l'option de son sur téléphone est active

  Scenario: Resynchronisation de l'écran public et messages invalides
    Given un écran public qui vient de s'ouvrir et poste ready sur BroadcastChannel
    When l'hôte reçoit ce message
    Then l'hôte renvoie la scène courante avec ses données
    And si la scène est une manche, il renvoie aussi le minuteur courant, le compteur de réponses et l'état de pause actifs
    And un message public sans type, avec un type non chaîne ou un type inconnu est ignoré sans erreur

  Scenario: Affichage d'une manche passée sur les écrans joueur et public
    Given une manche passée diffusée par l'hôte
    When le joueur et l'écran public reçoivent round:skipped ou le message de résultat skipped
    Then le joueur voit "⏭️ Manche passée" avec les points, la série, la réponse et la répartition vidés, mais le classement à jour
    And l'écran public affiche "⏭️ Manche passée" sans miniature, sans badges et sans carte de répartition
    And l'écran public conserve le classement mis à jour

  Scenario: Révélation manuelle et pause sur l'écran public
    Given une manche en révélation manuelle sur l'écran public
    When le minuteur expire puis l'hôte met en pause ou reprend
    Then le message timeUp affiche "⏱️ Temps écoulé — en attente de la révélation…" avec le minuteur à ⏱️ et la barre à 0 %
    And le message paused bascule le libellé entre "⏸️ En pause…" et "🎵 À l'écoute…"
