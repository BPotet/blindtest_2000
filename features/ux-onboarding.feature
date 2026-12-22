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
