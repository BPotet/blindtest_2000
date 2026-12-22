Feature: Comptes hôte et authentification
  En tant que visiteur ou organisateur, je crée un compte hôte, me connecte et
  retrouve mes playlists à travers des sessions signées. Les joueurs n'ont pas
  de compte.

  Background:
    Le serveur expose les routes HTTP d'authentification et utilise un cookie
    de session signé nommé bt_session.

  Scenario: Inscription réussie d'un compte hôte
    Given qu'aucun compte n'existe pour l'identifiant "MarieHost"
    When un visiteur envoie POST /api/register avec l'identifiant "MarieHost" et un mot de passe d'au moins 6 caractères
    Then le serveur répond HTTP 201 avec le nom du compte et l'état de l'import YouTube
    And le mot de passe est stocké haché avec scrypt et un sel aléatoire
    And un cookie de session bt_session est émis
    And la session donne accès à GET /api/me avec le nom "MarieHost"

  Scenario: Refus d'un identifiant déjà utilisé sans tenir compte de la casse
    Given que le compte "MarieHost" existe déjà
    When un visiteur envoie POST /api/register avec l'identifiant "mariehost"
    Then le serveur répond HTTP 409 avec l'erreur "username_taken"
    And aucun doublon de compte n'est créé et le compte existant n'est pas écrasé

  Scenario Outline: Validation de l'identifiant et du mot de passe à l'inscription
    When un visiteur envoie POST /api/register avec l'identifiant <identifiant> et le mot de passe <motDePasse>
    Then le serveur répond HTTP 400 avec l'erreur "invalid_input"
    And aucun compte n'est créé

    Examples:
      | identifiant | motDePasse   |
      | "ab"        | "motdepasse1" |
      | "valide"    | "123"         |
      | "nom invalide!" | "motdepasse1" |

  Scenario: Connexion avec les bons identifiants
    Given que le compte "admin" existe avec le mot de passe "admin"
    When l'hôte envoie POST /api/login avec "admin" et "admin"
    Then le serveur répond HTTP 200 et émet un cookie de session
    And GET /api/quizzes avec ce cookie répond HTTP 200

  Scenario: Refus d'un mauvais mot de passe
    Given que le compte "admin" existe avec le mot de passe "admin"
    When l'hôte envoie POST /api/login avec "admin" et "faux"
    Then le serveur répond HTTP 401 avec l'erreur "invalid_credentials"
    And aucun cookie de session n'est émis

  Scenario: Session persistante, falsification rejetée et déconnexion
    Given qu'un hôte possède un jeton de session signé valide
    When il réutilise le même cookie pendant la durée de vie de 7 jours
    Then il reste authentifié
    And un jeton dont la signature est modifiée, signé avec un autre secret ou expiré est rejeté
    And après POST /api/logout le cookie bt_session est vidé avec Max-Age=0 et /api/me répond HTTP 401

  Scenario: Limitation de la fréquence des tentatives d'authentification
    Given la même adresse IP
    When elle envoie 10 tentatives de connexion échouées en moins de 60 secondes
    Then les 10 premières réponses sont HTTP 401
    And les tentatives suivantes reçoivent HTTP 429 "too_many_requests"

  Scenario: Application du compte admin au démarrage
    Given les variables ADMIN_USERNAME et ADMIN_PASSWORD
    When le serveur démarre
    Then un compte portant ADMIN_USERNAME existe avec le mot de passe ADMIN_PASSWORD haché
    And sans ADMIN_PASSWORD le compte par défaut "admin"/"admin" est créé avec un avertissement dans les logs

  Scenario: Routes protégées refusées sans session ou avec session invalide
    Given un client sans cookie bt_session valide
    When il appelle GET /api/me, GET /api/quizzes, POST /api/quizzes, GET, PUT ou DELETE /api/quizzes/:id, POST /api/quizzes/:id/duplicate ou POST /api/import/youtube
    Then chaque route répond HTTP 401 avec l'erreur "unauthenticated"
    And un cookie absent, mal formé, avec une signature modifiée ou pointant vers un compte supprimé est traité comme non authentifié

  Scenario: Attributs du cookie de session et nettoyage à la déconnexion
    When un hôte s'inscrit ou se connecte
    Then le cookie bt_session porte HttpOnly, SameSite=Lax, Path=/ et Max-Age=604800
    And il porte l'attribut Secure lorsque NODE_ENV vaut production
    And POST /api/logout répond { ok: true } et renvoie bt_session vide avec Max-Age=0

  Scenario: Limitation des inscriptions par IP
    Given la même adresse IP
    When elle envoie plus de 10 requêtes POST /api/register en moins de 60 secondes
    Then les 10 premières requêtes sont traitées
    And les suivantes reçoivent HTTP 429 "too_many_requests" avec un message de réessai dans une minute

  Scenario: Identifiants inconnus ou incomplets à la connexion
    Given aucun compte ne s'appelle "fantome"
    When un client envoie POST /api/login avec "fantome" ou un corps sans mot de passe
    Then le serveur répond HTTP 401 avec l'erreur "invalid_credentials" sans révéler si le compte existe

  Scenario: Normalisation et bornes des identifiants
    When un visiteur s'inscrit avec un identifiant entouré d'espaces, entre 3 et 40 caractères autorisés et un mot de passe de 6 à 200 caractères
    Then l'identifiant est stocké sans ses espaces de bordure et la connexion fonctionne avec cet identifiant
    And un identifiant de plus de 40 caractères, un mot de passe de plus de 200 caractères ou un identifiant contenant un espace ou un caractère spécial sont refusés avec "invalid_input"

  Scenario: Empreinte scrypt et rejet d'une empreinte corrompue
    When un mot de passe est haché
    Then l'empreinte suit le format scrypt$sel_hex$hash_hex avec un sel aléatoire distinct à chaque hachage
    And une empreinte stockée mal formée ou non scrypt fait échouer la vérification sans exception
