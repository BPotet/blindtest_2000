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

  Scenario: Options par défaut et payload de création invalide
    Given un hôte authentifié
    When il envoie host:createRoom avec seulement un quizId accessible
    Then la salle est créée en mode solo, combo activé, playerAudio désactivé et révélation manuelle désactivée par défaut
    And host:roomCreated expose le code, le hostToken, le titre, le total de manches, le mode, combo, playerAudio, les joueurs et les équipes
    And un payload sans quizId, avec un quizId trop long ou un mode inconnu reçoit host:error "Requête invalide." sans fatal

  Scenario: Exclusion d'un joueur par l'hôte
    Given une salle avec Alice et Bob, Alice ayant répondu ou voté en mode équipes
    When l'hôte envoie host:kickPlayer avec l'identifiant d'Alice
    Then Alice reçoit player:kicked, est retirée de la salle, de ses réponses et de ses votes d'équipe
    And room:players est diffusé avec Bob uniquement
    And un payload d'exclusion invalide est ignoré et exclure un identifiant inconnu ne change rien
    And un non-hôte qui tente host:kickPlayer reçoit "Action réservée à l'hôte."

  Scenario: Normalisation des codes, pseudos et équipes à l'arrivée
    Given une salle au lobby au code ABCDE
    When un joueur rejoint avec le code "abcde", un pseudo entouré d'espaces et en mode équipes un nom d'équipe entouré d'espaces
    Then le code est reconnu sans tenir compte de la casse
    And le pseudo et le nom d'équipe sont nettoyés puis tronqués à 24 caractères
    And les doublons de pseudo ou d'équipe sont détectés sans tenir compte de la casse

  Scenario Outline: Messages d'erreur précis à l'arrivée d'un joueur
    Given une salle au lobby avec le pseudo "Alice" déjà présent
    When un joueur envoie player:join avec <cas>
    Then il reçoit player:error avec le message <message> et fatal <fatal>

    Examples:
      | cas | message | fatal |
      | un payload sans pseudo ou un code de moins de 3 caractères | "Code ou pseudo invalide." | non |
      | un code de salle inexistant | "Cette salle n'existe pas." | oui |
      | le pseudo "alice" déjà pris | "Ce pseudo est déjà pris dans cette salle." | non |
      | un pseudo composé d'espaces | "Choisis un pseudo." | non |
      | une salle en équipes sans nom d'équipe | "Choisis ou crée une équipe." | non |
      | une salle dont la partie a commencé | "La partie a déjà commencé." | non |

  Scenario: Health check et URL de connexion du QR code
    Given une salle existante au code ABCDE
    When un client appelle GET /api/health
    Then la réponse contient status "ok", le nombre de salles et l'uptime du processus
    And l'URL du QR code utilise PUBLIC_BASE_URL en priorité, sinon RENDER_EXTERNAL_URL, sinon les en-têtes x-forwarded-proto et x-forwarded-host, sinon le Host de la requête
    And les barres obliques finales de la base d'URL sont retirées avant d'ajouter /join?code=ABCDE

  Scenario: Bouton de démarrage et liste des joueurs du lobby hôte
    Given le lobby de l'hôte sans joueur
    When un joueur rejoint la salle
    Then le bouton "Démarrer la partie" passe de désactivé à activé
    And le compteur de joueurs et les pastilles des joueurs se mettent à jour, avec l'état hors ligne pour un joueur déconnecté
    And l'écran public au lobby reçoit les mises à jour des joueurs et des équipes
