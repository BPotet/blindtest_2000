# lang: fr
Fonctionnalité: Stockage persistant, démonstrations et démarrage résilient
  Les quiz et comptes hôtes vivent en mémoire par défaut ou dans PostgreSQL si
  DATABASE_URL est configuré. Au démarrage, une base indisponible ou lente ne
  doit jamais empêcher le serveur de répondre au health check.

  Contexte:
    Le stockage implémente l'interface QuizRepository avec une version mémoire
    et une version PostgreSQL.

  Scénario: Quiz de démonstration livrés d'origine
    Étant donné un stockage mémoire neuf
    Quand un hôte liste ses quiz
    Alors les deux démonstrations "Tubes intemporels" (5 manches) et "Spécial années 80" (3 manches) sont présentes
    Et elles sont marquées isDemo: true et visibles par tous les hôtes

  Scénario: Isolation des playlists par propriétaire
    Étant donné deux hôtes Alice et Bob ayant chacun créé une playlist
    Quand Alice liste ses quiz
    Alors elle voit sa playlist et les démonstrations, jamais celle de Bob
    Et canAccessQuiz autorise les démonstrations à tous et les playlists seulement à leur propriétaire

  Scénario: Identifiants de manches et attribution
    Quand un quiz est créé ou mis à jour avec plusieurs manches
    Alors les manches reçoivent des identifiants déterministes r1, r2, etc.
    Et un quiz créé ou dupliqué est rattaché à l'identifiant du compte hôte

  Scénario: Comptes utilisateurs en mémoire
    Quand un utilisateur est créé ou remplacé par upsert
    Alors la recherche par nom est insensible à la casse
    Et un upsert met à jour le hash sans créer de doublon
    Et createUser refuse un nom déjà pris sans écraser le hash existant

  Scénario: Persistance PostgreSQL quand DATABASE_URL est défini
    Étant donné une base PostgreSQL configurée
    Quand le stockage PostgreSQL s'initialise
    Alors il crée les tables users et quizzes si absentes, ajoute la colonne owner_id manquante et l'index unique lower(username)
    Et il réinjecte les quiz de démonstration à chaque initialisation
    Et les comptes et playlists survivent aux redémarrages
    Et les noms d'utilisateurs restent uniques sans tenir compte de la casse

  Scénario: Bascule automatique en mémoire au démarrage
    Étant donné une base configurée mais injoignable ou dont l'initialisation ne répond jamais
    Quand le serveur démarre avec un délai maximal de 8 secondes par étape
    Alors il bascule sur un stockage mémoire fonctionnel
    Et le compte admin est créé malgré tout
    Et le serveur peut écouter et répondre à GET /api/health avec status ok

  Scénario: Nettoyage des salles inactives ou terminées
    Étant donné une salle terminée ou sans activité depuis plus de 3 heures
    Quand le nettoyage périodique s'exécute
    Alors la salle est supprimée du gestionnaire de salles
    Et une salle encore active récente est conservée
