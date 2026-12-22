Feature: Mode automatique et écran hôte
  En mode automatique, l'hôte est invité à rejoindre la partie sur son
  téléphone comme un joueur ; la vidéo est masquée sur son écran projeté et la
  partie s'enchaîne seule : révélation automatique, décompte avant la manche
  suivante et podium final.

  Background:
    Le mode automatique se choisit à l'ouverture de la salle dans la modale de
    configuration de l'hôte.

  Scenario: Configuration du mode automatique
    Given la modale de configuration d'une salle
    When l'hôte active le mode automatique
    Then le délai entre les manches est réglable et borné entre 2 et 30 secondes
    And la révélation manuelle est désactivée puisque le mode automatique révèle seul
    And le récapitulatif de configuration mentionne le mode Auto et son délai

  Scenario: Vidéo masquée et contrôles manuels masqués côté hôte
    Given une salle en mode automatique sur une manche avec extrait
    When la manche démarre
    Then la vidéo de l'hôte est recouverte par le visualiseur audio
    And les boutons de contrôle manuel et de révélation sont masqués
    And l'écran du lobby rappelle à l'hôte de rejoindre sur son téléphone et qu'il joue à égalité

  Scenario: Révélation anticipée quand tout le monde a répondu
    Given une manche en mode automatique avec des joueurs
    When tous les joueurs ou équipes ont répondu et que la manche n'est pas en pause
    Then l'hôte clôt la manche et affiche le résultat après un délai de 3 secondes
    And la révélation intervient sans attendre la fin du minuteur
    And tant que le nombre de réponses n'atteint pas le total, ce déclenchement n'a pas lieu

  Scenario: Relais du décompte avant la manche suivante
    Given une partie en mode automatique
    When l'hôte envoie host:autoNext avec seconds et isLast
    Then les joueurs reçoivent round:autoNext avec le même nombre de secondes et l'indicateur de dernière manche
    And un payload autoNext invalide ou émis par un non-hôte est ignoré
    And les joueurs voient le décompte "Prochaine chanson dans N…" ou "Classement final dans N…" sur l'écran de résultat

  Scenario: Enchaînement automatique des manches et fin de partie
    Given une partie en mode automatique après révélation d'une manche non dernière
    When le délai réglé s'écoule
    Then l'hôte émet host:startRound pour lancer la manche suivante sans intervention
    And après la dernière manche il émet host:endGame pour afficher le podium final
    And l'écran de fin affiche le podium, le classement restant, le palmarès, les confettis et la fanfare

  Scenario: Écran public en mode automatique
    Given l'écran public ouvert dans une autre fenêtre du même navigateur
    When l'hôte affiche le résultat d'une manche
    Then l'écran public montre la réponse, la miniature, les badges, la répartition et le classement
    And à la fin de la partie il affiche le podium, le classement restant et le palmarès
    And il n'affiche jamais de lecteur vidéo
