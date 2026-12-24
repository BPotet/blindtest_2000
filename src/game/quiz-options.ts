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

export interface QuizOptionOwner {
  /** Index 0-based de la manche propriétaire (si connue dans le brouillon simulé). */
  roundIndex?: number;
  /** Titre lisible de la manche propriétaire, pour les diagnostics. */
  roundTitle?: string;
  /** Texte tel qu'il figure dans le quiz (proposition ou titre de manche). */
  text: string;
  kind: QuizDuplicateElementKind;
}

export interface QuizOptionConflict {
  /** Clé normalisée commune aux deux occurrences. */
  key: string;
  /** Texte entrant qui réutilise une occurrence existante. */
  text: string;
  /** Nature de l'élément entrant en conflit. */
  kind: QuizDuplicateElementKind;
  /** Occurrence déjà présente dans une autre manche. */
  existing: QuizOptionOwner;
}

export interface QuizRoundOptionsSource {
  roundIndex?: number;
  title?: string;
  options: readonly string[];
}

/**
 * Registre des titres de manches et de toutes les propositions QCM déjà
 * présents dans un quiz. Sert au garde-fou anti-doublon inter-manches : un
 * titre de morceau/œuvre ne peut apparaître qu'une seule fois dans tout le
 * quiz, y compris comme leurre dans une autre manche, ni sous une variante
 * d'édition/casse/ponctuation (même clé `optionDuplicateKey`).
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
  addText(text: string, owner: Omit<QuizOptionOwner, 'text'>): void {
    const trimmed = String(text ?? '').trim();
    const key = optionDuplicateKey(trimmed);
    if (!key) return;
    const entry: QuizOptionOwner = { ...owner, text: trimmed };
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
    if (roundTitle) this.addText(roundTitle, { ...meta, kind: 'title' });
    for (const option of round.options) {
      this.addText(option, { ...meta, kind: 'option' });
    }
  }

  /**
   * Cherche une occurrence déjà enregistrée pour `text`, hors de la manche
   * `excludeRoundIndex` (utile pour remplacer/mettre à jour une manche sans la
   * comparer à elle-même).
   */
  findConflict(
    text: string,
    kind: QuizDuplicateElementKind,
    opts: { excludeRoundIndex?: number } = {},
  ): QuizOptionConflict | null {
    const trimmed = String(text ?? '').trim();
    const key = optionDuplicateKey(trimmed);
    if (!key) return null;
    const owners = this.byKey.get(key);
    if (!owners || owners.length === 0) return null;
    const existing = owners.find(
      (owner) =>
        !(
          opts.excludeRoundIndex !== undefined &&
          owner.roundIndex !== undefined &&
          owner.roundIndex === opts.excludeRoundIndex
        ),
    );
    if (!existing) return null;
    return { key, text: trimmed, kind, existing: { ...existing } };
  }

  /**
   * Cherche le premier conflit d'une manche candidate (ses 4 propositions puis
   * son titre) avec les autres manches du registre.
   */
  findRoundConflict(
    round: { title?: string; options: readonly string[] },
    opts: { excludeRoundIndex?: number } = {},
  ): QuizOptionConflict | null {
    for (const option of round.options) {
      const conflict = this.findConflict(option, 'option', opts);
      if (conflict) return conflict;
    }
    const title = String(round.title ?? '').trim();
    if (title) {
      const conflict = this.findConflict(title, 'title', opts);
      if (conflict) return conflict;
    }
    return null;
  }
}

/** Détail lisible d'un conflit inter-manches, sans jamais de jargon seul. */
export function describeQuizOptionConflict(conflict: QuizOptionConflict): string {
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
  return `Doublon entre manches du quiz (duplicate_across_quiz) : ${incomingRole.toLowerCase()} « ${conflict.text} » réutilise ${existingRole}. Chaque titre et chaque proposition de tout le quiz doit être unique, y compris comme leurre.`;
}
