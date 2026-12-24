import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import { buildServer, type BuiltServer } from './server';
import { hashPassword, type AuthConfig } from './auth';
import { PreviewService } from './game/previews';
import { SuggestionService } from './game/suggestions';
import { EVENTS } from './events';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';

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

let server: BuiltServer;
let port: number;
let cookie: string;
let fetchMock: ReturnType<typeof vi.fn>;
let failCatalog = false;
const clients: ClientSocket[] = [];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function connect(): ClientSocket {
  const socket = ioClient(`http://localhost:${port}`, { transports: ['websocket'] });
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

beforeAll(async () => {
  fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (failCatalog) return jsonResponse({ error: 'down' }, 500);
    if (url.includes('itunes.apple.com/search')) {
      const decoded = decodeURIComponent(url);
      if (decoded.includes('edith') || decoded.includes('la vie')) {
        return jsonResponse({
          results: [
            { kind: 'song', trackName: 'La vie en rose', artistName: 'Édith Piaf', collectionName: 'Édith Piaf' },
            { kind: 'song', trackName: 'La vie en rose', artistName: 'Édith Piaf', collectionName: 'La vie en rose' },
            { kind: 'song', trackName: 'Non, je ne regrette rien', artistName: 'Édith Piaf', collectionName: 'Édith Piaf' },
          ],
        });
      }
      return jsonResponse({
        results: [
          { kind: 'song', trackName: 'Bohemian Rhapsody', artistName: 'Queen', collectionName: 'A Night At The Opera' },
        ],
      });
    }
    if (url.includes('api.deezer.com/search')) return jsonResponse({ data: [] });
    return jsonResponse({ error: 'unexpected url' }, 500);
  });

  const previewService = new PreviewService({
    fetchFn: fetchMock as unknown as typeof fetch,
    now: () => Date.now(),
  });
  const suggestionService = new SuggestionService({
    fetchFn: fetchMock as unknown as typeof fetch,
  });
  server = buildServer({
    youtubeValidator: ACCEPT_YOUTUBE,
    authConfig,
    previewService,
    suggestionService,
  });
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

describe('API autocomplétion mode écrit', () => {
  it('est publique (joueur non connecté), valide la requête et renvoie des suggestions', async () => {
    const bad = await fetch(`http://localhost:${port}/api/write/suggestions?q=a&field=artist`);
    expect(bad.status).toBe(400);
    const badField = await fetch(`http://localhost:${port}/api/write/suggestions?q=Queen&field=album`);
    expect(badField.status).toBe(400);

    const res = await fetch(
      `http://localhost:${port}/api/write/suggestions?q=${encodeURIComponent('edith')}&field=artist`,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = (await res.json()) as { suggestions: Array<Record<string, unknown>> };
    expect(body).toEqual({
      suggestions: [{ value: 'Édith Piaf' }],
    });
    expect(Object.keys(body)).toEqual(['suggestions']);
  });

  it('sert les titres avec l’artiste et met en cache les requêtes répétées', async () => {
    fetchMock.mockClear();
    const res = await fetch(
      `http://localhost:${port}/api/write/suggestions?q=la%20vie&field=title`,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { suggestions: Array<Record<string, unknown>> };
    expect(body.suggestions[0]).toEqual({ value: 'La vie en rose', artist: 'Édith Piaf' });

    await fetch(`http://localhost:${port}/api/write/suggestions?q=la%20vie&field=title`);
    await fetch(`http://localhost:${port}/api/write/suggestions?q=EDITH&field=artist`);
    await fetch(`http://localhost:${port}/api/write/suggestions?q=edith&field=artist`);
    // Un seul appel amont pour "la vie" (les 2 requêtes suivantes sont en cache).
    const upstreamCalls = fetchMock.mock.calls.filter(([u]) =>
      decodeURIComponent(String(u)).includes('itunes.apple.com/search') &&
      decodeURIComponent(String(u)).includes('la vie'),
    );
    expect(upstreamCalls).toHaveLength(1);
  });

  it('ne lit aucune donnée de salle/manche : le payload d’une manche écrite ne fuit pas', async () => {
    // Crée un quiz avec une réponse distinctive et une salle en mode écrit.
    const createRes = await fetch(`http://localhost:${port}/api/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        title: 'Quiz anti-fuite',
        rounds: [{
          youtube: '',
          startSeconds: 0,
          durationSeconds: 30,
          question: 'Quel est ce morceau ?',
          options: ['La vie en rose', 'Non, je ne regrette rien', 'La Bohème', 'Sous le ciel de Paris'],
          correctIndex: 0,
          answerLabel: 'Édith Piaf — La vie en rose',
          previewTitle: 'La vie en rose',
          previewArtist: 'Édith Piaf',
        }],
      }),
    });
    expect(createRes.status).toBe(201);
    const quiz = (await createRes.json()) as { id: string };

    const host = ioClient(`http://localhost:${port}`, {
      transports: ['websocket'],
      extraHeaders: { Cookie: cookie },
    });
    clients.push(host);
    await once(host, 'connect');
    const createdP = once<{ code: string }>(host, EVENTS.HOST_ROOM_CREATED);
    host.emit(EVENTS.HOST_CREATE_ROOM, { quizId: quiz.id, answerMode: 'write' });
    const created = await createdP;

    const player = connect();
    await once(player, 'connect');
    const joinedP = once(player, EVENTS.PLAYER_JOINED);
    player.emit(EVENTS.PLAYER_JOIN, { code: created.code, pseudo: 'Alice' });
    await joinedP;

    host.emit(EVENTS.HOST_START_ROUND);
    await once(host, EVENTS.HOST_ROUND_STARTED);
    const startedP = once(player, EVENTS.PLAYER_ROUND_STARTED);
    host.emit(EVENTS.HOST_CLIP_STARTED);
    const started = await startedP;
    const publicRound = started.publicRound as Record<string, unknown>;
    const serialized = JSON.stringify(started);
    expect(JSON.stringify(publicRound)).not.toContain('La vie en rose');
    expect(JSON.stringify(publicRound)).not.toContain('Édith Piaf');
    expect(publicRound.options).toEqual([]);
    expect(publicRound).not.toHaveProperty('answerLabel');
    expect(publicRound).not.toHaveProperty('correctIndex');
    expect(serialized).not.toContain('Édith Piaf — La vie en rose');

    // L'endpoint de suggestions ne prend que q + field et ne renvoie aucun
    // champ de salle/manche, même quand une manche contenant "Édith Piaf" est
    // en cours.
    const suggestRes = await fetch(
      `http://localhost:${port}/api/write/suggestions?q=edith&field=artist`,
    );
    expect(suggestRes.status).toBe(200);
    const suggestBody = (await suggestRes.json()) as Record<string, unknown>;
    expect(Object.keys(suggestBody)).toEqual(['suggestions']);
    expect(JSON.stringify(suggestBody)).not.toContain('answerLabel');
    expect(JSON.stringify(suggestBody)).not.toContain('correctIndex');
    expect(JSON.stringify(suggestBody)).not.toContain('roundIndex');
    // Une requête sans room/quiz ne change rien côté serveur.
    const ignore = await fetch(
      `http://localhost:${port}/api/write/suggestions?q=edith&field=artist&code=${created.code}`,
    );
    expect(ignore.status).toBe(200);
    expect(JSON.stringify(await ignore.json())).not.toContain(created.code);
  });

  it('gère une panne catalogue sans bloquer (502, aucune fuite)', async () => {
    failCatalog = true;
    try {
      const res = await fetch(
        `http://localhost:${port}/api/write/suggestions?q=${encodeURIComponent('unique-down')}&field=artist`,
      );
      expect(res.status).toBe(502);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body).toMatchObject({ error: 'suggestions_unavailable', suggestions: [] });
      expect(JSON.stringify(body)).not.toContain('stack');
    } finally {
      failCatalog = false;
    }
  });
});
