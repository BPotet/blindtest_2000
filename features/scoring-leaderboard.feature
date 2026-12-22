Feature: Scoring, combo, classement et récompenses
  Les points sont calculés exclusivement à partir d'horodatages serveur. Le
  classement classe les joueurs ou les équipes par score, et chaque manche
  produit des statistiques et badges récapitulatifs.

  Background:
    Une réponse est jugée à la fin de la manche avec son temps écoulé mesuré
    côté serveur et la durée de la manche.

  Scenario Outline: Calcul des points d'une réponse
    Given une fenêtre de réponse de <fenetre> ms
    When un joueur répond <correct> en <ecoule> ms
    Then le score de la réponse est <points> points

    Examples:
      | correct | ecoule | fenetre | points |
      | faux    | 0      | 20000   | 0      |
      | juste   | 0      | 20000   | 2000   |
      | juste   | 10000  | 20000   | 1500   |
      | juste   | 20000  | 20000   | 1000   |
      | juste   | 999999 | 20000   | 1000   |

  Scenario: Bonus de série (combo) progressif et plafonné
    Given une partie avec le combo activé
    When un joueur enchaîne des bonnes réponses consécutives
    Then la première bonne réponse donne 0 point de bonus de série, la deuxième +100, la troisième +200 et ainsi de suite
    And le bonus est plafonné à +500 à partir de la sixième bonne réponse consécutive
    And une mauvaise réponse remet la série à zéro
    And si le combo est désactivé, la série est comptée mais aucun bonus n'est appliqué

  Scenario: Classement par score décroissant avec ex æquo
    Given quatre joueurs avec les scores 300, 200, 200 et 100
    When le classement est calculé
    Then l'ordre est 300, 200, 200, 100
    And les rangs sont 1, 2, 2, 4
    And les ex æquo sont ordonnés de façon déterministe par pseudo
    And le classement d'une équipe utilise le score commun de l'équipe

  Scenario: Attribution des points sur plusieurs manches
    Given une partie de deux manches
    When un joueur répond correctement aux deux manches
    Then ses points s'additionnent dans son score total et dans le classement
    And le résultat de chaque manche contient correct, pointsAwarded, totalScore, streak et comboBonus

  Scenario: Badges de fin de manche
    Given une manche avec plusieurs réponses et éventuellement des non-répondants
    When la manche est révélée
    Then la main la plus rapide est la première réponse reçue, juste ou fausse
    And la main la plus lente est la dernière réponse reçue, ou un non-répondant s'il en existe
    And une réponse la plus lente dans la dernière seconde est marquée "au buzzer"
    And une unité seule à avoir trouvé est signalée "seul contre tous"
    And le leurre le plus coché est signalé comme "piège du jour"
    And lorsque tous les répondants ont trouvé, la manche produit "carton plein"
    And lorsque des joueurs ont répondu mais qu'aucun n'a trouvé, elle produit "personne n'a trouvé"

  Scenario: Répartition des réponses et nombre de bonnes réponses
    Given trois joueurs dont deux choisissent la bonne option et un un leurre
    When la manche est révélée
    Then la distribution compte les voix par proposition
    And answeredCount vaut 3, correctCount vaut 2 et totalPlayers vaut le nombre total d'unités participant à la manche

  Scenario: Palmarès de fin de partie
    Given une partie terminée avec plusieurs manches notées
    When l'hôte termine la partie
    Then des titres sont décernés parmi L'Éclair, Le Tranquille, Meilleure série (minimum 2), Sniper et Remontada
    And un titre n'est omis que si aucun gagnant ne remplit sa condition
    And la Remontada récompense la meilleure progression entre le rang de la première manche notée et le rang final

  Scenario Outline: Bornes, arrondis et cas limites du calcul des points
    Given une fenêtre de réponse de <fenetre> ms
    When un joueur répond <correct> en <ecoule> ms
    Then le score de la réponse est <points> points

    Examples:
      | correct | ecoule | fenetre | points |
      | juste | -500   | 20000   | 2000   |
      | juste | 5000   | 0       | 2000   |
      | juste | 12345  | 20000   | 1383   |

  Scenario: Répartition en direct réservée à l'hôte
    Given une manche ouverte avec des réponses ou des votes d'équipe
    When des joueurs répondent ou verrouillent une équipe
    Then seul le socket hôte reçoit host:answerUpdate avec answered, playerCount et distribution
    And en solo answered compte les joueurs ayant répondu et distribution compte chaque réponse
    And en équipes answered et distribution ne comptent que les équipes verrouillées, tandis que playerCount vaut le nombre d'équipes
    And les joueurs ne reçoivent jamais cette répartition en direct

  Scenario: Invariants de la répartition et de l'effectif à la révélation
    Given une manche à N propositions avec des réponses et des non-répondants
    When la manche est révélée
    Then la longueur de distribution vaut le nombre de propositions et la somme de distribution vaut answeredCount
    And answeredCount est inférieur ou égal à totalPlayers et totalPlayers vaut le nombre d'unités répondantes de la salle
    And correctCount correspond au nombre d'unités ayant choisi correctIndex

  Scenario: Égalités à score nul et ordre déterministe du classement
    Given trois joueurs sans point nommés "Zoé", "Éric" et "Anne"
    When le classement est calculé
    Then les trois partagent le rang 1 et restent ordonnés de façon déterministe selon la locale française des pseudos

  Scenario: Bonus de série partagé et réinitialisé en mode équipes
    Given deux équipes avec le combo activé
    When une équipe enchaîne deux bonnes réponses puis échoue à la troisième, tandis que l'autre enchaîne six bonnes réponses
    Then l'équipe victorieuse reçoit le bonus de série partagé sur son score d'équipe, plafonné à +500
    And l'échec réinitialise la série de son équipe
    And avec le combo désactivé la série d'équipe est mise à jour sans aucun bonus appliqué

  Scenario: Seuils précis du palmarès
    Given une partie avec des statistiques cumulées
    When le palmarès est calculé
    Then la Meilleure série n'est décernée qu'à partir d'une série maximale de 2
    And la Remontada n'est décernée que si firstRank moins lastRank est strictement positif, avec un détail "+N place(s)"
    And les titres L'Éclair, Le Tranquille et Sniper exigent au moins une occurrence
    And sans statistique ou sans seuil atteint le palmarès est vide
