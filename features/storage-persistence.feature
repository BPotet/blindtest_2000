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
