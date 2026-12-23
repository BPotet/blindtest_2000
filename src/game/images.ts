import { lookup as dnsLookup } from 'node:dns/promises';

// Résolution et validation sûre des images proposées par le LLM.
//
// Deux entrées possibles :
//  - `url` : URL d'image directe proposée par le LLM, validée strictement
//    (http(s), ≤ 500 caractères, anti-SSRF, redirections revérifiées, timeout
//    court, Content-Type image/*, taille bornée, accessibilité) ;
//  - `query` : requête de recherche d'image libre, résolue via Wikimedia
//    Commons puis Openverse (API publiques sans clé, fetch natif + timeout).
//
// Aucune URL non vérifiée ne doit être renvoyée au navigateur. En cas d'échec,
// la résolution renvoie un échec contrôlé que l'appelant transforme en skip
// honnête (la manche n'est pas modifiée).

export const IMAGE_URL_MAX_LENGTH = 500;
export const IMAGE_FETCH_TIMEOUT_MS = 5_000;
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const IMAGE_MAX_REDIRECTS = 3;
export const IMAGE_SEARCH_MAX_RESULTS = 5;
// Nombre maximal de candidats image vérifiés (URL distantes testées) par recherche.
export const IMAGE_SEARCH_MAX_CANDIDATE_CHECKS = 12;
export const IMAGE_SEARCH_DEFAULT_MAX_ATTEMPTS = 3;
export const IMAGE_SEARCH_DEFAULT_RETRY_BASE_MS = 250;
export const IMAGE_SEARCH_DEFAULT_RETRY_MAX_MS = 4_000;
// Espacement minimal entre deux appels aux API de recherche d'images.
export const IMAGE_SEARCH_DEFAULT_INTERVAL_MS = 400;
export const IMAGE_SEARCH_DEFAULT_CACHE_TTL_MS = 5 * 60_000;
export const IMAGE_SEARCH_DEFAULT_FAILURE_CACHE_TTL_MS = 30_000;
export const IMAGE_SEARCH_DEFAULT_PROVIDER_COOLDOWN_MS = 30_000;
export const IMAGE_SEARCH_DEFAULT_PROVIDER_COOLDOWN_MAX_MS = 5 * 60_000;
export const IMAGE_SEARCH_DEFAULT_BUDGET_MS = 20_000;

export type ImageLookupAddress = { address: string; family?: number };
export type ImageLookupFn = (hostname: string) => Promise<ImageLookupAddress[]>;

export type ImageFailureReason =
  | 'invalid_url'
  | 'blocked_url'
  | 'unreachable'
  | 'not_image'
  | 'too_large'
  | 'timeout'
  | 'rate_limited'
  | 'no_result';

export interface ImageResolutionFailure {
  ok: false;
  reason: ImageFailureReason;
  detail: string;
}

export interface ImageResolutionSuccess {
  ok: true;
  url: string;
}

export type ImageResolution = ImageResolutionSuccess | ImageResolutionFailure;

export interface ImageResolutionErrorOptions {
  retryable?: boolean;
  retryAfterMs?: number;
}

export class ImageResolutionError extends Error {
  readonly retryable: boolean;
  readonly retryAfterMs?: number;

  constructor(
    readonly reason: ImageFailureReason,
    readonly detail: string,
    options: ImageResolutionErrorOptions = {},
  ) {
    super(detail);
    this.name = 'ImageResolutionError';
    this.retryable = options.retryable ?? false;
    this.retryAfterMs = options.retryAfterMs;
  }
}

function failure(reason: ImageFailureReason, detail: string): ImageResolutionFailure {
  return { ok: false, reason, detail };
}

function parseRetryAfterMs(raw: string | null, nowMs: number): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) ? Math.min(seconds * 1000, Number.MAX_SAFE_INTEGER) : undefined;
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isNaN(dateMs)) return undefined;
  return Math.max(0, dateMs - nowMs);
}

async function cancelResponseBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    /* corps déjà consommé ou illisible */
  }
}

function extractImageApiError(data: unknown): { code: string; info: string } | null {
  if (!data || typeof data !== 'object') return null;
  const rawError = (data as { error?: unknown }).error;
  if (!rawError) return null;
  if (typeof rawError === 'string') return { code: rawError, info: '' };
  if (typeof rawError === 'object') {
    const record = rawError as Record<string, unknown>;
    return {
      code: String(record.code ?? 'api_error'),
      info: String(record.info ?? record['*'] ?? record.message ?? ''),
    };
  }
  return { code: 'api_error', info: '' };
}

function normalizeSearchText(raw: string): string {
  return String(raw ?? '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u00a0\u202f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function simplifySearchText(raw: string): string {
  return normalizeSearchText(raw)
    .replace(/\s*[:—–]\s*/g, ' ')
    .replace(/[()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface ImageSearchHints {
  title?: string;
  artist?: string;
  fallbackQueries?: string[];
}

/**
 * Construit des variantes de requête de recherche, de la plus précise à la plus
 * simple : requête du LLM, titre seul, titre sans ponctuation complexe, titre +
 * « film », puis suppression progressive des derniers mots quand aucun titre
 * n'est fourni (titre + réalisateur → titre seul). Les variantes restent bornées
 * (5 maximum) pour éviter les rafales d'appels aux fournisseurs.
 */
export function buildImageSearchQueries(
  query: string,
  hints: ImageSearchHints = {},
): string[] {
  const results: string[] = [];
  const seen = new Set<string>();
  const add = (value?: string): void => {
    const text = normalizeSearchText(value ?? '').slice(0, 200);
    if (text.length < 2) return;
    const key = text.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    results.push(text);
  };
  const primary = normalizeSearchText(query);
  add(primary);
  for (const extra of hints.fallbackQueries ?? []) add(extra);
  const title = normalizeSearchText(hints.title ?? '');
  if (title.length >= 2) {
    add(title);
    const simpleTitle = simplifySearchText(title);
    if (simpleTitle.length >= 2 && simpleTitle.toLowerCase() !== title.toLowerCase()) {
      add(simpleTitle);
    }
    if (!/\bfilm\b/i.test(title)) add(`${title} film`);
    if (
      simpleTitle.length >= 2 &&
      simpleTitle.toLowerCase() !== title.toLowerCase() &&
      !/\bfilm\b/i.test(simpleTitle)
    ) {
      add(`${simpleTitle} film`);
    }
  }
  const simplePrimary = simplifySearchText(primary);
  if (simplePrimary.length >= 2 && simplePrimary.toLowerCase() !== primary.toLowerCase()) {
    add(simplePrimary);
  }
  if (!title && primary) {
    const words = simplifySearchText(primary).split(' ').filter(Boolean);
    let shortestPrefix = '';
    for (let drop = 1; drop <= 2 && words.length - drop >= 1; drop += 1) {
      const prefix = words.slice(0, words.length - drop).join(' ');
      if (!/[\p{L}\p{N}]$/u.test(prefix)) continue;
      shortestPrefix = prefix;
      add(prefix);
    }
    if (shortestPrefix && !/\bfilm\b/i.test(shortestPrefix)) {
      add(`${shortestPrefix} film`);
    }
  }
  return results.slice(0, 5);
}

function parseIPv4(ip: string): number[] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums;
}

function isBlockedIPv4Octets(parts: number[]): boolean {
  const [a, b, c] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local + métadonnées cloud
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // réservé / documentation
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // documentation
  if (a === 203 && b === 0 && c === 113) return true; // documentation
  if (a >= 224) return true; // multicast + réservé + broadcast
  return false;
}

function parseIPv6Bytes(raw: string): number[] | null {
  let ip = raw.toLowerCase().split('%')[0];
  if (!ip.includes(':')) return null;
  // Tête IPv4 encapsulée (::ffff:127.0.0.1, ::127.0.0.1, ...).
  const lastColon = ip.lastIndexOf(':');
  const tail = ip.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIPv4(tail);
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const parseGroups = (part: string): number[] | null => {
    if (!part) return [];
    const groups = part.split(':');
    const out: number[] = [];
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(Number.parseInt(g, 16));
    }
    return out;
  };
  const left = parseGroups(halves[0]);
  const right = halves.length === 2 ? parseGroups(halves[1]) : [];
  if (!left || !right) return null;
  if (halves.length === 1) {
    if (left.length !== 8) return null;
  } else if (left.length + right.length > 7) {
    return null;
  }
  const zeros = halves.length === 2 ? 8 - left.length - right.length : 0;
  const groups = [...left, ...Array.from({ length: zeros }, () => 0), ...right];
  const bytes: number[] = [];
  for (const group of groups) {
    bytes.push((group >> 8) & 0xff, group & 0xff);
  }
  return bytes.length === 16 ? bytes : null;
}

function isBlockedIPv6(raw: string): boolean {
  const bytes = parseIPv6Bytes(raw);
  if (!bytes) return true; // IPv6 illisible : on refuse par prudence
  const allZeroExceptLast = bytes.slice(0, 15).every((b) => b === 0);
  if (allZeroExceptLast && bytes[15] === 0) return true; // ::
  if (allZeroExceptLast && bytes[15] === 1) return true; // ::1
  // IPv4-mappée ::ffff:a.b.c.d
  if (bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return isBlockedIPv4Octets(bytes.slice(12));
  }
  // IPv4-compatible ::a.b.c.d (déprécié mais parfois routé)
  if (bytes.slice(0, 12).every((b) => b === 0) && !(bytes[12] === 0 && bytes[13] === 0)) {
    return isBlockedIPv4Octets(bytes.slice(12));
  }
  if (bytes[0] === 0xff) return true; // multicast
  if ((bytes[0] & 0xfe) === 0xfc) return true; // fc00::/7 unique local
  if (bytes[0] === 0xfe && bytes[1] >= 0x80) return true; // fe80::/10 + fec0::/10
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) {
    return true; // documentation 2001:db8::/32
  }
  return false;
}

/** Vérifie qu'une adresse IP (v4 ou v6) n'est ni privée, ni loopback, ni liée au cloud. */
export function isBlockedIp(raw: string): boolean {
  const value = String(raw ?? '').trim();
  if (!value) return true;
  const bare = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;
  const v4 = parseIPv4(bare);
  if (v4) return isBlockedIPv4Octets(v4);
  if (bare.includes(':')) return isBlockedIPv6(bare);
  // Toute valeur qui n'est ni une IPv4 ni une IPv6 valide est refusée par prudence.
  return true;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'instance-data.ec2.internal',
]);

/** Refuse les noms d'hôte locaux / métadonnées et les IP littérales dangereuses. */
export function isBlockedHostname(hostname: string): boolean {
  let host = String(hostname ?? '').trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  host = host.replace(/\.+$/, '');
  if (!host) return true;
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (/^[\d.]+$/.test(host)) {
    return isBlockedIp(host) || parseIPv4(host) === null;
  }
  if (host.includes(':')) return isBlockedIp(host);
  return false;
}

export interface ValidatedImageUrl {
  url: URL;
  hostname: string;
  isIpLiteral: boolean;
}

/**
 * Valide le format d'une URL d'image sans réseau : http(s) uniquement, ≤ 500
 * caractères, sans identifiants, hôte non local ni IP privée/loopback/link-local.
 */
export function validateImageUrlSyntax(
  raw: string,
): { ok: true; value: ValidatedImageUrl } | ImageResolutionFailure {
  const value = String(raw ?? '').trim();
  if (!value) return failure('invalid_url', "URL d'image vide.");
  if (value.length > IMAGE_URL_MAX_LENGTH) {
    return failure('invalid_url', `URL d'image trop longue (max ${IMAGE_URL_MAX_LENGTH} caractères).`);
  }
  if (/[\u0000-\u001f\u007f\s]/.test(value)) {
    return failure('invalid_url', "URL d'image invalide (espaces ou caractères de contrôle).");
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return failure('invalid_url', "URL d'image invalide (http(s) attendu).");
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return failure('invalid_url', "URL d'image invalide (http(s) attendu).");
  }
  if (url.username || url.password) {
    return failure('blocked_url', "URL d'image refusée (identifiants intégrés interdits).");
  }
  if (!url.hostname) {
    return failure('invalid_url', "URL d'image invalide (hôte manquant).");
  }
  let hostname = url.hostname.toLowerCase();
  const bracketed = hostname.startsWith('[') && hostname.endsWith(']');
  if (bracketed) hostname = hostname.slice(1, -1);
  const isIpLiteral =
    /^[\d.]+$/.test(hostname) || hostname.includes(':') || parseIPv4(hostname) !== null;
  if (isBlockedHostname(hostname)) {
    return failure('blocked_url', "URL d'image refusée (hôte local ou adresse réservée).");
  }
  if (isIpLiteral) {
    if (parseIPv4(hostname) !== null && parseIPv4(hostname)!.some((n) => Number.isNaN(n))) {
      return failure('invalid_url', "URL d'image invalide (adresse IP illisible).");
    }
    if (isBlockedIp(hostname)) {
      return failure('blocked_url', "URL d'image refusée (adresse IP privée, locale ou réservée).");
    }
  }
  if (url.port === '0') {
    return failure('invalid_url', "URL d'image invalide (port interdit).");
  }
  return { ok: true, value: { url, hostname, isIpLiteral } };
}

async function defaultLookup(hostname: string): Promise<ImageLookupAddress[]> {
  const results = await dnsLookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address, family: r.family }));
}

export interface ImageResolverOptions {
  fetchFn?: typeof fetch;
  lookupFn?: ImageLookupFn;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  /** Nombre total de tentatives par requête HTTP (défaut 3). */
  maxAttempts?: number;
  /** Délai de base du backoff exponentiel (défaut 250 ms). */
  retryBaseDelayMs?: number;
  /** Plafond d'une attente de retry, Retry-After compris (défaut 4 s). */
  retryMaxDelayMs?: number;
  /** Espacement minimal entre deux appels aux API de recherche (défaut 400 ms). */
  searchIntervalMs?: number;
  /** Attente injectable (tests : aucun délai réel). */
  sleepFn?: (ms: number) => Promise<void>;
  /** Horloge injectable pour le cache et les cooldowns. */
  nowFn?: () => number;
  cacheTtlMs?: number;
  failureCacheTtlMs?: number;
  providerCooldownMs?: number;
  providerCooldownMaxMs?: number;
  searchBudgetMs?: number;
}

export interface ImageResolveSpec {
  url?: string;
  query?: string;
  title?: string;
  artist?: string;
  fallbackQueries?: string[];
}

const IMAGE_USER_AGENT = 'Blindtest2000/1.0 (image clue resolver; +https://github.com/BPotet/blindtest_2000)';
const WIKIMEDIA_API = 'https://commons.wikimedia.org/w/api.php';
const OPENVERSE_API = 'https://api.openverse.org/v1/images/';
const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, ms));
  });

interface SearchCacheEntry {
  expiresAt: number;
  result: ImageResolution;
}

export class ImageResolver {
  private readonly fetchFn: typeof fetch;
  private readonly lookupFn: ImageLookupFn;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly maxRedirects: number;
  private readonly maxAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly retryMaxDelayMs: number;
  private readonly searchIntervalMs: number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly nowFn: () => number;
  private readonly cacheTtlMs: number;
  private readonly failureCacheTtlMs: number;
  private readonly providerCooldownMs: number;
  private readonly providerCooldownMaxMs: number;
  private readonly searchBudgetMs: number;
  private readonly searchCache = new Map<string, SearchCacheEntry>();
  private readonly providerCooldownUntil = new Map<string, number>();
  private searchQueue: Promise<void> = Promise.resolve();
  private lastSearchRequestAt = Number.NEGATIVE_INFINITY;

  constructor(opts: ImageResolverOptions = {}) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.lookupFn = opts.lookupFn ?? defaultLookup;
    this.timeoutMs = Math.max(10, opts.timeoutMs ?? IMAGE_FETCH_TIMEOUT_MS);
    this.maxBytes = Math.max(1, opts.maxBytes ?? IMAGE_MAX_BYTES);
    this.maxRedirects = Math.max(0, opts.maxRedirects ?? IMAGE_MAX_REDIRECTS);
    this.maxAttempts = Math.max(1, opts.maxAttempts ?? IMAGE_SEARCH_DEFAULT_MAX_ATTEMPTS);
    this.retryBaseDelayMs = Math.max(0, opts.retryBaseDelayMs ?? IMAGE_SEARCH_DEFAULT_RETRY_BASE_MS);
    this.retryMaxDelayMs = Math.max(
      this.retryBaseDelayMs,
      opts.retryMaxDelayMs ?? IMAGE_SEARCH_DEFAULT_RETRY_MAX_MS,
    );
    this.searchIntervalMs = Math.max(0, opts.searchIntervalMs ?? IMAGE_SEARCH_DEFAULT_INTERVAL_MS);
    this.sleepFn = opts.sleepFn ?? defaultSleep;
    this.nowFn = opts.nowFn ?? (() => Date.now());
    this.cacheTtlMs = Math.max(0, opts.cacheTtlMs ?? IMAGE_SEARCH_DEFAULT_CACHE_TTL_MS);
    this.failureCacheTtlMs = Math.max(
      0,
      opts.failureCacheTtlMs ?? IMAGE_SEARCH_DEFAULT_FAILURE_CACHE_TTL_MS,
    );
    this.providerCooldownMs = Math.max(
      0,
      opts.providerCooldownMs ?? IMAGE_SEARCH_DEFAULT_PROVIDER_COOLDOWN_MS,
    );
    this.providerCooldownMaxMs = Math.max(
      this.providerCooldownMs,
      opts.providerCooldownMaxMs ?? IMAGE_SEARCH_DEFAULT_PROVIDER_COOLDOWN_MAX_MS,
    );
    this.searchBudgetMs = Math.max(100, opts.searchBudgetMs ?? IMAGE_SEARCH_DEFAULT_BUDGET_MS);
  }

  private async acquireSearchSlot(): Promise<void> {
    const previous = this.searchQueue;
    let release!: () => void;
    this.searchQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      if (this.searchIntervalMs > 0) {
        const elapsed = this.nowFn() - this.lastSearchRequestAt;
        const wait = this.searchIntervalMs - elapsed;
        if (wait > 0) await this.sleepFn(wait);
      }
      this.lastSearchRequestAt = this.nowFn();
    } finally {
      release();
    }
  }

  private computeRetryDelay(attempt: number, retryAfterMs?: number): number {
    const exponential = this.retryBaseDelayMs * 2 ** Math.max(0, attempt - 1);
    const desired =
      retryAfterMs !== undefined ? Math.max(retryAfterMs, exponential) : exponential;
    return Math.max(0, Math.min(this.retryMaxDelayMs, desired));
  }

  private async withRetries<T>(run: () => Promise<T>): Promise<T> {
    let lastError: ImageResolutionError | undefined;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      try {
        return await run();
      } catch (err) {
        const error =
          err instanceof ImageResolutionError
            ? err
            : new ImageResolutionError('unreachable', 'Image inaccessible.', { retryable: true });
        lastError = error;
        if (!error.retryable || attempt >= this.maxAttempts) throw error;
        await this.sleepFn(this.computeRetryDelay(attempt, error.retryAfterMs));
      }
    }
    throw lastError ?? new ImageResolutionError('unreachable', 'Image inaccessible.');
  }

  private async withTimeout<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(
          new ImageResolutionError('timeout', "L'image n'a pas répondu à temps.", {
            retryable: true,
          }),
        );
      }, this.timeoutMs);
      timer.unref?.();
    });
    try {
      return await Promise.race([fn(controller.signal), timeout]);
    } catch (err) {
      if (err instanceof ImageResolutionError) throw err;
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        throw new ImageResolutionError('timeout', "L'image n'a pas répondu à temps.", {
          retryable: true,
        });
      }
      throw new ImageResolutionError('unreachable', "Image inaccessible.", { retryable: true });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async assertHostResolvesSafely(hostname: string, isIpLiteral: boolean): Promise<void> {
    if (isIpLiteral) return;
    if (isBlockedHostname(hostname)) {
      throw new ImageResolutionError('blocked_url', "URL d'image refusée (hôte local ou réservé).");
    }
    let addresses: ImageLookupAddress[];
    try {
      addresses = await this.withTimeout(async () => this.lookupFn(hostname));
    } catch (err) {
      if (err instanceof ImageResolutionError) throw err;
      throw new ImageResolutionError('unreachable', "Nom d'hôte d'image introuvable.");
    }
    if (!Array.isArray(addresses) || addresses.length === 0) {
      throw new ImageResolutionError('unreachable', "Nom d'hôte d'image introuvable.");
    }
    for (const entry of addresses) {
      if (isBlockedIp(entry.address)) {
        throw new ImageResolutionError(
          'blocked_url',
          "URL d'image refusée (l'hôte pointe vers une adresse privée ou réservée).",
        );
      }
    }
  }

  private async validateAndCheckResponse(response: Response): Promise<void> {
    if (!response.ok) {
      await cancelResponseBody(response);
      throw new ImageResolutionError(
        'unreachable',
        `Image inaccessible (HTTP ${response.status}).`,
      );
    }
    const contentType = String(response.headers.get('content-type') ?? '')
      .toLowerCase()
      .split(';')[0]
      .trim();
    if (!contentType.startsWith('image/') || contentType === 'image/svg+xml') {
      await cancelResponseBody(response);
      throw new ImageResolutionError(
        'not_image',
        "La ressource demandée n'est pas une image compatible.",
      );
    }
    const contentLength = response.headers.get('content-length');
    if (contentLength && Number.isFinite(Number(contentLength)) && Number(contentLength) > this.maxBytes) {
      await cancelResponseBody(response);
      throw new ImageResolutionError('too_large', 'Image trop volumineuse.');
    }
    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      let total = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value?.byteLength ?? 0;
          if (total > this.maxBytes) {
            await reader.cancel().catch(() => {});
            throw new ImageResolutionError('too_large', 'Image trop volumineuse.');
          }
        }
      } finally {
        try {
          reader.releaseLock();
        } catch {
          /* déjà libéré après cancel */
        }
      }
    } else if (typeof response.arrayBuffer === 'function') {
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength > this.maxBytes) {
        throw new ImageResolutionError('too_large', 'Image trop volumineuse.');
      }
    }
  }

  /** Vérifie qu'une URL directe est sûre, accessible, bien une image et bornée. */
  async resolveUrl(raw: string): Promise<ImageResolution> {
    const syntax = validateImageUrlSyntax(raw);
    if (!syntax.ok) return syntax;

    let current: ValidatedImageUrl = syntax.value;
    for (let redirects = 0; redirects <= this.maxRedirects; redirects += 1) {
      try {
        await this.assertHostResolvesSafely(current.hostname, current.isIpLiteral);
        const result = await this.withRetries(() =>
          this.withTimeout(async (signal) => {
            const response = await this.fetchFn(current.url.toString(), {
              method: 'GET',
              redirect: 'manual',
              headers: {
                accept: 'image/*',
                'user-agent': IMAGE_USER_AGENT,
              },
              signal,
            });
            if (response.status >= 300 && response.status < 400) {
              const location = response.headers.get('location');
              if (!location) {
                await cancelResponseBody(response);
                throw new ImageResolutionError('unreachable', 'Redirection sans destination.');
              }
              await cancelResponseBody(response);
              if (redirects >= this.maxRedirects) {
                throw new ImageResolutionError('unreachable', 'Trop de redirections.');
              }
              const nextRaw = new URL(location, current.url).toString();
              const nextSyntax = validateImageUrlSyntax(nextRaw);
              if (!nextSyntax.ok) {
                throw new ImageResolutionError(
                  'blocked_url',
                  `Redirection refusée : ${nextSyntax.detail}`,
                );
              }
              return { redirect: nextSyntax.value } as const;
            }
            const retryAfterMs = parseRetryAfterMs(
              response.headers.get('retry-after'),
              this.nowFn(),
            );
            if (response.status === 429) {
              await cancelResponseBody(response);
              throw new ImageResolutionError(
                'rate_limited',
                'Image inaccessible : fournisseur temporairement limité (HTTP 429) ; réessaie dans un instant.',
                { retryable: true, retryAfterMs },
              );
            }
            if (response.status >= 500) {
              await cancelResponseBody(response);
              throw new ImageResolutionError(
                'unreachable',
                `Image inaccessible (HTTP ${response.status}).`,
                { retryable: true, retryAfterMs },
              );
            }
            await this.validateAndCheckResponse(response);
            return { redirect: null, url: current.url.toString() } as const;
          }),
        );
        if (result.redirect) {
          current = result.redirect;
          continue;
        }
        return { ok: true, url: result.url };
      } catch (err) {
        if (err instanceof ImageResolutionError) {
          return failure(err.reason, err.detail);
        }
        return failure('unreachable', 'Image inaccessible.');
      }
    }
    return failure('unreachable', 'Trop de redirections.');
  }

  private async fetchJson(url: string): Promise<unknown> {
    return this.withRetries(async () => {
      await this.acquireSearchSlot();
      return this.withTimeout(async (signal) => {
        const response = await this.fetchFn(url, {
          method: 'GET',
          redirect: 'follow',
          headers: {
            accept: 'application/json',
            'user-agent': IMAGE_USER_AGENT,
          },
          signal,
        });
        const retryAfterMs = parseRetryAfterMs(
          response.headers.get('retry-after'),
          this.nowFn(),
        );
        if (response.status === 429) {
          await cancelResponseBody(response);
          throw new ImageResolutionError(
            'rate_limited',
            "Recherche d'image temporairement limitée par le fournisseur (HTTP 429) ; réessaie dans un instant.",
            { retryable: true, retryAfterMs },
          );
        }
        if (response.status >= 500) {
          await cancelResponseBody(response);
          throw new ImageResolutionError(
            'unreachable',
            `Recherche d'image en échec (HTTP ${response.status}) ; réessaie dans un instant.`,
            { retryable: true, retryAfterMs },
          );
        }
        if (!response.ok) {
          await cancelResponseBody(response);
          throw new ImageResolutionError(
            'unreachable',
            `Recherche d'image en échec (HTTP ${response.status}).`,
          );
        }
        let data: unknown;
        try {
          data = await response.json();
        } catch {
          throw new ImageResolutionError(
            'unreachable',
            "Réponse de recherche d'image illisible.",
            { retryable: true },
          );
        }
        const apiError = extractImageApiError(data);
        if (apiError) {
          const busy =
            /(too[-_ ]?busy|rate.?limit|maxlag|overload|timeout|busy)/i.test(apiError.code) ||
            /busy|try again later|too many/i.test(apiError.info);
          const detail = busy
            ? `Recherche d'image momentanément indisponible (${apiError.code}) ; réessaie dans un instant.`
            : `Recherche d'image en échec (${apiError.code}).`;
          throw new ImageResolutionError(busy ? 'rate_limited' : 'unreachable', detail, {
            retryable: busy,
            retryAfterMs,
          });
        }
        return data;
      });
    });
  }

  private async candidateUrlsFromWikimedia(query: string): Promise<string[]> {
    const params = new URLSearchParams({
      action: 'query',
      generator: 'search',
      gsrsearch: `${query} filetype:bitmap`,
      gsrnamespace: '6',
      gsrlimit: String(IMAGE_SEARCH_MAX_RESULTS),
      prop: 'imageinfo',
      iiprop: 'url|mime',
      iiurlwidth: '1000',
      format: 'json',
      origin: '*',
    });
    const data = (await this.fetchJson(`${WIKIMEDIA_API}?${params.toString()}`)) as {
      query?: { pages?: Record<string, unknown> | unknown[] };
    };
    const pages = data?.query?.pages;
    const list = Array.isArray(pages) ? pages : pages && typeof pages === 'object' ? Object.values(pages) : [];
    const urls: string[] = [];
    for (const page of list) {
      const info = (page as { imageinfo?: Array<Record<string, unknown>> })?.imageinfo?.[0];
      const mime = String(info?.mime ?? '').toLowerCase();
      if (mime && (!mime.startsWith('image/') || mime === 'image/svg+xml')) continue;
      const candidate = String(info?.thumburl ?? info?.url ?? '').trim();
      if (candidate) urls.push(candidate);
    }
    return urls;
  }

  private async candidateUrlsFromOpenverse(query: string): Promise<string[]> {
    const params = new URLSearchParams({
      q: query,
      page_size: String(IMAGE_SEARCH_MAX_RESULTS),
    });
    const data = (await this.fetchJson(`${OPENVERSE_API}?${params.toString()}`)) as {
      results?: Array<Record<string, unknown>>;
    };
    const results = Array.isArray(data?.results) ? data.results : [];
    const urls: string[] = [];
    for (const item of results) {
      const candidate = String(item?.url ?? item?.thumbnail ?? '').trim();
      if (candidate) urls.push(candidate);
    }
    return urls;
  }

  private cacheKey(queries: string[]): string {
    return queries.map((q) => q.toLowerCase()).join('\u0001');
  }

  private readSearchCache(key: string): ImageResolution | undefined {
    const entry = this.searchCache.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.nowFn()) {
      this.searchCache.delete(key);
      return undefined;
    }
    return { ...entry.result };
  }

  private writeSearchCache(key: string, result: ImageResolution): void {
    const ttl = result.ok ? this.cacheTtlMs : this.failureCacheTtlMs;
    if (ttl <= 0) return;
    if (this.searchCache.size >= 200) {
      const oldest = this.searchCache.keys().next().value;
      if (oldest !== undefined) this.searchCache.delete(oldest);
    }
    this.searchCache.set(key, { expiresAt: this.nowFn() + ttl, result: { ...result } });
  }

  private isProviderCoolingDown(name: string): boolean {
    const until = this.providerCooldownUntil.get(name) ?? 0;
    return until > this.nowFn();
  }

  private providerCooldownError(name: string, label: string): ImageResolutionError {
    const until = this.providerCooldownUntil.get(name) ?? 0;
    const seconds = Math.max(1, Math.ceil((until - this.nowFn()) / 1000));
    return new ImageResolutionError(
      'rate_limited',
      `Recherche d'image temporairement limitée par le fournisseur (${label}) ; réessaie dans ${seconds} s.`,
    );
  }

  private markProviderCooldown(name: string, retryAfterMs?: number): void {
    const requested =
      retryAfterMs !== undefined && retryAfterMs > 0 ? retryAfterMs : this.providerCooldownMs;
    const delay = Math.min(
      Math.max(requested, this.providerCooldownMs),
      this.providerCooldownMaxMs,
    );
    const until = this.nowFn() + delay;
    this.providerCooldownUntil.set(
      name,
      Math.max(until, this.providerCooldownUntil.get(name) ?? 0),
    );
  }

  /**
   * Cherche une image libre (Wikimedia Commons puis Openverse) et vérifie sa
   * sûreté. Les variantes de requête sont essayées de la plus précise à la plus
   * simple, avec throttling, retries bornés (429/5xx/timeouts + Retry-After),
   * cache mémoire et mise en quarantaine temporaire d'un fournisseur limité.
   */
  async search(query: string, hints: ImageSearchHints = {}): Promise<ImageResolution> {
    const queries = buildImageSearchQueries(query, hints);
    if (queries.length === 0) {
      return failure('invalid_url', "Requête d'image trop courte.");
    }
    const key = this.cacheKey(queries);
    const cached = this.readSearchCache(key);
    if (cached) return cached;
    const deadline = this.nowFn() + this.searchBudgetMs;
    let lastProviderError: ImageResolutionError | undefined;
    let lastCandidateFailure: ImageResolutionFailure | undefined;
    const seenCandidates = new Set<string>();
    let candidateChecks = 0;

    const tryCandidates = async (candidates: string[]): Promise<ImageResolution | null> => {
      for (const candidate of candidates) {
        if (candidateChecks >= IMAGE_SEARCH_MAX_CANDIDATE_CHECKS) return null;
        if (seenCandidates.has(candidate)) continue;
        seenCandidates.add(candidate);
        candidateChecks += 1;
        const resolved = await this.resolveUrl(candidate);
        if (resolved.ok) return resolved;
        lastCandidateFailure = resolved;
      }
      return null;
    };

    const providers: Array<{
      name: string;
      label: string;
      queries: string[];
      fetch: (q: string) => Promise<string[]>;
    }> = [
      {
        name: 'wikimedia',
        label: 'Wikimedia Commons',
        queries,
        fetch: (q) => this.candidateUrlsFromWikimedia(q),
      },
      {
        name: 'openverse',
        label: 'Openverse',
        // Le quota anonyme Openverse est très bas (10 recherches/jour) :
        // on limite les variantes pour préserver le fournisseur de repli.
        queries: queries.slice(0, 2),
        fetch: (q) => this.candidateUrlsFromOpenverse(q),
      },
    ];

    outer: for (const provider of providers) {
      if (this.isProviderCoolingDown(provider.name)) {
        lastProviderError = this.providerCooldownError(provider.name, provider.label);
        continue;
      }
      for (const variant of provider.queries) {
        if (this.nowFn() >= deadline) {
          lastProviderError = new ImageResolutionError(
            'timeout',
            "La recherche d'image a dépassé le temps imparti ; réessaie dans un instant.",
          );
          break outer;
        }
        let candidates: string[];
        try {
          candidates = await provider.fetch(variant);
        } catch (err) {
          const error =
            err instanceof ImageResolutionError
              ? err
              : new ImageResolutionError('unreachable', "Recherche d'image en échec.");
          lastProviderError = error;
          if (error.reason === 'rate_limited') {
            this.markProviderCooldown(provider.name, error.retryAfterMs);
          }
          // Le fournisseur vient d'échouer après ses tentatives : inutile
          // d'enchaîner les variantes sur le même fournisseur.
          continue outer;
        }
        if (candidates.length === 0) continue;
        const resolved = await tryCandidates(candidates);
        if (resolved) {
          this.writeSearchCache(key, resolved);
          return resolved;
        }
        if (candidateChecks >= IMAGE_SEARCH_MAX_CANDIDATE_CHECKS) break outer;
      }
    }

    let result: ImageResolutionFailure;
    if (lastCandidateFailure) {
      const candidateFailure = lastCandidateFailure as ImageResolutionFailure;
      if (
        candidateFailure.reason === 'rate_limited' ||
        candidateFailure.reason === 'timeout'
      ) {
        result = candidateFailure;
      } else if (!lastProviderError) {
        result = failure('no_result', candidateFailure.detail);
      } else if (
        lastProviderError.reason === 'rate_limited' &&
        candidateFailure.reason !== 'no_result'
      ) {
        result =
          candidateFailure.reason === 'blocked_url' ||
          candidateFailure.reason === 'not_image' ||
          candidateFailure.reason === 'too_large' ||
          candidateFailure.reason === 'invalid_url'
            ? failure('no_result', candidateFailure.detail)
            : failure(lastProviderError.reason, lastProviderError.detail);
      } else {
        result = failure('no_result', candidateFailure.detail);
      }
    } else if (lastProviderError) {
      result = failure(lastProviderError.reason, lastProviderError.detail);
    } else {
      result = failure('no_result', 'Aucune image libre trouvée.');
    }
    this.writeSearchCache(key, result);
    return result;
  }

  /**
   * Résout une proposition d'image : URL directe vérifiée et/ou recherche libre.
   * Si l'URL échoue mais qu'une requête est fournie, la recherche prend le relais.
   */
  async resolve(spec: ImageResolveSpec): Promise<ImageResolution> {
    const url = String(spec.url ?? '').trim();
    const query = String(spec.query ?? '').trim();
    const hints: ImageSearchHints = {
      ...(spec.title !== undefined ? { title: spec.title } : {}),
      ...(spec.artist !== undefined ? { artist: spec.artist } : {}),
      ...(spec.fallbackQueries ? { fallbackQueries: spec.fallbackQueries } : {}),
    };
    if (url) {
      const direct = await this.resolveUrl(url);
      if (direct.ok) return direct;
      if (!query) return direct;
      const searched = await this.search(query, hints);
      if (searched.ok) return searched;
      return direct;
    }
    if (query) return this.search(query, hints);
    return failure('invalid_url', "Aucune URL ni requête d'image fournie.");
  }
}
