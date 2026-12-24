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
