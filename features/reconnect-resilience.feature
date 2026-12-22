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

  Scenario: Déconnexion et reconnexion au lobby
    Given un joueur ayant rejoint le lobby
    When sa connexion socket se ferme puis qu'il se reconnecte avec player:reconnect
    Then room:players le montre d'abord connected: false puis connected: true
    And le nombre de joueurs et la liste ne contiennent aucun doublon
    And le snapshot reçu correspond à l'état lobby

  Scenario Outline: Messages exacts d'erreur de reconnexion
    When un client envoie un payload de reconnexion invalide ou inconnu
    Then il reçoit l'erreur <message> avec fatal <fatal>

    Examples:
      | cas | message | fatal |
      | player:reconnect avec code trop court ou joueurId manquant | "Requête invalide." | non |
      | player:reconnect vers une salle inexistante | "Cette salle n'existe plus." | oui |
      | player:reconnect avec un playerId inconnu | "Session de joueur expirée." | oui |
      | host:reconnect avec un payload invalide | "Requête invalide." | non |
      | host:reconnect avec un hostToken erroné ou une salle inexistante | "Salle introuvable." | oui |

  Scenario: Reconnexion de l'hôte selon l'état de la salle
    Given une salle et son hostToken
    When l'hôte envoie host:reconnect dans les états lobby, playing, roundResult ou ended
    Then host:snapshot renvoie toujours l'état, l'index de manche courant, les joueurs, les équipes et le classement
    And côté client le lobby rouvre le lobby, l'état ended affiche le podium et le classement restant, et les autres états affichent l'écran de résultat "Reprise de la partie…"
    And le snapshot hôte ne contient ni paused, ni answersClosed, ni clipStarted

  Scenario: Un joueur exclu ne peut pas se reconnecter
    Given un joueur exclu par host:kickPlayer ayant perdu son joueur dans la salle
    When il tente player:reconnect avec son ancien playerId
    Then il reçoit player:error fatal "Session de joueur expirée."
    And aucun joueur n'est recréé dans la salle

  Scenario: Nettoyage de localStorage à la fin, à l'exclusion et sur erreur fatale
    Given un joueur stockant bt_player et un hôte stockant bt_host
    When le joueur est exclu, reçoit une erreur fatale, atteint la fin de partie ou stocke un JSON corrompu
    Then bt_player est supprimé dans ces cas
    And bt_host est supprimé à la fin de partie, sur erreur fatale, à la déconnexion de l'hôte ou en cas de JSON corrompu
    And une annulation de partie ne supprime pas bt_host tant que la salle reste reprise au lobby

  Scenario: Minuteur de secours annulé et clôtures idempotentes
    Given une manche dont l'extrait a démarré et un minuteur de secours actif
    When l'hôte envoie host:endRound, host:timeUp, host:pauseRound, host:skipRound, host:cancelGame, host:endGame, host:replayRound ou host:startRound
    Then le minuteur de secours de la salle est annulé
    And après reprise host:resumeRound replanifie un minuteur de remainingSeconds plus 2 secondes
    And un second host:timeUp ou host:endRound sur une manche déjà close ou révélée ne rediffuse aucun événement
