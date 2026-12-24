import { normalizePreviewText } from './previews';
import { canonicalTrackTitle } from './track-matching';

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

/** Rôle d'une occurrence dans le quiz, pour appliquer la règle de doublons. */
export type QuizOptionRole = 'correct' | 'decoy' | 'title';

/** Nombre maximal d'occurrences d'une même proposition (leurre) dans tout le quiz. */
export const MAX_QUIZ_OPTION_OCCURRENCES = 2;

export interface QuizOptionOwner {
  /** Index 0-based de la manche propriétaire (si connue dans le brouillon simulé). */
  roundIndex?: number;
  /** Titre lisible de la manche propriétaire, pour les diagnostics. */
  roundTitle?: string;
  /** Texte tel qu'il figure dans le quiz (proposition ou titre de manche). */
  text: string;
  kind: QuizDuplicateElementKind;
  /** `correct` et `title` restent strictement uniques ; `decoy` est limité à 2. */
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
  occurrenceCount: number;
  /** Vrai si la 3e occurrence (ou plus) d'une proposition est refusée. */
  limitExceeded: boolean;
  /**
   * `option_limit` : la proposition-leurre dépasserait 2 occurrences dans le
   * quiz ; `reserved_reuse` : un titre de manche ou une bonne réponse, qui
   * restent strictement uniques, serait réutilisé ailleurs.
   */
  conflictReason: 'reserved_reuse' | 'option_limit';
}

export interface QuizRoundOptionsSource {
  roundIndex?: number;
  title?: string;
  options: readonly string[];
  /** Index 0-based de la bonne réponse dans `options` (règle de réponse unique). */
  correctIndex?: number;
}

/**
 * Registre des titres de manches et de toutes les propositions QCM déjà
 * présents dans un quiz. Sert au garde-fou anti-doublon inter-manches :
 * - une même proposition-leurre (normalisée : casse, accents, ponctuation,
 *   suffixes d'édition, `feat.`) peut apparaître au maximum 2 fois dans tout le
 *   quiz, jamais 3 fois ;
 * - le titre de chaque manche et la bonne réponse restent strictement uniques
 *   dans tout le quiz (pas deux manches sur le même morceau, et une bonne
 *   réponse ne peut jamais être réutilisée comme leurre ailleurs) ;
 * - les 4 options d'une même manche restent strictement distinctes (contrôle
 *   intra-manche séparé via `findDuplicateOptions`).
 */
export class QuizOptionRegistry {
  private readonly byKey = new Map<string, QuizOptionOwner[]>();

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
    const role =
      owner.role ?? (owner.kind === 'title' ? 'title' : 'decoy');
    const entry: QuizOptionOwner = { ...owner, role, text: trimmed };
    const existing = this.byKey.get(key);
    if (existing) existing.push(entry);
    else this.byKey.set(key, [entry]);
  }

  /** Enregistre le titre et les 4 propositions d'une manche. */
  addRound(round: QuizRoundOptionsSource): void {
    const roundTitle = String(round.title ?? '').trim();
    const meta = {
      ...(round.roundIndex !== undefined ? { roundIndex: round.roundIndex } : {}),
      ...(roundTitle ? { roundTitle } : {}),
    };
    if (roundTitle) this.addText(roundTitle, { ...meta, kind: 'title', role: 'title' });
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
   * elle-même). Une proposition-leurre n'est en conflit qu'à partir de sa 3e
   * occurrence ; un titre ou une bonne réponse est en conflit dès sa 2e.
   */
  findConflict(
    text: string,
    kind: QuizDuplicateElementKind,
    opts: { excludeRoundIndex?: number; role?: QuizOptionRole } = {},
  ): QuizOptionConflict | null {
    const trimmed = String(text ?? '').trim();
    const key = optionDuplicateKey(trimmed);
    if (!key) return null;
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
    const makeConflict = (
      conflicting: QuizOptionOwner,
      occurrences: QuizOptionOwner[],
      conflictReason: QuizOptionConflict['conflictReason'],
      limitExceeded: boolean,
    ): QuizOptionConflict => ({
      key,
      text: trimmed,
      kind,
      existing: { ...conflicting },
      existingOccurrences: occurrences.map((owner) => ({ ...owner })),
      occurrenceCount: occurrences.length,
      limitExceeded,
      conflictReason,
    });
    if (kind === 'title') {
      return makeConflict(owners[0]!, owners, 'reserved_reuse', false);
    }
    const incomingRole: QuizOptionRole = opts.role ?? 'decoy';
    if (incomingRole === 'correct') {
      // Une bonne réponse ne peut réutiliser aucune occurrence existante
      // (bonne réponse, titre ou leurre) : les bonnes réponses sont uniques
      // dans tout le quiz, comme les titres de manches.
      return makeConflict(owners[0]!, owners, 'reserved_reuse', false);
    }
    const reserved = owners.find(
      (owner) => owner.role === 'correct' || owner.kind === 'title' || owner.role === 'title',
    );
    if (reserved) {
      // Un leurre ne peut jamais réutiliser un titre de manche ni une bonne
      // réponse d'une autre manche.
      return makeConflict(reserved, owners, 'reserved_reuse', false);
    }
    const decoyOwners = owners.filter(
      (owner) => owner.kind === 'option' && owner.role === 'decoy',
    );
    if (decoyOwners.length >= MAX_QUIZ_OPTION_OCCURRENCES) {
      return makeConflict(decoyOwners[0]!, decoyOwners, 'option_limit', true);
    }
    return null;
  }

  /**
   * Cherche le premier conflit d'une manche candidate (ses 4 propositions puis
   * son titre) avec les autres manches du registre.
   */
  findRoundConflict(
    round: {
      title?: string;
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
      const conflict = this.findConflict(title, 'title', { ...opts, role: 'title' });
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
    const occurrences = (
      conflict.existingOccurrences.length > 0 ? conflict.existingOccurrences : [conflict.existing]
    )
      .map(formatOwnerLocation)
      .join(' ; ');
    return `Limite de doublons dépassée (duplicate_option_limit) : la proposition « ${conflict.text} » apparaîtrait une ${conflict.occurrenceCount + 1}e fois dans le quiz (déjà ${conflict.occurrenceCount} occurrences : ${occurrences}). Une même proposition ne doit apparaître que ${MAX_QUIZ_OPTION_OCCURRENCES} fois au maximum sur l'ensemble du quiz, jamais 3 fois ; privilégie des propositions uniques.`;
  }
  const incomingRole = conflict.kind === 'title' ? 'Le titre' : 'La proposition';
  const existing = conflict.existing;
  const where =
    existing.roundIndex !== undefined
      ? `la manche ${existing.roundIndex + 1}${existing.roundTitle ? ` « ${existing.roundTitle} »` : ''}`
      : 'une autre manche du quiz';
  const existingRole =
    existing.kind === 'title'
      ? `le titre « ${existing.text} » de ${where}`
      : `la proposition « ${existing.text} » de ${where} (comme mauvaise proposition ou bonne réponse)`;
  const rule =
    conflict.kind === 'title'
      ? `Le titre de chaque manche et la bonne réponse restent strictement uniques dans tout le quiz ; seule une proposition-leurre peut apparaître jusqu'à ${MAX_QUIZ_OPTION_OCCURRENCES} fois au maximum, jamais 3 fois.`
      : `Une bonne réponse et le titre d'une manche restent strictement uniques dans tout le quiz et ne peuvent pas être réutilisés dans une autre manche ; seule une proposition-leurre peut apparaître jusqu'à ${MAX_QUIZ_OPTION_OCCURRENCES} fois au maximum, jamais 3 fois.`;
  return `Doublon entre manches du quiz (duplicate_across_quiz) : ${incomingRole.toLowerCase()} « ${conflict.text} » réutilise ${existingRole}. ${rule}`;
}
