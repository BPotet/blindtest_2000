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
