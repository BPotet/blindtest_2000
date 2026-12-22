Feature: Stockage persistant, démonstrations et démarrage résilient
  Les quiz et comptes hôtes vivent en mémoire par défaut ou dans PostgreSQL si
  DATABASE_URL est configuré. Au démarrage, une base indisponible ou lente ne
  doit jamais empêcher le serveur de répondre au health check.

  Background:
    Le stockage implémente l'interface QuizRepository avec une version mémoire
    et une version PostgreSQL.

  Scenario: Quiz de démonstration livrés d'origine
    Given un stockage mémoire neuf
    When un hôte liste ses quiz
    Then les deux démonstrations "Tubes intemporels" (5 manches) et "Spécial années 80" (3 manches) sont présentes
    And elles sont marquées isDemo: true et visibles par tous les hôtes

  Scenario: Isolation des playlists par propriétaire
    Given deux hôtes Alice et Bob ayant chacun créé une playlist
    When Alice liste ses quiz
    Then elle voit sa playlist et les démonstrations, jamais celle de Bob
    And canAccessQuiz autorise les démonstrations à tous et les playlists seulement à leur propriétaire

  Scenario: Identifiants de manches et attribution
    When un quiz est créé ou mis à jour avec plusieurs manches
    Then les manches reçoivent des identifiants déterministes r1, r2, etc.
    And un quiz créé ou dupliqué est rattaché à l'identifiant du compte hôte

  Scenario: Comptes utilisateurs en mémoire
    When un utilisateur est créé ou remplacé par upsert
    Then la recherche par nom est insensible à la casse
    And un upsert met à jour le hash sans créer de doublon
    And createUser refuse un nom déjà pris sans écraser le hash existant

  Scenario: Persistance PostgreSQL quand DATABASE_URL est défini
    Given une base PostgreSQL configurée
    When le stockage PostgreSQL s'initialise
    Then il crée les tables users et quizzes si absentes, ajoute la colonne owner_id manquante et l'index unique lower(username)
    And il réinjecte les quiz de démonstration à chaque initialisation
    And les comptes et playlists survivent aux redémarrages
    And les noms d'utilisateurs restent uniques sans tenir compte de la casse

  Scenario: Bascule automatique en mémoire au démarrage
    Given une base configurée mais injoignable ou dont l'initialisation ne répond jamais
    When le serveur démarre avec un délai maximal de 8 secondes par étape
    Then il bascule sur un stockage mémoire fonctionnel
    And le compte admin est créé malgré tout
    And le serveur peut écouter et répondre à GET /api/health avec status ok

  Scenario: Nettoyage des salles inactives ou terminées
    Given une salle terminée ou sans activité depuis plus de 3 heures
    When le nettoyage périodique s'exécute
    Then la salle est supprimée du gestionnaire de salles
    And une salle encore active récente est conservée

  Scenario: Configuration SSL et pool du stockage PostgreSQL
    Given une URL PostgreSQL
    When le stockage PostgreSQL est construit
    Then sslmode=disable désactive SSL, sslmode=require l'active, et sinon SSL est actif pour une base distante mais désactivé pour localhost ou 127.0.0.1
    And le pool est limité à 5 connexions avec un rejet TLS non bloquant et des délais de connexion et de requête de 8000 ms
    And une erreur sur un client inactif du pool est journalisée sans faire planter le processus

  Scenario: Bornage temporel des opérations de démarrage
    Given une promesse d'initialisation
    When withTimeout la borne avec un délai
    Then elle résout avec la valeur si la promesse aboutit à temps
    And elle rejette avec un message "label : délai dépassé (N ms)" si le délai expire
    And elle propage le rejet d'origine ou libère le minuteur dès que la promesse se termine

  Scenario: Copies profondes des quiz de démonstration
    When cloneDemoQuizzes est appelé deux fois
    Then chaque appel renvoie de nouveaux objets quiz, manches et tableaux de propositions
    And modifier une copie ne modifie jamais les constantes de démonstration ni les autres copies

  Scenario: Seuil exact de nettoyage des salles et fréquence du minuteur
    Given une salle active depuis exactement 3 heures, une salle inactive depuis plus de 3 heures et une salle terminée très récente
    When pruneStale s'exécute avec maintenant
    Then la salle exactement à 3 heures et la salle récente non terminée sont conservées
    And la salle à plus de 3 heures et la salle terminée sont supprimées et comptées dans le résultat
    And le serveur programme ce nettoyage toutes les 15 minutes avec un minuteur non bloquant pour le processus

  Scenario: Défaillances du dépôt et des handlers
    Given un dépôt qui lève une erreur ou un handler Socket.IO asynchrone qui échoue
    When GET /api/quizzes, POST /api/quizzes, PUT /api/quizzes/:id ou POST /api/quizzes/:id/duplicate est appelé
    Then le serveur répond HTTP 500 avec l'erreur "server_error"
    And un handler socket en échec journalise l'erreur et émet player:error ou host:error avec "Erreur serveur, réessaie."
    And le serveur continue de répondre aux autres requêtes

  Scenario: Choix du dépôt selon DATABASE_URL
    When createQuizRepository est appelé avec DATABASE_URL absent ou vide
    Then il renvoie un stockage mémoire dont init ne fait rien et dont les démos sont déjà chargées
    And avec DATABASE_URL défini il charge PostgresQuizStore, et l'échec de création de l'index unique lower(username) est journalisé sans interrompre l'initialisation
