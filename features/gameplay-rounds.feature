# lang: fr
Fonctionnalité: Déroulé d'une partie et contrôle des manches
  L'hôte lance chaque manche à son rythme. La fenêtre de réponse ne s'ouvre
  qu'au démarrage réel de l'extrait. L'hôte peut révéler, mettre en pause,
  passer, rejouer une manche, annuler ou terminer la partie.

  Contexte:
    Une salle contient un quiz à plusieurs manches et des joueurs connectés.

  Scénario: Démarrage d'une manche sans ouvrir les réponses pendant le chargement
    Étant donné une salle au lobby avec un joueur
    Quand l'hôte envoie host:startRound
    Alors il reçoit host:roundStarted avec la manche complète contenant youtubeId, startSeconds, correctIndex et answerLabel
    Et les joueurs reçoivent player:roundLoading avec l'index et le total des manches
    Et les propositions et le minuteur ne sont envoyés aux joueurs qu'après host:clipStarted via player:roundStarted

  Scénario: Ouverture de la fenêtre de réponse au vrai démarrage de l'extrait
    Étant donné une manche préparée mais dont l'extrait n'a pas encore démarré
    Quand un joueur envoie player:answer
    Alors il reçoit player:answerRejected avec le motif que l'extrait n'a pas encore démarré
    Et après host:clipStarted sa réponse est acceptée et diffusée à l'hôte via host:answerUpdate
    Et host:clipStarted répété pour la même manche est ignoré

  Scénario: Verrouillage de la première réponse en mode solo
    Étant donné une manche ouverte en mode solo
    Quand un joueur envoie une première réponse
    Alors il reçoit player:answerAccepted avec l'option choisie
    Et une seconde réponse du même joueur est rejetée et la première fait foi

  Scénario: Réponse invalide ou hors fenêtre
    Quand un joueur envoie une option hors des propositions, avant le démarrage, pendant une pause ou après la clôture des réponses
    Alors la réponse est refusée avec un motif
    Et un payload de réponse mal formé produit player:error "Réponse invalide."

  Scénario: Révélation manuelle de la manche
    Étant donné une salle configurée en révélation manuelle
    Quand le minuteur se termine et que l'hôte envoie host:timeUp
    Alors les réponses sont closes, les joueurs reçoivent round:timeUp et toute nouvelle réponse est refusée
    Et la manche reste en cours tant que l'hôte n'a pas envoyé host:endRound
    Et host:endRound diffuse round:result avec la bonne réponse, la répartition et le classement

  Scénario: Pause et reprise équitable
    Étant donné une manche en cours
    Quand l'hôte envoie host:pauseRound
    Alors les joueurs reçoivent round:paused et les réponses sont refusées
    Et quand l'hôte envoie host:resumeRound avec le temps restant
    Alors les joueurs reçoivent round:resumed et le temps de pause est exclu du chrono de scoring

  Scénario: Passer une manche sans la noter
    Étant donné une manche en cours avec une réponse déjà donnée
    Quand l'hôte envoie host:skipRound
    Alors le serveur diffuse round:skipped avec le classement inchangé et l'indicateur de dernière manche
    Et aucun point n'est attribué et la manche suivante peut être lancée

  Scénario: Rejouer la manche en cours
    Étant donné une manche en cours avec des réponses déjà envoyées
    Quand l'hôte confirme puis envoie host:replayRound
    Alors les réponses de la manche sont effacées et la même manche est rouverte
    Et les joueurs repassent en chargement puis peuvent répondre à nouveau
    Et rejouer hors d'une manche en cours produit host:error "Aucune manche à rejouer."

  Scénario: Annulation d'une partie lancée
    Étant donné une partie en cours avec des scores
    Quand l'hôte envoie host:cancelGame
    Alors tous les participants reçoivent game:cancelled et reviennent au lobby
    Et les scores et séries sont remis à zéro et de nouveaux joueurs peuvent rejoindre
    Et annuler depuis le lobby n'a aucun effet

  Scénario: Fin de partie et palmarès
    Étant donné une partie en cours
    Quand l'hôte envoie host:endGame
    Alors la salle passe à l'état ended et le serveur diffuse game:ended avec le classement final et les titres du palmarès
    Et une manche supplémentaire ne peut plus être lancée

  Scénario: Actions réservées à l'hôte ou manche absente
    Étant donné un joueur ou un socket non hôte
    Quand il tente une action host:startRound, host:endRound, host:pauseRound ou host:skipRound
    Alors il reçoit host:error "Action réservée à l'hôte."
    Et l'hôte qui lance une manche sans manche restante reçoit "Plus de manche à lancer."
    Et révéler sans manche en cours produit "Aucune manche à clôturer."
