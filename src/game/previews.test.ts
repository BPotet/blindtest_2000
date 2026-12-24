import { describe, it, expect, vi } from 'vitest';
import {
  PreviewService,
  PreviewUnavailableError,
  normalizePreviewText,
  parsePreviewExpiry,
  isPreviewRound,
  refreshRoundPreview,
  hydrateQuizPreviews,
} from './previews';
import type { Quiz, Round } from '../types';
import lornaItunesFixture from './fixtures/lorna-itunes-search.json';
import lornaDeezerFixture from './fixtures/lorna-deezer-search.json';
import deezerQuotaErrorFixture from './fixtures/deezer-quota-error.json';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function itunesTrack(overrides: Record<string, unknown> = {}) {
  return {
    wrapperType: 'track',
    kind: 'song',
    trackId: 123,
    trackName: 'Bohemian Rhapsody',
    artistName: 'Queen',
    collectionName: 'A Night At The Opera',
    artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/abc/100x100bb.jpg',
    previewUrl: 'https://audio-ssl.itunes.apple.com/preview.m4a',
    trackTimeMillis: 355000,
    ...overrides,
  };
}

function deezerTrack(overrides: Record<string, unknown> = {}) {
  const exp = 1_800_000_000;
  return {
    id: 4091937401,
    title: 'Bohemian Rhapsody',
    artist: { name: 'Queen' },
    album: { title: 'A Night At The Opera', cover_medium: 'https://cdn-images.dzcdn.net/cover.jpg' },
    duration: 354,
    preview: `https://cdnt-preview.dzcdn.net/api/1/track.mp3?hdnea=exp=${exp}~acl=/api/1/*~hmac=abc`,
    ...overrides,
  };
}

const BASE_ROUND: Round = {
  id: 'r1',
  youtubeId: '',
  startSeconds: 0,
  durationSeconds: 20,
  question: 'Quel est ce morceau ?',
  options: ['Queen', 'ABBA'],
  correctIndex: 0,
  answerLabel: 'Queen — Bohemian Rhapsody',
};

describe('normalizePreviewText', () => {
  it('retire accents, ponctuation et met en minuscules', () => {
    expect(normalizePreviewText('Édith Piaf — La Vie en Rose!')).toBe('edith piaf la vie en rose');
    expect(normalizePreviewText("A Cruel Angel's Thesis")).toBe('a cruel angel s thesis');
    expect(normalizePreviewText('Simon & Garfunkel')).toBe('simon and garfunkel');
  });
});

describe('parsePreviewExpiry', () => {
  it('extrait le timestamp exp des URLs Deezer', () => {
    const url = 'https://cdnt-preview.dzcdn.net/x.mp3?hdnea=exp=1797965113~acl=/api/1/*~hmac=abc';
    expect(parsePreviewExpiry(url)).toBe(1797965113 * 1000);
  });

  it('renvoie null sans expiration ou pour une URL invalide', () => {
    expect(parsePreviewExpiry('https://example.com/a.mp3')).toBeNull();
    expect(parsePreviewExpiry(undefined)).toBeNull();
    expect(parsePreviewExpiry('https://example.com/a.mp3?hdnea=exp=abc')).toBeNull();
  });
});

describe('isPreviewRound', () => {
  it('reconnaît une manche preview explicite ou legacy (provider + id)', () => {
    expect(isPreviewRound({ audioSource: 'preview', previewProvider: 'itunes', previewProviderId: '1' })).toBe(true);
    expect(isPreviewRound({ previewProvider: 'deezer', previewProviderId: '2' })).toBe(true);
    expect(isPreviewRound({ audioSource: 'youtube' })).toBe(false);
    expect(isPreviewRound({ audioSource: 'preview' })).toBe(false);
  });
});

describe('PreviewService.search', () => {
  it('renvoie les résultats iTunes normalisés (artwork 300, durée en s, provider)', async () => {
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      expect(url).toContain('itunes.apple.com/search');
      expect(url).toContain('term=Queen%20Bohemian%20Rhapsody');
      expect(url).toContain('country=fr');
      return jsonResponse({ results: [itunesTrack()] });
    });
    const service = new PreviewService({ fetchFn: fetchFn as unknown as typeof fetch, now: () => 1000 });
    const results = await service.search('Queen Bohemian Rhapsody');
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      provider: 'itunes',
      providerId: '123',
      title: 'Bohemian Rhapsody',
      artist: 'Queen',
      previewUrl: 'https://audio-ssl.itunes.apple.com/preview.m4a',
      artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/abc/300x300bb.jpg',
      duration: 355,
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('filtre covers/karaoké/8-bit et classe les correspondances pertinentes en tête', async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({
        results: [
          itunesTrack({
            trackId: 1,
            trackName: 'Megalovania',
            artistName: 'Game & Sound',
            collectionName: 'UNDERTALE Cover Collection',
          }),
          itunesTrack({
            trackId: 2,
            trackName: 'Megalovania',
            artistName: 'Runotek',
            collectionName: 'Megalovania (Remix)',
          }),
          itunesTrack({
            trackId: 3,
            trackName: 'Megalovania (8-Bit Version)',
            artistName: '8 Bit Tunes',
          }),
          itunesTrack({
            trackId: 4,
            trackName: 'Megalovania',
            artistName: 'Toby Fox',
            collectionName: 'Undertale Soundtrack',
          }),
        ],
      }),
    );
    const service = new PreviewService({ fetchFn: fetchFn as unknown as typeof fetch });
    const results = await service.search('Undertale Megalovania Toby Fox');
    expect(results[0].providerId).toBe('4');
    expect(results.map((r) => r.providerId)).not.toContain('1');
    expect(results.map((r) => r.providerId)).not.toContain('2');
    expect(results.map((r) => r.providerId)).not.toContain('3');
  });

  it('retombe sur Deezer quand iTunes échoue', async () => {
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('itunes.apple.com')) return jsonResponse({ error: 'nope' }, 503);
      expect(url).toContain('api.deezer.com/search');
      return jsonResponse({ data: [deezerTrack()] });
    });
    const service = new PreviewService({ fetchFn: fetchFn as unknown as typeof fetch });
    const results = await service.search('Queen Bohemian Rhapsody');
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      provider: 'deezer',
      providerId: '4091937401',
      title: 'Bohemian Rhapsody',
      artist: 'Queen',
      artworkUrl: 'https://cdn-images.dzcdn.net/cover.jpg',
      duration: 354,
    });
    expect(results[0].previewUrl).toContain('cdnt-preview.dzcdn.net');
  });

  it('retombe sur Deezer quand iTunes ne renvoie que des résultats vides/filtrés', async () => {
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      if (String(input).includes('itunes.apple.com')) {
        return jsonResponse({
          results: [itunesTrack({ trackName: 'Karaoke Bohemian Rhapsody', artistName: 'Karaoke Hits' })],
        });
      }
      return jsonResponse({ data: [deezerTrack()] });
    });
    const service = new PreviewService({ fetchFn: fetchFn as unknown as typeof fetch });
    const results = await service.search('Queen Bohemian Rhapsody');
    expect(results[0].provider).toBe('deezer');
  });

  it('lève PreviewUnavailableError si les deux fournisseurs échouent', async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ error: 'down' }, 500));
    const service = new PreviewService({ fetchFn: fetchFn as unknown as typeof fetch });
    await expect(service.search('Queen')).rejects.toBeInstanceOf(PreviewUnavailableError);
  });

  it('renvoie [] si les deux fournisseurs répondent sans résultat', async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ results: [], data: [] }));
    const service = new PreviewService({ fetchFn: fetchFn as unknown as typeof fetch });
    await expect(service.search('zzzzzz')).resolves.toEqual([]);
  });

  it('met les recherches en cache (même requête normalisée)', async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ results: [itunesTrack()] }));
    const service = new PreviewService({ fetchFn: fetchFn as unknown as typeof fetch, now: () => 10_000, cacheTtlMs: 60_000 });
    await service.search('Queen Bohemian Rhapsody');
    await service.search('  queen   bohemian rhapsody ');
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('respecte la limite demandée et renvoie [] pour une requête trop courte', async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({
        results: [
          itunesTrack({ trackId: 1, trackName: 'Song A', artistName: 'Artist A' }),
          itunesTrack({ trackId: 2, trackName: 'Song B', artistName: 'Artist B' }),
        ],
      }),
    );
    const service = new PreviewService({ fetchFn: fetchFn as unknown as typeof fetch });
    expect(await service.search('a')).toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
    const results = await service.search('Song', 1);
    expect(results).toHaveLength(1);
  });

  it('propage les métadonnées catalogue iTunes (album, genre, année)', async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({
        results: [
          itunesTrack({
            primaryGenreName: 'Rock',
            releaseDate: '1975-10-31T07:00:00Z',
          }),
        ],
      }),
    );
    const service = new PreviewService({ fetchFn: fetchFn as unknown as typeof fetch });
    const [first] = await service.search('Queen Bohemian Rhapsody');
    expect(first).toMatchObject({
      provider: 'itunes',
      album: 'A Night At The Opera',
      genre: 'Rock',
      year: 1975,
    });
  });

  it('propage l année Deezer et omet les métadonnées absentes ou invalides', async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({
        data: [
          deezerTrack({ release_date: '1999-05-04' }),
          deezerTrack({ id: 2, release_date: 'inconnue' }),
        ],
      }),
    );
    const service = new PreviewService({ fetchFn: fetchFn as unknown as typeof fetch });
    const results = await service.search('Song', 2, { provider: 'deezer' });
    expect(results[0]).toMatchObject({ provider: 'deezer', year: 1999 });
    expect(results[0].genre).toBeUndefined();
    expect(results[1].year).toBeUndefined();
  });

  it('force un fournisseur précis sans tenter l autre', async () => {
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      expect(url).toContain('api.deezer.com/search');
      expect(url).not.toContain('itunes.apple.com');
      return jsonResponse({ data: [deezerTrack()] });
    });
    const service = new PreviewService({ fetchFn: fetchFn as unknown as typeof fetch });
    const results = await service.search('Queen Bohemian Rhapsody', 5, { provider: 'deezer' });
    expect(results).toHaveLength(1);
    expect(results[0].provider).toBe('deezer');
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('force iTunes seul sans repli Deezer', async () => {
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      expect(String(input)).toContain('itunes.apple.com/search');
      return jsonResponse({ results: [] });
    });
    const service = new PreviewService({ fetchFn: fetchFn as unknown as typeof fetch });
    await expect(service.search('Queen Bohemian Rhapsody', 5, { provider: 'itunes' })).resolves.toEqual([]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('demande jusqu’à 25 résultats musicaux iTunes (media=music) et plafonne au-delà', async () => {
    const fetchUrls: string[] = [];
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      fetchUrls.push(url.toString());
      const idx = fetchUrls.length;
      return jsonResponse({
        results: Array.from({ length: 25 }, (_, i) =>
          itunesTrack({
            trackId: 1000 * idx + i,
            trackName: `Titre ${i}`,
            artistName: 'Artiste',
            previewUrl: `https://audio.test/${idx}-${i}.m4a`,
          }),
        ),
      });
    });
    const service = new PreviewService({ fetchFn: fetchFn as unknown as typeof fetch });
    const results = await service.search('Titre', 25);
    expect(results).toHaveLength(25);
    const firstUrl = new URL(fetchUrls[0]);
    expect(firstUrl.searchParams.get('entity')).toBe('song');
    expect(firstUrl.searchParams.get('media')).toBe('music');
    expect(firstUrl.searchParams.get('limit')).toBe('25');
    await expect(service.search('Titre 2', 99)).resolves.toHaveLength(25);
    const secondUrl = new URL(fetchUrls[1]);
    expect(secondUrl.searchParams.get('limit')).toBe('25');

    // Le défaut public reste 8 résultats.
    const defaultFetch = vi.fn(async () =>
      jsonResponse({
        results: Array.from({ length: 25 }, (_, i) =>
          itunesTrack({
            trackId: i,
            trackName: `Morceau ${i}`,
            artistName: 'Artiste',
            previewUrl: `https://audio.test/${i}.m4a`,
          }),
        ),
      }),
    );
    const defaultService = new PreviewService({
      fetchFn: defaultFetch as unknown as typeof fetch,
    });
    await expect(defaultService.search('Morceau')).resolves.toHaveLength(8);
  });

  it('propage les contributeurs Deezer quand la réponse de recherche les fournit', async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({
        data: [
          deezerTrack({
            contributors: [{ name: 'Kofs' }, { name: 'Jul' }, { name: '' }, null],
          }),
        ],
      }),
    );
    const service = new PreviewService({ fetchFn: fetchFn as unknown as typeof fetch });
    const [first] = await service.search('Bande organisée', 2, { provider: 'deezer' });
    expect(first.contributors).toEqual(['Kofs', 'Jul']);
  });

  it('bascule sur Deezer quand les résultats iTunes non vides ne couvrent pas la requête (Lorna Shore / To the Hellfire)', async () => {
    const calls: string[] = [];
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('itunes.apple.com/search')) return jsonResponse(lornaItunesFixture);
      if (url.includes('api.deezer.com/search')) return jsonResponse(lornaDeezerFixture);
      throw new Error(`URL inattendue : ${url}`);
    });
    const service = new PreviewService({
      fetchFn: fetchFn as unknown as typeof fetch,
      deezerMinIntervalMs: 0,
    });
    const results = await service.search('To the Hellfire Lorna Shore', 8);
    expect(results[0]).toMatchObject({
      provider: 'deezer',
      providerId: '1378703412',
      title: 'To the Hellfire',
      artist: 'Lorna Shore',
    });
    expect(results[0].previewUrl).toContain('cdnt-preview.dzcdn.net');
    // Les covers iTunes restent disponibles dans la fusion, mais derrière le vrai titre.
    expect(results.some((result) => result.provider === 'itunes')).toBe(true);
    expect(calls.filter((url) => url.includes('itunes.apple.com/search'))).toHaveLength(1);
    expect(calls.filter((url) => url.includes('api.deezer.com/search'))).toHaveLength(1);
  });

  it('fusionne iTunes et Deezer en recherche éditeur (includeDeezer) même si iTunes a répondu', async () => {
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('itunes.apple.com/search')) {
        return jsonResponse({ results: [itunesTrack()] });
      }
      if (url.includes('api.deezer.com/search')) {
        return jsonResponse({ data: [deezerTrack({ id: 777 })] });
      }
      throw new Error(`URL inattendue : ${url}`);
    });
    const service = new PreviewService({
      fetchFn: fetchFn as unknown as typeof fetch,
      deezerMinIntervalMs: 0,
    });
    const results = await service.search('Queen Bohemian Rhapsody', 8, { includeDeezer: true });
    expect(results.map((result) => result.provider)).toEqual(['itunes', 'deezer']);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('retombe sur Deezer quand iTunes répond 403 sans réessayer iTunes', async () => {
    let itunesCalls = 0;
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('itunes.apple.com/search')) {
        itunesCalls += 1;
        return jsonResponse({ error: 'forbidden' }, 403);
      }
      if (url.includes('api.deezer.com/search')) return jsonResponse(lornaDeezerFixture);
      throw new Error(`URL inattendue : ${url}`);
    });
    const service = new PreviewService({
      fetchFn: fetchFn as unknown as typeof fetch,
      deezerMinIntervalMs: 0,
    });
    const results = await service.search('To the Hellfire Lorna Shore', 5);
    expect(itunesCalls).toBe(1);
    expect(results[0]).toMatchObject({
      provider: 'deezer',
      providerId: '1378703412',
      title: 'To the Hellfire',
      artist: 'Lorna Shore',
    });
  });

  it('réessaie Deezer sur erreur quota HTTP 200 (code 4) puis réussit', async () => {
    let deezerCalls = 0;
    const fetchFn = vi.fn(async () => {
      deezerCalls += 1;
      if (deezerCalls === 1) return jsonResponse(deezerQuotaErrorFixture, 200);
      return jsonResponse({ data: [deezerTrack()] });
    });
    const service = new PreviewService({
      fetchFn: fetchFn as unknown as typeof fetch,
      retryDelaysMs: [0],
      quotaRetryDelaysMs: [0],
      deezerMinIntervalMs: 0,
    });
    const results = await service.search('Queen Bohemian Rhapsody', 5, { provider: 'deezer' });
    expect(results[0]).toMatchObject({ provider: 'deezer', providerId: '4091937401' });
    expect(deezerCalls).toBe(2);
  });

  it('réessaie un HTTP 429 Deezer puis réussit', async () => {
    let deezerCalls = 0;
    const fetchFn = vi.fn(async () => {
      deezerCalls += 1;
      if (deezerCalls === 1) {
        return new Response(JSON.stringify({ error: { message: 'Too many requests' } }), {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '0' },
        });
      }
      return jsonResponse({ data: [deezerTrack()] });
    });
    const service = new PreviewService({
      fetchFn: fetchFn as unknown as typeof fetch,
      retryDelaysMs: [0],
      quotaRetryDelaysMs: [0],
      deezerMinIntervalMs: 0,
    });
    const results = await service.search('Queen Bohemian Rhapsody', 5, { provider: 'deezer' });
    expect(results[0].provider).toBe('deezer');
    expect(deezerCalls).toBe(2);
  });

  it('réessaie un 5xx transitoire iTunes puis renvoie les résultats', async () => {
    let itunesCalls = 0;
    const fetchFn = vi.fn(async () => {
      itunesCalls += 1;
      if (itunesCalls === 1) return jsonResponse({ error: 'down' }, 503);
      return jsonResponse({ results: [itunesTrack()] });
    });
    const service = new PreviewService({
      fetchFn: fetchFn as unknown as typeof fetch,
      retryDelaysMs: [0],
    });
    const results = await service.search('Queen Bohemian Rhapsody', 5, { provider: 'itunes' });
    expect(results[0]).toMatchObject({ provider: 'itunes', providerId: '123' });
    expect(itunesCalls).toBe(2);
  });

  it('expose statut HTTP, code fournisseur et vraie raison quand Deezer épuise son quota', async () => {
    const fetchFn = vi.fn(async () => jsonResponse(deezerQuotaErrorFixture, 200));
    const service = new PreviewService({
      fetchFn: fetchFn as unknown as typeof fetch,
      retryDelaysMs: [0],
      quotaRetryDelaysMs: [0, 0],
      deezerMinIntervalMs: 0,
    });
    let caught: unknown;
    try {
      await service.search('To the Hellfire', 5, { provider: 'deezer' });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(PreviewUnavailableError);
    const error = caught as PreviewUnavailableError;
    expect(error.message).toContain('Quota limit exceeded');
    expect(error.message).toContain('HTTP 200');
    expect(error.provider).toBe('deezer');
    expect(error.httpStatus).toBe(200);
    expect(error.providerCode).toBe(4);
    expect(error.retryable).toBe(true);
    expect(error.providerErrors?.[0]).toMatchObject({
      provider: 'deezer',
      httpStatus: 200,
      providerCode: 4,
    });
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it('n’utilise la requête Deezer structurée que si la recherche libre ne donne rien', async () => {
    const queries: string[] = [];
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      const q = url.searchParams.get('q') ?? '';
      queries.push(q);
      if (q.startsWith('track:')) return jsonResponse(lornaDeezerFixture);
      return jsonResponse({ data: [] });
    });
    const service = new PreviewService({
      fetchFn: fetchFn as unknown as typeof fetch,
      deezerMinIntervalMs: 0,
    });
    const results = await service.search('To the Hellfire Lorna Shore', 5, {
      provider: 'deezer',
      deezerStructuredQuery: 'track:"To the Hellfire" artist:"Lorna Shore"',
    });
    expect(queries).toEqual([
      'To the Hellfire Lorna Shore',
      'track:"To the Hellfire" artist:"Lorna Shore"',
    ]);
    expect(results[0]).toMatchObject({
      provider: 'deezer',
      providerId: '1378703412',
      title: 'To the Hellfire',
      artist: 'Lorna Shore',
    });
  });
});

describe('PreviewService.resolve — rafraîchissement Deezer', () => {
  it('résout un morceau Deezer par id', async () => {
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      expect(String(input)).toContain('api.deezer.com/track/4091937401');
      return jsonResponse(deezerTrack());
    });
    const service = new PreviewService({ fetchFn: fetchFn as unknown as typeof fetch });
    const result = await service.resolve('deezer', '4091937401');
    expect(result.providerId).toBe('4091937401');
    expect(result.previewUrl).toContain('hdnea=exp=');
  });

  it('re-résout une URL Deezer dont le jeton expire dans moins de 30 s', async () => {
    const nowSec = 1_800_000_000;
    let call = 0;
    const fetchFn = vi.fn(async () => {
      call += 1;
      return jsonResponse(deezerTrack({ preview: `https://cdnt-preview.dzcdn.net/t${call}.mp3?hdnea=exp=${nowSec + 60 * call}` }));
    });
    let now = nowSec * 1000;
    const service = new PreviewService({
      fetchFn: fetchFn as unknown as typeof fetch,
      now: () => now,
      cacheTtlMs: 60_000,
    });
    const first = await service.resolve('deezer', '4091937401');
    expect(first.previewUrl).toContain('/t1.mp3');
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // 45 s plus tard : l'URL 1 expire dans 15 s -> on re-résout.
    now += 45_000;
    const second = await service.resolve('deezer', '4091937401');
    expect(second.previewUrl).toContain('/t2.mp3');
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('résout un morceau iTunes par lookup', async () => {
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      expect(String(input)).toContain('itunes.apple.com/lookup?id=123');
      return jsonResponse({ results: [itunesTrack({ trackId: 123 })] });
    });
    const service = new PreviewService({ fetchFn: fetchFn as unknown as typeof fetch });
    const result = await service.resolve('itunes', '123');
    expect(result.provider).toBe('itunes');
    expect(result.previewUrl).toBe('https://audio-ssl.itunes.apple.com/preview.m4a');
  });
});

describe('PreviewService.lookupContributors', () => {
  it('lit le détail /track/{id}, déduplique artiste + contributeurs et met en cache', async () => {
    let calls = 0;
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      expect(url).toContain('api.deezer.com/track/777');
      calls += 1;
      return jsonResponse({
        ...deezerTrack({ id: 777, title: 'Bande organisée', artist: { name: 'Kofs' } }),
        contributors: [
          { name: 'Kofs' },
          { name: 'Jul' },
          { name: '  Jul  ' },
          { name: 'Naps' },
          { name: '' },
          null,
          'Soprano',
        ],
      });
    });
    let now = 10_000;
    const service = new PreviewService({
      fetchFn: fetchFn as unknown as typeof fetch,
      now: () => now,
      cacheTtlMs: 60_000,
    });
    await expect(service.lookupContributors('deezer', '777')).resolves.toEqual([
      'Kofs',
      'Jul',
      'Naps',
    ]);
    await expect(service.lookupContributors('deezer', '777')).resolves.toEqual([
      'Kofs',
      'Jul',
      'Naps',
    ]);
    expect(calls).toBe(1);
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // Expiration du cache : nouvel appel réseau.
    now += 60_001;
    await service.lookupContributors('deezer', '777');
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('ne fait aucun appel réseau pour iTunes ou un identifiant vide', async () => {
    const fetchFn = vi.fn();
    const service = new PreviewService({ fetchFn: fetchFn as unknown as typeof fetch });
    await expect(service.lookupContributors('itunes', '123')).resolves.toEqual([]);
    await expect(service.lookupContributors('deezer', ' ')).resolves.toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('laisse l’erreur du détail remonter (le résolveur l’ignore)', async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ error: 'down' }, 503));
    const service = new PreviewService({ fetchFn: fetchFn as unknown as typeof fetch });
    await expect(service.lookupContributors('deezer', '777')).rejects.toThrow(/deezer/);
  });
});

describe('refreshRoundPreview / hydrateQuizPreviews', () => {
  it('ne touche pas une manche YouTube', async () => {
    const fetchFn = vi.fn();
    const service = new PreviewService({ fetchFn: fetchFn as unknown as typeof fetch });
    const round: Round = { ...BASE_ROUND, youtubeId: 'dQw4w9WgXcQ' };
    const out = await refreshRoundPreview(round, service);
    expect(out.previewUrl).toBeUndefined();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('rafraîchit une manche Deezer même si une URL est stockée', async () => {
    const fetchFn = vi.fn(async () => jsonResponse(deezerTrack()));
    const service = new PreviewService({ fetchFn: fetchFn as unknown as typeof fetch });
    const round: Round = {
      ...BASE_ROUND,
      audioSource: 'preview',
      previewProvider: 'deezer',
      previewProviderId: '4091937401',
      previewUrl: 'https://old-expired',
    };
    const out = await refreshRoundPreview(round, service);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(out.previewUrl).toContain('hdnea=exp=');
    expect(out.artworkUrl).toBe('https://cdn-images.dzcdn.net/cover.jpg');
  });

  it('hydrate seulement les manches preview et renvoie une copie', async () => {
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      if (String(input).includes('/track/')) return jsonResponse(deezerTrack());
      return jsonResponse({ results: [itunesTrack()] });
    });
    const service = new PreviewService({ fetchFn: fetchFn as unknown as typeof fetch });
    const quiz: Quiz = {
      id: 'q1',
      title: 'Quiz',
      ownerId: 'u1',
      rounds: [
        { ...BASE_ROUND, id: 'r1', youtubeId: 'dQw4w9WgXcQ' },
        { ...BASE_ROUND, id: 'r2', audioSource: 'preview', previewProvider: 'itunes', previewProviderId: '123' },
        { ...BASE_ROUND, id: 'r3', audioSource: 'preview', previewProvider: 'deezer', previewProviderId: '4091937401' },
      ],
    };
    const hydrated = await hydrateQuizPreviews(quiz, service);
    expect(hydrated).not.toBe(quiz);
    expect(hydrated.rounds[0].previewUrl).toBeUndefined();
    expect(hydrated.rounds[1].previewUrl).toBe('https://audio-ssl.itunes.apple.com/preview.m4a');
    expect(hydrated.rounds[2].previewUrl).toContain('hdnea=exp=');
    // Les ids stables restent persistés.
    expect(hydrated.rounds[2].previewProviderId).toBe('4091937401');
  });

  it('conserve la manche si la résolution échoue (pas de crash)', async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ error: 'down' }, 500));
    const service = new PreviewService({ fetchFn: fetchFn as unknown as typeof fetch });
    const round: Round = {
      ...BASE_ROUND,
      audioSource: 'preview',
      previewProvider: 'deezer',
      previewProviderId: '4091937401',
    };
    const out = await refreshRoundPreview(round, service);
    expect(out.previewUrl).toBeUndefined();
  });
});
