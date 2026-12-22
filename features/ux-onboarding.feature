Feature: Expérience utilisateur et aide à l'onboarding
  L'interface hôte, joueur et écran public partage des préférences (thème,
  son), des aides à la prise en main et des retours visuels immédiats.

  Scenario: Thème clair/sombre persisté et partagé
    Given l'interface ouverte pour la première fois
    When l'hôte clique sur le bouton de thème
    Then le thème passe de sombre à clair et l'attribut data-theme de html est mis à jour
    And le choix est enregistré dans localStorage sous bt-theme et conservé après rechargement
    And un nouveau clic rebascule en thème sombre
    And les pages hôte, joueur et écran public appliquent le thème enregistré avant le rendu

  Scenario: Coupure du son des effets
    Given l'interface avec les effets sonores activés par défaut
    When l'utilisateur clique sur le bouton de son
    Then l'état est persisté dans localStorage sous bt_muted
    And les effets Web Audio sont coupés puis réactivés au clic suivant

  Scenario: Aide et onboarding de l'hôte
    Given l'écran d'accueil de l'hôte
    When l'hôte clique sur le bouton d'aide
    Then la modale d'aide s'ouvre et contient les instructions pour lancer une partie
    And cliquer sur le bouton de fermeture ou sur le fond la referme

  Scenario: Copier le lien d'invitation et le code de la salle
    Given le lobby de l'hôte avec l'URL d'invitation et le code
    When l'hôte clique sur "Copier le lien" ou "Copier le code"
    Then le texte correspondant est copié via l'API Clipboard ou son repli textarea
    And un toast de confirmation s'affiche
    And un échec de copie affiche un toast d'erreur sans casser l'interface

  Scenario: Validation du constructeur de quiz avec messages précis
    Given le formulaire de création de playlist
    When l'hôte enregistre sans titre, avec un lien YouTube invalide, une URL d'image invalide, moins de 2 propositions ou une question vide
    Then un message indique précisément le manque, en nommant la manche fautive le cas échéant
    And l'interface autorise de retirer une manche seulement s'il en reste au moins une
    And les flèches de réordonnancement sont désactivées en première et dernière position

  Scenario: Constructeur client — mapping des propositions
    Given une liste de champs de propositions dont certains sont vides ou entourés d'espaces, avec ou sans bouton radio coché
    When la conversion client prépare la manche
    Then les valeurs sont trimmées, les champs vides sont ignorés et l'index de la bonne réponse est recalé sur la proposition cochée
    And sans bonne réponse cochée l'index par défaut pointe sur la première proposition
    And une entrée vide ou absente produit des propositions vides et un index 0

  Scenario: Pseudo et code côté joueur
    Given la page /join
    When l'URL contient ?code=abcde
    Then le champ code est prérempli en majuscules
    And un code trop court, un pseudo vide, une salle inconnue ou l'absence d'équipe en mode équipes affichent un message dans le champ concerné
    And en mode équipes le choix d'équipe est révélé dès la saisie d'un code d'au moins 4 caractères, à la perte de focus

  Scenario: Retours visuels côté joueur
    Given une manche jouée sur mobile
    When le joueur répond
    Then en solo les autres options sont grisées et un cadenas confirme le verrouillage
    And en équipes le bouton de verrouillage reflète le leader courant et le nombre de votants connectés, et affiche qui a voté pour quelle option
    And au résultat le joueur voit bonne réponse ou échec, les points, la série, la réponse révélée, la miniature, la répartition avec son choix et le classement avec sa ligne surlignée
    And un temps écoulé désactive les options et affiche un message adapté

  Scenario: Mode silencieux et préférence de thème des pages joueur et publique
    Given les pages /join et /present
    When elles se chargent
    Then elles proposent le même bouton de thème et le bouton de son si présent
    And /present signale à la fenêtre hôte qu'il est prêt via BroadcastChannel pour recevoir l'état courant

  Scenario: Validation client de la connexion et de l'inscription
    Given l'écran de connexion ou d'inscription de l'hôte
    When l'hôte soumet un formulaire incomplet, un mot de passe d'inscription trop court, une confirmation différente ou de mauvais identifiants
    Then les messages affichés sont respectivement "Identifiant et mot de passe requis.", "Mot de passe : 6 caractères minimum.", "Les mots de passe ne correspondent pas." et "Identifiant ou mot de passe incorrect."
    And une erreur d'inscription affiche le message du serveur ou "Inscription impossible." et une panne réseau affiche "Erreur réseau."
    And une connexion réussie vide les champs mot de passe, affiche le nom d'utilisateur et n'affiche la déconnexion, l'écran public et l'import que selon l'état authentifié et youtubeImport

  Scenario: Interface d'import YouTube côté hôte
    Given le panneau d'import ouvert par l'hôte
    When l'hôte lance un import sans URL, puis avec une URL et les options par défaut ou personnalisées
    Then une URL vide affiche "Colle le lien de la playlist YouTube." dans le panneau
    And les paramètres par défaut envoyés sont maxRounds 15, startSeconds 0, durationSeconds 30 et le titre nettoyé
    And pendant la requête les boutons sont désactivés et le bouton actif affiche "⏳ Génération…" puis son libellé d'origine
    And un échec serveur affiche son message ou "Échec de l'import." et une erreur réseau affiche "Erreur réseau."
    And le mode surprise masque le panneau, vide l'URL, recharge la liste et affiche un toast de création sans révéler les morceaux
    And le mode relecture charge un brouillon intitulé "Nouveau quiz (importé) — à relire" avec le bouton "💾 Enregistrer le quiz" et un toast invitant à relire, et Entrée dans le champ URL lance le mode surprise

  Scenario: Constructeur de quiz — ajout, réordonnancement, suppression et édition
    Given le constructeur de quiz de l'hôte
    When l'hôte ajoute, monte, descend ou supprime des manches puis ouvre une playlist à modifier
    Then chaque nouvelle manche a par défaut la question "Quel est ce morceau ?", un départ à 0, une durée de 20 secondes et quatre propositions vides
    And les titres sont renumérotés "Manche N" et les flèches montante et descendante sont désactivées respectivement en première et dernière position
    And supprimer la seule manche restante affiche "Il faut au moins une manche."
    And l'édition remplit les champs de la playlist, affiche "Modifier « titre »" et remplace le bouton par "💾 Mettre à jour"
    And l'URL d'image n'est pas réinjectée dans le formulaire d'édition (limite connue du client)

  Scenario: Enregistrement du constructeur et messages d'erreur précis
    Given le constructeur de quiz avec des saisies invalides
    When l'hôte tente d'enregistrer
    Then les toasts produits sont "Donne un titre au quiz.", "Ajoute au moins une manche.", "Manche N : lien YouTube invalide (laisse vide pour une question sans musique).", "Manche N : URL d'image invalide (doit commencer par http:// ou https://).", "Manche N : ajoute au moins 2 propositions." ou "Manche N : écris la question posée." selon le premier défaut rencontré
    And une réponse HTTP d'erreur affiche "Quiz invalide : vérifie les liens, propositions et réponses." et une erreur réseau "Erreur réseau."
    And un enregistrement réussi affiche "Quiz enregistré !" ou "Playlist mise à jour !", masque et réinitialise le constructeur, puis recharge la liste

  Scenario: Retours d'erreur des actions sur les playlists
    Given la liste des playlists de l'hôte
    When une suppression échoue, une duplication échoue, le chargement de la liste échoue ou le chargement d'une playlist à éditer échoue
    Then les toasts ou messages correspondants sont "Suppression impossible.", "Duplication impossible.", "Impossible de charger les quiz." et "Impossible de charger la playlist."
    And une suppression confirmée réussit avec "Playlist supprimée." et une duplication réussie avec "Copie créée — tu peux l'éditer."
    And annuler la confirmation de suppression ne supprime rien

  Scenario: Écrans du joueur pendant le chargement, la pause, le skip et la fin
    Given un joueur dans une salle
    When la manche se charge, se met en pause, reprend, est passée ou se termine
    Then au chargement il voit "🎵 Prépare-toi…" sans propositions ni minuteur actif, et le décompte affiche "🎧 Écoute !" sauf si la manche s'est déjà ouverte
    And en pause les options sont désactivées avec "⏸️ En pause…", puis la reprise relance un minuteur d'au moins 1 seconde et réactive les options si le joueur n'a pas déjà répondu ou verrouillé
    And une manche passée affiche "⏭️ Manche passée" sans points ni détail ; à la fin il voit son rang, son score, le podium, le classement restant et le palmarès avec confettis et fanfare
    And au temps écoulé les options sont désactivées avec "⏱️ Temps écoulé !"

  Scenario: Libellés d'accessibilité, thème, son et toasts
    Given les boutons de thème, de son et les toasts des interfaces
    When le thème est sombre, clair ou le son coupé
    Then l'aria-label du thème vaut "Passer en thème clair" en sombre et "Passer en thème sombre" en clair
    And le bouton de son affiche 🔊 ou 🔇 et bt_muted vaut "0" ou "1" selon l'état
    And un toast reste visible 3,2 secondes puis se masque
    And les pages hôte, joueur et publique appliquent le thème stocké avant le rendu du corps

  Scenario: Échappement HTML des données joueurs et contenus
    Given des pseudos, équipes, titres de quiz, propositions et récompenses contenant des caractères HTML dangereux
    When ils sont rendus dans les listes, classements, podiums, options, pastilles ou palmarès
    Then les caractères & < > " ' sont échappés avant insertion et aucun HTML arbitraire n'est interprété
    And les questions et libellés simples passent par textContent lorsqu'ils sont affichés comme texte

  Scenario: Modale de configuration de salle et récapitulatif
    Given l'hôte ouvre la configuration d'un quiz
    When il active ou désactive le mode équipes, le combo, le son sur téléphone, la révélation manuelle et le mode automatique
    Then le récapitulatif reflète les choix et n'affiche la révélation manuelle que hors mode automatique
    And le champ de délai automatique n'est visible qu'en mode automatique et est borné à la modification
    And confirmer envoie manualReveal faux lorsque le mode automatique est actif, et cliquer sur le fond ou Annuler ferme la modale sans créer de salle
