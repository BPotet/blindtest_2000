import { normalizePreviewText } from './previews';

// Comparaison tolérante titres/artistes pour la résolution des extraits
// officiels (iTunes/Deezer). Module pur, sans I/O : il sait reconnaître les
// variantes d'édition fréquentes des catalogues (« - Remastered 2011 »,
// « (Live) », « feat. … ») et les noms d'artistes multi-interprètes sans
// accepter un morceau ou un artiste réellement différent.

const TOKEN_ALIASES: Record<string, string> = {
  pt: 'part',
  pts: 'parts',
  vol: 'volume',
  vols: 'volumes',
};

/** Tokens normalisés (accents/ponctuation retirés) avec alias de numérotation. */
export function tokenizeMatchText(value: string): string[] {
  return normalizePreviewText(value)
    .split(' ')
    .filter(Boolean)
    .map((token) => TOKEN_ALIASES[token] ?? token);
}

/** Tous les tokens de `needle` sont présents dans `haystack` (alias compris). */
export function coversMatchTokens(needle: string, haystack: string): boolean {
  const needleTokens = tokenizeMatchText(needle);
  if (needleTokens.length === 0) return false;
  const haystackTokens = new Set(tokenizeMatchText(haystack));
  return needleTokens.every((token) => haystackTokens.has(token));
}

const TRAILING_GROUP_RE = /^(.*\S)\s*[(\[][^()\[\]]*[)\]]\s*$/;
const FEATURE_TAIL_RE = /\s+(?:feat\.?|ft\.?|featuring|avec)\s+.+$/i;
const DASH_SUFFIX_RE = /^(.*\S)\s+[-–—]\s+(.+)$/;
const EDITION_SUFFIX_RE =
  /\b(?:remaster(?:ed|ing)?|live|radio\s*edit|edit|version|mix|mono|stereo|deluxe|explicit|clean|single|album|acoustic|demo|instrumental|extended|short|opening|ending|ost|soundtrack|theme|song|bande\s+originale|bof|bonus|anniversary|reissue|original|remix|karaoke|from\s+.+|feat\.?|ft\.?|featuring|avec)\b/i;
// Un groupe entre parenthèses qui désigne une partie numérotée (« (Part 1) »,
// « (Pt. 2) », « (Vol. 3) ») distingue le morceau : on ne le retire jamais
// comme suffixe d'édition, sauf s'il contient aussi un marqueur d'édition.
const NUMBERED_PART_GROUP_RE =
  /\b(?:part|partie|pt|pts|vol|volume|chapter|chapitre|episode|ep|movement|mouvement)\b/i;
const EXPLICIT_EDITION_GROUP_RE =
  /\b(?:remaster(?:ed|ing)?|live|radio\s*edit|edit|mix|mono|stereo|deluxe|explicit|clean|acoustic|demo|instrumental|karaoke|remix)\b/i;

/**
 * Variantes d'un titre de morceau : titre complet puis formes nettoyées des
 * suffixes d'édition entre parenthèses/crochets, des mentions « feat. … » et
 * des suffixes après tiret de type « - Remastered 2011 » / « - Radio Edit ».
 */
export function trackTitleVariants(title: string): string[] {
  const full = String(title ?? '').trim();
  if (!full) return [];
  const variants: string[] = [];
  const seen = new Set<string>();
  const add = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    const norm = normalizePreviewText(trimmed);
    if (!norm || seen.has(norm)) return;
    seen.add(norm);
    variants.push(trimmed);
  };
  add(full);
  let expanded = true;
  let guard = 0;
  while (expanded && guard < 6) {
    expanded = false;
    guard += 1;
    for (const current of [...variants]) {
      const group = TRAILING_GROUP_RE.exec(current);
      if (group?.[1]?.trim()) {
        const groupContent = current.slice(group[1].length);
        const numberedPart =
          NUMBERED_PART_GROUP_RE.test(groupContent) &&
          !EXPLICIT_EDITION_GROUP_RE.test(groupContent);
        if (!numberedPart) {
          const before = variants.length;
          add(group[1]);
          if (variants.length > before) expanded = true;
        }
      }
      const feature = FEATURE_TAIL_RE.exec(current);
      if (feature && feature.index > 0) {
        const before = variants.length;
        add(current.slice(0, feature.index));
        if (variants.length > before) expanded = true;
      }
      const dash = DASH_SUFFIX_RE.exec(current);
      if (dash && EDITION_SUFFIX_RE.test(dash[2])) {
        const before = variants.length;
        add(dash[1]);
        if (variants.length > before) expanded = true;
      }
    }
  }
  return variants;
}

/** Forme la plus simple (la plus courte) d'un titre, utilisée pour les requêtes catalogue. */
export function canonicalTrackTitle(title: string): string {
  const variants = trackTitleVariants(title);
  if (variants.length === 0) return '';
  let best = variants[variants.length - 1]!;
  let bestLength = tokenizeMatchText(best).length;
  for (const variant of variants) {
    const length = tokenizeMatchText(variant).length;
    if (length < bestLength) {
      best = variant;
      bestLength = length;
    }
  }
  return best;
}

/** Indique si le titre candidat (ou une de ses variantes) est couvert par `text`. */
export function trackTitleCoversText(title: string, text: string): boolean {
  return trackTitleVariants(title).some((variant) => coversMatchTokens(variant, text));
}

/** Indique si un résultat catalogue correspond au titre demandé (variantes comprises). */
export function trackTitleMatches(title: string, resultTitle: string): boolean {
  return trackTitleCoversText(title, resultTitle);
}

const ARTIST_CONNECTOR_TOKENS = new Set([
  'feat',
  'ft',
  'featuring',
  'avec',
  'and',
  'et',
  'with',
  'vs',
  'versus',
  'pres',
  'presente',
]);

function stripLeadingThe(tokens: string[]): string[] {
  return tokens.length > 1 && tokens[0] === 'the' ? tokens.slice(1) : tokens;
}

function artistTokenVariants(artist: string): string[][] {
  const raw = String(artist ?? '').trim();
  if (!raw) return [];
  const withoutGroups = raw.replace(/\s*[(\[][^()\[\]]*[)\]]/g, ' ').replace(/\s+/g, ' ').trim();
  const base = withoutGroups || raw;
  const toTokens = (value: string) =>
    stripLeadingThe(tokenizeMatchText(value).filter((token) => !ARTIST_CONNECTOR_TOKENS.has(token)));
  const full = toTokens(base);
  const feature = /\s+(?:feat\.?|ft\.?|featuring|avec)\s+/i.exec(base);
  const primary = feature ? toTokens(base.slice(0, feature.index)) : full;
  const variants: string[][] = [];
  if (full.length > 0) variants.push(full);
  if (primary.length > 0 && primary.join(' ') !== full.join(' ')) variants.push(primary);
  return variants;
}

/**
 * Rapproche deux noms d'artistes : ponctuation compacte (AC/DC ↔ ACDC,
 * R.E.M. ↔ REM), « The » initial, collaborateurs/featurings et artistes
 * multiples (un ensemble de tokens inclus dans l'autre).
 */
export function artistMatches(candidateArtist: string, resolvedArtist: string): boolean {
  const candidateVariants = artistTokenVariants(candidateArtist);
  const resolvedVariants = artistTokenVariants(resolvedArtist);
  if (candidateVariants.length === 0 || resolvedVariants.length === 0) return false;
  for (const candidate of candidateVariants) {
    for (const resolved of resolvedVariants) {
      if (candidate.join('') === resolved.join('')) return true;
      const candidateSet = new Set(candidate);
      const resolvedSet = new Set(resolved);
      if (
        candidate.every((token) => resolvedSet.has(token)) ||
        resolved.every((token) => candidateSet.has(token))
      ) {
        return true;
      }
    }
  }
  return false;
}

/** Nom d'artiste simplifié pour une requête catalogue (sans « feat. … » ni parenthèses). */
export function simplifyArtistName(artist: string): string {
  const raw = String(artist ?? '').trim();
  if (!raw) return '';
  const withoutGroups = raw.replace(/\s*[(\[][^()\[\]]*[)\]]/g, ' ').replace(/\s+/g, ' ').trim();
  const base = withoutGroups || raw;
  const feature = /\s+(?:feat\.?|ft\.?|featuring|avec)\s+/i.exec(base);
  const simplified = (feature ? base.slice(0, feature.index) : base).trim();
  return simplified || raw;
}

function artistMentionedInFeaturedTitle(candidateArtist: string, resultTitle: string): boolean {
  const normalizedTitle = normalizePreviewText(resultTitle);
  if (!/\b(?:feat|ft|featuring|avec)\b/.test(normalizedTitle)) return false;
  const titleTokens = new Set(tokenizeMatchText(resultTitle));
  return artistTokenVariants(candidateArtist).some(
    (variant) => variant.length > 0 && variant.every((token) => titleTokens.has(token)),
  );
}

/**
 * Un résultat correspond au candidat si le titre (variantes d'édition incluses)
 * correspond ET si l'artiste est compatible, mentionné comme featuring dans le
 * titre, ou confirmé par les contributeurs du catalogue (Deezer).
 */
export function previewMatchesCandidate(
  candidate: { title: string; artist: string },
  result: { title: string; artist: string; contributors?: string[] },
): boolean {
  if (!trackTitleMatches(candidate.title, result.title)) return false;
  if (artistMatches(candidate.artist, result.artist)) return true;
  if (artistMentionedInFeaturedTitle(candidate.artist, result.title)) return true;
  return Boolean(
    result.contributors?.some((contributor) => artistMatches(candidate.artist, contributor)),
  );
}

export interface TrackQueryStep {
  query: string;
  provider?: 'itunes' | 'deezer';
}

/**
 * Requête Deezer structurée de secours (`track:"…" artist:"…"`). La recherche
 * libre reste prioritaire car la syntaxe avancée n'est pas fiable pour tous
 * les titres (ex. « Formidable » / Stromae renvoie vide en structuré) ; cette
 * forme sert uniquement de complément quand la recherche libre ne donne rien.
 */
export function buildDeezerStructuredQuery(title: string, artist: string): string | undefined {
  const clean = (value: string) =>
    String(value ?? '')
      .replace(/"/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const cleanTitle = clean(canonicalTrackTitle(title) || title);
  const cleanArtist = clean(simplifyArtistName(artist) || artist);
  if (!cleanTitle || !cleanArtist) return undefined;
  return `track:"${cleanTitle}" artist:"${cleanArtist}"`.slice(0, 160);
}

/**
 * Plan borné de requêtes catalogue pour un candidat : requête complète d'abord
 * (cas courant, un seul appel), puis titre nettoyé et artiste simplifié, titre
 * seul, et miroirs Deezer explicites pour ne pas rester bloqué sur des
 * résultats iTunes non pertinents. Maximum 8 étapes (4 auto + 4 Deezer).
 */
export function buildTrackQueryPlan(
  title: string,
  artist: string,
  opts: { maxAuto?: number } = {},
): TrackQueryStep[] {
  const rawTitle = String(title ?? '').trim();
  const rawArtist = String(artist ?? '').trim();
  const rawTitleNorm = normalizePreviewText(rawTitle);
  const rawArtistNorm = normalizePreviewText(rawArtist);
  const baseTitle = canonicalTrackTitle(rawTitle) || rawTitle;
  const simplifiedArtist = simplifyArtistName(rawArtist);
  const autoQueries: string[] = [];
  const seen = new Set<string>();
  const addAuto = (value: string) => {
    const query = value.trim().slice(0, 120).trim();
    if (query.length < 2) return;
    const key = normalizePreviewText(query);
    if (!key || seen.has(key)) return;
    seen.add(key);
    autoQueries.push(query);
  };
  addAuto(`${rawTitle} ${rawArtist}`.trim());
  if (rawArtist && baseTitle && normalizePreviewText(baseTitle) !== rawTitleNorm) {
    addAuto(`${baseTitle} ${rawArtist}`);
  }
  if (
    simplifiedArtist &&
    normalizePreviewText(simplifiedArtist) !== rawArtistNorm
  ) {
    addAuto(`${baseTitle} ${simplifiedArtist}`);
  }
  addAuto(baseTitle);
  const maxAuto = Math.max(1, Math.min(opts.maxAuto ?? 4, 6));
  const limited = autoQueries.slice(0, maxAuto);
  const plan: TrackQueryStep[] = [];
  const addStep = (query: string, provider?: 'itunes' | 'deezer') => {
    const key = `${provider ?? 'auto'}:${normalizePreviewText(query)}`;
    if (plan.some((step) => `${step.provider ?? 'auto'}:${normalizePreviewText(step.query)}` === key)) {
      return;
    }
    plan.push({ query, ...(provider ? { provider } : {}) });
  };
  for (const query of limited) addStep(query);
  for (const query of limited) addStep(query, 'deezer');
  return plan;
}
