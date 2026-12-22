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

export type ImageLookupAddress = { address: string; family?: number };
export type ImageLookupFn = (hostname: string) => Promise<ImageLookupAddress[]>;

export type ImageFailureReason =
  | 'invalid_url'
  | 'blocked_url'
  | 'unreachable'
  | 'not_image'
  | 'too_large'
  | 'timeout'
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

export class ImageResolutionError extends Error {
  constructor(
    readonly reason: ImageFailureReason,
    readonly detail: string,
  ) {
    super(detail);
    this.name = 'ImageResolutionError';
  }
}

function failure(reason: ImageFailureReason, detail: string): ImageResolutionFailure {
  return { ok: false, reason, detail };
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
}

const IMAGE_USER_AGENT = 'Blindtest2000/1.0 (image clue resolver; +https://github.com/BPotet/blindtest_2000)';
const WIKIMEDIA_API = 'https://commons.wikimedia.org/w/api.php';
const OPENVERSE_API = 'https://api.openverse.org/v1/images/';

export class ImageResolver {
  private readonly fetchFn: typeof fetch;
  private readonly lookupFn: ImageLookupFn;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly maxRedirects: number;

  constructor(opts: ImageResolverOptions = {}) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.lookupFn = opts.lookupFn ?? defaultLookup;
    this.timeoutMs = Math.max(10, opts.timeoutMs ?? IMAGE_FETCH_TIMEOUT_MS);
    this.maxBytes = Math.max(1, opts.maxBytes ?? IMAGE_MAX_BYTES);
    this.maxRedirects = Math.max(0, opts.maxRedirects ?? IMAGE_MAX_REDIRECTS);
  }

  private async withTimeout<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new ImageResolutionError('timeout', "L'image n'a pas répondu à temps."));
      }, this.timeoutMs);
      timer.unref?.();
    });
    try {
      return await Promise.race([fn(controller.signal), timeout]);
    } catch (err) {
      if (err instanceof ImageResolutionError) throw err;
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        throw new ImageResolutionError('timeout', "L'image n'a pas répondu à temps.");
      }
      throw new ImageResolutionError('unreachable', "Image inaccessible.");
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
      throw new ImageResolutionError(
        'not_image',
        "La ressource demandée n'est pas une image compatible.",
      );
    }
    const contentLength = response.headers.get('content-length');
    if (contentLength && Number.isFinite(Number(contentLength)) && Number(contentLength) > this.maxBytes) {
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
        const result = await this.withTimeout(async (signal) => {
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
              throw new ImageResolutionError('unreachable', 'Redirection sans destination.');
            }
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
          await this.validateAndCheckResponse(response);
          return { redirect: null, url: current.url.toString() } as const;
        });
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
      if (!response.ok) {
        throw new ImageResolutionError(
          'unreachable',
          `Recherche d'image en échec (HTTP ${response.status}).`,
        );
      }
      return response.json();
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

  /** Cherche une image libre (Wikimedia Commons puis Openverse) et vérifie sa sûreté. */
  async search(query: string): Promise<ImageResolution> {
    const q = String(query ?? '').trim().slice(0, 200);
    if (q.length < 2) {
      return failure('invalid_url', "Requête d'image trop courte.");
    }
    const providers = [
      () => this.candidateUrlsFromWikimedia(q),
      () => this.candidateUrlsFromOpenverse(q),
    ];
    let lastDetail = 'Aucune image libre trouvée.';
    for (const provider of providers) {
      let candidates: string[] = [];
      try {
        candidates = await provider();
      } catch (err) {
        if (err instanceof ImageResolutionError) lastDetail = err.detail;
        continue;
      }
      const seen = new Set<string>();
      for (const candidate of candidates) {
        if (seen.has(candidate)) continue;
        seen.add(candidate);
        const resolved = await this.resolveUrl(candidate);
        if (resolved.ok) return resolved;
        if (!resolved.ok) lastDetail = resolved.detail;
      }
    }
    return failure('no_result', lastDetail);
  }

  /**
   * Résout une proposition d'image : URL directe vérifiée et/ou recherche libre.
   * Si l'URL échoue mais qu'une requête est fournie, la recherche prend le relais.
   */
  async resolve(spec: { url?: string; query?: string }): Promise<ImageResolution> {
    const url = String(spec.url ?? '').trim();
    const query = String(spec.query ?? '').trim();
    if (url) {
      const direct = await this.resolveUrl(url);
      if (direct.ok) return direct;
      if (!query) return direct;
      const searched = await this.search(query);
      if (searched.ok) return searched;
      return direct;
    }
    if (query) return this.search(query);
    return failure('invalid_url', "Aucune URL ni requête d'image fournie.");
  }
}
