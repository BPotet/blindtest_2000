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
    Then l'image démarre très floutée au début de la manche et se défloute progressivement
    And elle est nette à la fin du temps
    And une image cassée est masquée au lieu d'afficher le texte alternatif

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
