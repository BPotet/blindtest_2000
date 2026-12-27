import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import { buildServer, type BuiltServer } from './server';
import { hashPassword, type AuthConfig } from './auth';
import { PreviewService } from './game/previews';

const ACCEPT_YOUTUBE = {
  async validate(videoId: string) {
    return { videoId, ok: true, verified: true, code: 'ok' as const, message: 'OK' };
  },
};

const authConfig: AuthConfig = {
  adminUsername: 'admin',
  adminPassword: 'admin',
  sessionSecret: 'secret-de-test',
  secureCookies: false,
};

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
    trackId: 111,
    trackName: 'Bohemian Rhapsody',
    artistName: 'Queen',
    collectionName: 'A Night At The Opera',
    artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/abc/100x100bb.jpg',
    previewUrl: 'https://audio-ssl.itunes.apple.com/preview.m4a',
    trackTimeMillis: 355000,
    primaryGenreName: 'Rock',
    releaseDate: '1975-10-31T07:00:00Z',
    ...overrides,
  };
}

function llmEnvelope(rounds: unknown[], title = 'Quiz IA') {
  return {
    choices: [
      {
        message: {
          content: JSON.stringify({ title, rounds }),
        },
      },
    ],
  };
}

function candidate(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Bohemian Rhapsody',
    artist: 'Queen',
    question: 'Quel est ce morceau ?',
    options: ['Bohemian Rhapsody', 'We Will Rock You', "Don't Stop Me Now", 'Under Pressure'],
    correctIndex: 0,
    answerLabel: 'Queen — Bohemian Rhapsody',
    ...overrides,
  };
}

const takeOnMe = candidate({
  title: 'Take On Me',
  artist: 'a-ha',
  options: ['Take On Me', 'The Sun Always Shines on T.V.', 'Hunting High and Low', 'Cry Wolf'],
  answerLabel: 'a-ha — Take On Me',
});

const unknownTrack = candidate({
  title: 'Morceau Introuvable',
  artist: 'Artiste Inconnu',
  options: ['Morceau Introuvable', 'A', 'B', 'C'],
  answerLabel: 'Artiste Inconnu — Morceau Introuvable',
});

function batchCandidate(i: number, overrides: Record<string, unknown> = {}) {
  return candidate({
    title: `Titre ${i}`,
    artist: `Artiste ${i}`,
    question: `Quel est le morceau ${i} ?`,
    options: [`Titre ${i}`, `Leurre A ${i}`, `Leurre B ${i}`, `Leurre C ${i}`],
    correctIndex: 0,
    answerLabel: `Artiste ${i} — Titre ${i}`,
    ...overrides,
  });
}

function imageCandidate(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Tour Eiffel',
    artist: 'Paris',
    question: 'Quel monument est représenté ?',
    options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
    correctIndex: 0,
    answerLabel: 'Paris — Tour Eiffel',
    imageUrl: 'https://images.test/clue.png',
    ...overrides,
  };
}

async function login(port: number): Promise<string> {
  const res = await fetch(`http://localhost:${port}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin' }),
  });
  return (/bt_session=[^;]+/.exec(res.headers.get('set-cookie') ?? '') ?? [''])[0];
}

describe('Génération IA — désactivée sans OPENAI_API_KEY', () => {
  let server: BuiltServer;
  let port: number;
  let cookie: string;

  beforeAll(async () => {
    server = buildServer({
    aiRng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE, authConfig, openAiApiKey: '' });
    await server.quizRepo.upsertUser('admin', hashPassword('admin'));
    await new Promise<void>((resolve) => server.httpServer.listen(0, resolve));
    port = (server.httpServer.address() as AddressInfo).port;
    cookie = await login(port);
  });

  afterAll(async () => {
    server.io.close();
    await new Promise<void>((resolve) => server.httpServer.close(() => resolve()));
  });

  it('expose aiGeneration:false via /api/me et la connexion, sans clé', async () => {
    const me = await fetch(`http://localhost:${port}/api/me`, { headers: { Cookie: cookie } });
    const meBody = (await me.json()) as Record<string, unknown>;
    expect(meBody.aiGeneration).toBe(false);
    expect(meBody.youtubeImport).toBe(false);
    expect(JSON.stringify(meBody)).not.toContain('OPENAI');

    const badRegister = await fetch(`http://localhost:${port}/api/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'disabledhost', password: 'motdepasse1' }),
    });
    expect(badRegister.status).toBe(201);
    const regBody = (await badRegister.json()) as Record<string, unknown>;
    expect(regBody.aiGeneration).toBe(false);

    const relogin = await fetch(`http://localhost:${port}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin' }),
    });
    expect(((await relogin.json()) as Record<string, unknown>).aiGeneration).toBe(false);
  });

  it('exige l authentification puis répond 503 avec un message clair', async () => {
    const unauth = await fetch(`http://localhost:${port}/api/quizzes/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme: 'Années 80' }),
    });
    expect(unauth.status).toBe(401);

    const res = await fetch(`http://localhost:${port}/api/quizzes/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ theme: 'Années 80' }),
    });
    expect(res.status).toBe(503);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toBe('ai_generation_disabled');
    expect(String(body.message)).toMatch(/OPENAI_API_KEY/);
  });
});

describe('Génération IA — rate limit', () => {
  let server: BuiltServer;
  let port: number;
  let cookie: string;

  beforeAll(async () => {
    server = buildServer({
    aiRng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE, authConfig, openAiApiKey: '' });
    await server.quizRepo.upsertUser('admin', hashPassword('admin'));
    await new Promise<void>((resolve) => server.httpServer.listen(0, resolve));
    port = (server.httpServer.address() as AddressInfo).port;
    cookie = await login(port);
  });

  afterAll(async () => {
    server.io.close();
    await new Promise<void>((resolve) => server.httpServer.close(() => resolve()));
  });

  it('limite les générations à 10 par minute et par IP', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i += 1) {
      const res = await fetch(`http://localhost:${port}/api/quizzes/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ theme: 'Années 80' }),
      });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(503));
    expect(statuses[10]).toBe(429);
  });
});

describe('Génération IA — serveur configuré', () => {
  let server: BuiltServer;
  let port: number;
  let cookie: string;
  let aiRng: () => number = () => 0.999999;
  let llmMode:
    | 'success'
    | 'unauthorized'
    | 'no_rounds'
    | 'image_success'
    | 'image_unavailable'
    | 'song_success'
    | 'song_only_reference'
    | 'batch_success'
    | 'partial_failure_auth';
  const llmFetch = vi.fn();
  let batchCallIndex = 0;
  let batchActive = 0;
  let batchMaxActive = 0;
  const youtubeSearch = vi.fn();
  const previewFetch = vi.fn();
  const imageFetch = vi.fn();
  const imageLookup = vi.fn();

  beforeAll(async () => {
    previewFetch.mockImplementation(async (input: string | URL | Request) => {
      const url = String(input);
      const decoded = decodeURIComponent(url);
      if (decoded.includes('itunes.apple.com/search')) {
        const lower = decoded.toLowerCase();
        if (lower.includes('bohemian')) return jsonResponse({ results: [itunesTrack()] });
        if (lower.includes('somebody to love')) {
          return jsonResponse({
            results: [
              itunesTrack({
                trackId: 222,
                trackName: 'Somebody To Love',
                artistName: 'Queen',
                previewUrl: 'https://audio-ssl.itunes.apple.com/somebody.m4a',
              }),
            ],
          });
        }
        return jsonResponse({ results: [] });
      }
      if (decoded.includes('deezer.com/search')) {
        return jsonResponse({ data: [] });
      }
      throw new Error(`URL de preview inattendue : ${url}`);
    });
    youtubeSearch.mockImplementation(async (query: string) => {
      if (query.toLowerCase().includes('take on me')) {
        return [{ videoId: 'djV11Xbc914', title: 'a-ha - Take On Me (Official Video)' }];
      }
      return [];
    });
    imageLookup.mockImplementation(async () => [{ address: '93.184.216.34', family: 4 }]);
    imageFetch.mockImplementation(async (input: string | URL | Request) => {
      if (String(input) === 'https://images.test/clue.png') {
        return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      throw new Error(`URL d'image inattendue : ${String(input)}`);
    });
    llmFetch.mockImplementation(async () => {
      if (llmMode === 'batch_success' || llmMode === 'partial_failure_auth') {
        const callIndex = batchCallIndex;
        batchCallIndex += 1;
        batchActive += 1;
        batchMaxActive = Math.max(batchMaxActive, batchActive);
        await new Promise((resolve) => setTimeout(resolve, 20));
        batchActive -= 1;
        if (llmMode === 'partial_failure_auth' && callIndex === 1) {
          return jsonResponse({ error: 'unauthorized' }, 401);
        }
        const start = callIndex * 15 + 1;
        return jsonResponse(
          llmEnvelope(
            Array.from({ length: 15 }, (_, idx) => batchCandidate(start + idx)),
            'Quiz long',
          ),
        );
      }
      if (llmMode === 'unauthorized') return jsonResponse({ error: 'unauthorized' }, 401);
      if (llmMode === 'no_rounds') return jsonResponse(llmEnvelope([unknownTrack]));
      if (llmMode === 'image_success') {
        return jsonResponse(llmEnvelope([imageCandidate()], 'Monuments de Paris'));
      }
      if (llmMode === 'image_unavailable') {
        return jsonResponse(
          llmEnvelope([imageCandidate({ imageUrl: 'http://127.0.0.1/secret.png' })], 'Monuments'),
        );
      }
      if (llmMode === 'song_success') {
        return jsonResponse(
          llmEnvelope(
            [
              candidate(),
              candidate({
                title: 'Somebody To Love',
                artist: 'Queen',
                options: ['Somebody To Love', 'We Will Rock You', "Don't Stop Me Now", 'Under Pressure'],
                answerLabel: 'Queen — Somebody To Love',
              }),
            ],
            'Spécial Queen',
          ),
        );
      }
      if (llmMode === 'song_only_reference') {
        return jsonResponse(llmEnvelope([candidate()], 'Spécial Queen'));
      }
      return jsonResponse(llmEnvelope([candidate(), takeOnMe]));
    });

    const previewService = new PreviewService({
      fetchFn: previewFetch as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    server = buildServer({
      aiRng: () => aiRng(),
    youtubeValidator: ACCEPT_YOUTUBE,
      authConfig,
      openAiApiKey: 'sk-test-ne-doit-pas-fuiter',
      openAiModel: 'gpt-test',
      openAiBaseUrl: 'https://llm.example/v1',
      llmFetch: llmFetch as unknown as typeof fetch,
      youtubeSearch,
      previewService,
      imageFetch: imageFetch as unknown as typeof fetch,
      imageLookup,
    });
    await server.quizRepo.upsertUser('admin', hashPassword('admin'));
    await new Promise<void>((resolve) => server.httpServer.listen(0, resolve));
    port = (server.httpServer.address() as AddressInfo).port;
    cookie = await login(port);
  });

  beforeEach(() => {
    llmMode = 'success';
    aiRng = () => 0.999999;
    batchCallIndex = 0;
    batchActive = 0;
    batchMaxActive = 0;
    llmFetch.mockClear();
    youtubeSearch.mockClear();
    previewFetch.mockClear();
    imageFetch.mockClear();
    imageLookup.mockClear();
  });

  afterAll(async () => {
    server.io.close();
    await new Promise<void>((resolve) => server.httpServer.close(() => resolve()));
  });

  const generate = (body: unknown, withCookie = true) =>
    fetch(`http://localhost:${port}/api/quizzes/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(withCookie ? { Cookie: cookie } : {}),
      },
      body: JSON.stringify(body),
    });

  it('indique aiGeneration:true via /api/me', async () => {
    const me = await fetch(`http://localhost:${port}/api/me`, { headers: { Cookie: cookie } });
    const body = (await me.json()) as Record<string, unknown>;
    expect(body.aiGeneration).toBe(true);
  });

  it('valide l entrée avant tout appel LLM (400)', async () => {
    const tooShort = await generate({ theme: 'x' });
    expect(tooShort.status).toBe(400);
    const tooLong = await generate({ theme: 'x'.repeat(301) });
    expect(tooLong.status).toBe(400);
    const badCount = await generate({ theme: 'Années 80', count: 101 });
    expect(badCount.status).toBe(400);
    const badDuration = await generate({ theme: 'Années 80', durationSeconds: 31 });
    expect(badDuration.status).toBe(400);
    const badMediaMode = await generate({ theme: 'Années 80', mediaMode: 'video' });
    expect(badMediaMode.status).toBe(400);
    expect(llmFetch).not.toHaveBeenCalled();
  });

  it('accepte count=30 et borne les lots LLM à 7 appels par défaut', async () => {
    const res = await generate({ theme: 'Tubes pop', count: 30 });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.requestedCount).toBe(30);
    expect(body.count).toBe(2);
    expect(body.rounds).toHaveLength(2);
    expect(llmFetch).toHaveBeenCalledTimes(7);
  });

  it('accepte count=100 et borne les lots LLM à 12 appels par défaut', async () => {
    const res = await generate({ theme: 'Tubes pop', count: 100 });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.requestedCount).toBe(100);
    expect(body.count).toBe(2);
    expect(body.rounds).toHaveLength(2);
    expect(llmFetch).toHaveBeenCalledTimes(12);
  });

  it('génère 30 manches par deux lots parallèles bornés à 15 candidats', async () => {
    llmMode = 'batch_success';
    const res = await fetch(`http://localhost:${port}/api/quizzes/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        'X-Forwarded-For': '198.51.100.50',
      },
      body: JSON.stringify({ theme: 'Tubes pop', count: 30, skipVerification: true }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.requestedCount).toBe(30);
    expect(body.count).toBe(30);
    expect(body.rounds).toHaveLength(30);
    expect(new Set(body.rounds.map((round: any) => round.answerLabel)).size).toBe(30);
    expect(body.sources).toMatchObject({ preview: 0, youtube: 0, unverified: 30 });
    expect(previewFetch).not.toHaveBeenCalled();
    expect(youtubeSearch).not.toHaveBeenCalled();
    expect(llmFetch).toHaveBeenCalledTimes(2);
    expect(batchMaxActive).toBe(2);
    const prompts = llmFetch.mock.calls.map((call) =>
      String(
        JSON.parse(String((call as unknown as [string, RequestInit])[1].body)).messages[1].content,
      ),
    );
    expect(prompts).toHaveLength(2);
    for (const prompt of prompts) {
      expect(prompt).toContain('Il reste 30 manches');
      expect(prompt).toContain('Propose 15 candidats');
    }
  });

  it('conserve les 15 manches réussies quand le second lot parallèle échoue définitivement', async () => {
    llmMode = 'partial_failure_auth';
    const res = await fetch(`http://localhost:${port}/api/quizzes/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        'X-Forwarded-For': '198.51.100.51',
      },
      body: JSON.stringify({ theme: 'Tubes pop', count: 30, skipVerification: true }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.requestedCount).toBe(30);
    expect(body.count).toBe(15);
    expect(body.rounds).toHaveLength(15);
    expect(body.rounds[0]).toMatchObject({
      audioMissing: true,
      answerLabel: 'Artiste 1 — Titre 1',
    });
    expect(body.sources).toMatchObject({ preview: 0, youtube: 0, unverified: 15 });
    // Un 401 est fatal : aucun lot de remplacement n'est relancé.
    expect(llmFetch).toHaveBeenCalledTimes(2);
    expect(batchMaxActive).toBe(2);
    expect(JSON.stringify(body)).not.toContain('sk-test-ne-doit-pas-fuiter');
  });

  it('renvoie un brouillon preview + repli YouTube, puis persiste via /api/quizzes', async () => {
    const res = await generate({
      theme: 'Tubes pop',
      mode: 'theme',
      count: 2,
      durationSeconds: 18,
      title: 'Mon quiz IA',
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({
      title: 'Mon quiz IA',
      theme: 'Tubes pop',
      mode: 'theme',
      requestedCount: 2,
      count: 2,
      sources: { preview: 1, youtube: 1 },
      skipped: [],
    });
    expect(body.rounds).toHaveLength(2);
    expect(body.rounds[0]).toMatchObject({
      youtube: '',
      audioSource: 'preview',
      previewProvider: 'itunes',
      previewProviderId: '111',
      previewUrl: 'https://audio-ssl.itunes.apple.com/preview.m4a',
      artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/abc/300x300bb.jpg',
      previewTitle: 'Bohemian Rhapsody',
      previewArtist: 'Queen',
      durationSeconds: 18,
      answerLabel: 'Queen — Bohemian Rhapsody',
      correctIndex: 0,
    });
    expect(body.rounds[1]).toMatchObject({
      youtube: 'djV11Xbc914',
      audioSource: 'youtube',
      durationSeconds: 18,
      answerLabel: 'a-ha — Take On Me',
      correctIndex: 0,
    });
    expect(body.rounds[1].options).toEqual([
      'Take On Me',
      'The Sun Always Shines on T.V.',
      'Hunting High and Low',
      'Cry Wolf',
    ]);
    expect(body.rounds[1].options).not.toContain('a-ha — Take On Me');
    expect(body.rounds[1].previewUrl).toBeUndefined();

    // La requête LLM porte bien le modèle/URL configurés et le thème en donnée.
    expect(llmFetch).toHaveBeenCalledTimes(1);
    const [llmUrl, llmInit] = llmFetch.mock.calls[0] as [string, RequestInit];
    expect(llmUrl).toBe('https://llm.example/v1/chat/completions');
    expect(JSON.parse(String(llmInit.body)).model).toBe('gpt-test');
    // Jamais de clé dans la réponse HTTP.
    expect(JSON.stringify(body)).not.toContain('sk-test-ne-doit-pas-fuiter');

    // Enregistrement via le flux existant : les champs preview/YouTube sont persistés.
    const saved = await fetch(`http://localhost:${port}/api/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ title: body.title, rounds: body.rounds }),
    });
    expect(saved.status).toBe(201);
    const { id } = (await saved.json()) as { id: string };
    const loaded = (await (
      await fetch(`http://localhost:${port}/api/quizzes/${id}`, { headers: { Cookie: cookie } })
    ).json()) as any;
    expect(loaded.rounds).toHaveLength(2);
    expect(loaded.rounds[0]).toMatchObject({
      audioSource: 'preview',
      previewProvider: 'itunes',
      previewProviderId: '111',
      previewUrl: 'https://audio-ssl.itunes.apple.com/preview.m4a',
      artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/abc/300x300bb.jpg',
      durationSeconds: 18,
    });
    expect(loaded.rounds[1]).toMatchObject({
      youtubeId: 'djV11Xbc914',
      answerLabel: 'a-ha — Take On Me',
    });
    expect(loaded.rounds[1].previewProvider).toBeUndefined();
  });

  it('mélange les propositions et remappe correctIndex dans la réponse HTTP', async () => {
    aiRng = () => 0;
    const res = await fetch(`http://localhost:${port}/api/quizzes/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        'X-Forwarded-For': '198.51.100.35',
      },
      body: JSON.stringify({ theme: 'Tubes pop', count: 2, durationSeconds: 18 }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.rounds[0]).toMatchObject({
      options: ['We Will Rock You', "Don't Stop Me Now", 'Under Pressure', 'Bohemian Rhapsody'],
      correctIndex: 3,
      answerLabel: 'Queen — Bohemian Rhapsody',
    });
    expect(body.rounds[0].options[body.rounds[0].correctIndex]).toBe('Bohemian Rhapsody');
    expect(body.rounds[1]).toMatchObject({
      options: ['The Sun Always Shines on T.V.', 'Hunting High and Low', 'Cry Wolf', 'Take On Me'],
      correctIndex: 3,
      answerLabel: 'a-ha — Take On Me',
    });
    expect(body.rounds[1].options[body.rounds[1].correctIndex]).toBe('Take On Me');
  });

  it('répond 502 si le service IA renvoie une erreur, sans fuiter la clé', async () => {
    llmMode = 'unauthorized';
    const res = await generate({ theme: 'Années 90', count: 1 });
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).toContain('ai_generation_failed');
    expect(text).not.toContain('sk-test-ne-doit-pas-fuiter');
  });

  it('répond 422 avec les morceaux écartés quand aucun audio vérifié n est trouvé', async () => {
    llmMode = 'no_rounds';
    const res = await generate({ theme: 'Thème sans audio', count: 1 });
    expect(res.status).toBe(422);
    const body = (await res.json()) as any;
    expect(body.error).toBe('no_rounds_generated');
    expect(Array.isArray(body.skipped)).toBe(true);
    expect(body.skipped.length).toBeGreaterThan(0);
    expect(body.skipped[0]).toMatchObject({
      title: 'Morceau Introuvable',
      artist: 'Artiste Inconnu',
    });
    expect(['no_audio_source', 'duplicate']).toContain(body.skipped[0].reason);
    expect(body.skipped[0].failureCode).toBe('no_result');
    expect(res.status).not.toBe(200);
    // Le brouillon n'a évidemment produit aucune manche.
    expect(body.rounds).toBeUndefined();
  });

});

describe('Génération IA — mode chanson de référence', () => {
  let server: BuiltServer;
  let port: number;
  let cookie: string;
  let llmMode: 'song_success' | 'song_only_reference' | 'no_rounds';
  const llmFetch = vi.fn();
  const previewFetch = vi.fn();
  const youtubeSearch = vi.fn(async () => []);

  beforeAll(async () => {
    previewFetch.mockImplementation(async (input: string | URL | Request) => {
      const url = String(input);
      const decoded = decodeURIComponent(url.replace(/\+/g, ' ')).toLowerCase();
      if (decoded.includes('itunes.apple.com/search')) {
        if (decoded.includes('bohemian')) return jsonResponse({ results: [itunesTrack()] });
        if (decoded.includes('somebody to love')) {
          return jsonResponse({
            results: [
              itunesTrack({
                trackId: 222,
                trackName: 'Somebody To Love',
                artistName: 'Queen',
                previewUrl: 'https://audio-ssl.itunes.apple.com/somebody.m4a',
              }),
            ],
          });
        }
        return jsonResponse({ results: [] });
      }
      if (decoded.includes('deezer.com/search')) return jsonResponse({ data: [] });
      throw new Error(`URL de preview inattendue : ${url}`);
    });
    llmFetch.mockImplementation(async () => {
      if (llmMode === 'song_only_reference') {
        return jsonResponse(llmEnvelope([candidate()], 'Spécial Queen'));
      }
      if (llmMode === 'no_rounds') {
        return jsonResponse(llmEnvelope([unknownTrack]));
      }
      return jsonResponse(
        llmEnvelope(
          [
            candidate(),
            candidate({
              title: 'Somebody To Love',
              artist: 'Queen',
              options: ['Somebody To Love', 'We Will Rock You', "Don't Stop Me Now", 'Under Pressure'],
              answerLabel: 'Queen — Somebody To Love',
            }),
          ],
          'Spécial Queen',
        ),
      );
    });
    const previewService = new PreviewService({
      fetchFn: previewFetch as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    server = buildServer({
      aiRng: () => 0.999999,
      youtubeValidator: ACCEPT_YOUTUBE,
      authConfig,
      openAiApiKey: 'sk-test-ne-doit-pas-fuiter',
      openAiModel: 'gpt-test',
      openAiBaseUrl: 'https://llm.example/v1',
      llmFetch: llmFetch as unknown as typeof fetch,
      youtubeSearch,
      previewService,
    });
    await server.quizRepo.upsertUser('admin', hashPassword('admin'));
    await new Promise<void>((resolve) => server.httpServer.listen(0, resolve));
    port = (server.httpServer.address() as AddressInfo).port;
    cookie = await login(port);
  });

  beforeEach(() => {
    llmMode = 'song_success';
    llmFetch.mockClear();
    previewFetch.mockClear();
    youtubeSearch.mockClear();
  });

  afterAll(async () => {
    server.io.close();
    await new Promise<void>((resolve) => server.httpServer.close(() => resolve()));
  });

  const generate = (body: unknown) =>
    fetch(`http://localhost:${port}/api/quizzes/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(body),
    });

  it('résout la chanson de référence, l envoie au LLM et l exclut des manches', async () => {
    const res = await generate({
      theme: 'Bohemian Rhapsody — Queen',
      mode: 'song',
      count: 1,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.mode).toBe('song');
    expect(body.count).toBe(1);
    expect(body.rounds).toHaveLength(1);
    expect(body.rounds[0]).toMatchObject({
      audioSource: 'preview',
      previewProvider: 'itunes',
      previewProviderId: '222',
      answerLabel: 'Queen — Somebody To Love',
    });
    expect(body.skipped).toEqual([
      expect.objectContaining({
        title: 'Bohemian Rhapsody',
        reason: 'reference_excluded',
      }),
    ]);
    const decodedPreviewUrls = previewFetch.mock.calls.map(([input]) =>
      decodeURIComponent(String(input)).toLowerCase(),
    );
    expect(decodedPreviewUrls.some((url) => url.includes('bohemian rhapsody'))).toBe(true);

    expect(llmFetch).toHaveBeenCalledTimes(1);
    const llmBody = JSON.parse(
      String((llmFetch.mock.calls[0] as [string, RequestInit])[1].body),
    );
    expect(String(llmBody.messages[0].content)).toContain('MODE CHANSON DE RÉFÉRENCE');
    const userPrompt = String(llmBody.messages[1].content);
    expect(userPrompt).toContain('"mode":"song"');
    expect(userPrompt).toContain('"reference":');
    expect(userPrompt).toContain('"resolved":true');
    expect(userPrompt).toContain('"title":"Bohemian Rhapsody"');
    expect(userPrompt).toContain('"artist":"Queen"');
    expect(userPrompt).toContain('"genre":"Rock"');
    expect(userPrompt).toContain('"year":1975');
  });

  it('répond 422 avec un bilan enrichi, l indice de format et un budget LLM supérieur au thème', async () => {
    llmMode = 'song_only_reference';
    const songRes = await generate({
      theme: 'Bohemian Rhapsody — Queen',
      mode: 'song',
      count: 1,
    });
    expect(songRes.status).toBe(422);
    const songBody = (await songRes.json()) as any;
    expect(songBody.error).toBe('no_rounds_generated');
    expect(String(songBody.message)).toContain('Bilan des candidats écartés');
    expect(String(songBody.message)).toContain('chanson de référence exclue');
    expect(songBody.skipped.every((s: any) => s.reason === 'reference_excluded')).toBe(true);
    expect(llmFetch).toHaveBeenCalledTimes(7);

    llmFetch.mockClear();
    llmMode = 'no_rounds';
    const themeRes = await generate({ theme: 'Thème sans audio', count: 1 });
    expect(themeRes.status).toBe(422);
    const themeBody = (await themeRes.json()) as any;
    expect(String(themeBody.message)).toContain('Bilan des candidats écartés');
    expect(llmFetch).toHaveBeenCalledTimes(6);
  });

  it('répond 422 avec l indice de format quand la référence n est pas identifiable', async () => {
    llmMode = 'no_rounds';
    const res = await generate({
      theme: 'Chanson Introuvable — Artiste Inconnu',
      mode: 'song',
      count: 1,
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as any;
    expect(String(body.message)).toContain('format « Titre — Artiste »');
  });

  it('conserve les manches sans vérification (skipVerification) sans appel preview/YouTube ni catalogue, et les persiste', async () => {
    const res = await generate({
      theme: 'Bohemian Rhapsody — Queen',
      mode: 'song',
      count: 1,
      durationSeconds: 12,
      skipVerification: true,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({
      mode: 'song',
      mediaMode: 'audio',
      requestedCount: 1,
      count: 1,
      sources: { preview: 0, youtube: 0, unverified: 1 },
    });
    expect(body.rounds).toHaveLength(1);
    expect(body.rounds[0]).toMatchObject({
      youtube: '',
      audioMissing: true,
      durationSeconds: 12,
      question: 'Quel est ce morceau ?',
      options: ['Somebody To Love', 'We Will Rock You', "Don't Stop Me Now", 'Under Pressure'],
      correctIndex: 0,
      answerLabel: 'Queen — Somebody To Love',
    });
    expect(body.rounds[0].audioSource).toBeUndefined();
    expect(body.rounds[0].previewProvider).toBeUndefined();
    expect(body.rounds[0].previewUrl).toBeUndefined();
    expect(body.missingAudio).toEqual([
      expect.objectContaining({
        title: 'Somebody To Love',
        artist: 'Queen',
        failureCode: 'verification_skipped',
        roundIndex: 0,
      }),
    ]);
    expect(body.skipped).toEqual([
      expect.objectContaining({ title: 'Bohemian Rhapsody', reason: 'reference_excluded' }),
    ]);
    expect(previewFetch).not.toHaveBeenCalled();
    expect(youtubeSearch).not.toHaveBeenCalled();
    expect(llmFetch).toHaveBeenCalledTimes(1);
    const llmBody = JSON.parse(
      String((llmFetch.mock.calls[0] as [string, RequestInit])[1].body),
    );
    const userPrompt = String(llmBody.messages[1].content);
    expect(userPrompt).toContain('"resolved":false');
    expect(userPrompt).toContain('"title":"Bohemian Rhapsody"');
    expect(userPrompt).toContain('"artist":"Queen"');

    // Enregistrement non bloqué d'un brouillon dont la manche n'a pas d'extrait vérifié.
    const saved = await fetch(`http://localhost:${port}/api/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ title: body.title, rounds: body.rounds }),
    });
    expect(saved.status).toBe(201);
    const { id } = (await saved.json()) as { id: string };
    const loaded = (await (
      await fetch(`http://localhost:${port}/api/quizzes/${id}`, { headers: { Cookie: cookie } })
    ).json()) as any;
    expect(loaded.rounds).toHaveLength(1);
    expect(loaded.rounds[0]).toMatchObject({
      youtubeId: '',
      durationSeconds: 12,
      question: 'Quel est ce morceau ?',
      options: ['Somebody To Love', 'We Will Rock You', "Don't Stop Me Now", 'Under Pressure'],
      correctIndex: 0,
      answerLabel: 'Queen — Somebody To Love',
    });
    expect(loaded.rounds[0].audioSource).toBeUndefined();
    expect(loaded.rounds[0].previewProvider).toBeUndefined();
  });
});


describe('Génération IA — serveur configuré (mode image)', () => {
  let server: BuiltServer;
  let port: number;
  let cookie: string;
  let llmMode: 'image_success' | 'image_unavailable';
  const llmFetch = vi.fn();
  const imageFetch = vi.fn();
  const imageLookup = vi.fn();
  const previewFetch = vi.fn();
  const youtubeSearch = vi.fn();

  beforeAll(async () => {
    imageLookup.mockImplementation(async () => [{ address: '93.184.216.34', family: 4 }]);
    imageFetch.mockImplementation(async (input: string | URL | Request) => {
      if (String(input) === 'https://images.test/clue.png') {
        return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      throw new Error(`URL d'image inattendue : ${String(input)}`);
    });
    llmFetch.mockImplementation(async () => {
      if (llmMode === 'image_unavailable') {
        return jsonResponse(
          llmEnvelope([imageCandidate({ imageUrl: 'http://127.0.0.1/secret.png' })], 'Monuments'),
        );
      }
      return jsonResponse(llmEnvelope([imageCandidate()], 'Monuments de Paris'));
    });

    const previewService = new PreviewService({
      fetchFn: previewFetch as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    server = buildServer({
      aiRng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
      authConfig,
      openAiApiKey: 'sk-test-ne-doit-pas-fuiter',
      openAiModel: 'gpt-test',
      openAiBaseUrl: 'https://llm.example/v1',
      llmFetch: llmFetch as unknown as typeof fetch,
      youtubeSearch,
      previewService,
      imageFetch: imageFetch as unknown as typeof fetch,
      imageLookup,
    });
    await server.quizRepo.upsertUser('admin', hashPassword('admin'));
    await new Promise<void>((resolve) => server.httpServer.listen(0, resolve));
    port = (server.httpServer.address() as AddressInfo).port;
    cookie = await login(port);
  });

  beforeEach(() => {
    llmMode = 'image_success';
    llmFetch.mockClear();
    imageFetch.mockClear();
    imageLookup.mockClear();
    previewFetch.mockClear();
    youtubeSearch.mockClear();
  });

  afterAll(async () => {
    server.io.close();
    await new Promise<void>((resolve) => server.httpServer.close(() => resolve()));
  });

  const generate = (body: unknown, withCookie = true) =>
    fetch(`http://localhost:${port}/api/quizzes/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(withCookie ? { Cookie: cookie } : {}),
      },
      body: JSON.stringify(body),
    });

  it('génère des manches image sans audio, les persiste via /api/quizzes sans fuiter la clé', async () => {
    llmMode = 'image_success';
    const res = await generate({
      theme: 'Monuments de Paris',
      mediaMode: 'image',
      count: 1,
      durationSeconds: 12,
      title: 'Quiz visuel',
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({
      title: 'Quiz visuel',
      theme: 'Monuments de Paris',
      mode: 'theme',
      mediaMode: 'image',
      requestedCount: 1,
      count: 1,
      sources: { preview: 0, youtube: 0, image: 1 },
      skipped: [],
    });
    expect(body.rounds).toHaveLength(1);
    expect(body.rounds[0]).toMatchObject({
      youtube: '',
      image: 'https://images.test/clue.png',
      durationSeconds: 12,
      question: 'Quel monument est représenté ?',
      options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
      correctIndex: 0,
      answerLabel: 'Paris — Tour Eiffel',
    });
    expect(body.rounds[0].audioSource).toBeUndefined();
    expect(body.rounds[0].previewProvider).toBeUndefined();
    expect(body.rounds[0].previewUrl).toBeUndefined();
    expect(imageFetch).toHaveBeenCalledTimes(1);
    expect(previewFetch).not.toHaveBeenCalled();
    expect(youtubeSearch).not.toHaveBeenCalled();
    expect(JSON.stringify(body)).not.toContain('sk-test-ne-doit-pas-fuiter');

    const saved = await fetch(`http://localhost:${port}/api/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ title: body.title, rounds: body.rounds }),
    });
    expect(saved.status).toBe(201);
    const { id } = (await saved.json()) as { id: string };
    const loaded = (await (
      await fetch(`http://localhost:${port}/api/quizzes/${id}`, { headers: { Cookie: cookie } })
    ).json()) as any;
    expect(loaded.rounds).toHaveLength(1);
    expect(loaded.rounds[0]).toMatchObject({
      youtubeId: '',
      imageUrl: 'https://images.test/clue.png',
      durationSeconds: 12,
      options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
      answerLabel: 'Paris — Tour Eiffel',
    });
    expect(loaded.rounds[0].audioSource).toBeUndefined();
    expect(loaded.rounds[0].previewProvider).toBeUndefined();
  });

  it('conserve une manche image non vérifiable sans image (imageMissing) et sans appel image bloqué', async () => {
    llmMode = 'image_unavailable';
    const res = await generate({ theme: 'Monuments', mediaMode: 'image', count: 1 });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.rounds).toHaveLength(1);
    expect(body.rounds[0]).toMatchObject({
      youtube: '',
      imageMissing: true,
      question: 'Quel monument est représenté ?',
      options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
      correctIndex: 0,
      answerLabel: 'Paris — Tour Eiffel',
    });
    expect(body.rounds[0].image).toBeUndefined();
    expect(body.sources).toEqual({ preview: 0, youtube: 0, image: 0 });
    expect(body.skipped).toEqual([]);
    expect(body.missingImages).toEqual([
      expect.objectContaining({
        title: 'Tour Eiffel',
        detail: expect.stringMatching(/refusée/),
        failureCode: 'blocked_url',
        roundIndex: 0,
      }),
    ]);
    expect(imageFetch).not.toHaveBeenCalled();

    // La manche conservée sans image reste enregistrable telle quelle (image facultative).
    const saved = await fetch(`http://localhost:${port}/api/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        title: 'Monuments sans image',
        rounds: [
          {
            youtube: '',
            image: '',
            startSeconds: 0,
            durationSeconds: 12,
            question: body.rounds[0].question,
            options: body.rounds[0].options,
            correctIndex: 0,
            answerLabel: body.rounds[0].answerLabel,
          },
        ],
      }),
    });
    expect(saved.status).toBe(201);
  });
});

describe('Génération IA — variantes de catalogue (Remastered / featuring multi-artiste)', () => {
  let server: BuiltServer;
  let port: number;
  let cookie: string;
  const llmFetch = vi.fn();
  const previewFetch = vi.fn();

  beforeAll(async () => {
    previewFetch.mockImplementation(async (input: string | URL | Request) => {
      const decoded = decodeURIComponent(String(input));
      if (decoded.includes('itunes.apple.com/search')) {
        const lower = decoded.toLowerCase();
        if (lower.includes('bohemian')) {
          return jsonResponse({ results: [itunesTrack()] });
        }
        if (lower.includes('get lucky')) {
          return jsonResponse({
            results: [
              itunesTrack({
                trackId: 333,
                trackName: 'Get Lucky (feat. Pharrell Williams)',
                artistName: 'Daft Punk, Pharrell Williams & Nile Rodgers',
                previewUrl: 'https://audio-ssl.itunes.apple.com/get-lucky.m4a',
              }),
            ],
          });
        }
        return jsonResponse({ results: [] });
      }
      if (decoded.includes('deezer.com/search')) return jsonResponse({ data: [] });
      throw new Error(`URL de preview inattendue : ${String(input)}`);
    });
    llmFetch.mockImplementation(async () =>
      jsonResponse(
        llmEnvelope(
          [
            candidate({
              title: 'Bohemian Rhapsody - Remastered 2011',
              artist: 'Queen',
              options: ['Bohemian Rhapsody', 'Leurre A', 'Leurre B', 'Leurre C'],
              answerLabel: 'Queen — Bohemian Rhapsody - Remastered 2011',
            }),
            candidate({
              title: 'Get Lucky',
              artist: 'Daft Punk feat. Pharrell Williams',
              options: ['Get Lucky', 'Leurre D', 'Leurre E', 'Leurre F'],
              answerLabel: 'Daft Punk feat. Pharrell Williams — Get Lucky',
            }),
          ],
          'Variantes catalogue',
        ),
      ),
    );
    const previewService = new PreviewService({
      fetchFn: previewFetch as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    server = buildServer({
      aiRng: () => 0.999999,
      youtubeValidator: ACCEPT_YOUTUBE,
      authConfig,
      openAiApiKey: 'sk-test-ne-doit-pas-fuiter',
      openAiModel: 'gpt-test',
      openAiBaseUrl: 'https://llm.example/v1',
      llmFetch: llmFetch as unknown as typeof fetch,
      previewService,
    });
    await server.quizRepo.upsertUser('admin', hashPassword('admin'));
    await new Promise<void>((resolve) => server.httpServer.listen(0, resolve));
    port = (server.httpServer.address() as AddressInfo).port;
    cookie = await login(port);
  });

  afterAll(async () => {
    server.io.close();
    await new Promise<void>((resolve) => server.httpServer.close(() => resolve()));
  });

  it('résout via l’API les variantes Remastered et featuring multi-artiste', async () => {
    const res = await fetch(`http://localhost:${port}/api/quizzes/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ theme: 'Tubes', count: 2 }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.sources).toEqual({ preview: 2, youtube: 0 });
    expect(body.skipped).toEqual([]);
    expect(body.rounds).toHaveLength(2);
    expect(body.rounds[0]).toMatchObject({
      audioSource: 'preview',
      previewProvider: 'itunes',
      previewProviderId: '111',
      previewTitle: 'Bohemian Rhapsody',
      previewArtist: 'Queen',
    });
    expect(body.rounds[1]).toMatchObject({
      audioSource: 'preview',
      previewProvider: 'itunes',
      previewProviderId: '333',
      previewTitle: 'Get Lucky (feat. Pharrell Williams)',
      previewArtist: 'Daft Punk, Pharrell Williams & Nile Rodgers',
    });
  });
});
