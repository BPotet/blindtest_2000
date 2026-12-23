import { describe, it, expect, vi } from 'vitest';
import {
  ImageResolver,
  buildImageSearchQueries,
  isBlockedIp,
  isBlockedHostname,
  validateImageUrlSyntax,
  IMAGE_URL_MAX_LENGTH,
} from './images';

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function imageResponse(body: Uint8Array = PNG_BYTES, contentType = 'image/png', status = 200): Response {
  return new Response(body, { status, headers: { 'content-type': contentType } });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const PUBLIC_IP = { address: '93.184.216.34', family: 4 };

function publicLookup(addresses: Record<string, Array<{ address: string; family?: number }>> = {}) {
  return vi.fn(async (hostname: string) => {
    if (hostname in addresses) return addresses[hostname];
    return [PUBLIC_IP];
  });
}

describe('Validation anti-SSRF des URL et IP d’images', () => {
  it('accepte une URL http(s) publique et bornée', () => {
    const ok = validateImageUrlSyntax('https://cdn.example.test/clue.jpg?x=1');
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value.hostname).toBe('cdn.example.test');
      expect(ok.value.isIpLiteral).toBe(false);
    }
    expect(validateImageUrlSyntax('http://8.8.8.8/image.png').ok).toBe(true);
  });

  it('refuse les schémas non http(s), les identifiants, les espaces et les URL trop longues', () => {
    for (const raw of [
      '',
      'ftp://example.test/image.png',
      'data:image/png;base64,AAAA',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'https://user:pass@example.test/image.png',
      'https://example.test/ image.png',
      'https://example.test/' + 'a'.repeat(IMAGE_URL_MAX_LENGTH),
    ]) {
      const result = validateImageUrlSyntax(raw);
      expect(result.ok, raw).toBe(false);
    }
  });

  it('refuse localhost, les domaines locaux, les métadonnées cloud et les IP privées/boucles/link-local', () => {
    const blocked = [
      'http://localhost/image.png',
      'http://LOCALHOST./image.png',
      'http://app.localhost/image.png',
      'http://service.local/image.png',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://127.0.0.1/image.png',
      'http://127.10.20.30/image.png',
      'http://10.0.0.1/image.png',
      'http://172.16.0.1/image.png',
      'http://192.168.1.10/image.png',
      'http://100.64.0.1/image.png',
      'http://0.0.0.0/image.png',
      'http://2130706433/image.png',
      'http://0x7f000001/image.png',
      'http://[::1]/image.png',
      'http://[::ffff:127.0.0.1]/image.png',
      'http://[fc00::1]/image.png',
      'http://[fe80::1]/image.png',
      'http://[::]/image.png',
    ];
    for (const raw of blocked) {
      const result = validateImageUrlSyntax(raw);
      expect(result.ok, raw).toBe(false);
      if (!result.ok) expect(['blocked_url', 'invalid_url']).toContain(result.reason);
    }
  });

  it('classe les IP et hostnames dangereux', () => {
    expect(isBlockedIp('127.0.0.1')).toBe(true);
    expect(isBlockedIp('93.184.216.34')).toBe(false);
    expect(isBlockedIp('::1')).toBe(true);
    expect(isBlockedIp('::ffff:10.0.0.1')).toBe(true);
    expect(isBlockedIp('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
    expect(isBlockedIp('pas-une-ip')).toBe(true);
    expect(isBlockedHostname('metadata.google.internal')).toBe(true);
    expect(isBlockedHostname('images.example.test')).toBe(false);
  });
});

describe('ImageResolver.resolveUrl — vérification réseau sûre', () => {
  it('accepte une image http(s) publique vérifiée avec les bons en-têtes', async () => {
    const fetchFn = vi.fn(async () => imageResponse());
    const lookupFn = publicLookup();
    const resolver = new ImageResolver({ fetchFn: fetchFn as unknown as typeof fetch, lookupFn });
    const result = await resolver.resolveUrl('https://images.test/clue.png');
    expect(result).toEqual({ ok: true, url: 'https://images.test/clue.png' });
    expect(lookupFn).toHaveBeenCalledWith('images.test');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const init = (fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.redirect).toBe('manual');
    expect(init.method).toBe('GET');
    expect((init.headers as Record<string, string>).accept).toBe('image/*');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('refuse une IP privée sans lancer de requête réseau', async () => {
    const fetchFn = vi.fn(async () => imageResponse());
    const resolver = new ImageResolver({
      fetchFn: fetchFn as unknown as typeof fetch,
      lookupFn: publicLookup(),
    });
    const result = await resolver.resolveUrl('http://192.168.0.10/clue.png');
    expect(result).toMatchObject({ ok: false, reason: 'blocked_url' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('refuse un hôte public qui résout vers une adresse privée (DNS rebinding)', async () => {
    const fetchFn = vi.fn(async () => imageResponse());
    const lookupFn = publicLookup({ 'rebind.test': [{ address: '127.0.0.1' }] });
    const resolver = new ImageResolver({
      fetchFn: fetchFn as unknown as typeof fetch,
      lookupFn,
    });
    const result = await resolver.resolveUrl('https://rebind.test/clue.png');
    expect(result).toMatchObject({ ok: false, reason: 'blocked_url' });
    expect(String((result as { detail: string }).detail)).toMatch(/privée|réservée/);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('refuse quand la résolution DNS échoue', async () => {
    const fetchFn = vi.fn(async () => imageResponse());
    const lookupFn = vi.fn(async () => {
      throw new Error('ENOTFOUND');
    });
    const resolver = new ImageResolver({
      fetchFn: fetchFn as unknown as typeof fetch,
      lookupFn,
    });
    const result = await resolver.resolveUrl('https://unknown.test/clue.png');
    expect(result).toMatchObject({ ok: false, reason: 'unreachable' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('revalide les redirections et refuse une redirection vers une IP privée ou un hôte privé', async () => {
    const fetchFn = vi.fn(async () => {
      return new Response(null, {
        status: 302,
        headers: { location: 'http://internal.test/secret.png' },
      });
    });
    const lookupFn = publicLookup({ 'internal.test': [{ address: '10.0.0.8' }] });
    const resolver = new ImageResolver({
      fetchFn: fetchFn as unknown as typeof fetch,
      lookupFn,
    });
    const result = await resolver.resolveUrl('https://public.test/redirect.png');
    expect(result).toMatchObject({ ok: false, reason: 'blocked_url' });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(lookupFn).toHaveBeenCalledWith('public.test');
    expect(lookupFn).toHaveBeenCalledWith('internal.test');

    const toMetadata = vi.fn(async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data/' },
      }),
    );
    const resolver2 = new ImageResolver({
      fetchFn: toMetadata as unknown as typeof fetch,
      lookupFn: publicLookup(),
    });
    const metadataResult = await resolver2.resolveUrl('https://public.test/redirect.png');
    expect(metadataResult).toMatchObject({ ok: false, reason: 'blocked_url' });
    expect(toMetadata).toHaveBeenCalledTimes(1);
  });

  it('suit une redirection publique sûre puis vérifie l’image finale', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, { status: 301, headers: { location: 'https://cdn.test/final.png' } }),
      )
      .mockResolvedValueOnce(imageResponse());
    const resolver = new ImageResolver({
      fetchFn: fetchFn as unknown as typeof fetch,
      lookupFn: publicLookup(),
    });
    const result = await resolver.resolveUrl('https://images.test/redirect');
    expect(result).toEqual({ ok: true, url: 'https://cdn.test/final.png' });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('borne le nombre de redirections', async () => {
    const fetchFn = vi.fn(async () =>
      new Response(null, { status: 302, headers: { location: 'https://images.test/again' } }),
    );
    const resolver = new ImageResolver({
      fetchFn: fetchFn as unknown as typeof fetch,
      lookupFn: publicLookup(),
      maxRedirects: 1,
    });
    const result = await resolver.resolveUrl('https://images.test/start');
    expect(result).toMatchObject({ ok: false, reason: 'unreachable' });
    expect(String((result as { detail: string }).detail)).toMatch(/redirections/);
  });

  it('refuse une ressource non image, un SVG, une erreur HTTP, un contenu trop lourd et un timeout', async () => {
    const resolverFor = (response: Response) =>
      new ImageResolver({
        fetchFn: vi.fn(async () => response) as unknown as typeof fetch,
        lookupFn: publicLookup(),
        timeoutMs: 1000,
      });

    expect(await resolverFor(imageResponse(PNG_BYTES, 'text/html')).resolveUrl('https://img.test/a')).toMatchObject({
      ok: false,
      reason: 'not_image',
    });
    expect(await resolverFor(imageResponse(PNG_BYTES, 'image/svg+xml')).resolveUrl('https://img.test/a')).toMatchObject({
      ok: false,
      reason: 'not_image',
    });
    expect(await resolverFor(imageResponse(PNG_BYTES, 'image/png', 404)).resolveUrl('https://img.test/a')).toMatchObject({
      ok: false,
      reason: 'unreachable',
    });

    const tooLargeHeader = new Response(PNG_BYTES, {
      status: 200,
      headers: { 'content-type': 'image/png', 'content-length': '9999999' },
    });
    expect(await resolverFor(tooLargeHeader).resolveUrl('https://img.test/a')).toMatchObject({
      ok: false,
      reason: 'too_large',
    });

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(20));
        controller.close();
      },
    });
    const tooLargeStream = new Response(stream, {
      status: 200,
      headers: { 'content-type': 'image/png' },
    });
    const sizeResolver = new ImageResolver({
      fetchFn: vi.fn(async () => tooLargeStream) as unknown as typeof fetch,
      lookupFn: publicLookup(),
      maxBytes: 4,
    });
    expect(await sizeResolver.resolveUrl('https://img.test/a')).toMatchObject({
      ok: false,
      reason: 'too_large',
    });

    const hanging = vi.fn((_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }),
    );
    const timeoutResolver = new ImageResolver({
      fetchFn: hanging as unknown as typeof fetch,
      lookupFn: publicLookup(),
      timeoutMs: 15,
    });
    expect(await timeoutResolver.resolveUrl('https://img.test/slow.png')).toMatchObject({
      ok: false,
      reason: 'timeout',
    });
  });
});

describe('ImageResolver.search — Wikimedia Commons puis Openverse', () => {
  it('résout une requête via Wikimedia Commons (sans clé) et vérifie l’image', async () => {
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('commons.wikimedia.org')) {
        expect(url).toContain('gsrsearch=Tour+Eiffel');
        return jsonResponse({
          query: {
            pages: {
              42: {
                imageinfo: [
                  { mime: 'image/jpeg', thumburl: 'https://cdn.test/eiffel.jpg' },
                ],
              },
            },
          },
        });
      }
      if (url === 'https://cdn.test/eiffel.jpg') return imageResponse(PNG_BYTES, 'image/jpeg');
      throw new Error(`URL inattendue : ${url}`);
    });
    const resolver = new ImageResolver({
      fetchFn: fetchFn as unknown as typeof fetch,
      lookupFn: publicLookup(),
    });
    const result = await resolver.search('Tour Eiffel');
    expect(result).toEqual({ ok: true, url: 'https://cdn.test/eiffel.jpg' });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('bascule sur Openverse si Wikimedia ne renvoie rien ou échoue, en ignorant les SVG', async () => {
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('commons.wikimedia.org')) {
        return jsonResponse({
          query: {
            pages: {
              1: { imageinfo: [{ mime: 'image/svg+xml', thumburl: 'https://cdn.test/logo.svg' }] },
            },
          },
        });
      }
      if (url.includes('api.openverse.org')) {
        expect(url).toContain('q=Paris');
        return jsonResponse({
          results: [
            { url: 'https://cdn.test/bad.svg' },
            { url: 'https://cdn.test/paris.png' },
          ],
        });
      }
      if (url === 'https://cdn.test/paris.png') return imageResponse();
      if (url === 'https://cdn.test/bad.svg') return imageResponse(PNG_BYTES, 'image/svg+xml');
      throw new Error(`URL inattendue : ${url}`);
    });
    const resolver = new ImageResolver({
      fetchFn: fetchFn as unknown as typeof fetch,
      lookupFn: publicLookup(),
    });
    const result = await resolver.search('Paris');
    expect(result).toEqual({ ok: true, url: 'https://cdn.test/paris.png' });
  });

  it('renvoie no_result quand aucun fournisseur ne trouve d’image sûre', async () => {
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('commons.wikimedia.org')) return jsonResponse({ query: { pages: {} } });
      if (url.includes('api.openverse.org')) return jsonResponse({ results: [] });
      throw new Error(`URL inattendue : ${url}`);
    });
    const resolver = new ImageResolver({
      fetchFn: fetchFn as unknown as typeof fetch,
      lookupFn: publicLookup(),
    });
    expect(await resolver.search('introuvable')).toMatchObject({ ok: false, reason: 'no_result' });
    expect(await resolver.search('x')).toMatchObject({ ok: false, reason: 'invalid_url' });
  });

  it('utilise la recherche en repli si l’URL directe est inaccessible', async () => {
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === 'https://cdn.test/missing.png') {
        return new Response('nope', { status: 404, headers: { 'content-type': 'text/plain' } });
      }
      if (url.includes('commons.wikimedia.org')) {
        return jsonResponse({
          query: { pages: { 1: { imageinfo: [{ mime: 'image/png', url: 'https://cdn.test/fallback.png' }] } } },
        });
      }
      if (url === 'https://cdn.test/fallback.png') return imageResponse();
      throw new Error(`URL inattendue : ${url}`);
    });
    const resolver = new ImageResolver({
      fetchFn: fetchFn as unknown as typeof fetch,
      lookupFn: publicLookup(),
    });
    const result = await resolver.resolve({
      url: 'https://cdn.test/missing.png',
      query: 'Tour Eiffel',
    });
    expect(result).toEqual({ ok: true, url: 'https://cdn.test/fallback.png' });
  });
});

describe('ImageResolver.search — fiabilisation (429, variantes, repli, cache)', () => {
  it('réessaie après HTTP 429 en respectant Retry-After puis réussit', async () => {
    const sleeps: number[] = [];
    let searchAttempts = 0;
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('commons.wikimedia.org')) {
        searchAttempts += 1;
        if (searchAttempts === 1) {
          return new Response('too many requests', {
            status: 429,
            headers: { 'content-type': 'text/plain', 'retry-after': '2' },
          });
        }
        return jsonResponse({
          query: {
            pages: {
              1: { imageinfo: [{ mime: 'image/jpeg', thumburl: 'https://cdn.test/retry.jpg' }] },
            },
          },
        });
      }
      if (url === 'https://cdn.test/retry.jpg') return imageResponse(PNG_BYTES, 'image/jpeg');
      throw new Error(`URL inattendue : ${url}`);
    });
    const resolver = new ImageResolver({
      fetchFn: fetchFn as unknown as typeof fetch,
      lookupFn: publicLookup(),
      searchIntervalMs: 0,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
      nowFn: () => 1_000_000,
      retryBaseDelayMs: 250,
    });
    const result = await resolver.search('Terminator');
    expect(result).toEqual({ ok: true, url: 'https://cdn.test/retry.jpg' });
    expect(searchAttempts).toBe(2);
    expect(sleeps).toEqual([2000]);
  });

  it('réessaie une image HTTP 429 avec Retry-After avant de réussir', async () => {
    const sleeps: number[] = [];
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('limited', {
          status: 429,
          headers: { 'content-type': 'text/plain', 'retry-after': '1' },
        }),
      )
      .mockResolvedValueOnce(imageResponse());
    const resolver = new ImageResolver({
      fetchFn: fetchFn as unknown as typeof fetch,
      lookupFn: publicLookup(),
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
      nowFn: () => 1_000_000,
    });
    const result = await resolver.resolveUrl('https://images.test/limited.png');
    expect(result).toEqual({ ok: true, url: 'https://images.test/limited.png' });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([1000]);
  });

  it('réessaie une erreur CirrusSearch « too busy » renvoyée en HTTP 200', async () => {
    let searchAttempts = 0;
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('commons.wikimedia.org')) {
        searchAttempts += 1;
        if (searchAttempts === 1) {
          return jsonResponse({
            error: {
              code: 'cirrussearch-too-busy-error',
              info: 'Search is currently too busy. Please try again later.',
            },
          });
        }
        return jsonResponse({
          query: {
            pages: {
              1: { imageinfo: [{ mime: 'image/jpeg', thumburl: 'https://cdn.test/busy.jpg' }] },
            },
          },
        });
      }
      if (url === 'https://cdn.test/busy.jpg') return imageResponse(PNG_BYTES, 'image/jpeg');
      throw new Error(`URL inattendue : ${url}`);
    });
    const resolver = new ImageResolver({
      fetchFn: fetchFn as unknown as typeof fetch,
      lookupFn: publicLookup(),
      searchIntervalMs: 0,
      retryBaseDelayMs: 0,
      sleepFn: async () => {},
    });
    const result = await resolver.search('Terminator');
    expect(result).toEqual({ ok: true, url: 'https://cdn.test/busy.jpg' });
    expect(searchAttempts).toBe(2);
  });

  it('construit des variantes title+director → title seul → requête simplifiée (film)', () => {
    const queries = buildImageSearchQueries('Terminator James Cameron', {
      title: 'Terminator',
    });
    expect(queries.slice(0, 3)).toEqual([
      'Terminator James Cameron',
      'Terminator',
      'Terminator film',
    ]);
    const tron = buildImageSearchQueries("Tron : L'héritage Joseph Kosinski", {
      title: "Tron : L'héritage",
    });
    expect(tron).toContain("Tron : L'héritage");
    expect(tron).toContain("Tron L'héritage");
    expect(tron.some((q) => /film$/i.test(q))).toBe(true);
    // Sans indice de titre, la variante simplifiée retire la ponctuation et le réalisateur.
    const direct = buildImageSearchQueries("Tron : L'héritage Joseph Kosinski");
    expect(direct).toContain("Tron L'héritage Joseph Kosinski");
    expect(direct).toContain("Tron L'héritage");
    expect(direct).toContain("Tron L'héritage film");
  });

  it('essaie la requête du LLM, puis le titre seul, puis « titre film » avant de trouver', async () => {
    const searched: string[] = [];
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('commons.wikimedia.org')) {
        const parsed = new URL(url);
        searched.push(parsed.searchParams.get('gsrsearch') ?? '');
        // Le moteur Wikimedia combine les mots en AND : titre + réalisateur ne
        // trouve rien, le titre seul non plus ici, « Terminator film » trouve.
        if (searched.length < 3) return jsonResponse({ query: { pages: {} } });
        return jsonResponse({
          query: {
            pages: {
              1: { imageinfo: [{ mime: 'image/jpeg', thumburl: 'https://cdn.test/terminator.jpg' }] },
            },
          },
        });
      }
      if (url === 'https://cdn.test/terminator.jpg') return imageResponse(PNG_BYTES, 'image/jpeg');
      throw new Error(`URL inattendue : ${url}`);
    });
    const resolver = new ImageResolver({
      fetchFn: fetchFn as unknown as typeof fetch,
      lookupFn: publicLookup(),
      searchIntervalMs: 0,
      sleepFn: async () => {},
    });
    const result = await resolver.search('Terminator James Cameron', { title: 'Terminator' });
    expect(result).toEqual({ ok: true, url: 'https://cdn.test/terminator.jpg' });
    expect(searched).toEqual([
      'Terminator James Cameron filetype:bitmap',
      'Terminator filetype:bitmap',
      'Terminator film filetype:bitmap',
    ]);
  });

  it('bascule sur Openverse quand Wikimedia reste limité (429) et met Wikimedia en quarantaine', async () => {
    let commonsCalls = 0;
    let openverseCalls = 0;
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('commons.wikimedia.org')) {
        commonsCalls += 1;
        return new Response('busy', {
          status: 429,
          headers: { 'content-type': 'text/plain', 'retry-after': '1' },
        });
      }
      if (url.includes('api.openverse.org')) {
        openverseCalls += 1;
        return jsonResponse({
          results: [{ url: `https://cdn.test/openverse-${openverseCalls}.png` }],
        });
      }
      if (/^https:\/\/cdn\.test\/openverse-\d+\.png$/.test(url)) return imageResponse();
      throw new Error(`URL inattendue : ${url}`);
    });
    const resolver = new ImageResolver({
      fetchFn: fetchFn as unknown as typeof fetch,
      lookupFn: publicLookup(),
      searchIntervalMs: 0,
      sleepFn: async () => {},
      nowFn: () => 1_000_000,
      providerCooldownMs: 30_000,
    });
    const first = await resolver.search('Terminator James Cameron', { title: 'Terminator' });
    expect(first).toEqual({ ok: true, url: 'https://cdn.test/openverse-1.png' });
    expect(commonsCalls).toBe(3);
    expect(openverseCalls).toBe(1);

    // Pendant la quarantaine, Wikimedia n'est plus appelé du tout.
    const second = await resolver.search('Un autre film');
    expect(second.ok).toBe(true);
    expect(commonsCalls).toBe(3);
    expect(openverseCalls).toBe(2);
  });

  it('met en cache les succès et les échecs avec leur TTL respectif', async () => {
    let now = 1_000_000;
    let fetchCalls = 0;
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      fetchCalls += 1;
      if (url.includes('commons.wikimedia.org')) {
        return jsonResponse({
          query: {
            pages: {
              1: { imageinfo: [{ mime: 'image/jpeg', thumburl: 'https://cdn.test/cached.jpg' }] },
            },
          },
        });
      }
      if (url === 'https://cdn.test/cached.jpg') return imageResponse(PNG_BYTES, 'image/jpeg');
      throw new Error(`URL inattendue : ${url}`);
    });
    const resolver = new ImageResolver({
      fetchFn: fetchFn as unknown as typeof fetch,
      lookupFn: publicLookup(),
      searchIntervalMs: 0,
      sleepFn: async () => {},
      nowFn: () => now,
      cacheTtlMs: 1_000,
      failureCacheTtlMs: 500,
    });
    const first = await resolver.search('Cache test');
    expect(first.ok).toBe(true);
    expect(fetchCalls).toBe(2);
    const cached = await resolver.search('Cache test');
    expect(cached).toEqual(first);
    expect(fetchCalls).toBe(2);
    now += 1_100;
    const refreshed = await resolver.search('Cache test');
    expect(refreshed.ok).toBe(true);
    expect(fetchCalls).toBe(4);

    let failCalls = 0;
    const failingFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      failCalls += 1;
      if (url.includes('commons.wikimedia.org')) return jsonResponse({ query: { pages: {} } });
      if (url.includes('api.openverse.org')) return jsonResponse({ results: [] });
      throw new Error(`URL inattendue : ${url}`);
    });
    const failingResolver = new ImageResolver({
      fetchFn: failingFetch as unknown as typeof fetch,
      lookupFn: publicLookup(),
      searchIntervalMs: 0,
      sleepFn: async () => {},
      nowFn: () => now,
      failureCacheTtlMs: 500,
    });
    const miss1 = await failingResolver.search('Introuvable');
    expect(miss1).toMatchObject({ ok: false, reason: 'no_result' });
    const callsAfterMiss = failCalls;
    expect(callsAfterMiss).toBeGreaterThan(0);
    const missCached = await failingResolver.search('Introuvable');
    expect(missCached).toMatchObject({ ok: false, reason: 'no_result' });
    expect(failCalls).toBe(callsAfterMiss);
    now += 600;
    await failingResolver.search('Introuvable');
    expect(failCalls).toBeGreaterThan(callsAfterMiss);
  });

  it('borne les tentatives et les délais en cas de timeout répété', async () => {
    const sleeps: number[] = [];
    const hanging = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }),
    );
    const resolver = new ImageResolver({
      fetchFn: hanging as unknown as typeof fetch,
      lookupFn: publicLookup(),
      timeoutMs: 10,
      maxAttempts: 2,
      retryBaseDelayMs: 5,
      retryMaxDelayMs: 50,
      searchIntervalMs: 0,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
    });
    const result = await resolver.resolveUrl('https://images.test/slow.png');
    expect(result).toMatchObject({ ok: false, reason: 'timeout' });
    expect(hanging).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([5]);
  });
});
