Feature: Reconnexion et résilience réseau
  Une coupure réseau, un rechargement de page ou la fermeture de l'onglet hôte
  ne fait perdre ni le score ni la réponse d'un joueur, et la partie reste
  récupérable sans doublon ni double comptage.

  Background:
    Les joueurs sont identifiés par un playerId conservé dans localStorage et
    les hôtes par un hostToken conservé dans localStorage.

  Scenario: Reconnexion d'un joueur en pleine manche après avoir répondu
    Given un joueur qui a répondu dans la manche en cours puis a perdu sa connexion
    When il se reconnecte avec player:reconnect, code et playerId
    Then il reçoit player:snapshot avec la même identité, alreadyAnswered: true, le score et la manche publique en cours
    And sa réponse d'origine est conservée et une nouvelle tentative est rejetée
    And à la révélation la réponse n'est comptée qu'une seule fois

  Scenario: Reconnexion d'un joueur avant d'avoir répondu
    Given un joueur déconnecté pendant la manche sans avoir répondu
    When il se reconnecte avec player:reconnect
    Then il reçoit la manche publique en cours et alreadyAnswered: false
    And il peut répondre une seule fois et un second envoi est rejeté

  Scenario: Préservation du score et de l'effectif entre deux manches
    Given un joueur ayant gagné des points à la première manche
    When il se déconnecte puis se reconnecte entre deux manches
    Then son score et sa place dans le classement sont intacts
    And la reconnexion ne crée pas de doublon dans la liste des joueurs
    And un joueur déconnecté reste compté dans l'effectif et marqué connected: false

  Scenario: Reconnexion de l'hôte avec son hostToken
    Given une salle existante et son hostToken
    When l'hôte rechargé envoie host:reconnect avec le code et le hostToken
    Then il reçoit host:snapshot avec l'état, la manche courante, les joueurs, les équipes et le classement
    And un hostToken invalide ou une salle inexistante produit host:error avec fatal: true

  Scenario: Reprise sur snapshot selon l'état de la salle
    Given un joueur ou un hôte qui se reconnecte
    When la salle est au lobby, en chargement, en manche ouverte, en résultat, ou terminée
    Then le snapshot renvoie l'écran correspondant : lobby, attente de démarrage, question avec minuteur, attente de manche suivante ou fin de partie
    And un joueur qui recharge pendant le chargement voit loading: true et patiente sans propositions

  Scenario: Erreurs de reconnexion
    When un client envoie un payload de reconnexion invalide
    Then il reçoit player:error ou host:error sans casser le serveur
    And reconnecter un joueur inconnu produit une erreur fatale "Session de joueur expirée."
    And reconnecter ou déconnecter un socket inconnu ne modifie pas les joueurs existants

  Scenario: Clôture serveur de secours si l'hôte disparaît
    Given une manche dont l'extrait a démarré avec un minuteur serveur
    When l'hôte se déconnecte ou ne clôt pas la manche
    Then le serveur clôt la manche à la durée prévue plus une marge de 2 secondes
    And diffuse round:result (ou round:timeUp si la révélation manuelle est active)
    And une manche mise en pause suspend ce minuteur de secours jusqu'à la reprise
