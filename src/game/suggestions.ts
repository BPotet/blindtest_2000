import { normalizePreviewText } from './previews';

// Autocomplétion du mode écrit : suggestions issues du catalogue musical public
// (iTunes Search en primaire, Deezer en repli). Ce service ne connaît ni les
// salles ni les quiz : il ne reçoit qu'une requête texte + un champ, donc aucune
// réponse de manche en cours ne peut fuiter par ce chemin.

export type SuggestionField = 'artist' | 'title';

export interface WriteSuggestion {
  /** Valeur à insérer dans le champ (orthographe/casse du catalogue). */
  value: string;
  /** Artiste associé pour une suggestion de titre (affiché en sous-titre). */
  artist?: string;
}

export class SuggestionUnavailableError extends Error {
  constructor(message = 'Suggestions indisponibles.') {
    super(message);
    this.name = 'SuggestionUnavailableError';
  }
}

type FetchLike = typeof fetch;

export interface SuggestionServiceOptions {
  fetchFn?: FetchLike;
  now?: () => number;
  timeoutMs?: number;
  cacheTtlMs?: number;
  /** Pays pour l'API iTunes (défaut : variable PREVIEW_COUNTRY ou « fr »). */
  country?: string;
  /** Nombre maximum de suggestions renvoyées. */
  maxResults?: number;
}

interface CatalogItem {
  title: string;
  artist: string;
  album?: string;
}

interface CacheEntry {
  expiresAt: number;
  suggestions: WriteSuggestion[];
}

const DERIVATIVE_RE =
  /\b(karaoke|karaok[ée]|tribute|hommage|made famous|in the style of|originally performed|as performed by|cover version|8[- ]?bit|lullaby|berceuse|music box|bo[îi]te [àa] musique|nightcore|sped up|slowed|reverb|piano cover|guitar cover|piano collections?|orchestral arrangement|remix|megamix|mashup)\b/i;
const COVER_RE = /\b(cover|reprise)\b/i;

function isDerivative(query: string, item: CatalogItem): boolean {
  const haystack = `${item.title} ${item.artist} ${item.album ?? ''}`;
  const q = normalizePreviewText(query);
  if (DERIVATIVE_RE.test(haystack)) {
    if (/\b(remix|piano|orchestral|8 ?bit|lullaby|nightcore|cover)\b/.test(q)) {
      const matched = haystack.match(DERIVATIVE_RE)?.[1]?.toLowerCase();
      if (matched && q.includes(matched)) return false;
    }
    return true;
  }
  if (COVER_RE.test(haystack) && !/\bcover\b/.test(q)) return true;
  if (
    /\b(various artists|karaoke|tribute)\b/i.test(item.artist) &&
    !/\b(various artists|karaoke|tribute)\b/i.test(q)
  ) {
    return true;
  }
  return false;
}

function matchesQuery(queryNorm: string, valueNorm: string): boolean {
  if (!valueNorm) return false;
  // La valeur déjà tapée en entier n'apporte rien dans la liste.
  if (valueNorm === queryNorm) return false;
  if (valueNorm.includes(queryNorm)) return true;
  const queryTokens = queryNorm.split(' ').filter(Boolean);
  const valueTokens = valueNorm.split(' ').filter(Boolean);
  return queryTokens.every((qt) => valueTokens.some((vt) => vt.startsWith(qt)));
}

/**
 * Transforme les morceaux du catalogue en suggestions dédupliquées et
 * pertinentes pour le champ demandé. Fonction pure (testée unitairement) :
 * ordre du catalogue conservé, covers/karaoké filtrés, doublons ignorés.
 */
export function buildSuggestions(
  rawQuery: string,
  field: SuggestionField,
  items: CatalogItem[],
  maxResults = 6,
): WriteSuggestion[] {
  const queryNorm = normalizePreviewText(rawQuery);
  if (queryNorm.length < 2 || maxResults <= 0) return [];
  const out: WriteSuggestion[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (isDerivative(rawQuery, item)) continue;
    const rawValue = field === 'artist' ? item.artist : item.title;
    const value = String(rawValue ?? '').trim();
    if (!value) continue;
    const valueNorm = normalizePreviewText(value);
    if (!matchesQuery(queryNorm, valueNorm) || seen.has(valueNorm)) continue;
    seen.add(valueNorm);
    if (field === 'artist') {
      out.push({ value });
    } else {
      const artist = String(item.artist ?? '').trim();
      out.push({ value, ...(artist ? { artist } : {}) });
    }
    if (out.length >= maxResults) break;
  }
  return out;
}

function mapItunesItems(json: Record<string, unknown>): CatalogItem[] {
  const results = Array.isArray(json.results) ? json.results : [];
  const items: CatalogItem[] = [];
  for (const raw of results) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as Record<string, unknown>;
    if (row.kind && row.kind !== 'song') continue;
    const title = typeof row.trackName === 'string' ? row.trackName.trim() : '';
    const artist = typeof row.artistName === 'string' ? row.artistName.trim() : '';
    if (!title || !artist) continue;
    const album = typeof row.collectionName === 'string' ? row.collectionName.trim() : '';
    items.push({ title, artist, ...(album ? { album } : {}) });
  }
  return items;
}

function mapDeezerItems(json: Record<string, unknown>): CatalogItem[] {
  const data = Array.isArray(json.data) ? json.data : [];
  const items: CatalogItem[] = [];
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as Record<string, unknown>;
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    const artistObj =
      row.artist && typeof row.artist === 'object'
        ? (row.artist as Record<string, unknown>)
        : undefined;
    const artist = artistObj && typeof artistObj.name === 'string' ? artistObj.name.trim() : '';
    if (!title || !artist) continue;
    const albumObj =
      row.album && typeof row.album === 'object'
        ? (row.album as Record<string, unknown>)
        : undefined;
    const album = albumObj && typeof albumObj.title === 'string' ? albumObj.title.trim() : '';
    items.push({ title, artist, ...(album ? { album } : {}) });
  }
  return items;
}

export class SuggestionService {
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly country: string;
  private readonly maxResults: number;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<WriteSuggestion[]>>();

  constructor(opts: SuggestionServiceOptions = {}) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.now = opts.now ?? (() => Date.now());
    this.timeoutMs = opts.timeoutMs ?? 3000;
    this.cacheTtlMs = opts.cacheTtlMs ?? 5 * 60 * 1000;
    this.country = (opts.country ?? process.env.PREVIEW_COUNTRY ?? 'fr').toLowerCase();
    this.maxResults = opts.maxResults ?? 6;
  }

  private async fetchJson(url: string): Promise<Record<string, unknown>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();
    try {
      const response = await this.fetchFn(url, {
        headers: {
          accept: 'application/json',
          'user-agent': 'Blindtest2000/1.0 (write suggestions)',
        },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      let json: unknown;
      try {
        json = await response.json();
      } catch {
        throw new Error('invalid JSON');
      }
      if (!json || typeof json !== 'object' || Array.isArray(json)) {
        throw new Error('invalid JSON');
      }
      return json as Record<string, unknown>;
    } finally {
      clearTimeout(timer);
    }
  }

  private async searchItunes(query: string): Promise<CatalogItem[]> {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=song&media=music&limit=25&country=${encodeURIComponent(this.country)}`;
    return mapItunesItems(await this.fetchJson(url));
  }

  private async searchDeezer(query: string): Promise<CatalogItem[]> {
    const url = `https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=25`;
    const json = await this.fetchJson(url);
    if (json.error) throw new Error('deezer error');
    return mapDeezerItems(json);
  }

  private async fetchCatalog(query: string): Promise<CatalogItem[]> {
    let itunesFailed = false;
    try {
      const items = await this.searchItunes(query);
      if (items.length > 0) return items;
    } catch {
      itunesFailed = true;
    }
    try {
      const items = await this.searchDeezer(query);
      return items;
    } catch {
      // Les deux catalogues ont échoué : erreur remontée au client, qui masque
      // discrètement la liste. Si seul Deezer échoue après un iTunes vide, on
      // considère simplement qu'il n'y a aucune suggestion.
      if (itunesFailed) throw new SuggestionUnavailableError();
      return [];
    }
  }

  private getCached(key: string): WriteSuggestion[] | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= this.now()) {
      this.cache.delete(key);
      return null;
    }
    return entry.suggestions;
  }

  private setCached(key: string, suggestions: WriteSuggestion[]): void {
    if (this.cache.size >= 200) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, {
      suggestions,
      expiresAt: this.now() + this.cacheTtlMs,
    });
  }

  /**
   * Suggestions pour un champ du mode écrit. Requête de 2 caractères minimum,
   * cache mémoire 5 min + fusion des requêtes identiques en vol.
   */
  async suggest(
    rawQuery: string,
    field: SuggestionField = 'title',
    limit?: number,
  ): Promise<WriteSuggestion[]> {
    const query = String(rawQuery ?? '').trim().slice(0, 80);
    if (query.length < 2) return [];
    const max = Math.min(Math.max(limit ?? this.maxResults, 1), 10);
    const key = `${field}:${normalizePreviewText(query)}:${max}`;
    const cached = this.getCached(key);
    if (cached) return cached.map((s) => ({ ...s }));
    const pending = this.inflight.get(key);
    if (pending) return (await pending).map((s) => ({ ...s }));

    const promise = (async () => {
      const items = await this.fetchCatalog(query);
      return buildSuggestions(query, field, items, max);
    })();
    this.inflight.set(key, promise);
    try {
      const suggestions = await promise;
      this.setCached(key, suggestions);
      return suggestions.map((s) => ({ ...s }));
    } finally {
      this.inflight.delete(key);
    }
  }
}
