# lang: fr
Fonctionnalité: Concurrence et charge
  Plusieurs centaines de joueurs peuvent agir simultanément sans double
  comptage, sans perte de voix et sans fuite entre les salles.

  Contexte:
    Les horodatages de réponse sont fournis au moteur par le serveur, ce qui
    permet de tester des réponses au même instant.

  Scénario: Double envoi simultané d'un même joueur
    Étant donné un joueur dans une manche ouverte
    Quand il envoie cinquante réponses au même instant ou deux réponses quasi simultanées via Socket.IO
    Alors une seule réponse est acceptée et les autres sont rejetées
    Et la distribution et answeredCount ne comptent cette réponse qu'une fois

  Scénario: Vote de masse simultané de 500 joueurs
    Étant donné 500 joueurs dans une salle avec une manche ouverte
    Quand les 500 répondent la bonne option au même instant
    Alors answeredCount, correctCount et totalPlayers valent 500
    Et la distribution place 500 voix sur la bonne option et zéro ailleurs
    Et tous les joueurs reçoivent exactement le même score
    Et le classement contient 500 entrées

  Scénario: Réponses simultanées réparties sur toutes les options
    Étant donné 400 joueurs dans une manche à quatre options
    Quand 100 joueurs répondent chaque option au même instant
    Alors la distribution vaut [100, 100, 100, 100]
    Et answeredCount vaut 400 et correctCount vaut 100

  Scénario: Égalité de vitesse
    Étant donné deux joueurs qui répondent correctement au même horodatage
    Quand la manche est révélée
    Alors ils reçoivent le même nombre de points

  Scénario: Parties simultanées isolées sous charge
    Étant donné trois parties de respectivement 5, 8 et 3 joueurs ouvertes en parallèle
    Quand tous les joueurs répondent en même temps dans leur salle respective
    Alors chaque résultat ne contient que les joueurs et réponses de sa propre salle
    Et les totaux restent exacts pour chaque partie, sans fuite ni mélange de classement

  Scénario: Charge de 40 joueurs sur une manche complète
    Étant donné une salle avec 40 joueurs connectés en parallèle
    Quand l'hôte lance la manche, que tous reçoivent la question et répondent, puis que l'hôte révèle
    Alors les 40 arrivées, les 40 réponses et la manche complète aboutissent
    Et le classement contient 40 entrées et la somme de la distribution vaut 40

  Scénario: Réponse tardive après clôture
    Étant donné une manche clôturée via host:endRound
    Quand un joueur envoie une réponse après la clôture
    Alors il reçoit player:answerRejected avec un motif et sa réponse n'apparaît pas dans le résultat
