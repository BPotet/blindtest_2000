// Contrat de types partagé entre le serveur et le client Blindtest 2000.
// (Le client vanilla ne l'importe pas directement, mais ces types documentent
//  la forme exacte des évènements Socket.IO échangés.)

export type ClipSource = 'youtube' | 'preview';

/** Mode de réponse choisi par l'hôte à l'ouverture de la salle. */
export type AnswerMode = 'qcm' | 'write';

/** Libellés/consigne de saisie d'une manche en mode écrit (sans fuite de réponse). */
export interface WriteExpectation {
  titleLabel: string;
  artistLabel: string | null;
  hint: string;
  /** Autocomplétion catalogue du champ titre (absent = pas de suggestions). */
  titleSuggest?: 'title' | 'artist';
  /** Autocomplétion catalogue du champ artiste (absent = pas de suggestions). */
  artistSuggest?: 'artist';
}

/** Fournisseur d'extrait officiel de 30 s (iTunes Search API / Deezer). */
export type PreviewProvider = 'itunes' | 'deezer';

/** Résultat normalisé renvoyé par la recherche d'extraits (éditeur de quiz). */
export interface PreviewSearchResult {
  provider: PreviewProvider;
  providerId: string;
  title: string;
  artist: string;
  album?: string;
  /** Genre principal fourni par le catalogue (iTunes notamment). */
  genre?: string;
  /** Année de sortie quand le catalogue la fournit. */
  year?: number;
  artworkUrl?: string;
  previewUrl: string;
  duration?: number;
  /** Interprètes/contributeurs confirmés par le catalogue (Deezer, détail piste). */
  contributors?: string[];
}

/** Une manche telle que stockée côté serveur (contient la réponse — jamais envoyée aux joueurs). */
export interface Round {
  id: string;
  /** ID de la vidéo YouTube (pas l'URL complète). Vide si pas de vidéo. */
  youtubeId: string;
  /** URL d'une image servant d'indice visuel (alternative à la vidéo). Absent/vide sinon. */
  imageUrl?: string;
  /** Source audio effective : YouTube (défaut) ou un extrait officiel de 30 s. */
  audioSource?: ClipSource;
  /** Fournisseur de l'extrait officiel (requis pour une manche preview). */
  previewProvider?: PreviewProvider;
  /** Identifiant du morceau chez le fournisseur (sert à rafraîchir une URL expirée). */
  previewProviderId?: string;
  /** URL de l'extrait audio ; pour Deezer elle n'est pas persistée et est résolue par id. */
  previewUrl?: string;
  /** Pochette du morceau (révélée au résultat / affichée dans l'éditeur). */
  artworkUrl?: string;
  /** Seconde de départ de l'extrait dans la vidéo. */
  startSeconds: number;
  /** Durée de l'extrait joué sur l'écran de l'hôte. */
  durationSeconds: number;
  /** L'intitulé de la question posée aux joueurs. */
  question: string;
  /** Les propositions du QCM (2 à 6). */
  options: string[];
  /** Index de la bonne réponse dans `options`. */
  correctIndex: number;
  /** Le titre/artiste révélé après la manche. */
  answerLabel: string;
  /** Titre exact du morceau résolu (métadonnée de validation en mode écrit). */
  previewTitle?: string;
  /** Artiste exact du morceau résolu (métadonnée de validation en mode écrit). */
  previewArtist?: string;
}

export interface Quiz {
  id: string;
  title: string;
  rounds: Round[];
  /** Propriétaire du quiz ; null pour les quiz de démonstration (accessibles à tous). */
  ownerId: string | null;
}

/** La vue d'une manche envoyée aux JOUEURS — sans la réponse ni la vidéo. */
export interface PublicRound {
  roundIndex: number;
  totalRounds: number;
  question: string;
  options: string[];
  durationSeconds: number;
  /** Si l'hôte a activé le son sur les téléphones : ID + départ de l'extrait
   *  (audio uniquement, vidéo masquée). Absent sinon (aucune fuite). */
  audioYoutubeId?: string;
  audioStartSeconds?: number;
  /** Indice visuel : URL d'image à afficher pendant la manche (aucune fuite —
   *  c'est la question, pas la réponse). Absent si la manche n'a pas d'image. */
  imageUrl?: string;
  /** Libellés/consigne de saisie quand la salle joue en mode écrit. */
  writeExpectation?: WriteExpectation;
}

/** La vue d'une manche envoyée à l'HÔTE — contient de quoi jouer et révéler. */
export interface HostRound extends PublicRound {
  youtubeId: string;
  startSeconds: number;
  correctIndex: number;
  answerLabel: string;
  audioSource?: ClipSource;
  previewProvider?: PreviewProvider;
  previewProviderId?: string;
  previewUrl?: string;
  artworkUrl?: string;
}

export type RoomState = 'lobby' | 'playing' | 'roundResult' | 'ended';

/** Mode de jeu choisi par l'hôte à l'ouverture de la salle. */
export type RoomMode = 'solo' | 'teams';

export interface PlayerView {
  id: string;
  pseudo: string;
  score: number;
  connected: boolean;
  teamId?: string | null;
  teamName?: string | null;
}

export interface TeamView {
  id: string;
  name: string;
  memberCount: number;
  score: number;
}

export interface LeaderboardEntry {
  playerId: string;
  pseudo: string;
  score: number;
  rank: number;
}

/** Résultat d'une manche pour un joueur donné (ou pour son équipe en mode équipes). */
export interface PlayerRoundResult {
  correct: boolean;
  pointsAwarded: number;
  correctIndex: number;
  answerLabel: string;
  totalScore: number;
  /** En mode équipes : pseudo du coéquipier qui a répondu (null si personne). */
  answeredBy?: string | null;
  /** Série de bonnes réponses consécutives (0 si la série est cassée ce tour). */
  streak?: number;
  /** Bonus de combo ajouté ce tour grâce à la série. */
  comboBonus?: number;
}
