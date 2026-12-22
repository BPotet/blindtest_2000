Feature: Concurrence et charge
  Plusieurs centaines de joueurs peuvent agir simultanément sans double
  comptage, sans perte de voix et sans fuite entre les salles.

  Background:
    Les horodatages de réponse sont fournis au moteur par le serveur, ce qui
    permet de tester des réponses au même instant.

  Scenario: Double envoi simultané d'un même joueur
    Given un joueur dans une manche ouverte
    When il envoie cinquante réponses au même instant ou deux réponses quasi simultanées via Socket.IO
    Then une seule réponse est acceptée et les autres sont rejetées
    And la distribution et answeredCount ne comptent cette réponse qu'une fois

  Scenario: Vote de masse simultané de 500 joueurs
    Given 500 joueurs dans une salle avec une manche ouverte
    When les 500 répondent la bonne option au même instant
    Then answeredCount, correctCount et totalPlayers valent 500
    And la distribution place 500 voix sur la bonne option et zéro ailleurs
    And tous les joueurs reçoivent exactement le même score
    And le classement contient 500 entrées

  Scenario: Réponses simultanées réparties sur toutes les options
    Given 400 joueurs dans une manche à quatre options
    When 100 joueurs répondent chaque option au même instant
    Then la distribution vaut [100, 100, 100, 100]
    And answeredCount vaut 400 et correctCount vaut 100

  Scenario: Égalité de vitesse
    Given deux joueurs qui répondent correctement au même horodatage
    When la manche est révélée
    Then ils reçoivent le même nombre de points

  Scenario: Parties simultanées isolées sous charge
    Given trois parties de respectivement 5, 8 et 3 joueurs ouvertes en parallèle
    When tous les joueurs répondent en même temps dans leur salle respective
    Then chaque résultat ne contient que les joueurs et réponses de sa propre salle
    And les totaux restent exacts pour chaque partie, sans fuite ni mélange de classement

  Scenario: Charge de 40 joueurs sur une manche complète
    Given une salle avec 40 joueurs connectés en parallèle
    When l'hôte lance la manche, que tous reçoivent la question et répondent, puis que l'hôte révèle
    Then les 40 arrivées, les 40 réponses et la manche complète aboutissent
    And le classement contient 40 entrées et la somme de la distribution vaut 40

  Scenario: Réponse tardive après clôture
    Given une manche clôturée via host:endRound
    When un joueur envoie une réponse après la clôture
    Then il reçoit player:answerRejected avec un motif et sa réponse n'apparaît pas dans le résultat

  Scenario: Inscriptions simultanées avec le même identifiant
    Given deux visiteurs envoient POST /api/register au même instant avec le même identifiant
    When les deux requêtes sont traitées
    Then une seule réponse est HTTP 201 et l'autre est HTTP 409 "username_taken"
    And un seul compte existe pour cet identifiant, avec le hash du gagnant

  Scenario: Verrouillage d'équipe concurrent aux votes et à la révélation
    Given une équipe dont plusieurs membres votent simultanément puis un membre verrouille
    When des votes ou un second verrouillage arrivent après le verrouillage
    Then la réponse verrouillée est figée sur la majorité au moment du verrouillage
    And tout vote ultérieur reçoit "Ton équipe a déjà validé sa réponse." et tout verrouillage ultérieur reçoit "Déjà verrouillé."
    And le score et la distribution de la manche sont calculés à partir de cette réponse verrouillée à la révélation
    And un verrouillage émis avant tout vote est refusé avec "Votez avant de verrouiller."

  Scenario: Création concurrente de plusieurs salles
    Given plusieurs hôtes authentifiés créent des salles en parallèle pour des quiz accessibles
    When le gestionnaire de salles attribue les codes
    Then chaque salle reçoit un code distinct et aucune salle n'écrase une autre
    And chaque hôte ne reçoit que les événements de sa salle et les joueurs restent isolés par code

  Scenario: Arrivées simultanées avec le même pseudo
    Given une salle au lobby
    When deux joueurs distincts envoient player:join au même instant avec des pseudos équivalents sans tenir compte de la casse
    Then un joueur est accepté et l'autre reçoit "Ce pseudo est déjà pris dans cette salle."
    And la salle ne contient qu'un seul joueur avec ce pseudo
