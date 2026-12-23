import { normalizePreviewText } from './previews';

// Règles partagées de cohérence d'une manche de quiz (génération, chat IA) :
// détection de la catégorie de réponse attendue par la question, comparaison
// tolérante de titres/réponses, et contrôle question ↔ propositions ↔ réponse
// révélée. Aucune dépendance à l'état du serveur : fonctions pures.

function tokenList(value: string): string[] {
  return normalizePreviewText(value).split(' ').filter(Boolean);
}

/** Tous les tokens de `needle` sont présents dans `haystack` (titres tolérants aux mentions d'édition). */
export function coversTokens(needle: string, haystack: string): boolean {
  const n = tokenList(needle);
  if (n.length === 0) return false;
  const h = new Set(tokenList(haystack));
  return n.every((token) => h.has(token));
}

export function textsCoherent(a: string, b: string): boolean {
  const normA = normalizePreviewText(a);
  const normB = normalizePreviewText(b);
  if (!normA || !normB) return false;
  return normA === normB || coversTokens(a, b) || coversTokens(b, a);
}

/** Sépare un libellé révélé au format « Réponse — Titre (artiste) ». */
export function splitAnswerLabel(label: string): { artist: string; title: string } {
  const parts = String(label || '').split(/\s+[—–-]\s+/);
  if (parts.length >= 2) {
    return { artist: parts[0].trim(), title: parts.slice(1).join(' — ').trim() };
  }
  return { artist: '', title: String(label || '').trim() };
}

export function titleFromLabel(label: string): string {
  return splitAnswerLabel(label).title;
}

// Type de réponse explicitement attendu par une question. On ne classe que les
// formulations interrogatives sans ambiguïté (« de quel jeu vidéo… », « quelle
// année… », « quel artiste… ») pour ne pas rejeter à tort une simple mention
// contextuelle (« ce thème est tiré d'un jeu vidéo : quel est ce morceau ? »).
export type ExpectedAnswerCategory =
  | 'game'
  | 'film'
  | 'series'
  | 'artist'
  | 'year'
  | 'album'
  | 'character'
  | 'work';

export const ANSWER_CATEGORY_LABELS: Record<ExpectedAnswerCategory, string> = {
  game: 'un jeu vidéo',
  film: 'un film',
  series: 'une série',
  artist: 'un artiste',
  year: 'une année',
  album: 'un album',
  character: 'un personnage',
  work: 'une œuvre',
};

/** Catégories dont la réponse attendue est une œuvre (et non un morceau/artiste). */
export function isWorkAnswerCategory(
  category: ExpectedAnswerCategory | null,
): category is 'game' | 'film' | 'series' | 'album' | 'character' | 'work' {
  return (
    category === 'game' ||
    category === 'film' ||
    category === 'series' ||
    category === 'album' ||
    category === 'character' ||
    category === 'work'
  );
}

export function expectedAnswerCategory(question: string): ExpectedAnswerCategory | null {
  const q = normalizePreviewText(question);
  if (
    /\b(?:de\s+)?quel(?:le)?\s+(?:est\s+)?(?:le\s+|ce\s+|cette\s+)?(?:(?:nom|titre)\s+(?:du|de\s+ce|de\s+la|de|des)\s+)?jeu(?:\s+video)?\b/.test(
      q,
    )
  ) {
    return 'game';
  }
  if (
    /\b(?:de\s+)?quel(?:le)?\s+(?:est\s+)?(?:le\s+|ce\s+|cette\s+)?(?:film)\b/.test(q)
  ) {
    return 'film';
  }
  if (
    /\b(?:de\s+)?quel(?:le)?\s+(?:est\s+)?(?:la\s+|le\s+|ce\s+|cette\s+)?(?:serie)\b/.test(q)
  ) {
    return 'series';
  }
  if (/\b(?:en\s+)?quelle?\s+annee\b/.test(q)) {
    return 'year';
  }
  if (
    /\b(?:de\s+)?quel(?:le)?\s+(?:est\s+)?(?:l\s*|le\s+|la\s+|cet\s+|cette\s+)?(?:artiste|compositeur|compositrice)\b/.test(
      q,
    ) ||
    /\bqui\s+(?:est\s+)?(?:l\s*|le\s+|la\s+)?(?:artiste|auteur|compositeur|compositrice|interprete)\b/.test(
      q,
    ) ||
    /\bqui\s+(?:a\s+)?(?:interprete|chante|compose|joue)\b/.test(q)
  ) {
    return 'artist';
  }
  if (
    /\b(?:de\s+)?quel(?:le)?\s+(?:est\s+)?(?:l\s*|le\s+|la\s+|cet\s+|cette\s+)?(?:album)\b/.test(q)
  ) {
    return 'album';
  }
  if (
    /\b(?:de\s+)?quel(?:le)?\s+(?:est\s+)?(?:le\s+|la\s+|ce\s+|cette\s+)?(?:personnage)\b/.test(
      q,
    )
  ) {
    return 'character';
  }
  if (
    /\b(?:de\s+)?quel(?:le)?\s+(?:est\s+)?(?:l\s*|le\s+|la\s+|cet\s+|cette\s+)?(?:oe)?uvre\b/.test(
      q,
    )
  ) {
    return 'work';
  }
  return null;
}

// Séparateur structurel d'une proposition au format « X — Y » / « X - Y ».
// Sert uniquement à vérifier que les 4 propositions partagent le même format
// (toutes avec séparateur ou toutes sans), pas à juger leur contenu.
const OPTION_FORMAT_SEPARATOR_RE = /\s+(?:—|–|-|\|)\s+/;

export function hasOptionFormatSeparator(option: string): boolean {
  return OPTION_FORMAT_SEPARATOR_RE.test(String(option ?? '').trim());
}

// Suffixes de titres de morceaux qui trahissent une réponse de type « titre »
// alors que la question attend un jeu, un film, un artiste, etc.
const OPTION_MEDIA_SUFFIX_RE =
  /\b(?:theme|themes|ost|soundtrack|song|songs|score|bso|bande originale|remix|medley|main title|ending|opening)\b/;

const YEAR_OPTION_RE = /\b(?:1[5-9]\d{2}|20\d{2})\b/;

/**
 * Détecte une incohérence évidente entre le type de réponse demandé par la
 * question et les propositions / la réponse révélée. Retourne un détail
 * explicatif (pour la note honnête) ou null si rien d'évident ne cloche.
 */
export function findQuestionOptionsIncoherence(
  question: string,
  options: string[],
  correctIndex: number,
  answerLabel: string,
  previous?: { correctOption?: string; answerLabel?: string },
): string | null {
  const category = expectedAnswerCategory(question);
  if (!category) return null;
  const opts = options.map((option) => String(option ?? '').trim());
  const correct = opts[correctIndex] ?? '';
  if (category === 'year') {
    if (opts.some((option) => !YEAR_OPTION_RE.test(option))) {
      return 'La question demande une année, mais les propositions ne sont pas des années.';
    }
    return null;
  }
  const expected = ANSWER_CATEGORY_LABELS[category];
  if (opts.some((option) => hasOptionFormatSeparator(option))) {
    return `La question attend ${expected}, mais les propositions gardent un format « Artiste — Titre » au lieu de réponses homogènes.`;
  }
  const normalized = opts.map((option) => normalizePreviewText(option));
  const suffixed = normalized.filter((option) => OPTION_MEDIA_SUFFIX_RE.test(option));
  const correctSuffixed = Boolean(correct) && OPTION_MEDIA_SUFFIX_RE.test(normalizePreviewText(correct));
  if (suffixed.length >= 1 || correctSuffixed) {
    return `La question attend ${expected}, mais les propositions sont encore des titres de morceaux (suffixe « Theme »/« Song »/« OST »).`;
  }
  const trackTitle = titleFromLabel(answerLabel);
  const correctNorm = normalizePreviewText(correct);
  const trackNorm = normalizePreviewText(trackTitle);
  if (correctNorm && trackNorm && correctNorm === trackNorm) {
    return `La question attend ${expected}, mais la bonne proposition « ${correct} » est le titre du morceau.`;
  }
  if (answerLabel && correct && !textsCoherent(correct, answerLabel)) {
    // Une proposition qui complète la proposition correcte précédente (ajout
    // du titre principal complet, ex. « L'Empire contre-attaque » →
    // « Star Wars, épisode V : L'Empire contre-attaque ») reste cohérente même
    // si `answerLabel` n'est pas modifié en « Film — Morceau ».
    const previousCorrect = String(previous?.correctOption ?? '').trim();
    const answerLabelUnchanged =
      previous?.answerLabel === undefined ||
      normalizePreviewText(previous.answerLabel) === normalizePreviewText(answerLabel);
    const completesPrevious = Boolean(
      answerLabelUnchanged && previousCorrect && coversTokens(previousCorrect, correct),
    );
    if (!completesPrevious) {
      return `La bonne proposition « ${correct} » ne correspond pas à la réponse révélée « ${answerLabel} » pour ${expected}.`;
    }
  }
  return null;
}
