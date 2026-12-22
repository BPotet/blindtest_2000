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
    And le bouton affiche 🔊 ou 🔇 avec aria-label "Couper les sons" ou "Activer les sons" et aria-pressed "true" ou "false"
    And le libellé et l'état restent synchronisés au rechargement

  Scenario: Aide et onboarding de l'hôte
    Given l'écran d'accueil de l'hôte
    When l'hôte clique sur le bouton d'aide
    Then la modale d'aide s'ouvre en tant que dialogue modal aria-labelledby "help-title" et contient les instructions pour lancer une partie
    And le focus est placé sur son bouton de fermeture
    And Tab et Maj+Tab font cycler le focus dans les éléments focusables de la modale
    And Échap, le bouton de fermeture ou un clic sur le fond referment la modale
    And la fermeture restitue le focus au bouton d'aide déclencheur

  Scenario: Copier le lien d'invitation et le code de la salle
    Given le lobby de l'hôte avec l'URL d'invitation et le code
    When l'hôte clique sur "Copier le lien" ou "Copier le code"
    Then le texte correspondant est copié via l'API Clipboard ou son repli textarea
    And un toast de succès "Lien copié !" ou "Code copié !" (classe toast--success) s'affiche
    And un échec de copie affiche un toast d'erreur "Copie impossible." (classe toast--error) sans casser l'interface

  Scenario: Validation du constructeur de quiz avec messages précis
    Given le formulaire de création de quiz
    When l'hôte enregistre sans titre, avec un lien YouTube invalide, une URL d'image invalide, moins de 2 propositions ou une question vide
    Then un toast d'erreur (classe toast--error) indique précisément le manque, en nommant la manche fautive le cas échéant
    And l'interface autorise de retirer une manche seulement s'il en reste au moins une
    And les flèches de réordonnancement sont désactivées en première et dernière position

  Scenario: Constructeur client — mapping des propositions et des manches API
    Given une liste de champs de propositions dont certains sont vides ou entourés d'espaces, avec ou sans bouton radio coché
    When la conversion client prépare la manche
    Then les valeurs sont trimmées, les champs vides sont ignorés et l'index de la bonne réponse est recalé sur la proposition cochée
    And sans bonne réponse cochée l'index par défaut pointe sur la première proposition
    And une entrée vide ou absente produit des propositions vides et un index 0
    And fromApiRound convertit youtubeId, imageUrl, startSeconds, durationSeconds, question, options, correctIndex et answerLabel sans partager le tableau d'options
    And une manche API incomplète retombe sur youtube et imageUrl vides, un départ à 0, une durée de 20, une question et une réponse vides, aucune proposition et un index 0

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
    And le mode surprise masque le panneau, vide l'URL, recharge la liste et affiche un toast de succès sans révéler les morceaux
    And le mode relecture charge un brouillon intitulé "Nouveau quiz (importé) — à relire" avec le bouton "💾 Enregistrer le quiz" et un toast de succès invitant à relire, et Entrée dans le champ URL lance le mode surprise

  Scenario: Boutons bascule, chargements et focus du panneau d'import
    Given l'hôte sur l'écran d'accueil ou le formulaire de connexion
    When le bouton de connexion ou d'inscription est soumis, puis l'hôte ouvre et ferme le constructeur et l'import
    Then pendant la connexion ou l'inscription le bouton est désactivé et affiche "Connexion…" ou "Création…", puis retrouve "Se connecter" ou "✨ Créer mon compte"
    And le bouton du constructeur alterne "➕ Créer mon propre quiz" et "✖️ Fermer le constructeur" avec aria-expanded à jour et aria-controls="builder", et son ouverture par ce bouton réinitialise le formulaire
    And le bouton d'import alterne "📥 Importer une playlist YouTube" et "✖️ Fermer l'import" avec aria-expanded à jour et aria-controls="import-panel"
    And l'ouverture de l'import vide le message d'erreur et place le focus sur le champ URL

  Scenario: Constructeur de quiz — ajout, réordonnancement, suppression et édition
    Given le constructeur de quiz de l'hôte
    When l'hôte ajoute, monte, descend ou supprime des manches puis ouvre un quiz à modifier
    Then chaque nouvelle manche a par défaut la question "Quel est ce morceau ?", un départ à 0, une durée de 20 secondes et quatre propositions vides
    And les titres sont renumérotés "Manche N" et les flèches montante et descendante sont désactivées respectivement en première et dernière position
    And supprimer la seule manche restante affiche "Il faut au moins une manche."
    And l'édition remplit les champs du quiz via fromApiRound, affiche "Modifier « titre »" et remplace le bouton par "💾 Mettre à jour"
    And l'URL d'image saisie est conservée dans le champ image et réenregistrée telle quelle lors de la mise à jour

  Scenario: Enregistrement du constructeur et messages d'erreur précis
    Given le constructeur de quiz avec des saisies invalides
    When l'hôte tente d'enregistrer
    Then les toasts d'erreur produits sont "Donne un titre au quiz.", "Ajoute au moins une manche.", "Manche N : lien YouTube invalide (laisse vide pour une question sans musique).", "Manche N : URL d'image invalide (doit commencer par http:// ou https://).", "Manche N : ajoute au moins 2 propositions." ou "Manche N : écris la question posée." selon le premier défaut rencontré
    And une réponse HTTP d'erreur affiche "Quiz invalide : vérifie les liens, propositions et réponses." et une erreur réseau "Erreur réseau."
    And pendant l'enregistrement le bouton est désactivé et affiche "💾 Enregistrement…", puis son libellé d'origine est restauré
    And un enregistrement réussi affiche un toast de succès "Quiz enregistré !" ou "Quiz mis à jour !", masque et réinitialise le constructeur, puis recharge la liste

  Scenario: Retours d'erreur des actions sur les quiz
    Given la liste des quiz de l'hôte
    When une suppression échoue, une duplication échoue, le chargement de la liste échoue ou le chargement d'un quiz à éditer échoue
    Then les toasts ou messages d'erreur correspondants sont "Suppression impossible.", "Duplication impossible.", "Impossible de charger les quiz." et "Impossible de charger le quiz."
    And en cas d'échec du chargement de la liste, un bouton "🔄 Réessayer" apparaît et relance le chargement après avoir affiché "Chargement des quiz…"
    And une suppression confirmée par "Supprimer le quiz « titre » ? Cette action est définitive." réussit avec le toast "Quiz supprimé.", et une duplication réussie avec "Copie créée — tu peux l'éditer."
    And annuler la confirmation de suppression ne supprime rien
    And une erreur réseau sur ces actions affiche "Erreur réseau."

  Scenario: Écrans du joueur pendant le chargement, la pause, le skip et la fin
    Given un joueur dans une salle
    When la manche se charge, se met en pause, reprend, est passée ou se termine
    Then au chargement il voit "🎵 Prépare-toi…" avec l'image, le bloc audio, le bouton de verrouillage et la classe timer--low de la manche précédente effacés, sans propositions ni minuteur actif
    And le décompte affiche "🎧 Écoute !" sauf si la manche s'est déjà ouverte, sans réafficher les éléments de la manche précédente
    And en pause les options et le bouton de verrouillage sont désactivés avec "⏸️ En pause…", puis la reprise relance un minuteur d'au moins 1 seconde et réactive les options si le joueur n'a pas déjà répondu ou verrouillé
    And en équipes le bouton de verrouillage n'est réactivé à la reprise que si au moins un vote a été émis
    And au temps écoulé les options et le bouton de verrouillage sont désactivés avec "⏱️ Temps écoulé !" ou "⏱️ Temps écoulé — en attente de la révélation…" selon l'événement
    And une manche passée affiche "⏭️ Manche passée" sans points, série, réponse, miniature ni répartition, mais avec le classement à jour ; à la fin il voit son rang, son score, le podium, le classement restant et le palmarès avec confettis et fanfare

  Scenario: Libellés d'accessibilité, thème, son, toasts et animations
    Given les boutons de thème, de son, les toasts et les palmarès des interfaces
    When le thème est sombre, clair, le son coupé ou un toast affiché
    Then l'aria-label du thème vaut "Passer en thème clair" en sombre et "Passer en thème sombre" en clair
    And le bouton de son affiche 🔊 ou 🔇 avec aria-label "Couper les sons" ou "Activer les sons", aria-pressed "true" ou "false" et bt_muted vaut "0" ou "1" selon l'état
    And le toast a role="status", aria-live="polite", aria-atomic="true", une classe toast--success ou toast--error selon le type, reste visible 3,2 secondes puis se masque
    And le conteneur du palmarès est masqué lorsqu'aucune distinction n'est décernée
    And les confettis ne sont pas joués lorsque prefers-reduced-motion: reduce est actif
    And les pages hôte, joueur et publique appliquent le thème stocké avant le rendu du corps

  Scenario: Échappement HTML des données joueurs et contenus
    Given des pseudos, équipes, titres de quiz, propositions et récompenses contenant des caractères HTML dangereux
    When ils sont rendus dans les listes, classements, podiums, options, pastilles ou palmarès
    Then les caractères & < > " ' sont échappés avant insertion et aucun HTML arbitraire n'est interprété
    And les questions et libellés simples passent par textContent lorsqu'ils sont affichés comme texte

  Scenario: Accessibilité des formulaires hôte et joueur
    Given les formulaires de connexion, d'import et de rejoindre
    When l'utilisateur navigue au clavier ou soumet des saisies invalides
    Then les onglets de connexion forment un groupe aria-label "Connexion ou création de compte" avec aria-pressed synchronisé sur l'onglet actif
    And les champs de connexion et de rejoindre ainsi que le champ URL d'import portent un name, les champs code, pseudo, nouvelle équipe et URL d'import portent un aria-describedby vers leur message d'erreur, et les zones d'erreur portent role="alert"
    And avec ?code=abcde le code est prérempli en majuscules et le focus est placé sur le champ pseudo
    And modifier un champ en erreur (connexion, code, pseudo, équipe ou URL d'import) efface le message correspondant
    And les puces d'équipe portent aria-pressed "true" pour l'équipe sélectionnée et "false" pour les autres, et les options joueur mettent à jour aria-pressed à la sélection ou au verrouillage
    And le spinner d'attente porte aria-hidden="true" et les statuts de manche portent aria-live="polite"

  Scenario: Accessibilité du constructeur, des options et des modales
    Given le constructeur de quiz, les options du joueur et les modales hôte
    When l'hôte réordonne ou supprime des manches, le joueur vote ou verrouille, et une modale s'ouvre
    Then chaque manche du constructeur expose role="group" et aria-label "Manche N", ses boutons monter, descendre et supprimer portent un aria-label renuméroté, et les champs et propositions ont des libellés accessibles avec un radiogroup pour les propositions
    And les options du joueur mettent à jour aria-pressed "true" sur le choix courant et "false" sur les autres, au vote d'équipe, au verrouillage solo et au verrouillage d'équipe
    And les modales d'aide, d'aperçu et de configuration exposent role="dialog", aria-modal="true", un titre aria-labelledby, placent le focus à l'intérieur, piègent Tab et Maj+Tab, se ferment avec Échap, un clic sur le fond ou leurs boutons de fermeture ou d'annulation, et restituent le focus au déclencheur
    And Échap ou la fermeture de l'aperçu vide son iframe pour arrêter la lecture
    And les groupes de la modale de configuration portent role="group" et un aria-label, et leurs boutons synchronisent aria-pressed

  Scenario: Modale de configuration de salle et récapitulatif
    Given l'hôte ouvre la configuration d'un quiz
    When il active ou désactive le mode équipes, le combo, le son sur téléphone, la révélation manuelle et le mode automatique
    Then le récapitulatif reflète les choix et n'affiche la révélation manuelle que hors mode automatique
    And le champ de délai automatique n'est visible qu'en mode automatique, porte le libellé "Attente entre manches en secondes" et est borné entre 2 et 30 secondes lors de la modification
    And confirmer envoie manualReveal faux lorsque le mode automatique est actif
    And cliquer sur le fond, Annuler ou Échap ferme la modale sans créer de salle, tandis que Confirmer ferme la modale et restitue le focus au déclencheur
