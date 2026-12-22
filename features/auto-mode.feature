# lang: fr
Fonctionnalité: Mode automatique et écran hôte
  En mode automatique, l'hôte rejoint la partie comme un joueur, la vidéo est
  masquée sur son écran projeté et la partie s'enchaîne seule : révélation
  automatique, décompte avant la manche suivante et podium final.

  Contexte:
    Le mode automatique se choisit à l'ouverture de la salle dans la modale de
    configuration de l'hôte.

  Scénario: Configuration du mode automatique
    Étant donné la modale de configuration d'une salle
    Quand l'hôte active le mode automatique
    Alors le délai entre les manches est réglable et borné entre 2 et 30 secondes
    Et la révélation manuelle est désactivée puisque le mode automatique révèle seul
    Et le récapitulatif de configuration mentionne le mode Auto et son délai

  Scénario: Vidéo masquée et contrôles manuels masqués côté hôte
    Étant donné une salle en mode automatique sur une manche avec extrait
    Quand la manche démarre
    Alors la vidéo de l'hôte est recouverte par le visualiseur audio
    Et les boutons de contrôle manuel et de révélation sont masqués
    Et l'écran du lobby rappelle à l'hôte de rejoindre sur son téléphone et qu'il joue à égalité

  Scénario: Révélation anticipée quand tout le monde a répondu
    Étant donné une manche en mode automatique avec des joueurs
    Quand tous les joueurs ou équipes ont répondu et que la manche n'est pas en pause
    Alors l'hôte clôt la manche et affiche le résultat après un délai de 3 secondes
    Et la révélation intervient sans attendre la fin du minuteur
    Et si le nombre de réponses n'atteint pas le total, ce déclenchement n'a pas lieu

  Scénario: Relais du décompte avant la manche suivante
    Étant donné une partie en mode automatique
    Quand l'hôte envoie host:autoNext avec seconds et isLast
    Alors les joueurs reçoivent round:autoNext avec le même nombre de secondes et l'indicateur de dernière manche
    Et un payload autoNext invalide ou émis par un non-hôte est ignoré
    Et les joueurs voient le décompte "Prochaine chanson dans N…" ou "Classement final dans N…" sur l'écran de résultat

  Scénario: Enchaînement automatique des manches et fin de partie
    Étant donné une partie en mode automatique après révélation d'une manche non dernière
    Quand le délai réglé s'écoule
    Alors l'hôte émet host:startRound pour lancer la manche suivante sans intervention
    Et après la dernière manche il émet host:endGame pour afficher le podium final
    Et l'écran de fin affiche le podium, le classement restant, le palmarès, les confettis et la fanfare

  Scénario: Écran public en mode automatique
    Étant donné l'écran public ouvert dans une autre fenêtre du même navigateur
    Quand l'hôte affiche le résultat d'une manche
    Alors l'écran public montre la réponse, la miniature, les badges, la répartition et le classement
    Et à la fin de la partie il affiche le podium, le classement restant et le palmarès
    Et il n'affiche jamais de lecteur vidéo
