import { describe, it, expect, vi } from 'vitest';
import {
  SuggestionService,
  SuggestionUnavailableError,
  buildSuggestions,
} from './suggestions';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const ITEMS = [
  { title: 'One More Time', artist: 'Daft Punk', album: 'Discovery' },
  { title: 'Harder, Better, Faster, Stronger', artist: 'Daft Punk', album: 'Discovery' },
  { title: 'Get Lucky', artist: 'Daft Punk', album: 'Random Access Memories' },
  { title: 'Around the World', artist: 'Daft Punk', album: 'Homework' },
  { title: 'One More Time (Karaoke Version)', artist: 'Karaoke Band', album: 'Karaoke Hits' },
  { title: 'One More Time', artist: 'Daft Punk', album: 'Discovery (Remastered)' },
];

describe('buildSuggestions', () => {
  it('propose des artistes dédupliqués, sans accents/casse, et filtre karaoké', () => {
    const out = buildSuggestions('daft', 'artist', ITEMS, 6);
    expect(out).toEqual([{ value: 'Daft Punk' }]);
  });

  it('propose des titres avec leur artiste et déduplique le catalogue', () => {
    const out = buildSuggestions('one more', 'title', ITEMS, 6);
    expect(out).toEqual([{ value: 'One More Time', artist: 'Daft Punk' }]);
  });

  it('trouve les titres par préfixes de tokens et ignore la valeur déjà tapée', () => {
    const out = buildSuggestions('daft punk', 'artist', ITEMS, 6);
    expect(out).toEqual([]);
    const titles = buildSuggestions('harder', 'title', ITEMS, 6);
    expect(titles[0]).toEqual({
      value: 'Harder, Better, Faster, Stronger',
      artist: 'Daft Punk',
    });
    const accent = buildSuggestions('edith', 'artist', [
      { title: 'La vie en rose', artist: 'Édith Piaf' },
    ], 6);
    expect(accent).toEqual([{ value: 'Édith Piaf' }]);
  });

  it('respecte la limite et les requêtes trop courtes', () => {
    expect(buildSuggestions('d', 'artist', ITEMS, 6)).toEqual([]);
    const many = Array.from({ length: 10 }, (_, i) => ({
      title: `Song ${i}`,
      artist: `Artist ${i}`,
    }));
    expect(buildSuggestions('song', 'title', many, 3)).toHaveLength(3);
  });
});

describe('SuggestionService', () => {
  it('interroge iTunes et renvoie des suggestions normalisées, sans appel réseau inutile', async () => {
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      expect(url).toContain('itunes.apple.com/search');
      expect(url).toContain('country=fr');
      return jsonResponse({
        results: [
          { kind: 'song', trackName: 'One More Time', artistName: 'Daft Punk', collectionName: 'Discovery' },
          { kind: 'song', trackName: 'Get Lucky', artistName: 'Daft Punk', collectionName: 'RAM' },
        ],
      });
    });
    let now = 1000;
    const service = new SuggestionService({
      fetchFn: fetchFn as unknown as typeof fetch,
      now: () => now,
    });
    const first = await service.suggest('Daft', 'artist');
    expect(first).toEqual([{ value: 'Daft Punk' }]);
    const second = await service.suggest('daft', 'artist');
    expect(second).toEqual([{ value: 'Daft Punk' }]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(String(fetchFn.mock.calls[0][0])).toContain('term=Daft');

    // Titre = même requête catalogue mais résultat différent (clé de cache par champ).
    const titles = await service.suggest('daft', 'title');
    expect(titles).toEqual([]);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(String(fetchFn.mock.calls[1][0])).toContain('term=daft');

    now += 6 * 60 * 1000;
    await service.suggest('Daft', 'artist');
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it('fusionne les requêtes identiques en vol', async () => {
    let resolveFetch: (r: Response) => void = () => {};
    const fetchFn = vi.fn(
      () => new Promise<Response>((resolve) => { resolveFetch = resolve; }),
    );
    const service = new SuggestionService({ fetchFn: fetchFn as unknown as typeof fetch });
    const p1 = service.suggest('Que', 'artist');
    const p2 = service.suggest('que', 'artist');
    await Promise.resolve();
    resolveFetch(jsonResponse({
      results: [{ kind: 'song', trackName: 'Bohemian Rhapsody', artistName: 'Queen' }],
    }));
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual([{ value: 'Queen' }]);
    expect(r2).toEqual([{ value: 'Queen' }]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('bascule sur Deezer quand iTunes échoue, et expose une erreur si les deux échouent', async () => {
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('itunes.apple.com')) return jsonResponse({}, 503);
      return jsonResponse({
        data: [
          { title: 'La vie en rose', artist: { name: 'Édith Piaf' }, album: { title: 'Édith Piaf' } },
        ],
      });
    });
    const service = new SuggestionService({ fetchFn: fetchFn as unknown as typeof fetch });
    const out = await service.suggest('piaf', 'artist');
    expect(out).toEqual([{ value: 'Édith Piaf' }]);

    const failing = vi.fn(async () => jsonResponse({}, 500));
    const downService = new SuggestionService({ fetchFn: failing as unknown as typeof fetch });
    await expect(downService.suggest('queen', 'artist')).rejects.toBeInstanceOf(
      SuggestionUnavailableError,
    );
  });

  it('reste silencieux (liste vide) si iTunes répond vide et Deezer échoue', async () => {
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('itunes.apple.com')) return jsonResponse({ results: [] });
      throw new Error('network');
    });
    const service = new SuggestionService({ fetchFn: fetchFn as unknown as typeof fetch });
    await expect(service.suggest('zzzz', 'title')).resolves.toEqual([]);
  });

  it('ne déclenche aucune requête sous 2 caractères', async () => {
    const fetchFn = vi.fn();
    const service = new SuggestionService({ fetchFn: fetchFn as unknown as typeof fetch });
    await expect(service.suggest('a', 'artist')).resolves.toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
