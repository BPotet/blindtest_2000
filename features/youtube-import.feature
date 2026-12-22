# lang: fr
Fonctionnalité: Import d'un blindtest depuis une playlist YouTube
  Si une clé API YouTube est configurée, l'hôte génère un quiz complet à partir
  des titres d'une playlist publique ou non répertoriée. Seules les métadonnées
  sont lues ; aucun audio n'est extrait.

  Contexte:
    L'import est disponible uniquement lorsqu'une clé YOUTUBE_API_KEY ou un
    fournisseur de vidéos est configuré côté serveur.

  Scénario: Import désactivé sans clé API
    Étant donné qu'aucune clé YOUTUBE_API_KEY n'est configurée
    Quand l'hôte consulte GET /api/me
    Alors la réponse indique youtubeImport: false et l'interface masque le bouton d'import
    Et POST /api/import/youtube répond HTTP 503 avec l'erreur "import_disabled"

  Scénario: Génération en mode relecture
    Étant donné une playlist YouTube valide de quatre morceaux
    Quand l'hôte authentifié envoie POST /api/import/youtube sans save
    Alors le serveur répond HTTP 200 avec un titre, un nombre de morceaux et un brouillon de manches
    Et chaque manche contient la bonne réponse dans ses propositions et une réponse révélée correspondante
    Et les titres sont nettoyés de leurs mentions parasites

  Scénario: Génération en mode surprise
    Étant donné une playlist YouTube valide
    Quand l'hôte envoie POST /api/import/youtube avec save: true
    Alors le serveur crée directement une playlist rattachée à l'hôte et répond HTTP 201 avec identifiant, titre et nombre de morceaux
    Et la réponse ne contient jamais les manches, les questions ni les réponses
    Et la playlist créée apparaît dans la liste de l'hôte prête à être jouée

  Scénario: Rejet d'un lien de playlist invalide
    Quand l'hôte envoie POST /api/import/youtube avec un lien de vidéo youtu.be sans liste
    Alors le serveur répond HTTP 400 avec l'erreur "invalid_playlist"

  Scénario: Rejet d'une playlist trop courte ou aux titres non distincts
    Étant donné une playlist dont tous les titres sont identiques après nettoyage
    Quand l'hôte lance l'import
    Alors le serveur répond HTTP 422 avec l'erreur "not_enough"
    Et aucune playlist n'est créée

  Scénario: Nettoyage des titres YouTube
    Quand le nettoyage traite "A-ha - Take On Me (Official Video)", "Queen - Bohemian Rhapsody [Remastered 2011]" et "Michael Jackson - Topic"
    Alors il retire les mentions de type officiel, remasterisé ou Topic
    Et il conserve les parenthèses légitimes comme dans "(Sittin' On) The Dock of the Bay"

  Scénario: Tirage aléatoire et leurres issus de toute la playlist
    Étant donné une playlist de huit morceaux pour trois manches
    Quand le serveur construit les manches
    Alors la sélection et l'ordre des morceaux joués sont aléatoires
    Et chaque manche propose quatre propositions distinctes dont la bonne réponse
    Et les leurres peuvent provenir de morceaux non joués de la playlist

  Scénario: Limitation de la répétition des propositions entre les manches
    Étant donné une playlist de douze titres distincts pour trois manches
    Quand le serveur construit les manches
    Alors aucune proposition n'est répétée d'une manche à l'autre
    Et aucune bonne réponse d'une autre manche n'est utilisée comme leurre
    Et si la playlist est trop courte, les répétitions sont réparties équitablement entre les titres

  Scénario: Récupération paginée et filtrage des vidéos indisponibles
    Étant donné une réponse de l'API YouTube contenant des vidéos privées et supprimées
    Quand le serveur récupère les vidéos de la playlist
    Alors les vidéos "Private video" et "Deleted video" sont ignorées
    Et la pagination suit nextPageToken jusqu'à la limite demandée
    Et une erreur 403 quotaExceeded produit un message clair de quota épuisé
    Et une erreur 404 produit un message de playlist introuvable
