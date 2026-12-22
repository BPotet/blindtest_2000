# lang: fr
Fonctionnalité: Scoring, combo, classement et récompenses
  Les points sont calculés exclusivement à partir d'horodatages serveur. Le
  classement classe les joueurs ou les équipes par score, et chaque manche
  produit des statistiques et badges récapitulatifs.

  Contexte:
    Une réponse est jugée à la fin de la manche avec son temps écoulé mesuré
    côté serveur et la durée de la manche.

  Plan du scénario: Calcul des points d'une réponse
    Étant donné une fenêtre de réponse de <fenetre> ms
    Quand un joueur répond <correct> en <ecoule> ms
    Alors le score de la réponse est <points> points

    Exemples:
      | correct | ecoule | fenetre | points |
      | faux    | 0      | 20000   | 0      |
      | juste   | 0      | 20000   | 2000   |
      | juste   | 10000  | 20000   | 1500   |
      | juste   | 20000  | 20000   | 1000   |
      | juste   | 999999 | 20000   | 1000   |

  Scénario: Bonus de série (combo) progressif et plafonné
    Étant donné une partie avec le combo activé
    Quand un joueur enchaîne des bonnes réponses consécutives
    Alors la première bonne réponse donne 0 bonus bonus de série, la deuxième +100, la troisième +200 et ainsi de suite
    Et le bonus est plafonné à +500 à partir de la sixième bonne réponse consécutive
    Et une mauvaise réponse remet la série à zéro
    Et si le combo est désactivé, la série est comptée mais aucun bonus n'est appliqué

  Scénario: Classement par score décroissant avec ex æquo
    Étant donné quatre joueurs avec les scores 300, 200, 200 et 100
    Quand le classement est calculé
    Alors l'ordre est 300, 200, 200, 100
    Et les rangs sont 1, 2, 2, 4
    Et les ex æquo sont ordonnés de façon déterministe par pseudo
    Et le classement d'une équipe utilise le score commun de l'équipe

  Scénario: Attribution des points sur plusieurs manches
    Étant donné une partie de deux manches
    Quand un joueur répond correctement aux deux manches
    Alors ses points s'additionnent dans son score total et dans le classement
    Et le résultat de chaque manche contient correct, pointsAwarded, totalScore, streak et comboBonus

  Scénario: Badges de fin de manche
    Étant donné une manche avec plusieurs réponses et éventuellement des non-répondants
    Quand la manche est révélée
    Alors la main la plus rapide est la première réponse reçue, juste ou fausse
    Et la main la plus lente est la dernière réponse reçue, ou un non-répondant s'il en existe
    Et une réponse la plus lente dans la dernière seconde est marquée "au buzzer"
    Et une unité seule à avoir trouvé est signalée "seul contre tous"
    Et le leurre le plus coché est signalé comme "piège du jour"
    Et tout le monde trouvant produit "carton plein" et personne ne trouvant produit "personne n'a trouvé"

  Scénario: Répartition des réponses et nombre de bonnes réponses
    Étant donné trois joueurs dont deux choisissent la bonne option et un un leurre
    Quand la manche est révélée
    Alors la distribution compte les voix par proposition
    Et answeredCount vaut 3, correctCount vaut 2 et totalPlayers vaut le nombre d'unités répondantes

  Scénario: Palmarès de fin de partie
    Étant donné une partie terminée avec plusieurs manches notées
    Quand l'hôte termine la partie
    Alors des titres sont décernés parmi L'Éclair, Le Tranquille, Meilleure série (minimum 2), Sniper et Remontada
    Et un titre n'est omis que si aucun gagnant ne remplit sa condition
    Et la Remontada récompense la meilleure progression entre le rang de la première manche notée et le rang final
