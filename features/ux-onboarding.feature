# lang: fr
Fonctionnalité: Expérience utilisateur et aide à l'onboarding
  L'interface hôte, joueur et écran public partage des préférences (thème,
  son), des aides à la prise en main et des retours visuels immédiats.

  Scénario: Thème clair/sombre persisté et partagé
    Étant donné l'interface ouverte pour la première fois
    Quand l'hôte clique sur le bouton de thème
    Alors le thème passe de sombre à clair et l'attribut data-theme de html est mis à jour
    Et le choix est enregistré dans localStorage sous bt_theme et conservé après rechargement
    Et un nouveau clic rebascule en thème sombre
    Et les pages hôte, joueur et écran public appliquent le thème enregistré avant le rendu

  Scénario: Coupure du son des effets
    Étant donné l'interface avec les effets sonores activés par défaut
    Quand l'utilisateur clique sur le bouton de son
    Alors l'état est persisté dans localStorage sous bt_muted
    Et les effets Web Audio sont coupés puis réactivés au clic suivant

  Scénario: Aide et onboarding de l'hôte
    Étant donné l'écran d'accueil de l'hôte
    Quand l'hôte clique sur le bouton d'aide
    Alors la modale d'aide s'ouvre et contient les instructions pour lancer une partie
    Et cliquer sur le bouton de fermeture ou sur le fond la referme

  Scénario: Copier le lien d'invitation et le code de la salle
    Étant donné le lobby de l'hôte avec l'URL d'invitation et le code
    Quand l'hôte clique sur "Copier le lien" ou "Copier le code"
    Alors le texte correspondant est copié via l'API Clipboard ou son repli textarea
    Et un toast de confirmation s'affiche
    Et un échec de copie affiche un toast d'erreur sans casser l'interface

  Scénario: Validation du constructeur de quiz avec messages précis
    Étant donné le formulaire de création de playlist
    Quand l'hôte enregistre sans titre, avec un lien YouTube invalide, une URL d'image invalide, moins de 2 propositions ou une question vide
    Alors un message indique précisément le manque, en nommant la manche fautive le cas échéant
    Et l'interface autorise de retirer une manche seulement s'il en reste au moins une
    Et les flèches de réordonnancement sont désactivées en première et dernière position

  Scénario: Constructeur client — mapping des propositions
    Étant donné une liste de champs de propositions dont certains sont vides ou entourés d'espaces et un bouton radio coché
    Quand la conversion client prépare la manche
    Alors les valeurs sont trimmées, les champs vides sont ignorés et l'index de la bonne réponse est recalé
    Et sans bonne réponse cochée l'index par défaut pointe sur la première proposition
    Et une entrée vide ou absente produit des propositions vides et un index 0

  Scénario: Pseudo et code côté joueur
    Étant donné la page /join
    Quand l'URL contient ?code=abcde
    Alors le champ code est prérempli en majuscules
    Et un code trop court, un pseudo vide, une salle inconnue ou l'absence d'équipe en mode équipes affichent un message dans le champ concerné
    Et en mode équipes le choix d'équipe est révélé dès la saisie du code

  Scénario: Retours visuels côté joueur
    Étant donné une manche jouée sur mobile
    Quand le joueur répond
    Alors en solo les autres options sont grisées et un cadenas confirme le verrouillage
    Et en équipes le bouton de verrouillage reflète le leader courant et le nombre de votants connectés, et affiche qui a voté pour quelle option
    Et au résultat le joueur voit bonne réponse ou échec, les points, la série, la réponse révélée, la miniature, la répartition avec son choix et le classement avec sa ligne surlignée
    Et un temps écoulé désactive les options et affiche un message adapté

  Scénario: Mode silencieux et préférence de thème des pages joueur et publique
    Étant donné les pages /join et /present
    Quand elles se chargent
    Alors elles proposent le même bouton de thème et le bouton de son si présent
    Et /present signale à la fenêtre hôte qu'il est prêt via BroadcastChannel pour recevoir l'état courant
