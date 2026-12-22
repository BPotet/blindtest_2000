Feature: Salles de jeu et lobby des joueurs
  Un hôte authentifié ouvre une salle pour une playlist accessible. Les joueurs
  rejoignent sans compte avec un code et un pseudo unique tant que la partie est
  au lobby. Les salles simultanées sont strictement isolées.

  Background:
    L'hôte se connecte via Socket.IO avec le cookie de session bt_session.

  Scenario: Ouverture d'une salle avec configuration
    Given un hôte authentifié
    When il envoie host:createRoom pour un quiz accessible avec le mode, le combo, le son sur téléphone et la révélation manuelle choisis
    Then le serveur répond host:roomCreated avec un code de salle, un hostToken, le titre, le nombre de manches et les options retenues
    And le code est composé de 5 caractères majuscules non ambigus sans 0, O, 1, I ni L
    And l'hôte entre dans le lobby de la salle

  Scenario: Refus de création de salle non autorisée
    Given un client sans session hôte
    When il envoie host:createRoom
    Then il reçoit host:error avec fatal: true et le message demandant de se connecter
    And un hôte qui vise une playlist privée d'un autre compte reçoit host:error "Cette playlist ne t'appartient pas."
    And un quiz inexistant produit host:error "Quiz introuvable."

  Scenario: Arrivée d'un joueur au lobby
    Given une salle ouverte au lobby avec le code ABCDE
    When un joueur envoie player:join avec le code ABCDE et le pseudo "Alice"
    Then il reçoit player:joined avec son playerId, le titre, le nombre de manches, l'état lobby et le mode
    And il apparaît dans la liste des joueurs diffusée à l'hôte via room:players

  Scenario: Rejet des arrivées invalides
    Given une salle au lobby
    When un joueur tente de rejoindre avec un code inconnu
    Then il reçoit player:error avec fatal: true
    And un pseudo vide, de plus de 40 caractères ou déjà pris (insensible à la casse) est refusé
    And un joueur qui tente de rejoindre après le démarrage de la partie est refusé

  Scenario: Aucun plafond de joueurs
    Given une salle au lobby
    When mille joueurs rejoignent avec des pseudos distincts
    Then les mille joueurs sont acceptés dans la salle
    And aucun plafond artificiel n'est appliqué

  Scenario: Isolation de deux salles simultanées
    Given deux hôtes ont ouvert deux salles avec deux quiz différents
    When un joueur rejoint uniquement la première salle
    Then l'hôte de la première voit le joueur dans room:players
    And l'hôte de la seconde ne reçoit jamais ce joueur ni ses événements
    And les codes des deux salles sont différents

  Scenario: Accès HTTP à une salle et à son QR code
    Given une salle existante au code ABCDE
    When un client appelle GET /api/room/abcde
    Then le serveur répond avec le code, l'état, le titre, le nombre de manches, le nombre de joueurs, le mode et les équipes
    And GET /api/room/ABCDE/qr renvoie une image PNG de QR code pointant vers l'URL de connexion
    And une salle inconnue répond HTTP 404 "room_not_found"

  Scenario: Pages HTML servies sans cache avec assets versionnés
    When un client demande /, /join ou /present
    Then le serveur sert le HTML avec Cache-Control no-cache
    And le jeton __ASSET_VERSION__ est remplacé par une version dans les liens CSS et JS
    And /present ne contient ni lecteur vidéo YouTube ni iframe_api
