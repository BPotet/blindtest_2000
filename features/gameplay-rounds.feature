Feature: Déroulé d'une partie et contrôle des manches
  L'hôte lance chaque manche à son rythme. La fenêtre de réponse ne s'ouvre
  qu'au démarrage réel de l'extrait. L'hôte peut révéler, mettre en pause,
  passer, rejouer une manche, annuler ou terminer la partie.

  Background:
    Une salle contient un quiz à plusieurs manches et des joueurs connectés.

  Scenario: Démarrage d'une manche sans ouvrir les réponses pendant le chargement
    Given une salle au lobby avec un joueur
    When l'hôte envoie host:startRound
    Then il reçoit host:roundStarted avec la manche complète contenant youtubeId, startSeconds, correctIndex et answerLabel
    And les joueurs reçoivent player:roundLoading avec l'index et le total des manches
    And les propositions et le minuteur ne sont envoyés aux joueurs qu'après host:clipStarted via player:roundStarted

  Scenario: Ouverture de la fenêtre de réponse au vrai démarrage de l'extrait
    Given une manche préparée mais dont l'extrait n'a pas encore démarré
    When un joueur envoie player:answer
    Then il reçoit player:answerRejected avec le motif que l'extrait n'a pas encore démarré
    And après host:clipStarted sa réponse est acceptée et diffusée à l'hôte via host:answerUpdate
    And host:clipStarted répété pour la même manche est ignoré

  Scenario: Verrouillage de la première réponse en mode solo
    Given une manche ouverte en mode solo
    When un joueur envoie une première réponse
    Then il reçoit player:answerAccepted avec l'option choisie
    And une seconde réponse du même joueur est rejetée et la première fait foi

  Scenario: Réponse invalide ou hors fenêtre
    When un joueur envoie une option hors des propositions, avant le démarrage, pendant une pause ou après la clôture des réponses
    Then la réponse est refusée avec un motif
    And un payload de réponse mal formé produit player:error "Réponse invalide."

  Scenario: Révélation manuelle de la manche
    Given une salle configurée en révélation manuelle
    When l'hôte envoie host:timeUp (ou que le minuteur serveur expire en révélation manuelle)
    Then les réponses sont closes, les joueurs reçoivent round:timeUp et toute nouvelle réponse est refusée
    And la manche reste en cours tant que l'hôte n'a pas envoyé host:endRound
    And host:endRound diffuse round:result avec la bonne réponse, la répartition et le classement

  Scenario: Pause et reprise équitable
    Given une manche en cours
    When l'hôte envoie host:pauseRound
    Then les joueurs reçoivent round:paused et les réponses sont refusées
    And quand l'hôte envoie host:resumeRound avec le temps restant
    Then les joueurs reçoivent round:resumed et le temps de pause est exclu du chrono de scoring

  Scenario: Passer une manche sans la noter
    Given une manche en cours avec une réponse déjà donnée
    When l'hôte envoie host:skipRound
    Then le serveur diffuse round:skipped avec le classement inchangé et l'indicateur de dernière manche
    And aucun point n'est attribué et la manche suivante peut être lancée

  Scenario: Rejouer la manche en cours
    Given une manche en cours avec des réponses déjà envoyées
    When l'hôte confirme puis envoie host:replayRound
    Then les réponses de la manche sont effacées et la même manche est rouverte
    And les joueurs repassent en chargement puis peuvent répondre à nouveau
    And rejouer hors d'une manche en cours produit host:error "Aucune manche à rejouer."

  Scenario: Annulation d'une partie lancée
    Given une partie en cours avec des scores
    When l'hôte envoie host:cancelGame
    Then tous les participants reçoivent game:cancelled et reviennent au lobby
    And les scores et séries sont remis à zéro et de nouveaux joueurs peuvent rejoindre
    And annuler depuis le lobby n'a aucun effet

  Scenario: Fin de partie et palmarès
    Given une partie en cours
    When l'hôte envoie host:endGame
    Then la salle passe à l'état ended et le serveur diffuse game:ended avec le classement final et les titres du palmarès
    And une manche supplémentaire ne peut plus être lancée

  Scenario: Actions réservées à l'hôte ou manche absente
    Given un joueur ou un socket non hôte
    When il tente une action host:startRound, host:endRound, host:pauseRound ou host:skipRound
    Then il reçoit host:error "Action réservée à l'hôte."
    And l'hôte qui lance une manche sans manche restante reçoit "Plus de manche à lancer."
    And révéler sans manche en cours produit "Aucune manche à clôturer."
