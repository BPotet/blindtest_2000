import { normalizePreviewText } from './previews';
import { canonicalTrackTitle, simplifyArtistName } from './track-matching';

/** Générateur de nombres aléatoires injectable (tests déterministes). */
export type RandomFn = () => number;

export interface ShuffledOptions {
  options: string[];
  correctIndex: number;
}

/**
 * Mélange uniformément les propositions d'un QCM côté serveur (Fisher-Yates)
 * et remappe `correctIndex` pour que la bonne réponse reste exactement la même.
 *
 * L'ordre est calculé sur une permutation d'indices (et non sur les textes) :
 * la correspondance reste correcte même si deux propositions sont identiques.
 * Le tableau d'origine n'est jamais muté. Un `rng` injectable permet des tests
 * déterministes ; une valeur hors [0, 1) ou non finie est ramenée dans les
 * bornes pour ne jamais produire d'index invalide.
 */
export function shuffleOptionsWithAnswer(
  options: readonly string[],
  correctIndex: number,
  rng: RandomFn = Math.random,
): ShuffledOptions {
  const order = options.map((_, index) => index);
  for (let i = order.length - 1; i > 0; i -= 1) {
    const raw = Number(rng());
    const value = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), 1) : 0;
    const j = Math.min(i, Math.floor(value * (i + 1)));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  const shuffledOptions = order.map((index) => options[index]!);
  const shuffledCorrectIndex = order.indexOf(correctIndex);
  return {
    options: shuffledOptions,
    // Un index d'origine hors bornes est laissé inchangé : les schémas stricts
    // l'ont déjà rejeté en amont, et le helper ne doit pas inventer de réponse.
    correctIndex: shuffledCorrectIndex >= 0 ? shuffledCorrectIndex : correctIndex,
  };
}

export interface DuplicateOptionMatch {
  /** Index de la proposition dupliquée. */
  index: number;
  /** Index de la première occurrence équivalente. */
  duplicateOf: number;
  /** Clé normalisée commune. */
  key: string;
}

/**
 * Clé de comparaison d'une proposition QCM : neutralise casse, accents,
 * ponctuation et espaces, puis retire les suffixes d'édition reconnus par le
 * matching catalogue (« - Remastered 2011 », « (Live) », « [Deluxe] »,
 * « (Taylor's Version) », « feat. … »). Deux options de même clé sont des
 * doublons exacts ou quasi identiques (« Blue Bird » vs « Blue Bird (Live) »).
 */
export function optionDuplicateKey(option: string): string {
  const raw = String(option ?? '').trim();
  if (!raw) return '';
  return normalizePreviewText(canonicalTrackTitle(raw) || raw);
}

/** Clé normalisée d'un artiste pour l'identité d'une manche (titre canonique + artiste). */
export function artistDuplicateKey(artist: string): string {
  const raw = String(artist ?? '').trim();
  if (!raw) return '';
  return normalizePreviewText(simplifyArtistName(raw) || raw);
}

/**
 * Identité canonique d'une manche : même titre canonique ET même artiste
 * normalisé. Deux manches portant ce couple sont le même morceau/œuvre et
 * doivent être refusées, indépendamment des options choisies.
 */
export function quizRoundIdentityKey(title: string, artist = ''): string {
  const titleKey = optionDuplicateKey(title);
  if (!titleKey) return '';
  const artistKey = artistDuplicateKey(artist);
  return artistKey ? `${titleKey}::${artistKey}` : titleKey;
}

/**
 * Repère les doublons exacts ou quasi identiques d'une liste de propositions
 * (première occurrence conservée, occurrences suivantes listées).
 */
export function findDuplicateOptions(options: readonly string[]): DuplicateOptionMatch[] {
  const firstByKey = new Map<string, number>();
  const duplicates: DuplicateOptionMatch[] = [];
  options.forEach((option, index) => {
    const key = optionDuplicateKey(option);
    if (!key) return;
    const first = firstByKey.get(key);
    if (first === undefined) {
      firstByKey.set(key, index);
      return;
    }
    duplicates.push({ index, duplicateOf: first, key });
  });
  return duplicates;
}

/** Vrai si au moins deux propositions sont identiques ou quasi identiques. */
export function hasDuplicateOptions(options: readonly string[]): boolean {
  return findDuplicateOptions(options).length > 0;
}

export type QuizDuplicateElementKind = 'option' | 'title';

/** Rôle d'une occurrence dans le quiz, pour les diagnostics. */
export type QuizOptionRole = 'correct' | 'decoy' | 'title';

/**
 * Nombre maximal d'occurrences d'une même proposition normalisée dans tout le
 * quiz, toutes options confondues (bonnes réponses et leurres). Une proposition
 * peut donc être réutilisée une fois (leurre → bonne réponse, bonne réponse →
 * leurre ou leurre → leurre), mais jamais une 3e fois.
 */
export const MAX_QUIZ_OPTION_OCCURRENCES = 2;

export interface QuizOptionOwner {
  /** Index 0-based de la manche propriétaire (si connue dans le brouillon simulé). */
  roundIndex?: number;
  /** Titre lisible de la manche propriétaire, pour les diagnostics. */
  roundTitle?: string;
  /** Artiste de la manche propriétaire (identité de manche). */
  roundArtist?: string;
  /** Texte tel qu'il figure dans le quiz (proposition ou titre de manche). */
  text: string;
  kind: QuizDuplicateElementKind;
  /** `correct`/`decoy` pour une option, `title` pour le titre de manche. */
  role: QuizOptionRole;
}

export interface QuizOptionConflict {
  /** Clé normalisée commune aux occurrences. */
  key: string;
  /** Texte entrant qui réutilise une occurrence existante. */
  text: string;
  /** Nature de l'élément entrant en conflit. */
  kind: QuizDuplicateElementKind;
  /** Occurrence déjà présente dans une autre manche. */
  existing: QuizOptionOwner;
  /** Toutes les occurrences existantes hors manche exclue (pour les diagnostics). */
  existingOccurrences: QuizOptionOwner[];
  /** Nombre d'occurrences existantes hors manche exclue. */
  existingOccurrenceCount: number;
  /**
   * Nombre total d'occurrences en comptant l'occurrence entrante : 3 pour une
   * 3e occurrence refusée (`duplicate_option_limit`), 2 pour une manche déjà
   * présente (`duplicate_round`).
   */
  occurrenceCount: number;
  /** Vrai si la 3e occurrence (ou plus) d'une proposition est refusée. */
  limitExceeded: boolean;
  /**
   * `option_limit` : la proposition dépasserait 2 occurrences dans le quiz
   * (toutes options confondues) ; `duplicate_round` : une manche avec le même
   * titre canonique et le même artiste existe déjà.
   */
  conflictReason: 'duplicate_round' | 'option_limit';
}

export interface QuizRoundOptionsSource {
  roundIndex?: number;
  title?: string;
  /** Artiste de la manche (avec le titre, identifie un doublon de manche). */
  artist?: string;
  options: readonly string[];
  /** Index 0-based de la bonne réponse dans `options` (règle de réponse unique). */
  correctIndex?: number;
}

/**
 * Registre des propositions QCM et des identités de manches déjà présentes dans
 * un quiz. Sert au garde-fou anti-doublon inter-manches :
 * - une même proposition normalisée (casse, accents, ponctuation, suffixes
 *   d'édition, `feat.`) peut apparaître au maximum 2 fois dans tout le quiz,
 *   toutes options confondues (bonne réponse ou leurre), jamais 3 fois ; une
 *   bonne réponse peut donc être réutilisée comme leurre ailleurs et inversement
 *   tant que le total reste ≤ 2 ;
 * - deux manches ne peuvent pas porter le même morceau/œuvre (même titre
 *   canonique et même artiste) ;
 * - les 4 options d'une même manche restent strictement distinctes (contrôle
 *   intra-manche séparé via `findDuplicateOptions`).
 */
export class QuizOptionRegistry {
  private readonly byKey = new Map<string, QuizOptionOwner[]>();
  private readonly roundsByTitleKey = new Map<string, QuizOptionOwner[]>();

  constructor(rounds: readonly QuizRoundOptionsSource[] = []) {
    for (const round of rounds) this.addRound(round);
  }

  clone(): QuizOptionRegistry {
    const copy = new QuizOptionRegistry();
    for (const [key, owners] of this.byKey) {
      copy.byKey.set(
        key,
        owners.map((owner) => ({ ...owner })),
      );
    }
    for (const [key, owners] of this.roundsByTitleKey) {
      copy.roundsByTitleKey.set(
        key,
        owners.map((owner) => ({ ...owner })),
      );
    }
    return copy;
  }

  /** Enregistre un texte (option ou titre de manche) pour une manche donnée. */
  addText(
    text: string,
    owner: Omit<QuizOptionOwner, 'text' | 'role'> & { role?: QuizOptionRole },
  ): void {
    const trimmed = String(text ?? '').trim();
    const key = optionDuplicateKey(trimmed);
    if (!key) return;
    const role = owner.role ?? (owner.kind === 'title' ? 'title' : 'decoy');
    const entry: QuizOptionOwner = { ...owner, role, text: trimmed };
    if (entry.kind === 'title') {
      const titleKey = optionDuplicateKey(trimmed);
      const existing = this.roundsByTitleKey.get(titleKey);
      if (existing) existing.push(entry);
      else this.roundsByTitleKey.set(titleKey, [entry]);
      return;
    }
    const existing = this.byKey.get(key);
    if (existing) existing.push(entry);
    else this.byKey.set(key, [entry]);
  }

  /** Enregistre l'identité de la manche et ses 4 propositions. */
  addRound(round: QuizRoundOptionsSource): void {
    const roundTitle = String(round.title ?? '').trim();
    const roundArtist = String(round.artist ?? '').trim();
    const meta = {
      ...(round.roundIndex !== undefined ? { roundIndex: round.roundIndex } : {}),
      ...(roundTitle ? { roundTitle } : {}),
      ...(roundArtist ? { roundArtist } : {}),
    };
    if (roundTitle) {
      this.addText(roundTitle, {
        ...meta,
        kind: 'title',
        role: 'title',
      });
    }
    const correctIndex =
      round.correctIndex !== undefined &&
      Number.isInteger(round.correctIndex) &&
      round.correctIndex >= 0 &&
      round.correctIndex < round.options.length
        ? round.correctIndex
        : undefined;
    round.options.forEach((option, index) => {
      this.addText(option, {
        ...meta,
        kind: 'option',
        role: correctIndex === index ? 'correct' : 'decoy',
      });
    });
  }

  /**
   * Cherche un conflit pour `text` hors de la manche `excludeRoundIndex`
   * (utile pour remplacer/mettre à jour une manche sans la comparer à
   * elle-même). Une option (bonne réponse ou leurre) n'est en conflit qu'à
   * partir de sa 3e occurrence ; un titre de manche est en conflit avec une
   * autre manche de même titre canonique et même artiste (`duplicate_round`).
   */
  findConflict(
    text: string,
    kind: QuizDuplicateElementKind,
    opts: {
      excludeRoundIndex?: number;
      role?: QuizOptionRole;
      artist?: string;
      /** Si fourni, identifie la manche par titre canonique + artiste. */
      roundArtist?: string;
    } = {},
  ): QuizOptionConflict | null {
    const trimmed = String(text ?? '').trim();
    const key = optionDuplicateKey(trimmed);
    if (!key) return null;
    if (kind === 'title') {
      const titleOwners = this.roundsByTitleKey.get(key);
      if (!titleOwners || titleOwners.length === 0) return null;
      const owners = titleOwners.filter(
        (owner) =>
          !(
            opts.excludeRoundIndex !== undefined &&
            owner.roundIndex !== undefined &&
            owner.roundIndex === opts.excludeRoundIndex
          ),
      );
      if (owners.length === 0) return null;
      const artist =
        opts.artist !== undefined
          ? artistDuplicateKey(opts.artist)
          : opts.roundArtist !== undefined
            ? artistDuplicateKey(opts.roundArtist)
            : undefined;
      const matchingOwners =
        artist === undefined
          ? owners
          : owners.filter((owner) => artistDuplicateKey(owner.roundArtist ?? '') === artist);
      if (matchingOwners.length === 0) return null;
      const conflicting = matchingOwners[0]!;
      return {
        key: quizRoundIdentityKey(trimmed, artist ?? conflicting.roundArtist ?? ''),
        text: trimmed,
        kind,
        existing: { ...conflicting },
        existingOccurrences: matchingOwners.map((owner) => ({ ...owner })),
        existingOccurrenceCount: matchingOwners.length,
        occurrenceCount: matchingOwners.length + 1,
        limitExceeded: false,
        conflictReason: 'duplicate_round',
      };
    }
    const allOwners = this.byKey.get(key);
    if (!allOwners || allOwners.length === 0) return null;
    const owners = allOwners.filter(
      (owner) =>
        !(
          opts.excludeRoundIndex !== undefined &&
          owner.roundIndex !== undefined &&
          owner.roundIndex === opts.excludeRoundIndex
        ),
    );
    if (owners.length === 0) return null;
    if (owners.length < MAX_QUIZ_OPTION_OCCURRENCES) return null;
    return {
      key,
      text: trimmed,
      kind,
      existing: { ...owners[0]! },
      existingOccurrences: owners.map((owner) => ({ ...owner })),
      existingOccurrenceCount: owners.length,
      occurrenceCount: owners.length + 1,
      limitExceeded: true,
      conflictReason: 'option_limit',
    };
  }

  /**
   * Cherche le premier conflit d'une manche candidate (ses 4 propositions puis
   * l'identité de la manche) avec les autres manches du registre.
   */
  findRoundConflict(
    round: {
      title?: string;
      artist?: string;
      options: readonly string[];
      correctIndex?: number;
    },
    opts: { excludeRoundIndex?: number } = {},
  ): QuizOptionConflict | null {
    const correctIndex =
      round.correctIndex !== undefined &&
      Number.isInteger(round.correctIndex) &&
      round.correctIndex >= 0 &&
      round.correctIndex < round.options.length
        ? round.correctIndex
        : undefined;
    for (let index = 0; index < round.options.length; index += 1) {
      const conflict = this.findConflict(round.options[index]!, 'option', {
        ...opts,
        role: correctIndex === index ? 'correct' : 'decoy',
      });
      if (conflict) return conflict;
    }
    const title = String(round.title ?? '').trim();
    if (title) {
      const conflict = this.findConflict(title, 'title', {
        ...opts,
        role: 'title',
        artist: round.artist ?? '',
      });
      if (conflict) return conflict;
    }
    return null;
  }
}

function formatOwnerLocation(owner: QuizOptionOwner): string {
  const where =
    owner.roundIndex !== undefined
      ? `la manche ${owner.roundIndex + 1}${owner.roundTitle ? ` « ${owner.roundTitle} »` : ''}`
      : 'une autre manche du quiz';
  return `${where} (${owner.kind === 'title' ? `titre « ${owner.text} »` : `proposition « ${owner.text} »`})`;
}

/** Détail lisible d'un conflit inter-manches, sans jamais de jargon seul. */
export function describeQuizOptionConflict(conflict: QuizOptionConflict): string {
  if (conflict.limitExceeded) {
    const existingCount =
      conflict.existingOccurrences.length > 0
        ? conflict.existingOccurrences.length
        : Math.max(0, conflict.occurrenceCount - 1);
    const occurrences = (
      conflict.existingOccurrences.length > 0 ? conflict.existingOccurrences : [conflict.existing]
    )
      .map(formatOwnerLocation)
      .join(' ; ');
    return `Limite de doublons dépassée (duplicate_option_limit) : la proposition « ${conflict.text} » apparaîtrait une ${conflict.occurrenceCount}e fois dans le quiz (déjà ${existingCount} occurrences : ${occurrences}). Une même proposition (bonne réponse ou leurre) ne doit apparaître que ${MAX_QUIZ_OPTION_OCCURRENCES} fois au maximum sur l'ensemble du quiz, jamais 3 fois ; privilégie des propositions uniques.`;
  }
  const existing = conflict.existing;
  const where =
    existing.roundIndex !== undefined
      ? `la manche ${existing.roundIndex + 1}${existing.roundTitle ? ` « ${existing.roundTitle} »` : ''}`
      : 'une autre manche du quiz';
  const artistSuffix = existing.roundArtist ? ` (${existing.roundArtist})` : '';
  const artistMention = conflict.existingOccurrences[0]?.roundArtist
    ? ` (artiste « ${conflict.existingOccurrences[0].roundArtist} »)`
    : '';
  return `Doublon de manche (duplicate_round) : la manche « ${conflict.text} »${artistMention} réutilise le même titre canonique et le même artiste que ${where}${artistSuffix}. Deux manches ne peuvent pas porter le même morceau/œuvre (même titre canonique et même artiste) ; les propositions (bonnes réponses et leurres confondus) peuvent être réutilisées jusqu'à ${MAX_QUIZ_OPTION_OCCURRENCES} fois au total sur l'ensemble du quiz, jamais 3 fois.`;
}
