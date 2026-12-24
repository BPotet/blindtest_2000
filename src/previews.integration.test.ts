import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import { buildServer, type BuiltServer } from './server';
import { hashPassword, type AuthConfig } from './auth';
import { PreviewService } from './game/previews';
import { EVENTS } from './events';
import lornaItunesFixture from './game/fixtures/lorna-itunes-search.json';
import lornaDeezerFixture from './game/fixtures/lorna-deezer-search.json';

const ACCEPT_YOUTUBE = {
  async validate(videoId: string) {
    return { videoId, ok: true, verified: true, code: 'ok' as const, message: 'OK' };
  },
};

let server: BuiltServer;
let port: number;
let cookie: string;
let deezerResolveCount = 0;
let itunesLookupCount = 0;
const clients: ClientSocket[] = [];
const fetchMock = vi.fn();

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

function deezerTrackFor(id: string): Record<string, unknown> {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    id: Number(id),
    title: 'Bohemian Rhapsody',
    artist: { name: 'Queen' },
    album: { title: 'A Night At The Opera', cover_medium: 'https://cdn-images.dzcdn.net/cover.jpg' },
    duration: 354,
    preview: `https://cdnt-preview.dzcdn.net/api/1/track/t${deezerResolveCount}.mp3?hdnea=exp=${nowSec + 10}~acl=/api/1/*~hmac=abc`,
  };
}

function connect(extraHeaders?: Record<string, string>): ClientSocket {
  const socket = ioClient(`http://localhost:${port}`, { transports: ['websocket'], extraHeaders });
  clients.push(socket);
  return socket;
}

function once<T = any>(socket: ClientSocket, event: string, timeoutMs = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout en attente de "${event}"`)), timeoutMs);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

const previewRoundInput = {
  youtube: '',
  audioSource: 'preview',
  previewProvider: 'deezer',
  previewProviderId: '4091937401',
  previewUrl: 'https://stale-token.example/track.mp3',
  artworkUrl: 'https://cdn-images.dzcdn.net/cover.jpg',
  startSeconds: 0,
  durationSeconds: 20,
  question: 'Quel est ce morceau ?',
  options: ['Queen', 'ABBA'],
  correctIndex: 0,
  answerLabel: 'Queen — Bohemian Rhapsody',
};

async function createQuiz(body: unknown): Promise<string> {
  const res = await fetch(`http://localhost:${port}/api/quizzes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

beforeAll(async () => {
  fetchMock.mockImplementation(async (input: string | URL | Request) => {
    const url = String(input);
    const decodedUrl = decodeURIComponent(url);
    const isLornaQuery = decodedUrl.toLowerCase().includes('hellfire');
    if (url.includes('itunes.apple.com/search')) {
      if (isLornaQuery) return jsonResponse(lornaItunesFixture);
      return jsonResponse({
        results: [
          {
            wrapperType: 'track',
            kind: 'song',
            trackId: 123,
            trackName: 'Bohemian Rhapsody',
            artistName: 'Queen',
            collectionName: 'A Night At The Opera',
            artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/x/100x100bb.jpg',
            previewUrl: 'https://audio-ssl.itunes.apple.com/preview.m4a',
            trackTimeMillis: 355000,
          },
        ],
      });
    }
    if (url.includes('itunes.apple.com/lookup')) {
      itunesLookupCount += 1;
      return jsonResponse({
        results: [
          {
            wrapperType: 'track',
            kind: 'song',
            trackId: 123,
            trackName: 'Bohemian Rhapsody',
            artistName: 'Queen',
            collectionName: 'A Night At The Opera',
            artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/x/100x100bb.jpg',
            previewUrl: 'https://audio-ssl.itunes.apple.com/fresh.m4a',
            trackTimeMillis: 355000,
          },
        ],
      });
    }
    if (url.includes('api.deezer.com/track/')) {
      deezerResolveCount += 1;
      const id = url.split('/track/')[1]?.split('?')[0] ?? '4091937401';
      return jsonResponse(deezerTrackFor(id));
    }
    if (url.includes('api.deezer.com/search')) {
      if (isLornaQuery) return jsonResponse(lornaDeezerFixture);
      return jsonResponse({ data: [] });
    }
    return jsonResponse({ error: 'unexpected url' }, 500);
  });

  const previewService = new PreviewService({
    fetchFn: fetchMock as unknown as typeof fetch,
    now: () => Date.now(),
  });
  server = buildServer({
    youtubeValidator: ACCEPT_YOUTUBE, authConfig, previewService });
  await server.quizRepo.upsertUser('admin', hashPassword('admin'));
  await new Promise<void>((resolve) => server.httpServer.listen(0, resolve));
  port = (server.httpServer.address() as AddressInfo).port;

  const res = await fetch(`http://localhost:${port}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin' }),
  });
  cookie = (/bt_session=[^;]+/.exec(res.headers.get('set-cookie') ?? '') ?? [''])[0];
});

afterAll(async () => {
  for (const c of clients) c.close();
  server.io.close();
  await new Promise<void>((resolve) => server.httpServer.close(() => resolve()));
});

describe('API recherche d\'extraits', () => {
  it('exige une session hôte (401)', async () => {
    const res = await fetch(`http://localhost:${port}/api/previews/search?q=Queen`);
    expect(res.status).toBe(401);
  });

  it('valide la requête (400) et renvoie les résultats normalisés', async () => {
    const bad = await fetch(`http://localhost:${port}/api/previews/search?q=a`, {
      headers: { Cookie: cookie },
    });
    expect(bad.status).toBe(400);

    const res = await fetch(`http://localhost:${port}/api/previews/search?q=Queen%20Bohemian`, {
      headers: { Cookie: cookie },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { results: Array<Record<string, unknown>> };
    expect(body.results[0]).toMatchObject({
      provider: 'itunes',
      providerId: '123',
      title: 'Bohemian Rhapsody',
      artist: 'Queen',
      previewUrl: 'https://audio-ssl.itunes.apple.com/preview.m4a',
    });
  });

  it('trouve To the Hellfire / Lorna Shore malgré des covers iTunes (fusion Deezer)', async () => {
    const res = await fetch(
      `http://localhost:${port}/api/previews/search?q=${encodeURIComponent('To the Hellfire Lorna Shore')}`,
      { headers: { Cookie: cookie } },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { results: Array<Record<string, unknown>> };
    expect(body.results[0]).toMatchObject({
      provider: 'deezer',
      providerId: '1378703412',
      title: 'To the Hellfire',
      artist: 'Lorna Shore',
    });
    expect(String(body.results[0].previewUrl)).toContain('cdnt-preview.dzcdn.net');
    expect(body.results.some((result) => result.provider === 'itunes')).toBe(true);
  });
});

describe('Création, persistance et hydratation des manches preview', () => {
  it('persiste fournisseur + id sans URL Deezer signée, puis hydrate au chargement', async () => {
    const id = await createQuiz({ title: 'Preview Deezer', rounds: [previewRoundInput] });
    const stored = await server.quizRepo.get(id);
    const storedRound = stored!.rounds[0];
    expect(storedRound.audioSource).toBe('preview');
    expect(storedRound.previewProvider).toBe('deezer');
    expect(storedRound.previewProviderId).toBe('4091937401');
    expect(storedRound.previewUrl).toBeUndefined();
    expect(storedRound.artworkUrl).toBe('https://cdn-images.dzcdn.net/cover.jpg');
    expect(storedRound.youtubeId).toBe('');

    const res = await fetch(`http://localhost:${port}/api/quizzes/${id}`, {
      headers: { Cookie: cookie },
    });
    expect(res.status).toBe(200);
    const loaded = (await res.json()) as { rounds: Array<Record<string, unknown>> };
    expect(String(loaded.rounds[0].previewUrl)).toContain('cdnt-preview.dzcdn.net');
    expect(String(loaded.rounds[0].previewUrl)).toContain('hdnea=exp=');
    // Le stockage n'est pas réécrit avec l'URL signée.
    const storedAgain = await server.quizRepo.get(id);
    expect(storedAgain!.rounds[0].previewUrl).toBeUndefined();
  });

  it('conserve l\'URL iTunes fournie et ne la re-résout pas au chargement', async () => {
    const before = itunesLookupCount;
    const id = await createQuiz({
      title: 'Preview iTunes',
      rounds: [
        {
          ...previewRoundInput,
          previewProvider: 'itunes',
          previewProviderId: '123',
          previewUrl: 'https://audio-ssl.itunes.apple.com/stored.m4a',
          artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/x/300x300bb.jpg',
        },
      ],
    });
    const res = await fetch(`http://localhost:${port}/api/quizzes/${id}`, {
      headers: { Cookie: cookie },
    });
    const loaded = (await res.json()) as { rounds: Array<Record<string, unknown>> };
    expect(loaded.rounds[0].previewUrl).toBe('https://audio-ssl.itunes.apple.com/stored.m4a');
    expect(itunesLookupCount).toBe(before);
  });

  it('rafraîchit une URL iTunes absente au chargement', async () => {
    const before = itunesLookupCount;
    const id = await createQuiz({
      title: 'Preview iTunes sans URL',
      rounds: [
        {
          ...previewRoundInput,
          previewProvider: 'itunes',
          previewProviderId: '123',
          previewUrl: undefined,
        },
      ],
    });
    const res = await fetch(`http://localhost:${port}/api/quizzes/${id}`, {
      headers: { Cookie: cookie },
    });
    const loaded = (await res.json()) as { rounds: Array<Record<string, unknown>> };
    expect(loaded.rounds[0].previewUrl).toBe('https://audio-ssl.itunes.apple.com/fresh.m4a');
    expect(itunesLookupCount).toBe(before + 1);
  });

  it('refuse une manche preview invalide (fournisseur manquant, durée > 30 s)', async () => {
    const missing = await fetch(`http://localhost:${port}/api/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        title: 'Invalide',
        rounds: [{ ...previewRoundInput, previewProvider: undefined }],
      }),
    });
    expect(missing.status).toBe(400);
    const tooLong = await fetch(`http://localhost:${port}/api/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        title: 'Trop long',
        rounds: [{ ...previewRoundInput, durationSeconds: 31 }],
      }),
    });
    expect(tooLong.status).toBe(400);
  });
});

describe('Salle de jeu — manche preview', () => {
  it('rafraîchit l\'URL Deezer au démarrage et au replay, et révèle la pochette au résultat', async () => {
    const quizId = await createQuiz({ title: 'Salle preview', rounds: [previewRoundInput] });
    const host = connect({ Cookie: cookie });
    await once(host, 'connect');

    const createdPromise = once<any>(host, EVENTS.HOST_ROOM_CREATED);
    host.emit(EVENTS.HOST_CREATE_ROOM, { quizId });
    const created = await createdPromise;
    expect(created.code).toMatch(/^[A-Z0-9]+$/);

    const startedPromise = once<any>(host, EVENTS.HOST_ROUND_STARTED);
    host.emit(EVENTS.HOST_START_ROUND);
    const started = await startedPromise;
    expect(started.hostRound.audioSource).toBe('preview');
    expect(started.hostRound.previewProvider).toBe('deezer');
    expect(started.hostRound.previewProviderId).toBe('4091937401');
    expect(started.hostRound.artworkUrl).toBe('https://cdn-images.dzcdn.net/cover.jpg');
    expect(started.hostRound.youtubeId).toBe('');
    const firstUrl = String(started.hostRound.previewUrl);
    expect(firstUrl).toContain('cdnt-preview.dzcdn.net');

    // La manche joue puis l'hôte rejoue : l'URL Deezer est re-résolue par id.
    host.emit(EVENTS.HOST_CLIP_STARTED);
    const replayPromise = once<any>(host, EVENTS.HOST_ROUND_STARTED);
    host.emit(EVENTS.HOST_REPLAY_ROUND);
    const replayed = await replayPromise;
    const secondUrl = String(replayed.hostRound.previewUrl);
    expect(secondUrl).toContain('cdnt-preview.dzcdn.net');
    expect(secondUrl).not.toBe(firstUrl);

    const resultPromise = once<any>(host, EVENTS.ROUND_RESULT);
    host.emit(EVENTS.HOST_END_ROUND);
    const result = await resultPromise;
    expect(result.artworkUrl).toBe('https://cdn-images.dzcdn.net/cover.jpg');
    expect(result.youtubeId).toBe('');
  });
});
