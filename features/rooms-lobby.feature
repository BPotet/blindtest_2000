# lang: fr
Fonctionnalité: Salles de jeu et lobby des joueurs
  Un hôte authentifié ouvre une salle pour une playlist accessible. Les joueurs
  rejoignent sans compte avec un code et un pseudo unique tant que la partie est
  au lobby. Les salles simultanées sont strictement isolées.

  Contexte:
    L'hôte se connecte via Socket.IO avec le cookie de session bt_session.

  Scénario: Ouverture d'une salle avec configuration
    Étant donné un hôte authentifié
    Quand il envoie host:createRoom pour un quiz accessible avec le mode, le combo, le son sur téléphone et la révélation manuelle choisis
    Alors le serveur répond host:roomCreated avec un code de salle, un hostToken, le titre, le nombre de manches et les options retenues
    Et le code est composé de 5 caractères majuscules non ambigus sans 0, O, 1, I ni L
    Et l'hôte entre dans le lobby de la salle

  Scénario: Refus de création de salle non autorisée
    Étant donné un client sans session hôte
    Quand il envoie host:createRoom
    Alors il reçoit host:error avec fatal: true et le message demandant de se connecter
    Et un hôte qui vise une playlist privée d'un autre compte reçoit host:error "Cette playlist ne t'appartient pas."
    Et un quiz inexistant produit host:error "Quiz introuvable."

  Scénario: Arrivée d'un joueur au lobby
    Étant donné une salle ouverte au lobby avec le code ABCDE
    Quand un joueur envoie player:join avec le code ABCDE et le pseudo "Alice"
    Alors il reçoit player:joined avec son playerId, le titre, le nombre de manches, l'état lobby et le mode
    Et il apparaît dans la liste des joueurs diffusée à l'hôte via room:players

  Scénario: Rejet des arrivées invalides
    Étant donné une salle au lobby
    Quand un joueur tente de rejoindre avec un code inconnu
    Alors il reçoit player:error avec fatal: true
    Et un pseudo vide, trop long ou déjà pris (insensible à la casse) est refusé
    Et un joueur qui tente de rejoindre après le démarrage de la partie est refusé

  Scénario: Un nombre de joueurs non limité
    Étant donné une salle au lobby
    Quand mille joueurs rejoignent avec des pseudos distincts
    Alors les mille joueurs sont acceptés dans la salle
    Et aucun plafond artificiel n'est appliqué

  Scénario: Isolation de deux salles simultanées
    Étant donné deux hôtes ouvrent deux salles avec deux quiz différents
    Quand un joueur rejoint uniquement la première salle
    Alors l'hôte de la première voit le joueur dans room:players
    Et l'hôte de la seconde ne reçoit jamais ce joueur ni ses événements
    Et les codes des deux salles sont différents

  Scénario: Accès HTTP à une salle et à son QR code
    Étant donné une salle existante au code ABCDE
    Quand un client appelle GET /api/room/abcde
    Alors le serveur répond avec le code, l'état, le titre, le nombre de manches, le nombre de joueurs, le mode et les équipes
    Et GET /api/room/ABCDE/qr renvoie une image PNG de QR code pointant vers l'URL de connexion
    Et une salle inconnue répond HTTP 404 "room_not_found"

  Scénario: Pages HTML servies sans cache avec assets versionnés
    Quand un client demande /, /join ou /present
    Alors le serveur sert le HTML avec Cache-Control no-cache
    Et le jeton __ASSET_VERSION__ est remplacé par une version dans les liens CSS et JS
    Et /present ne contient ni lecteur vidéo YouTube ni iframe_api
