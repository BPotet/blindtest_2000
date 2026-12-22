Feature: Import d'un blindtest depuis une playlist YouTube
  Si une clé API YouTube est configurée, l'hôte génère un quiz complet à partir
  des titres d'une playlist publique ou non répertoriée. Seules les métadonnées
  sont lues ; aucun audio n'est extrait.

  Background:
    L'import est disponible uniquement lorsqu'une clé YOUTUBE_API_KEY ou un
    fournisseur de vidéos est configuré côté serveur.

  Scenario: Import désactivé sans clé API
    Given qu'aucune clé YOUTUBE_API_KEY n'est configurée
    When l'hôte consulte GET /api/me
    Then la réponse indique youtubeImport: false et l'interface masque le bouton d'import
    And POST /api/import/youtube répond HTTP 503 avec l'erreur "import_disabled"

  Scenario: Génération en mode relecture
    Given une playlist YouTube valide de quatre morceaux
    When l'hôte authentifié envoie POST /api/import/youtube sans save
    Then le serveur répond HTTP 200 avec un titre, un nombre de morceaux et un brouillon de manches
    And chaque manche contient la bonne réponse dans ses propositions et une réponse révélée correspondante
    And les titres sont nettoyés de leurs mentions parasites

  Scenario: Génération en mode surprise
    Given une playlist YouTube valide
    When l'hôte envoie POST /api/import/youtube avec save: true
    Then le serveur crée directement une playlist rattachée à l'hôte et répond HTTP 201 avec identifiant, titre et nombre de morceaux
    And la réponse ne contient jamais les manches, les questions ni les réponses
    And la playlist créée apparaît dans la liste de l'hôte prête à être jouée

  Scenario: Rejet d'un lien de playlist invalide
    When l'hôte envoie POST /api/import/youtube avec un lien de vidéo youtu.be sans liste
    Then le serveur répond HTTP 400 avec l'erreur "invalid_playlist"

  Scenario: Rejet d'une playlist trop courte ou aux titres non distincts
    Given une playlist dont tous les titres sont identiques après nettoyage
    When l'hôte lance l'import
    Then le serveur répond HTTP 422 avec l'erreur "not_enough"
    And aucune playlist n'est créée

  Scenario: Nettoyage des titres YouTube
    When le nettoyage traite "A-ha - Take On Me (Official Video)", "Queen - Bohemian Rhapsody [Remastered 2011]" et "Michael Jackson - Topic"
    Then il retire les mentions de type officiel, remasterisé ou Topic
    And il conserve les parenthèses légitimes comme dans "(Sittin' On) The Dock of the Bay"

  Scenario: Tirage aléatoire et leurres issus de toute la playlist
    Given une playlist de huit morceaux pour trois manches
    When le serveur construit les manches
    Then la sélection et l'ordre des morceaux joués sont aléatoires
    And chaque manche propose quatre propositions distinctes dont la bonne réponse
    And les leurres peuvent provenir de morceaux non joués de la playlist

  Scenario: Limitation de la répétition des propositions entre les manches
    Given une playlist de douze titres distincts pour trois manches
    When le serveur construit les manches
    Then aucune proposition n'est répétée d'une manche à l'autre
    And aucune bonne réponse d'une autre manche n'est utilisée comme leurre
    And si la playlist est trop courte, les répétitions sont réparties équitablement entre les titres

  Scenario: Récupération paginée et filtrage des vidéos indisponibles
    Given une réponse de l'API YouTube contenant des vidéos privées et supprimées
    When le serveur récupère les vidéos de la playlist
    Then les vidéos "Private video" et "Deleted video" sont ignorées
    And la pagination suit nextPageToken jusqu'à la limite demandée
    And une erreur 403 quotaExceeded produit un message clair de quota épuisé
    And une erreur 404 produit un message de playlist introuvable
