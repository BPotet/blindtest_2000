# lang: fr
Fonctionnalité: Comptes hôte et authentification
  En tant que visiteur ou organisateur, je crée un compte hôte, me connecte et
  retrouve mes playlists à travers des sessions signées. Les joueurs n'ont pas
  de compte.

  Contexte:
    Le serveur expose les routes HTTP d'authentification et utilise un cookie
    de session signé nommé bt_session.

  Scénario: Inscription réussie d'un compte hôte
    Étant donné qu'aucun compte n'existe pour l'identifiant "MarieHost"
    Quand un visiteur envoie POST /api/register avec l'identifiant "MarieHost" et un mot de passe d'au moins 6 caractères
    Alors le serveur répond HTTP 201 avec le nom du compte et l'état de l'import YouTube
    Et le mot de passe est stocké haché avec scrypt et un sel aléatoire
    Et un cookie de session bt_session est émis
    Et la session donne accès à GET /api/me avec le nom "MarieHost"

  Scénario: Refus d'un identifiant déjà utilisé sans tenir compte de la casse
    Étant donné que le compte "MarieHost" existe déjà
    Quand un visiteur envoie POST /api/register avec l'identifiant "mariehost"
    Alors le serveur répond HTTP 409 avec l'erreur "username_taken"
    Et aucun doublon de compte n'est créé et le compte existant n'est pas écrasé

  Plan du scénario: Validation de l'identifiant et du mot de passe à l'inscription
    Quand un visiteur envoie POST /api/register avec l'identifiant <identifiant> et le mot de passe <motDePasse>
    Alors le serveur répond HTTP 400 avec l'erreur "invalid_input"
    Et aucun compte n'est créé

    Exemples:
      | identifiant | motDePasse   |
      | "ab"        | "motdepasse1" |
      | "valide"    | "123"         |
      | "nom invalide!" | "motdepasse1" |

  Scénario: Connexion avec les bons identifiants
    Étant donné que le compte "admin" existe avec le mot de passe "admin"
    Quand l'hôte envoie POST /api/login avec "admin" et "admin"
    Alors le serveur répond HTTP 200 et émet un cookie de session
    Et GET /api/quizzes avec ce cookie répond HTTP 200

  Scénario: Refus d'un mauvais mot de passe
    Étant donné que le compte "admin" existe avec le mot de passe "admin"
    Quand l'hôte envoie POST /api/login avec "admin" et "faux"
    Alors le serveur répond HTTP 401 avec l'erreur "invalid_credentials"
    Et aucun cookie de session n'est émis

  Scénario: Session persistante, falsification rejetée et déconnexion
    Étant donné qu'un hôte possède un jeton de session signé valide
    Quand il recharge ses requêtes avec le même cookie dans la durée de vie de 7 jours
    Alors il reste authentifié
    Et un jeton dont la signature est modifiée, signé avec un autre secret ou expiré est rejeté
    Et après POST /api/logout le cookie bt_session est vidé avec Max-Age=0 et /api/me répond HTTP 401

  Scénario: Limitation de la fréquence des tentatives d'authentification
    Étant donné la même adresse IP
    Quand elle envoie 10 tentatives de connexion échouées en moins de 60 secondes
    Alors les 10 premières réponses sont HTTP 401
    Et les tentatives suivantes reçoivent HTTP 429 "too_many_requests"

  Scénario: Application du compte admin au démarrage
    Étant donné les variables ADMIN_USERNAME et ADMIN_PASSWORD
    Quand le serveur démarre
    Alors un compte portant ADMIN_USERNAME existe avec le mot de passe ADMIN_PASSWORD haché
    Et sans ADMIN_PASSWORD le compte par défaut "admin"/"admin" est créé avec un avertissement dans les logs
