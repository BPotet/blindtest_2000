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

  Scenario: Import refusé sans authentification ou avec un payload invalide
    Given le serveur avec un fournisseur YouTube configuré
    When un client sans cookie bt_session appelle POST /api/import/youtube
    Then le serveur répond HTTP 401 avec "unauthenticated"
    And un hôte envoyant une URL vide ou de plus de 500 caractères, un titre de plus de 120 caractères, maxRounds hors 1–100, startSeconds hors 0–36000 ou durationSeconds hors 5–60 reçoit HTTP 400 "invalid_input"

  Scenario Outline: Extraction de l'identifiant de playlist
    When le serveur analyse l'entrée <entree>
    Then l'identifiant de playlist retourné est <resultat>

    Examples:
      | entree | resultat |
      | https://www.youtube.com/playlist?list=PLabcdefghij12 | "PLabcdefghij12" |
      | https://youtube.com/watch?v=dQw4w9WgXcQ&list=PLxxxxxxxxxxxx | "PLxxxxxxxxxxxx" |
      | PL1234567890abc | "PL1234567890abc" |
      | https://youtu.be/dQw4w9WgXcQ | null |
      | dQw4w9WgXcQ | null |
      | PL123 | null |

  Scenario: Valeurs par défaut, bornage et personnalisation du constructeur de manches
    Given une playlist de quatre vidéos valides
    When les manches sont construites sans options
    Then chaque manche utilise 30 secondes de départ, 30 secondes de durée, la question "Quel est ce morceau ?" et au plus 20 morceaux joués
    And des options hors bornes sont ramenées dans 0–36000 pour le départ, 5–60 pour la durée et 1–100 pour maxRounds, tandis qu'une valeur non numérique retombe sur les défauts
    And les options valides personnalisées s'appliquent aux manches générées

  Scenario: Titre de l'import et nettoyage défensif des vidéos
    When le serveur importe une playlist sans titre fourni
    Then le titre du quiz ou du brouillon vaut "Blindtest importé"
    And un titre fourni est nettoyé d'espaces de bordure et l'emporte sur le défaut
    And un titre dont le nettoyage vide tout retombe sur le titre brut, tronqué à 100 caractères
    And les vidéos sans identifiant ou sans titre après nettoyage sont ignorées et les titres nettoyés identiques sont dédupliqués en gardant la première vidéo

  Scenario Outline: Traduction des erreurs de l'API YouTube
    Given la récupération de playlist échoue avec le statut <statut> et le motif <motif>
    When un hôte lance l'import
    Then le serveur répond HTTP <http> avec l'erreur "import_failed" et le message <message>

    Examples:
      | statut | motif | http | message |
      | 404 | videoNotFound | 404 | "Playlist introuvable (vérifie le lien, elle doit être publique ou non répertoriée)." |
      | 403 | quotaExceeded | 502 | "Quota YouTube épuisé pour aujourd'hui, réessaie demain." |
      | 403 | forbidden | 502 | "Clé YouTube refusée ou playlist privée (vérifie YOUTUBE_API_KEY et que la playlist est accessible)." |
      | 400 | badRequest | 502 | "Requête YouTube invalide (lien de playlist incorrect ?)." |
      | 500 | backendError | 502 | "Erreur YouTube (HTTP 500)." |
      | réseau | connexion | 502 | "Échec de l'import YouTube." |

  Scenario: Pagination bornée et éléments incomplets ignorés
    Given une playlist paginée dont la première page contient des éléments sans snippet ni videoId
    When fetchPlaylistVideos suit nextPageToken avec une limite maxVideos
    Then les éléments incomplets sont ignorés
    And la pagination s'arrête dès que la limite est atteinte et le résultat est tronqué à maxVideos
