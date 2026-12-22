# lang: fr
Fonctionnalité: Mode équipes
  En mode équipes, chaque joueur reste sur son téléphone et rejoint une équipe.
  Les membres votent ensemble, un membre verrouille la réponse majoritaire, et
  le score est commun à l'équipe.

  Contexte:
    La salle est ouverte en mode teams avec un quiz dont la première manche a
    l'option 0 comme bonne réponse.

  Scénario: Création et rejoindre une équipe
    Étant donné une salle en mode équipes au lobby
    Quand "Alice" rejoint avec l'équipe "Les Bleus"
    Alors une équipe "Les Bleus" est créée et Alice y est rattachée
    Et "Bob" qui rejoint avec "les bleus" rejoint la même équipe
    Et un joueur sans nom d'équipe est refusé avec un message demandant de choisir une équipe

  Scénario: Sélecteur d'équipe mis à jour en direct
    Étant donné un joueur encore sur l'écran de choix d'équipe qui observe la salle via player:watchRoom
    Quand un autre téléphone crée l'équipe "Verts"
    Alors l'observateur reçoit room:teams contenant "Verts"
    Et une fois qu'il rejoint lui-même une équipe, il ne reçoit plus les mises à jour réservées aux observateurs

  Scénario: Vote modifiable sans verrouillage automatique
    Étant donné deux coéquipiers Alice et Bob dans l'équipe Rouge avec la manche ouverte
    Quand Alice vote pour l'option 1 et Bob pour l'option 1
    Alors l'équipe n'est pas encore verrouillée
    Et Alice peut changer son vote pour l'option 0 puis revenir sur l'option 1
    Et l'état getTeamVoteState reflète les votes et les votants avec leur proposition

  Scénario: Verrouillage manuel par un membre
    Étant donné une équipe dont la majorité des votes porte sur l'option 1
    Quand un membre envoie player:teamLock
    Alors la réponse de l'équipe est verrouillée sur l'option 1
    Et tous les membres reçoivent player:teamVotes avec locked: true et lockedIndex: 1
    Et après verrouillage, plus aucun vote ni nouveau verrouillage n'est accepté
    Et verrouiller sans aucun vote est refusé avec un motif

  Scénario: Départage à la fin du minuteur sans verrouillage
    Étant donné une équipe où Alice a voté l'option 1 puis Bob a voté l'option 0, sans verrouillage
    Quand la manche est révélée à la fin du temps
    Alors l'option la plus votée l'emporte, et à égalité le vote le plus précoce est retenu
    Et la réponse tranchée par le minuteur ne bénéficie d'aucun bonus de vitesse

  Scénario: Le verrouillage précoce rapporte plus que le minuteur
    Étant donné deux équipes qui votent correctement
    Quand une équipe verrouille tôt et que l'autre laisse filer le minuteur
    Alors l'équipe qui a verrouillé tôt obtient un meilleur score que l'autre

  Scénario: Score et classement par équipe
    Étant donné deux équipes Rouge et Bleu
    Quand la manche est révélée avec Rouge ayant trouvé et Bleu non
    Alors Rouge est première au classement et tous ses membres reçoivent le même résultat correct et les mêmes points
    Et le classement contient une entrée par équipe et non par joueur
    Et les coéquipiers voient qui a voté quoi en direct via player:teamVotes

  Scénario: Verrouillage et votes refusés hors contexte
    Quand un joueur tente de verrouiller une équipe en mode solo
    Alors l'opération est refusée avec le motif "Pas en mode équipes."
    Et verrouiller sans manche en cours est refusé
    Et un joueur sans équipe ne peut pas voter
