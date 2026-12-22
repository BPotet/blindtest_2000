Feature: Mode équipes
  En mode équipes, chaque joueur reste sur son téléphone et rejoint une équipe.
  Les membres votent ensemble, un membre verrouille la réponse majoritaire, et
  le score est commun à l'équipe.

  Background:
    La salle est ouverte en mode teams avec un quiz dont la première manche a
    l'option 0 comme bonne réponse.

  Scenario: Création et rejoindre une équipe
    Given une salle en mode équipes au lobby
    When "Alice" rejoint avec l'équipe "Les Bleus"
    Then une équipe "Les Bleus" est créée et Alice y est rattachée
    And "Bob" qui rejoint avec "les bleus" rejoint la même équipe
    And un joueur sans nom d'équipe est refusé avec un message demandant de choisir une équipe

  Scenario: Sélecteur d'équipe mis à jour en direct
    Given un joueur encore sur l'écran de choix d'équipe qui observe la salle via player:watchRoom
    When un autre téléphone crée l'équipe "Verts"
    Then l'observateur reçoit room:teams contenant "Verts"
    And une fois qu'il rejoint lui-même une équipe, il ne reçoit plus les mises à jour réservées aux observateurs

  Scenario: Vote modifiable sans verrouillage automatique
    Given deux coéquipiers Alice et Bob dans l'équipe Rouge avec la manche ouverte
    When Alice vote pour l'option 1 et Bob pour l'option 1
    Then l'équipe n'est pas encore verrouillée
    And Alice peut changer son vote pour l'option 0 puis revenir sur l'option 1
    And l'état getTeamVoteState reflète les votes et les votants avec leur proposition

  Scenario: Verrouillage manuel par un membre
    Given une équipe dont la majorité des votes porte sur l'option 1
    When un membre envoie player:teamLock
    Then la réponse de l'équipe est verrouillée sur l'option 1
    And tous les membres reçoivent player:teamVotes avec locked: true et lockedIndex: 1
    And après verrouillage, plus aucun vote ni nouveau verrouillage n'est accepté
    And verrouiller sans aucun vote est refusé avec un motif

  Scenario: Départage à la fin du minuteur sans verrouillage
    Given une équipe où Alice a voté l'option 1 puis Bob a voté l'option 0, sans verrouillage
    When la manche est révélée à la fin du temps
    Then l'option la plus votée l'emporte, et à égalité le vote le plus précoce est retenu
    And la réponse tranchée par le minuteur ne bénéficie d'aucun bonus de vitesse

  Scenario: Le verrouillage précoce rapporte plus que le minuteur
    Given deux équipes qui votent correctement
    When une équipe verrouille tôt et que l'autre laisse filer le minuteur
    Then l'équipe qui a verrouillé tôt obtient un meilleur score que l'autre

  Scenario: Score et classement par équipe
    Given deux équipes Rouge et Bleu
    When la manche est révélée avec Rouge ayant trouvé et Bleu non
    Then Rouge est première au classement et tous ses membres reçoivent le même résultat correct et les mêmes points
    And le classement contient une entrée par équipe et non par joueur
    And les coéquipiers voient qui a voté quoi en direct via player:teamVotes

  Scenario: Verrouillage et votes refusés hors contexte
    Given une salle en mode solo
    When un joueur envoie player:teamLock
    Then le serveur ignore l'événement et le moteur refuse le verrouillage avec le motif "Pas en mode équipes."
    And en mode équipes, verrouiller sans manche en cours ou sans vote est refusé avec un motif
    And un joueur sans équipe ne peut pas voter

  Scenario: Nom d'équipe nettoyé, tronqué et comparé sans casse
    Given une salle en mode équipes au lobby
    When des joueurs rejoignent avec un nom d'équipe entouré d'espaces, de plus de 24 caractères, ou avec des variantes de casse
    Then le nom est nettoyé et tronqué à 24 caractères
    And les variantes de casse rejoignent la même équipe
    And un nom vide ou composé d'espaces est refusé avec "Choisis ou crée une équipe."
    And un nom de plus de 40 caractères est refusé par la validation du payload avec "Code ou pseudo invalide."

  Scenario: Observateur du choix d'équipe isolé des événements de jeu
    Given un joueur qui n'a pas encore rejoint et envoie player:watchRoom pour une salle en équipes
    When un joueur rejoint la salle puis la manche démarre
    Then l'observateur reçoit room:teams à son arrivée et à chaque création ou mise à jour d'équipe
    And il ne reçoit aucun événement player:roundLoading, player:roundStarted ou room:players
    And après son propre player:join il quitte la room d'observation et ne reçoit plus room:teams réservés aux observateurs
    And un payload player:watchRoom invalide ou visant une salle inconnue est ignoré

  Scenario: Déconnexion et reconnexion d'un membre d'équipe
    Given une équipe avec Alice et Bob, Alice ayant voté puis perdu sa connexion
    When Alice se reconnecte avec player:reconnect
    Then son vote est conservé, son identité et son équipe sont inchangées et connected repasse à vrai
    And l'état d'équipe décompte les votants et les membres connectés séparément
    And la reconnexion ne crée pas de doublon de joueur

  Scenario: Révélation d'une équipe sans aucun vote
    Given une équipe Rouge sans aucun vote à la fin de la manche
    When la manche est révélée
    Then Rouge n'est pas comptée dans answeredCount ni dans la distribution
    And Rouge obtient 0 point, correct faux, sa série est remise à zéro et aucun bonus n'est versé
    And ses membres reçoivent quand même leur résultat de manche

  Scenario: Départage d'un vote d'équipe par le vote le plus précoce
    Given deux coéquipiers dont l'un vote l'option 1 avant l'autre qui vote l'option 0, sans verrouillage
    When la manche est révélée
    Then l'option 1 l'emporte à égalité grâce à son vote plus précoce
    And le même départage s'applique au moment de verrouiller la réponse d'équipe

  Scenario: Unicité des pseudos entre équipes
    Given une salle en mode équipes au lobby avec "Alice" dans l'équipe Rouge
    When un joueur tente de rejoindre l'équipe Bleue avec le pseudo "alice"
    Then il est refusé avec "Ce pseudo est déjà pris dans cette salle."

  Scenario: Limite connue du verrouillage d'équipe
    Given une équipe ayant déjà voté puis une manche mise en pause ou des réponses closes en révélation manuelle
    When un membre envoie player:teamLock
    Then le verrouillage peut encore réussir car lockTeam ne vérifie ni la pause, ni answersClosed, ni clipStarted
    And aucun vote supplémentaire n'est accepté pendant la pause ou après clôture
