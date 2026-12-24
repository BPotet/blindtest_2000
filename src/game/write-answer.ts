import {
  expectedAnswerCategory,
  isWorkAnswerCategory,
  splitAnswerLabel,
  type ExpectedAnswerCategory,
} from './ai-round-coherence';
import type { WriteExpectation } from '../types';

// Validation serveur-autoritaire des réponses écrites (« Artiste + Titre »).
// Fonctions pures, sans dépendance Socket.IO/DB : utilisées par Room et testées
// unitairement. La normalisation est volontairement tolérante (accents, casse,
// ponctuation, articles, feat., variantes remaster/live/remix, petites fautes)
// sans jamais accepter une réponse réellement erronée.

export interface WrittenAnswer {
  artist: string;
  title: string;
}

export interface ExpectedWriteAnswer {
  title: string;
  artist?: string;
  category: ExpectedAnswerCategory | null;
}

export interface WriteRoundMeta {
  question: string;
  options: string[];
  correctIndex: number;
  answerLabel: string;
  previewTitle?: string;
  previewArtist?: string;
}

const CONJUNCTION_RE = /\b(?:and|et)\b/g;
const FEAT_RE = /\b(?:feat(?:uring)?|ft)\.?\s+.*$/;
const PAREN_RE = /\([^)]*\)|\[[^\]]*\]/g;
const LEADING_ELISION_RE = /\b(?:l|d|qu)['’]\s*/g;
const SEPARATOR_RE = /\s+[—–-]\s+/;
const LEADING_ARTICLES = new Set([
  'le', 'la', 'les', 'un', 'une', 'des', 'du', 'the', 'a', 'an',
]);
const VARIANT_TOKEN_RE =
  /^(?:remaster|remastered|remasterise|remasterisee|remix|live|edit|version|mono|stereo|acoustic|instrumental|extended|single|album|original|radio|mix|karaoke|deluxe|bonus|track|explicit|clean)$/;

function stripVariantTail(raw: string): string {
  const parts = raw.split(SEPARATOR_RE);
  if (parts.length < 2) return raw;
  const tail = parts[parts.length - 1];
  const tailTokens = tail
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  if (
    tailTokens.length > 0 &&
    tailTokens.every((t) => VARIANT_TOKEN_RE.test(t) || /^\d{4}$/.test(t))
  ) {
    return parts.slice(0, -1).join(' ');
  }
  return raw;
}

function basicNormalize(value: string): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/œ/gi, 'oe')
    .replace(/æ/gi, 'ae')
    .toLowerCase()
    .replace(/&/g, ' et ')
    .replace(CONJUNCTION_RE, 'et');
}

/** Découpe un texte de réponse en tokens significatifs normalisés. */
export function answerTokens(value: string): string[] {
  let s = basicNormalize(value);
  s = s.replace(PAREN_RE, ' ');
  s = s.replace(FEAT_RE, ' ');
  s = s.replace(LEADING_ELISION_RE, '');
  s = stripVariantTail(s);
  s = s.replace(/[^a-z0-9]+/g, ' ').trim();
  let tokens = s.split(' ').filter(Boolean);
  while (tokens.length > 1 && LEADING_ARTICLES.has(tokens[0])) tokens = tokens.slice(1);
  // Suffixes de variante collés en fin de titre (« … remastered 2011 »).
  let strippedVariant = false;
  while (
    tokens.length > 2 &&
    /^\d{4}$/.test(tokens[tokens.length - 1]) &&
    VARIANT_TOKEN_RE.test(tokens[tokens.length - 2])
  ) {
    tokens.pop();
  }
  while (tokens.length > 1 && VARIANT_TOKEN_RE.test(tokens[tokens.length - 1])) {
    tokens.pop();
    strippedVariant = true;
  }
  if (strippedVariant && tokens.length > 1 && /^\d{4}$/.test(tokens[tokens.length - 1])) {
    tokens.pop();
  }
  return tokens;
}

/** Forme normalisée lisible (tests/diagnostics). */
export function normalizeAnswer(value: string): string {
  return answerTokens(value).join(' ');
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array<number>(b.length + 1);
  const cur = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = cur[j];
  }
  return prev[b.length];
}

function tokensFuzzyEqual(a: string, b: string): boolean {
  if (a === b) return true;
  const longest = Math.max(a.length, b.length);
  const allowed = longest >= 8 ? 2 : longest >= 4 ? 1 : 0;
  if (allowed === 0) return false;
  if (Math.abs(a.length - b.length) > allowed) return false;
  return levenshtein(a, b) <= allowed;
}

function tokenListsMatch(expected: string[], input: string[]): boolean {
  if (expected.length === 0 || input.length === 0) return false;
  if (expected.length !== input.length) return false;
  return expected.every((tok, i) => tokensFuzzyEqual(tok, input[i]));
}

/** Vrai si la saisie correspond au libellé attendu (tolérances incluses). */
export function answerFieldMatches(expected: string, input: string): boolean {
  const e = answerTokens(expected);
  const i = answerTokens(input);
  if (e.length === 0 || i.length === 0) return false;
  return tokenListsMatch(e, i);
}

function labelArtist(label: string): string {
  const trimmed = String(label ?? '').trim();
  const paren = trimmed.match(/\(([^()]+)\)\s*$/);
  if (paren && paren[1]) return paren[1].trim();
  const parts = trimmed.split(SEPARATOR_RE);
  return parts.length >= 2 ? parts[0].trim() : '';
}

function labelWithoutParenthetical(message: string): string {
  return message.replace(PAREN_RE, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Résout le couple (titre, artiste) attendu pour une manche, en tenant compte de
 * la catégorie de réponse demandée par la question. Toujours robuste aux manches
 * sans métadonnées (image/YouTube/quiz pur) : repli sur `answerLabel` et la
 * bonne proposition.
 */
export function expectedWriteAnswer(round: WriteRoundMeta): ExpectedWriteAnswer {
  const category = expectedAnswerCategory(round.question);
  const correctOption = String(round.options[round.correctIndex] ?? '').trim();
  const label = String(round.answerLabel ?? '').trim();
  const previewTitle = String(round.previewTitle ?? '').trim();
  const previewArtist = String(round.previewArtist ?? '').trim();

  // Question d'année ou d'artiste : une seule réponse attendue (la bonne option).
  if (category === 'year' || category === 'artist') {
    const expected = correctOption || labelWithoutParenthetical(label) || label;
    return { title: expected, category };
  }

  // Question sur une œuvre (film, série, jeu, album…) : la réponse attendue est
  // le titre de l'œuvre (la bonne proposition), pas le titre du morceau.
  if (isWorkAnswerCategory(category)) {
    const fallback = labelWithoutParenthetical(label);
    return { title: correctOption || fallback || label, category };
  }

  // Morceau (ou question ouverte sans catégorie) : titre + artiste.
  let title = previewTitle;
  let artist = previewArtist;
  const parsed = splitAnswerLabel(label);
  if (!title && label) {
    const parts = label.split(SEPARATOR_RE);
    if (parts.length >= 2) {
      const first = parts[0].trim();
      const rest = parts.slice(1).join(' — ').trim();
      const firstIsCorrect =
        Boolean(correctOption) && answerFieldMatches(first, correctOption);
      const restIsCorrect =
        Boolean(correctOption) && answerFieldMatches(rest, correctOption);
      if (restIsCorrect && !firstIsCorrect) {
        // Convention IA « Artiste — Titre ».
        artist = artist || first;
        title = rest;
      } else if (firstIsCorrect && !restIsCorrect) {
        // Convention hôte « Titre — Artiste ».
        title = first;
        artist = artist || rest;
      } else {
        artist = artist || parsed.artist;
        title = parsed.title;
      }
    } else {
      title = label;
    }
  }
  if (!artist && previewArtist) artist = previewArtist;
  if (!artist && label && label !== title) {
    const labelParts = label.split(SEPARATOR_RE);
    if (labelParts.length >= 2) {
      const candidates = [labelParts[0].trim(), labelParts.slice(1).join(' — ').trim()];
      const artistCandidate = candidates.find(
        (part) => part && part !== title && !answerFieldMatches(part, title),
      );
      if (artistCandidate) artist = artistCandidate;
    } else {
      const parenArtist = labelArtist(label);
      if (parenArtist && !answerFieldMatches(parenArtist, title)) artist = parenArtist;
    }
  }
  if (!title) title = previewTitle || correctOption || label;
  if (artist && title && answerFieldMatches(artist, title)) artist = '';
  return {
    title: title || correctOption || label,
    ...(artist ? { artist } : {}),
    category,
  };
}

function splitCombined(value: string): string[][] {
  const raw = String(value ?? '').trim();
  if (!raw) return [];
  const parts = raw.split(SEPARATOR_RE);
  if (parts.length < 2) return [];
  const pairs: string[][] = [];
  // « Artiste — Titre » et « Titre — Artiste », avec séparateurs multiples.
  const first = parts[0].trim();
  const rest = parts.slice(1).join(' — ').trim();
  pairs.push([first, rest], [rest, first]);
  return pairs;
}

/**
 * Vérifie une réponse écrite contre la manche. Tolérante aux champs inversés et
 * à une saisie combinée dans un seul champ ; lorsque l'artiste n'est pas
 * exploitable, le titre (ou la réponse unique) suffit.
 */
export function checkWrittenAnswer(round: WriteRoundMeta, answer: WrittenAnswer): boolean {
  const expected = expectedWriteAnswer(round);
  const inputArtist = String(answer.artist ?? '').trim();
  const inputTitle = String(answer.title ?? '').trim();
  if (!inputArtist && !inputTitle) return false;

  const titleMatches = (candidate: string): boolean =>
    answerFieldMatches(expected.title, candidate);
  const artistMatches = (candidate: string): boolean =>
    Boolean(expected.artist) && answerFieldMatches(expected.artist as string, candidate);

  // Réponse unique (œuvre, année, artiste) : le titre ou le champ disponible.
  if (!expected.artist) {
    if (inputTitle && titleMatches(inputTitle)) return true;
    if (!inputTitle && inputArtist && titleMatches(inputArtist)) return true;
    for (const value of [inputTitle, inputArtist]) {
      for (const [a, b] of splitCombined(value)) {
        if (titleMatches(a) || titleMatches(b)) return true;
      }
    }
    // Si l'artiste est saisi à part et le titre dans le champ titre, le champ
    // titre reste prioritaire ; un champ annexe identique à la réponse est toléré.
    return Boolean(inputArtist && titleMatches(inputArtist));
  }

  // Morceau : titre + artiste attendus, dans l'ordre ou inversés.
  if (titleMatches(inputTitle) && artistMatches(inputArtist)) return true;
  if (titleMatches(inputArtist) && artistMatches(inputTitle)) return true;
  // Saisie combinée dans un champ (ex. « Édith Piaf - La vie en rose »).
  for (const value of [inputTitle, inputArtist]) {
    for (const [a, b] of splitCombined(value)) {
      if (
        (titleMatches(a) && artistMatches(b)) ||
        (titleMatches(b) && artistMatches(a))
      ) {
        return true;
      }
    }
  }
  // L'artiste seul ou le titre seul ne suffit pas pour un morceau.
  return false;
}

/** Libellés/consigne affichés au joueur en mode écrit (aucune fuite de réponse). */
export function describeWriteExpectation(question: string): WriteExpectation {
  const category = expectedAnswerCategory(question);
  if (category === 'year') {
    return {
      titleLabel: 'Année',
      artistLabel: null,
      hint: 'Écris l’année attendue (les accents et majuscules sont ignorés).',
    };
  }
  if (category === 'artist') {
    return {
      titleLabel: 'Artiste',
      artistLabel: null,
      hint: 'Écris le nom de l’artiste (les accents et majuscules sont ignorés).',
      titleSuggest: 'artist',
    };
  }
  if (isWorkAnswerCategory(category)) {
    return {
      titleLabel: "Titre de l'œuvre",
      artistLabel: null,
      hint: 'Écris le titre de l’œuvre attendue (film, série, jeu, album…) ; les accents et majuscules sont ignorés.',
    };
  }
  return {
    titleLabel: 'Titre',
    artistLabel: 'Artiste',
    hint: 'Saisis l’artiste et le titre du morceau (accents, majuscules et variantes remaster/live ignorés).',
    titleSuggest: 'title',
    artistSuggest: 'artist',
  };
}
