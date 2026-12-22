# lang: fr
Fonctionnalité: Création et gestion des playlists de quiz
  Un hôte authentifié crée, modifie, duplique et supprime ses propres playlists.
  Chaque manche associe une question, un QCM, un extrait YouTube optionnel et
  un indice visuel optionnel.

  Contexte:
    Chaque requête de gestion de playlist exige une session hôte valide.

  Scénario: Création d'une playlist rattachée à son propriétaire
    Étant donné un hôte connecté
    Quand il envoie POST /api/quizzes avec un titre, une manche avec un lien YouTube valide, un départ, une durée, une question, deux propositions et la bonne réponse
    Alors le serveur répond HTTP 201 avec l'identifiant, le titre et le nombre de manches
    Et la playlist apparaît dans GET /api/quizzes de cet hôte
    Et la manche enregistrée porte l'identifiant vidéo extrait et des identifiants de manche r1, r2, etc.

  Scénario: Modification et suppression réservées au propriétaire
    Étant donné une playlist créée par l'hôte A
    Quand l'hôte A modifie puis supprime cette playlist
    Alors la modification répond HTTP 200 et la suppression répond HTTP 200 avec { ok: true }
    Et une seconde suppression répond HTTP 404
    Et l'hôte B qui tente de la modifier ou de la supprimer reçoit HTTP 404

  Scénario: Protection des quiz de démonstration
    Étant donné les quiz de démonstration "Tubes intemporels" et "Spécial années 80"
    Quand un hôte tente de modifier ou supprimer un quiz de démonstration
    Alors le serveur répond HTTP 404
    Et les démonstrations restent visibles pour tous les hôtes

  Scénario: Duplication d'une démonstration en copie éditable
    Étant donné un hôte connecté
    Quand il envoie POST /api/quizzes/demo-tubes/duplicate
    Alors le serveur répond HTTP 201 avec le titre "Tubes intemporels (copie)" et les mêmes manches
    Et la copie appartient à l'hôte, qui peut la modifier et la supprimer
    Et dupliquer un quiz inexistant répond HTTP 404
    Et dupliquer le quiz privé d'un autre hôte répond HTTP 404

  Scénario: Rejet d'une playlist invalide
    Quand un hôte envoie une playlist dont le titre est vide, sans manche, avec une durée hors 5–60 secondes ou une bonne réponse hors des propositions
    Alors le serveur répond HTTP 400 avec l'erreur "invalid_quiz" et les détails des champs fautifs

  Plan du scénario: Validation des liens YouTube et des images
    Quand un hôte crée une playlist avec la manche <manche>
    Alors le serveur <resultat>

    Exemples:
      | manche | resultat |
      | lien youtu.be/dQw4w9WgXcQ | l'accepte avec youtubeId "dQw4w9WgXcQ" |
      | lien vide ou espaces | l'accepte avec youtubeId vide (quiz sans musique) |
      | lien "coucou" | la refuse avec HTTP 400 et le message "Lien YouTube invalide." |
      | image https://exemple.com/photo.jpg | l'accepte avec l'URL d'image conservée |
      | image javascript:alert(1) | la refuse avec une URL d'image invalide |
      | réponse révélée vide | l'accepte en utilisant la bonne proposition comme réponse révélée |

  Scénario: Recalage de l'index de la bonne réponse quand des propositions sont vides
    Étant donné une manche dont les champs de propositions contiennent des valeurs vides avant ou entre les propositions remplies
    Quand l'hôte coche la bonne réponse sur une proposition remplie et enregistre la manche
    Alors le client supprime les propositions vides
    Et l'index de la bonne réponse pointe sur la proposition remplie correcte
    Et la manche est acceptée sans erreur "quiz invalide"

  Scénario: Aperçu d'un extrait depuis le constructeur
    Étant donné le constructeur de quiz
    Quand l'hôte clique sur "Aperçu" sur une manche dont le lien YouTube est valide
    Alors une modale ouvre le lecteur YouTube intégré à la seconde de départ réglée
    Et fermer la modale vide l'iframe et arrête la lecture
    Et cliquer "Aperçu" sur un lien invalide affiche un message d'erreur sans ouvrir de lecteur
