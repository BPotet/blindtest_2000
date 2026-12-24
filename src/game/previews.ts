import type { PreviewProvider, PreviewSearchResult, Quiz, Round } from '../types';

// Résolveur d'extraits audio officiels de 30 s (iTunes Search API en primaire,
// Deezer en repli). Aucune extraction/stockage : on ne référence que des URLs
// HTTPS publiques fournies par les deux API.
//
// Point important : les URLs Deezer portent un jeton `hdnea=exp=…` qui expire
// au bout d'environ 900 s. On ne persiste donc que `previewProvider` +
// `previewProviderId` et on résout une URL fraîche par id au chargement du quiz
// et avant chaque manche/replay.

export const PREVIEW_MAX_DURATION_SECONDS = 30;

export interface PreviewProviderErrorInfo {
  provider: PreviewProvider | 'auto';
  httpStatus?: number;
  providerCode?: string | number;
  retryable?: boolean;
  message?: string;
}

export interface PreviewUnavailableErrorDetails {
  provider?: PreviewProvider | 'auto';
  httpStatus?: number;
  providerCode?: string | number;
  retryable?: boolean;
  providerErrors?: PreviewProviderErrorInfo[];
}

export class PreviewUnavailableError extends Error {
  readonly provider?: PreviewProvider | 'auto';
  readonly httpStatus?: number;
  readonly providerCode?: string | number;
  readonly retryable?: boolean;
  readonly providerErrors?: PreviewProviderErrorInfo[];

  constructor(
    message = 'Aucun extrait disponible pour cette recherche.',
    details: PreviewUnavailableErrorDetails = {},
  ) {
    super(message);
    this.name = 'PreviewUnavailableError';
    if (details.provider !== undefined) this.provider = details.provider;
    if (details.httpStatus !== undefined) this.httpStatus = details.httpStatus;
    if (details.providerCode !== undefined) this.providerCode = details.providerCode;
    if (details.retryable !== undefined) this.retryable = details.retryable;
    if (details.providerErrors !== undefined) this.providerErrors = details.providerErrors;
  }
}

class PreviewProviderRequestError extends Error {
  readonly provider: PreviewProvider;
  readonly httpStatus?: number;
  readonly providerCode?: string | number;
  readonly retryable: boolean;
  readonly quota: boolean;
  readonly retryAfterMs?: number;
  readonly cause?: unknown;

  constructor(
    provider: PreviewProvider,
    message: string,
    opts: {
      httpStatus?: number;
      providerCode?: string | number;
      retryable?: boolean;
      quota?: boolean;
      retryAfterMs?: number;
      cause?: unknown;
    } = {},
  ) {
    super(message);
    this.name = 'PreviewProviderRequestError';
    this.provider = provider;
    if (opts.httpStatus !== undefined) this.httpStatus = opts.httpStatus;
    if (opts.providerCode !== undefined) this.providerCode = opts.providerCode;
    this.retryable = opts.retryable ?? false;
    this.quota = opts.quota ?? false;
    if (opts.retryAfterMs !== undefined) this.retryAfterMs = opts.retryAfterMs;
    if (opts.cause !== undefined) this.cause = opts.cause;
  }
}

type FetchLike = typeof fetch;

export interface PreviewSearchOptions {
  /** Force un fournisseur précis, sans interroger l'autre. */
  provider?: PreviewProvider;
  /**
   * Recherche éditeur : interroge iTunes et Deezer (en parallèle) puis fusionne
   * et reclasse les résultats des deux catalogues, même si iTunes a répondu.
   */
  includeDeezer?: boolean;
  /**
   * Requête Deezer structurée (`track:"…" artist:"…"`), utilisée seulement en
   * complément quand la recherche libre Deezer ne renvoie aucun résultat
   * exploitable. Les deux formes ne sont pas équivalentes selon les titres.
   */
  deezerStructuredQuery?: string;
}

export interface PreviewServiceOptions {
  fetchFn?: FetchLike;
  now?: () => number;
  timeoutMs?: number;
  cacheTtlMs?: number;
  /** Pays pour l'API iTunes (défaut : variable PREVIEW_COUNTRY ou « fr »). */
  country?: string;
  /** Nombre maximum de résultats renvoyés par la recherche. */
  maxResults?: number;
  /** Backoff (ms) pour les retries HTTP 5xx/réseau (longueur = nombre de retries). */
  retryDelaysMs?: number[];
  /** Backoff (ms) pour les retries quota/429 Deezer (longueur = nombre de retries). */
  quotaRetryDelaysMs?: number[];
  /** Espacement minimal entre deux départs de requêtes Deezer (régulation anti-burst). */
  deezerMinIntervalMs?: number;
}

interface CacheEntry {
  expiresAt: number;
  results: PreviewSearchResult[];
}

interface RawItem {
  provider: PreviewProvider;
  providerId: string;
  title: string;
  artist: string;
  album: string;
  genre?: string;
  year?: number;
  artworkUrl?: string;
  previewUrl: string;
  duration?: number;
  contributors?: string[];
}

function parseYear(value: unknown): number | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const match = /\b(1[5-9]\d{2}|20\d{2})\b/.exec(String(value));
  if (!match) return undefined;
  const year = Number(match[1]);
  return Number.isFinite(year) ? year : undefined;
}

const DERIVATIVE_RE =
  /\b(karaoke|karaok[ée]|tribute|hommage|made famous|in the style of|originally performed|as performed by|cover version|8[- ]?bit|lullaby|berceuse|music box|bo[îi]te [àa] musique|nightcore|sped up|slowed|reverb|piano cover|guitar cover|piano collections?|orchestral arrangement|remix|megamix|mashup)\b/i;

const COVER_RE = /\b(cover|reprise)\b/i;

/** Normalise un texte pour comparer titres/artistes (minuscules, sans accents). */
export function normalizePreviewText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function tokenize(value: string): string[] {
  return normalizePreviewText(value).split(' ').filter(Boolean);
}

// Mots-outils ignorés pour juger si les résultats iTunes couvrent la requête.
// « To the Hellfire Lorna Shore » ne contient ainsi que 3 tokens significatifs
// (hellfire, lorna, shore) : une cover « To the Hellfire » n'en couvre qu'un.
const QUERY_STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'avec',
  'dans',
  'de',
  'des',
  'du',
  'en',
  'et',
  'feat',
  'featuring',
  'ft',
  'in',
  'la',
  'le',
  'les',
  'of',
  'on',
  'par',
  'pour',
  'sur',
  'the',
  'to',
  'un',
  'une',
  'with',
]);

function significantQueryTokens(query: string): string[] {
  return tokenize(query).filter(
    (token) => !QUERY_STOPWORDS.has(token) && (token.length > 1 || /\d/.test(token)),
  );
}

/**
 * Part des tokens significatifs de la requête couverts par le meilleur
 * résultat (titre + artiste + album). Sert à détecter les résultats iTunes
 * non vides mais hors sujet (covers d'un autre artiste) qui bloquaient sinon
 * le repli Deezer.
 */
export function previewQueryCoverage(
  query: string,
  results: Array<Pick<PreviewSearchResult, 'title' | 'artist' | 'album'>>,
): number {
  const queryTokens = significantQueryTokens(query);
  if (queryTokens.length === 0) return 1;
  let best = 0;
  for (const item of results.slice(0, 8)) {
    const haystack = tokenize(`${item.title} ${item.artist} ${item.album ?? ''}`);
    if (haystack.length === 0) continue;
    const haystackSet = new Set(haystack);
    const matched = queryTokens.filter(
      (token) =>
        haystackSet.has(token) ||
        haystack.some((candidate) => candidate.startsWith(token) || token.startsWith(candidate)),
    ).length;
    best = Math.max(best, matched / queryTokens.length);
  }
  return best;
}

export const PREVIEW_STRONG_COVERAGE_THRESHOLD = 0.75;

function hasStrongQueryCoverage(query: string, results: PreviewSearchResult[]): boolean {
  return results.length > 0 && previewQueryCoverage(query, results) >= PREVIEW_STRONG_COVERAGE_THRESHOLD;
}

function parseRetryAfter(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const date = Date.parse(trimmed);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return undefined;
}

function shouldFilterDerivative(query: string, item: RawItem): boolean {
  const haystack = `${item.title} ${item.artist} ${item.album}`;
  const q = normalizePreviewText(query);
  const titleNorm = normalizePreviewText(item.title);
  if (DERIVATIVE_RE.test(haystack)) {
    // Si l'utilisateur cherche explicitement un remix/version piano, on le laisse.
    if (/\b(remix|piano|orchestral|8 ?bit|lullaby|nightcore|remix|cover)\b/.test(q)) {
      const matched = haystack.match(DERIVATIVE_RE)?.[1]?.toLowerCase();
      if (matched && q.includes(matched)) return false;
    }
    return true;
  }
  // « Cover » isolé : filtre sauf si c'est aussi dans la requête (« Cover me »).
  if (COVER_RE.test(haystack) && !/\bcover\b/.test(q)) return true;
  // Un artiste « various artists / karaoke » ou un titre réduit à « Cover ».
  if (/\b(various artists|karaoke|tribute)\b/i.test(item.artist) && !/\b(various artists|karaoke|tribute)\b/i.test(q)) {
    return true;
  }
  if (!titleNorm) return true;
  return false;
}

function scoreItem(queryTokens: string[], item: RawItem): number {
  const titleTokens = tokenize(item.title);
  const artistTokens = tokenize(item.artist);
  const albumTokens = tokenize(item.album);
  const titleSet = new Set(titleTokens);
  const artistSet = new Set(artistTokens);
  const albumSet = new Set(albumTokens);
  let score = 0;
  for (const token of queryTokens) {
    if (titleSet.has(token)) score += 4;
    else if (titleTokens.some((t) => t.startsWith(token) || token.startsWith(t))) score += 2;
    if (artistSet.has(token)) score += 3;
    else if (artistTokens.some((t) => t.startsWith(token) || token.startsWith(t))) score += 1;
    if (albumSet.has(token)) score += 1;
  }
  // Bonus modéré pour une correspondance exacte du titre dans la requête.
  const titleNorm = normalizePreviewText(item.title);
  const q = normalizePreviewText(queryTokens.join(' '));
  if (titleNorm && q.includes(titleNorm)) score += 3;
  return score;
}

function rankItems(query: string, items: RawItem[], maxResults: number): PreviewSearchResult[] {
  const qNorm = normalizePreviewText(query);
  const queryTokens = tokenize(query);
  const filtered = items.filter((item) => !shouldFilterDerivative(query, item));
  // Si le filtrage élimine tout (ex. recherche très spécifique d'une reprise),
  // on ne renvoie quand même pas de version manifestement karaoké/tribute.
  const pool = filtered.length > 0 ? filtered : items.filter((item) => !/\b(karaoke|tribute|made famous|8[- ]?bit|lullaby)\b/i.test(`${item.title} ${item.artist} ${item.album}`));
  if (pool.length === 0) return [];
  const scored = pool.map((item, index) => ({
    item,
    index,
    score: scoreItem(queryTokens, item) + (normalizePreviewText(item.title) === qNorm ? 5 : 0),
  }));
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  const seen = new Set<string>();
  const out: PreviewSearchResult[] = [];
  for (const { item } of scored) {
    const key = `${item.provider}:${item.providerId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      provider: item.provider,
      providerId: item.providerId,
      title: item.title,
      artist: item.artist,
      album: item.album || undefined,
      ...(item.genre ? { genre: item.genre } : {}),
      ...(item.year !== undefined ? { year: item.year } : {}),
      artworkUrl: item.artworkUrl,
      previewUrl: item.previewUrl,
      duration: item.duration,
      ...(item.contributors?.length ? { contributors: item.contributors } : {}),
    });
    if (out.length >= maxResults) break;
  }
  return out;
}

function normaliseArtwork(url: string | undefined, size = '300x300bb'): string | undefined {
  if (!url || !/^https?:\/\//i.test(url)) return undefined;
  // iTunes artworkUrl100 -> 300x300 pour un affichage net sur l'écran hôte.
  return url.replace(/\/\d+x\d+bb\.(jpg|png)$/i, `/${size}.$1`);
}

function mapItunesResult(raw: Record<string, unknown>): RawItem | null {
  if (raw.kind && raw.kind !== 'song') return null;
  const providerId = raw.trackId != null ? String(raw.trackId) : '';
  const title = typeof raw.trackName === 'string' ? raw.trackName : '';
  const artist = typeof raw.artistName === 'string' ? raw.artistName : '';
  const previewUrl = typeof raw.previewUrl === 'string' ? raw.previewUrl : '';
  if (!providerId || !title || !artist || !previewUrl) return null;
  const ms = typeof raw.trackTimeMillis === 'number' ? raw.trackTimeMillis : undefined;
  const genre =
    typeof raw.primaryGenreName === 'string' && raw.primaryGenreName.trim()
      ? raw.primaryGenreName.trim()
      : undefined;
  const year = parseYear(raw.releaseDate);
  return {
    provider: 'itunes',
    providerId,
    title,
    artist,
    album: typeof raw.collectionName === 'string' ? raw.collectionName : '',
    ...(genre ? { genre } : {}),
    ...(year !== undefined ? { year } : {}),
    artworkUrl: normaliseArtwork(typeof raw.artworkUrl100 === 'string' ? raw.artworkUrl100 : undefined),
    previewUrl,
    duration: ms ? Math.max(1, Math.round(ms / 1000)) : undefined,
  };
}

function mapDeezerResult(raw: Record<string, unknown>): RawItem | null {
  const id = raw.id;
  const title = typeof raw.title === 'string' ? raw.title : '';
  const artistObj = raw.artist as Record<string, unknown> | undefined;
  const artist = artistObj && typeof artistObj.name === 'string' ? artistObj.name : '';
  const previewUrl = typeof raw.preview === 'string' ? raw.preview : '';
  if (id == null || !title || !artist || !previewUrl) return null;
  const albumObj = raw.album as Record<string, unknown> | undefined;
  const album = albumObj && typeof albumObj.title === 'string' ? albumObj.title : '';
  const artwork = albumObj && typeof albumObj.cover_medium === 'string' ? albumObj.cover_medium : undefined;
  const duration = typeof raw.duration === 'number' ? raw.duration : undefined;
  const year = parseYear(raw.release_date);
  const contributorNames: string[] = [];
  if (Array.isArray(raw.contributors)) {
    for (const entry of raw.contributors) {
      if (!entry || typeof entry !== 'object') continue;
      const name = (entry as Record<string, unknown>).name;
      if (typeof name === 'string' && name.trim()) contributorNames.push(name.trim());
    }
  }
  return {
    provider: 'deezer',
    providerId: String(id),
    title,
    artist,
    album,
    ...(year !== undefined ? { year } : {}),
    artworkUrl: artwork,
    previewUrl,
    duration,
    ...(contributorNames.length > 0 ? { contributors: contributorNames } : {}),
  };
}

/** Extrait le timestamp d'expiration d'une URL Deezer (`hdnea=exp=…`), en ms. */
export function parsePreviewExpiry(url: string | undefined): number | null {
  if (!url) return null;
  const match = /[?&]hdnea=[^#]*?\bexp=(\d+)/.exec(url) ?? /\bexp=(\d+)/.exec(url);
  if (!match) return null;
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return seconds * 1000;
}

export function isPreviewRound(
  round: Pick<Round, 'audioSource' | 'previewProvider' | 'previewProviderId'>,
): boolean {
  if (round.audioSource === 'preview') return Boolean(round.previewProvider && round.previewProviderId);
  // Compatibilité : une manche avec fournisseur + id est une manche preview
  // même si `audioSource` n'a pas été renseigné par un ancien client.
  return Boolean(round.previewProvider && round.previewProviderId);
}

export class PreviewService {
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly country: string;
  private readonly maxResults: number;
  private readonly retryDelaysMs: number[];
  private readonly quotaRetryDelaysMs: number[];
  private readonly deezerMinIntervalMs: number;
  private readonly searchCache = new Map<string, CacheEntry>();
  private readonly resolveCache = new Map<string, { expiresAt: number; result: PreviewSearchResult }>();
  private readonly contributorCache = new Map<string, { expiresAt: number; names: string[] }>();
  private readonly inflight = new Map<string, Promise<PreviewSearchResult[]>>();
  private deezerNextSlotAt = 0;
  private deezerCooldownUntil = 0;

  constructor(opts: PreviewServiceOptions = {}) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.now = opts.now ?? (() => Date.now());
    this.timeoutMs = opts.timeoutMs ?? 6000;
    this.cacheTtlMs = opts.cacheTtlMs ?? 5 * 60 * 1000;
    this.country = (opts.country ?? process.env.PREVIEW_COUNTRY ?? 'fr').toLowerCase();
    this.maxResults = opts.maxResults ?? 8;
    this.retryDelaysMs = opts.retryDelaysMs ?? [75, 200];
    this.quotaRetryDelaysMs = opts.quotaRetryDelaysMs ?? [400, 1200];
    this.deezerMinIntervalMs = Math.max(0, opts.deezerMinIntervalMs ?? 100);
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      timer.unref?.();
    });
  }

  private wrapProviderError(provider: PreviewProvider, err: unknown): PreviewProviderRequestError {
    if (err instanceof PreviewProviderRequestError) return err;
    const raw =
      err instanceof Error && err.name === 'AbortError'
        ? 'délai dépassé'
        : err instanceof Error
          ? err.message
          : String(err);
    return new PreviewProviderRequestError(provider, `${provider}: ${raw}`, {
      retryable: true,
      cause: err,
    });
  }

  /** Réserve un créneau Deezer espacé (et hors cooldown quota) dans le budget global. */
  private async waitForDeezerSlot(deadline: number): Promise<void> {
    const now = Date.now();
    const startAt = Math.max(now, this.deezerNextSlotAt, this.deezerCooldownUntil);
    if (startAt > deadline) {
      throw new PreviewProviderRequestError('deezer', 'deezer: délai de régulation dépassé', {
        retryable: false,
      });
    }
    this.deezerNextSlotAt = startAt + this.deezerMinIntervalMs;
    const wait = startAt - now;
    if (wait > 0) await this.sleep(wait);
  }

  private async fetchJson(url: string, label: string): Promise<unknown> {
    const provider: PreviewProvider = label === 'deezer' ? 'deezer' : 'itunes';
    const deadline = Date.now() + this.timeoutMs;
    let attempt = 0;
    for (;;) {
      let attemptError: PreviewProviderRequestError | null = null;
      try {
        if (provider === 'deezer') await this.waitForDeezerSlot(deadline);
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new PreviewProviderRequestError(provider, `${provider}: délai dépassé`, {
            retryable: true,
          });
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), remaining);
        timer.unref?.();
        try {
          const response = await this.fetchFn(url, {
            headers: {
              accept: 'application/json',
              'user-agent': 'Blindtest2000/1.0 (preview resolver)',
            },
            signal: controller.signal,
          });
          if (!response.ok) {
            const retryAfterMs = parseRetryAfter(response.headers?.get?.('retry-after'));
            throw new PreviewProviderRequestError(provider, `${provider}: HTTP ${response.status}`, {
              httpStatus: response.status,
              retryable: response.status === 429 || response.status >= 500,
              quota: response.status === 429,
              retryAfterMs,
            });
          }
          let json: Record<string, unknown>;
          try {
            json = (await response.json()) as Record<string, unknown>;
          } catch (err) {
            throw new PreviewProviderRequestError(provider, `${provider}: réponse JSON invalide`, {
              httpStatus: response.status,
              retryable: true,
              cause: err,
            });
          }
          if (json && typeof json === 'object' && 'error' in json && json.error) {
            const errVal = json.error;
            if (typeof errVal === 'string') {
              const quota = /quota|rate|limit|busy|too many/i.test(errVal);
              throw new PreviewProviderRequestError(provider, `${provider}: ${errVal}`, {
                httpStatus: response.status,
                retryable: quota,
                quota,
              });
            }
            const obj =
              errVal && typeof errVal === 'object' ? (errVal as Record<string, unknown>) : {};
            const message =
              typeof obj.message === 'string' && obj.message ? obj.message : 'erreur';
            const code =
              typeof obj.code === 'number' || typeof obj.code === 'string' ? obj.code : undefined;
            const quota = code === 4 || /quota|rate|limit|busy|too many/i.test(message);
            throw new PreviewProviderRequestError(
              provider,
              `${provider}: ${message}${code !== undefined ? ` (code ${code})` : ''}`,
              {
                httpStatus: response.status,
                providerCode: code,
                retryable: quota,
                quota,
              },
            );
          }
          return json;
        } finally {
          clearTimeout(timer);
        }
      } catch (err) {
        attemptError = this.wrapProviderError(provider, err);
      }
      const wrapped = attemptError;
      const delays = wrapped.quota ? this.quotaRetryDelaysMs : this.retryDelaysMs;
      const configuredDelay = wrapped.retryAfterMs ?? delays[attempt];
      if (!wrapped.retryable || configuredDelay === undefined) throw wrapped;
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw wrapped;
      const wait = Math.min(Math.max(0, configuredDelay), remaining, 2000);
      if (provider === 'deezer' && (wrapped.quota || wrapped.httpStatus === 429)) {
        this.deezerCooldownUntil = Math.max(this.deezerCooldownUntil, Date.now() + wait);
      }
      if (wait > 0) await this.sleep(wait);
      if (Date.now() >= deadline) throw wrapped;
      attempt += 1;
    }
  }

  private async searchItunes(query: string): Promise<RawItem[]> {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=song&media=music&limit=25&country=${encodeURIComponent(this.country)}`;
    const json = (await this.fetchJson(url, 'itunes')) as { results?: unknown[] };
    if (!Array.isArray(json.results)) return [];
    return json.results
      .map((r) => (r && typeof r === 'object' ? mapItunesResult(r as Record<string, unknown>) : null))
      .filter((r): r is RawItem => r !== null);
  }

  private async searchDeezer(query: string): Promise<RawItem[]> {
    const url = `https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=25`;
    const json = (await this.fetchJson(url, 'deezer')) as { data?: unknown[] };
    if (!Array.isArray(json.data)) return [];
    return json.data
      .map((r) => (r && typeof r === 'object' ? mapDeezerResult(r as Record<string, unknown>) : null))
      .filter((r): r is RawItem => r !== null);
  }

  private async resolveItunes(providerId: string): Promise<RawItem | null> {
    const url = `https://itunes.apple.com/lookup?id=${encodeURIComponent(providerId)}&entity=song&country=${encodeURIComponent(this.country)}`;
    const json = (await this.fetchJson(url, 'itunes')) as { results?: unknown[] };
    const results = Array.isArray(json.results) ? json.results : [];
    for (const r of results) {
      if (!r || typeof r !== 'object') continue;
      const mapped = mapItunesResult(r as Record<string, unknown>);
      if (mapped && mapped.providerId === providerId) return mapped;
    }
    for (const r of results) {
      if (!r || typeof r !== 'object') continue;
      const mapped = mapItunesResult(r as Record<string, unknown>);
      if (mapped) return mapped;
    }
    return null;
  }

  private async resolveDeezer(providerId: string): Promise<RawItem | null> {
    const url = `https://api.deezer.com/track/${encodeURIComponent(providerId)}`;
    const json = (await this.fetchJson(url, 'deezer')) as Record<string, unknown>;
    return mapDeezerResult(json);
  }

  private getCachedSearch(key: string): PreviewSearchResult[] | null {
    const entry = this.searchCache.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= this.now()) {
      this.searchCache.delete(key);
      return null;
    }
    return entry.results;
  }

  private setCachedSearch(key: string, results: PreviewSearchResult[]): void {
    if (this.searchCache.size >= 200) {
      const oldest = this.searchCache.keys().next().value;
      if (oldest !== undefined) this.searchCache.delete(oldest);
    }
    this.searchCache.set(key, {
      results,
      expiresAt: this.now() + this.cacheTtlMs,
    });
  }

  private buildSearchError(errors: PreviewProviderRequestError[]): PreviewUnavailableError {
    const infos: PreviewProviderErrorInfo[] = errors.map((err) => ({
      provider: err.provider,
      ...(err.httpStatus !== undefined ? { httpStatus: err.httpStatus } : {}),
      ...(err.providerCode !== undefined ? { providerCode: err.providerCode } : {}),
      retryable: err.retryable,
      message: err.message.slice(0, 160),
    }));
    const primary = errors[errors.length - 1]!;
    const label = errors
      .map((err) => {
        const status = err.httpStatus !== undefined ? ` HTTP ${err.httpStatus}` : '';
        const code =
          err.providerCode !== undefined && !err.message.includes(`code ${err.providerCode}`)
            ? ` (code ${err.providerCode})`
            : '';
        return `${err.provider}${status}: ${err.message.replace(/^[a-z]+:\s*/, '')}${code}`;
      })
      .join(' ; ');
    return new PreviewUnavailableError(
      `Recherche d'extraits indisponible — ${label}`.slice(0, 240),
      {
        provider: errors.length === 1 ? primary.provider : 'auto',
        ...(primary.httpStatus !== undefined ? { httpStatus: primary.httpStatus } : {}),
        ...(primary.providerCode !== undefined ? { providerCode: primary.providerCode } : {}),
        retryable: primary.retryable,
        providerErrors: infos,
      },
    );
  }

  /**
   * Recherche un morceau :
   * - `opts.includeDeezer` (recherche éditeur) interroge iTunes et Deezer en
   *   parallèle et fusionne/reclasse les deux catalogues ;
   * - sinon iTunes d'abord, puis Deezer si iTunes échoue, est vide ou renvoie
   *   des résultats qui ne couvrent pas assez les tokens significatifs de la
   *   requête (ex. covers « To the Hellfire » sans Lorna Shore) ; les résultats
   *   sont alors fusionnés et reclassés ;
   * - `opts.provider` force un fournisseur précis sans interroger l'autre.
   */
  async search(
    rawQuery: string,
    limit?: number,
    opts: PreviewSearchOptions = {},
  ): Promise<PreviewSearchResult[]> {
    const query = rawQuery.trim().slice(0, 120);
    if (query.length < 2) return [];
    const max = Math.min(Math.max(limit ?? this.maxResults, 1), 25);
    const structuredQuery = opts.deezerStructuredQuery?.trim().slice(0, 160) || undefined;
    const key = `${opts.provider ?? (opts.includeDeezer ? 'auto+deezer' : 'auto')}:${normalizePreviewText(query)}${structuredQuery ? `:${normalizePreviewText(structuredQuery)}` : ''}:${max}`;
    const cached = this.getCachedSearch(key);
    if (cached) return cached.slice(0, max);
    const pending = this.inflight.get(key);
    if (pending) return (await pending).slice(0, max);

    const promise = (async () => {
      const fetchDeezerItems = async (): Promise<RawItem[]> => {
        const primary = await this.searchDeezer(query);
        if (primary.length > 0 && rankItems(query, primary, max).length > 0) return primary;
        if (!structuredQuery) return primary;
        try {
          const structured = await this.searchDeezer(structuredQuery);
          return structured.length > 0 ? [...primary, ...structured] : primary;
        } catch {
          // Complément optionnel : une erreur de la requête structurée ne doit
          // pas masquer un résultat vide déjà obtenu en recherche libre.
          return primary;
        }
      };

      const runProvider = async (
        provider: PreviewProvider,
      ): Promise<{ provider: PreviewProvider; items: RawItem[]; error?: PreviewProviderRequestError }> => {
        try {
          const items =
            provider === 'itunes' ? await this.searchItunes(query) : await fetchDeezerItems();
          return { provider, items };
        } catch (err) {
          return { provider, items: [], error: this.wrapProviderError(provider, err) };
        }
      };

      const collectErrors = (
        outcomes: Array<{ error?: PreviewProviderRequestError }>,
      ): PreviewProviderRequestError[] =>
        outcomes
          .map((outcome) => outcome.error)
          .filter((error): error is PreviewProviderRequestError => Boolean(error));

      if (opts.provider === 'itunes' || opts.provider === 'deezer') {
        const outcome = await runProvider(opts.provider);
        const ranked = rankItems(query, outcome.items, max);
        if (ranked.length > 0) return ranked;
        if (outcome.error) throw this.buildSearchError([outcome.error]);
        return [];
      }

      if (opts.includeDeezer) {
        const [itunesOutcome, deezerOutcome] = await Promise.all([
          runProvider('itunes'),
          runProvider('deezer'),
        ]);
        const ranked = rankItems(
          query,
          [...itunesOutcome.items, ...deezerOutcome.items],
          max,
        );
        if (ranked.length > 0) return ranked;
        const errors = collectErrors([itunesOutcome, deezerOutcome]);
        if (errors.length > 0) throw this.buildSearchError(errors);
        return [];
      }

      const itunesOutcome = await runProvider('itunes');
      const itunesRanked = rankItems(query, itunesOutcome.items, max);
      if (hasStrongQueryCoverage(query, itunesRanked)) return itunesRanked;

      const deezerOutcome = await runProvider('deezer');
      const ranked = rankItems(query, [...itunesOutcome.items, ...deezerOutcome.items], max);
      if (ranked.length > 0) return ranked;
      const errors = collectErrors([itunesOutcome, deezerOutcome]);
      if (errors.length > 0) throw this.buildSearchError(errors);
      return [];
    })();

    this.inflight.set(key, promise);
    try {
      const results = await promise;
      if (results.length > 0) this.setCachedSearch(key, results);
      return results.slice(0, max);
    } finally {
      this.inflight.delete(key);
    }
  }

  /**
   * Résout (ou rafraîchit) l'URL d'extrait d'un morceau par fournisseur + id.
   * Pour Deezer, une URL dont le jeton expire dans moins de 30 s est re-résolue.
   */
  async resolve(provider: PreviewProvider, providerId: string): Promise<PreviewSearchResult> {
    const id = providerId.trim();
    if (!id) throw new PreviewUnavailableError();
    const key = `${provider}:${id}`;
    const cached = this.resolveCache.get(key);
    if (cached) {
      const expiry = parsePreviewExpiry(cached.result.previewUrl);
      const margin = 30_000;
      const tokenAlive = expiry === null || expiry > this.now() + margin;
      if (cached.expiresAt > this.now() && tokenAlive) return { ...cached.result };
    }
    let raw: RawItem | null = null;
    try {
      raw = provider === 'itunes' ? await this.resolveItunes(id) : await this.resolveDeezer(id);
    } catch (err) {
      // Repli sur le cache s'il contient encore une URL valide.
      if (cached) {
        const expiry = parsePreviewExpiry(cached.result.previewUrl);
        if (expiry === null || expiry > this.now() + 5_000) return { ...cached.result };
      }
      const providerError = err instanceof PreviewProviderRequestError ? err : undefined;
      throw new PreviewUnavailableError(err instanceof Error ? err.message : undefined, {
        provider,
        ...(providerError?.httpStatus !== undefined
          ? { httpStatus: providerError.httpStatus }
          : {}),
        ...(providerError?.providerCode !== undefined
          ? { providerCode: providerError.providerCode }
          : {}),
        ...(providerError?.retryable !== undefined
          ? { retryable: providerError.retryable }
          : {}),
      });
    }
    if (!raw) {
      if (cached) {
        const expiry = parsePreviewExpiry(cached.result.previewUrl);
        if (expiry === null || expiry > this.now() + 5_000) return { ...cached.result };
      }
      throw new PreviewUnavailableError();
    }
    const result: PreviewSearchResult = {
      provider: raw.provider,
      providerId: raw.providerId,
      title: raw.title,
      artist: raw.artist,
      album: raw.album || undefined,
      ...(raw.genre ? { genre: raw.genre } : {}),
      ...(raw.year !== undefined ? { year: raw.year } : {}),
      artworkUrl: raw.artworkUrl,
      previewUrl: raw.previewUrl,
      duration: raw.duration,
      ...(raw.contributors?.length ? { contributors: raw.contributors } : {}),
    };
    const expiry = parsePreviewExpiry(result.previewUrl);
    const ttlEnd = this.now() + this.cacheTtlMs;
    this.resolveCache.set(key, {
      result,
      expiresAt: expiry !== null ? Math.min(ttlEnd, expiry) : ttlEnd,
    });
    return { ...result };
  }

  /**
   * Récupère les interprètes/contributeurs d'un morceau (Deezer uniquement :
   * la recherche Deezer ne les renvoie pas, il faut le détail `/track/{id}`).
   * Sert à confirmer un featuring/collaboration absent du nom d'artiste
   * principal (ex. « Bande organisée » créditée Kofs avec Jul en contributeur).
   */
  async lookupContributors(provider: PreviewProvider, providerId: string): Promise<string[]> {
    const id = String(providerId ?? '').trim();
    if (!id || provider !== 'deezer') return [];
    const key = `${provider}:${id}`;
    const cached = this.contributorCache.get(key);
    if (cached && cached.expiresAt > this.now()) return [...cached.names];
    const json = (await this.fetchJson(
      `https://api.deezer.com/track/${encodeURIComponent(id)}`,
      'deezer',
    )) as Record<string, unknown>;
    const names = new Set<string>();
    const artistObj = json.artist as Record<string, unknown> | undefined;
    if (artistObj && typeof artistObj.name === 'string' && artistObj.name.trim()) {
      names.add(artistObj.name.trim());
    }
    if (Array.isArray(json.contributors)) {
      for (const entry of json.contributors) {
        if (!entry || typeof entry !== 'object') continue;
        const name = (entry as Record<string, unknown>).name;
        if (typeof name === 'string' && name.trim()) names.add(name.trim());
      }
    }
    const list = [...names].slice(0, 25);
    if (this.contributorCache.size >= 200) {
      const oldest = this.contributorCache.keys().next().value;
      if (oldest !== undefined) this.contributorCache.delete(oldest);
    }
    this.contributorCache.set(key, { names: list, expiresAt: this.now() + this.cacheTtlMs });
    return [...list];
  }
}

/**
 * Rafraîchit sur place l'URL d'extrait d'une manche preview si nécessaire :
 * Deezer est toujours re-résolu par id (jeton ~900 s), iTunes seulement si
 * l'URL manque. En cas d'échec réseau on conserve la manche telle quelle — le
 * client affichera un message clair au lieu de casser la partie.
 */
export async function refreshRoundPreview(
  round: Round,
  service: PreviewService,
  opts: { force?: boolean } = {},
): Promise<Round> {
  if (!isPreviewRound(round)) return round;
  const provider = round.previewProvider;
  const providerId = round.previewProviderId;
  if (!provider || !providerId) return round;
  const needsResolve = Boolean(opts.force) || provider === 'deezer' || !round.previewUrl;
  if (!needsResolve) return round;
  try {
    const resolved = await service.resolve(provider, providerId);
    round.previewUrl = resolved.previewUrl;
    if (resolved.artworkUrl) round.artworkUrl = resolved.artworkUrl;
  } catch {
    // On garde l'URL existante (potentiellement expirée) : l'hôte verra l'erreur.
  }
  return round;
}

/** Renvoie une copie du quiz avec les URLs d'extraits rafraîchies (chargement éditeur). */
export async function hydrateQuizPreviews(quiz: Quiz, service: PreviewService): Promise<Quiz> {
  const rounds = await Promise.all(
    quiz.rounds.map((round) => {
      if (!isPreviewRound(round)) return Promise.resolve(round);
      const copy: Round = { ...round };
      return refreshRoundPreview(copy, service);
    }),
  );
  return { ...quiz, rounds };
}
