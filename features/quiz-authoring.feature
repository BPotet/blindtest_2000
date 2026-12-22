Feature: Création et gestion des playlists de quiz
  Un hôte authentifié crée, modifie, duplique et supprime ses propres playlists.
  Chaque manche associe une question, un QCM, un extrait YouTube optionnel et
  un indice visuel optionnel.

  Background:
    Chaque requête de gestion de playlist exige une session hôte valide.

  Scenario: Création d'une playlist rattachée à son propriétaire
    Given un hôte connecté
    When il envoie POST /api/quizzes avec un titre, une manche avec un lien YouTube valide, un départ, une durée, une question, deux propositions et la bonne réponse
    Then le serveur répond HTTP 201 avec l'identifiant, le titre et le nombre de manches
    And la playlist apparaît dans GET /api/quizzes de cet hôte
    And la playlist relue via GET /api/quizzes/:id contient l'identifiant vidéo extrait et des identifiants de manche r1, r2, etc.

  Scenario: Modification et suppression réservées au propriétaire
    Given une playlist créée par l'hôte A
    When l'hôte A modifie puis supprime cette playlist
    Then la modification répond HTTP 200 et la suppression répond HTTP 200 avec { ok: true }
    And une seconde suppression répond HTTP 404
    And l'hôte B qui tente de la modifier ou de la supprimer reçoit HTTP 404

  Scenario: Protection des quiz de démonstration
    Given les quiz de démonstration "Tubes intemporels" et "Spécial années 80"
    When un hôte tente de modifier ou supprimer un quiz de démonstration
    Then le serveur répond HTTP 404
    And les démonstrations restent visibles pour tous les hôtes

  Scenario: Duplication d'une démonstration en copie éditable
    Given un hôte connecté
    When il envoie POST /api/quizzes/demo-tubes/duplicate
    Then le serveur répond HTTP 201 avec le titre "Tubes intemporels (copie)" et les mêmes manches
    And la copie appartient à l'hôte, qui peut la modifier et la supprimer
    And dupliquer un quiz inexistant répond HTTP 404
    And dupliquer le quiz privé d'un autre hôte répond HTTP 404

  Scenario: Rejet d'une playlist invalide
    When un hôte envoie une playlist dont le titre est vide, sans manche, avec une durée hors 5–60 secondes ou une bonne réponse hors des propositions
    Then le serveur répond HTTP 400 avec l'erreur "invalid_quiz" et les détails des champs fautifs

  Scenario Outline: Validation des manches : lien YouTube, image et réponse révélée
    When un hôte crée une playlist avec la manche <manche>
    Then le serveur <resultat>

    Examples:
      | manche | resultat |
      | lien youtu.be/dQw4w9WgXcQ | l'accepte avec youtubeId "dQw4w9WgXcQ" |
      | lien vide ou espaces | l'accepte avec youtubeId vide (quiz sans musique) |
      | lien "coucou" | la refuse avec HTTP 400 et le message "Lien YouTube invalide." |
      | image https://exemple.com/photo.jpg | l'accepte avec l'URL d'image conservée |
      | image javascript:alert(1) | la refuse avec une URL d'image invalide |
      | réponse révélée vide | l'accepte en utilisant la bonne proposition comme réponse révélée |

  Scenario: Recalage de l'index de la bonne réponse quand des propositions sont vides
    Given une manche dont les champs de propositions contiennent des valeurs vides avant ou entre les propositions remplies
    When l'hôte coche la bonne réponse sur une proposition remplie et enregistre la manche
    Then le client supprime les propositions vides
    And l'index de la bonne réponse pointe sur la proposition remplie correcte
    And la manche est acceptée sans erreur "quiz invalide"

  Scenario: Aperçu d'un extrait depuis le constructeur
    Given le constructeur de quiz
    When l'hôte clique sur "Aperçu" sur une manche dont le lien YouTube est valide
    Then une modale ouvre le lecteur YouTube intégré à la seconde de départ réglée
    And fermer la modale vide l'iframe et arrête la lecture
    And cliquer "Aperçu" sur un lien invalide affiche un message d'erreur sans ouvrir de lecteur
