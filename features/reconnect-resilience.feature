# lang: fr
Fonctionnalité: Reconnexion et résilience réseau
  Une coupure réseau, un rechargement de page ou la fermeture de l'onglet hôte
  ne fait perdre ni le score ni la réponse d'un joueur, et la partie reste
  récupérable sans doublon ni double comptage.

  Contexte:
    Les joueurs sont identifiés par un playerId conservé dans localStorage et
    les hôtes par un hostToken conservé dans localStorage.

  Scénario: Reconnexion d'un joueur en pleine manche après avoir répondu
    Étant donné un joueur qui a répondu dans la manche en cours puis a perdu sa connexion
    Quand il se reconnecte avec player:reconnect, code et playerId
    Alors il reçoit player:snapshot avec la même identité, alreadyAnswered: true, le score et la manche publique en cours
    Et sa réponse d'origine est conservée et une nouvelle tentative est rejetée
    Et à la révélation la réponse n'est comptée qu'une seule fois

  Scénario: Reconnexion d'un joueur avant d'avoir répondu
    Étant donné un joueur déconnecté pendant la manche sans avoir répondu
    Quand il se reconnecte avec player:reconnect
    Alors il reçoit la manche publique en cours et alreadyAnswered: false
    Et il peut répondre une seule fois et un second envoi est rejeté

  Scénario: Préservation du score et de l'effectif entre deux manches
    Étant donné un joueur ayant gagné des points à la première manche
    Quand il se déconnecte puis se reconnecte entre deux manches
    Alors son score et sa place dans le classement sont intacts
    Et la reconnexion ne crée pas de doublon dans la liste des joueurs
    Et un joueur déconnecté reste compté dans l'effectif et marqué connected: false

  Scénario: Reconnexion de l'hôte avec son hostToken
    Étant donné une salle existante et son hostToken
    Quand l'hôte rechargé envoie host:reconnect avec le code et le hostToken
    Alors il reçoit host:snapshot avec l'état, la manche courante, les joueurs, les équipes et le classement
    Et un hostToken invalide ou une salle inexistante produit host:error avec fatal: true

  Scénario: Reprise sur snapshot selon l'état de la salle
    Étant donné un joueur ou un hôte qui se reconnecte
    Quand la salle est au lobby, en chargement, en manche ouverte, en résultat, ou terminée
    Alors le snapshot renvoie l'écran correspondant : lobby, attente de démarrage, question avec minuteur, attente de manche suivante ou fin de partie
    Et un joueur qui recharge pendant le chargement voit loading: true et patiente sans propositions

  Scénario: Erreurs de reconnexion
    Quand un client envoie un payload de reconnexion invalide
    Alors il reçoit player:error ou host:error sans casser le serveur
    Et reconnecter un joueur inconnu produit une erreur fatale "Session de joueur expirée."
    Et reconnecter ou déconnecter un socket inconnu ne modifie pas les joueurs existants

  Scénario: Clôture serveur de secours si l'hôte disparaît
    Étant donné une manche dont l'extrait a démarré avec un minuteur serveur
    Quand l'hôte se déconnecte ou ne clôt pas la manche
    Alors le serveur clôt la manche à la durée prévue plus une marge de 2 secondes
    Et diffuse round:result (ou round:timeUp si la révélation manuelle est active)
    Et une manche mise en pause suspend ce minuteur de secours jusqu'à la reprise
