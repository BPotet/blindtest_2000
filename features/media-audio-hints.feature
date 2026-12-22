# lang: fr
Fonctionnalité: Médias, son sur les téléphones et indices visuels
  Chaque manche est un blindtest audio YouTube, une question avec indice image,
  ou une question texte sans média. Les données sensibles ne fuient jamais vers
  les joueurs ni vers l'écran public avant la révélation.

  Contexte:
    Les vues publiques envoyées aux joueurs ne contiennent jamais la bonne
    réponse ni l'identifiant vidéo, sauf activation explicite du son sur les
    téléphones.

  Scénario: Son sur les téléphones activé
    Étant donné une salle ouverte avec playerAudio: true
    Quand l'extrait démarre sur une manche YouTube
    Alors le player:joined et la manche publique indiquent playerAudio: true
    Et la manche publique des joueurs contient audioYoutubeId et audioStartSeconds
    Et le joueur tente la lecture automatique et affiche un bouton de secours si l'autoplay est bloqué
    Et la vidéo reste masquée côté joueur

  Scénario: Aucune fuite d'audio quand l'option est désactivée
    Étant donné une salle ouverte avec le son sur les téléphones désactivé par défaut
    Quand l'extrait démarre
    Alors les payloads envoyés aux joueurs ne contiennent ni audioYoutubeId ni audioStartSeconds

  Scénario: Exclusivité entre blindtest audio et indice image
    Étant donné une manche qui possède à la fois un lien YouTube et une URL d'image
    Quand la manche publique est envoyée aux joueurs
    Alors l'image n'est pas envoyée car la manche est audio
    Et une manche sans audio mais avec une image transmet bien l'image comme indice visuel
    Et une manche sans média reste une question texte avec QCM

  Scénario: Indice visuel progressif
    Étant donné une manche avec une image affichée côté hôte, joueur ou écran public
    Quand le minuteur défile
    Alors l'image démarre très floutée au début de la manche et se défloute progressivement
    Et elle est nette à la fin du temps
    Et une image cassée est masquée au lieu d'afficher le texte alternatif

  Scénario: Écran public sans spoiler
    Étant donné une manche en préparation sur l'écran public
    Quand l'hôte prépare l'extrait avant son vrai démarrage
    Alors l'écran public affiche "Prépare-toi" sans les propositions
    Et les propositions n'apparaissent qu'au signal roundGo correspondant au vrai démarrage
    Et la miniature du morceau n'est préchargée qu'au démarrage et affichée qu'à la révélation
    Et l'écran public affiche aussi le minuteur, le compteur de réponses, la pause et le temps écoulé en révélation manuelle

  Scénario: Repli quand YouTube est indisponible ou manche sans musique
    Étant donné une manche avec un identifiant vidéo et un lecteur YouTube en erreur ou bloqué
    Quand l'hôte lance la manche
    Alors la manche s'ouvre quand même via le repli du lecteur et le QCM ainsi que le scoring fonctionnent
    Et une manche sans lien YouTube ouvre la manche immédiatement sans lecteur
    Et l'extrait est mis en pause à la fin de sa durée pour ne pas déborder sur le reste de la vidéo

  Scénario: Écran public sans BroadcastChannel
    Étant donné un navigateur qui ne supporte pas BroadcastChannel
    Quand l'écran public /present est ouvert
    Alors il affiche un message d'incompatibilité au lieu de rester bloqué
