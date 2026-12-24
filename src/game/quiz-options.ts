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
