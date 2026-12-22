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
