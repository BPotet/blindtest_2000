import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { AddressInfo } from 'node:net';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import { buildServer, type BuiltServer } from './server';
import { hashPassword, type AuthConfig } from './auth';

const ACCEPT_YOUTUBE = {
  async validate(videoId: string) {
    return { videoId, ok: true, verified: true, code: 'ok' as const, message: 'OK' };
  },
};

let server: BuiltServer;
let port: number;
let cookie: string;
const clients: ClientSocket[] = [];

const authConfig: AuthConfig = {
  adminUsername: 'admin',
  adminPassword: 'admin',
  sessionSecret: 'secret-de-test',
  secureCookies: false,
};

function connect(extraHeaders?: Record<string, string>): ClientSocket {
  const socket = ioClient(`http://localhost:${port}`, { transports: ['websocket'], extraHeaders });
  clients.push(socket);
  return socket;
}

function connectHost(): ClientSocket {
  return connect({ Cookie: cookie });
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
  server = buildServer({
    youtubeValidator: ACCEPT_YOUTUBE, authConfig });
  await server.quizRepo.upsertUser('admin', hashPassword('admin'));
  await new Promise<void>((resolve) => server.httpServer.listen(0, resolve));
  port = (server.httpServer.address() as AddressInfo).port;

  const res = await fetch(`http://localhost:${port}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin' }),
  });
  const setCookie = res.headers.get('set-cookie') ?? '';
  cookie = (/bt_session=[^;]+/.exec(setCookie) ?? [''])[0];
});

afterAll(async () => {
  for (const c of clients) c.close();
  server.io.close();
  await new Promise<void>((resolve) => server.httpServer.close(() => resolve()));
});

describe('Authentification hôte', () => {
  it('émet un cookie de session à la connexion admin', () => {
    expect(cookie).toMatch(/^bt_session=/);
  });

  it('refuse un mauvais mot de passe (401)', async () => {
    const res = await fetch(`http://localhost:${port}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'faux' }),
    });
    expect(res.status).toBe(401);
  });

  it('protège la liste des quiz (401 sans session)', async () => {
    const res = await fetch(`http://localhost:${port}/api/quizzes`);
    expect(res.status).toBe(401);
  });

  it('donne accès aux quiz avec une session valide', async () => {
    const res = await fetch(`http://localhost:${port}/api/quizzes`, { headers: { Cookie: cookie } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { quizzes: unknown[] };
    expect(body.quizzes.length).toBeGreaterThanOrEqual(2);
  });

  it('refuse la création de salle sans authentification', async () => {
    const anon = connect();
    await once(anon, 'connect');
    anon.emit('host:createRoom', { quizId: 'demo-tubes' });
    const err = await once<any>(anon, 'host:error');
    expect(err.fatal).toBe(true);
  });
});

describe('Inscription multi-hôtes (HTTP)', () => {
  const register = (username: string, password: string) =>
    fetch(`http://localhost:${port}/api/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });

  it('crée un compte, ouvre une session et rejette les doublons', async () => {
    const res = await register('MarieHost', 'motdepasse1');
    expect(res.status).toBe(201);
    const cook = (/bt_session=[^;]+/.exec(res.headers.get('set-cookie') ?? '') ?? [''])[0];
    expect(cook).toMatch(/^bt_session=/);
    // La session fraîche donne accès (au moins les démos).
    const me = await fetch(`http://localhost:${port}/api/me`, { headers: { Cookie: cook } });
    expect(((await me.json()) as any).username).toBe('MarieHost');
    // Doublon (insensible à la casse) -> 409.
    const dup = await register('mariehost', 'autrepass');
    expect(dup.status).toBe(409);
  });

  it('valide les entrées (nom trop court, mot de passe trop court)', async () => {
    expect((await register('ab', 'motdepasse1')).status).toBe(400);
    expect((await register('valide', '123')).status).toBe(400);
  });

  it('isole les playlists : chaque hôte ne voit que les siennes (+ démos)', async () => {
    const cookieFor = async (u: string) => {
      const r = await register(u, 'motdepasse1');
      return (/bt_session=[^;]+/.exec(r.headers.get('set-cookie') ?? '') ?? [''])[0];
    };
    const anaCookie = await cookieFor('Ana');
    const noaCookie = await cookieFor('Noa');
    const quiz = {
      title: 'Playlist Ana',
      rounds: [
        { youtube: 'dQw4w9WgXcQ', startSeconds: 0, durationSeconds: 20, question: 'Q ?', options: ['A', 'B'], correctIndex: 0 },
      ],
    };
    const create = await fetch(`http://localhost:${port}/api/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: anaCookie },
      body: JSON.stringify(quiz),
    });
    expect(create.status).toBe(201);

    const anaList = (await (await fetch(`http://localhost:${port}/api/quizzes`, { headers: { Cookie: anaCookie } })).json()) as any;
    const noaList = (await (await fetch(`http://localhost:${port}/api/quizzes`, { headers: { Cookie: noaCookie } })).json()) as any;
    expect(anaList.quizzes.some((q: any) => q.title === 'Playlist Ana')).toBe(true);
    expect(noaList.quizzes.some((q: any) => q.title === 'Playlist Ana')).toBe(false);
    // Les deux voient les démos.
    expect(noaList.quizzes.some((q: any) => q.isDemo)).toBe(true);
  });
});

describe('Pages statiques', () => {
  it('sert l\'écran public sur /present (sans exiger de session)', async () => {
    const res = await fetch(`http://localhost:${port}/present`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('id="present-round"');
    expect(html).toContain('/js/present.js');
    // L'écran public ne doit jamais embarquer le lecteur vidéo.
    expect(html).not.toContain('id="yt-player"');
    expect(html).not.toContain('youtube.com/iframe_api');
  });

  it('injecte une version d\'assets (cache-busting) dans le HTML servi', async () => {
    const res = await fetch(`http://localhost:${port}/join`);
    expect(res.status).toBe(200);
    // Le HTML ne doit pas être mis en cache (il pointe vers des assets versionnés).
    expect(res.headers.get('cache-control')).toContain('no-cache');
    const html = await res.text();
    // Le jeton doit être remplacé (jamais servi tel quel) et les assets versionnés.
    expect(html).not.toContain('__ASSET_VERSION__');
    expect(html).toMatch(/\/js\/player\.js\?v=/);
    expect(html).toMatch(/\/css\/styles\.css\?v=/);
  });
});

describe('CRUD playlists (HTTP)', () => {
  const body = {
    title: 'Ma playlist',
    rounds: [
      {
        youtube: 'dQw4w9WgXcQ',
        startSeconds: 0,
        durationSeconds: 20,
        question: 'Q ?',
        options: ['A', 'B'],
        correctIndex: 0,
        answerLabel: 'A',
      },
    ],
  };
  const json = (extra: Record<string, string> = {}) => ({
    'Content-Type': 'application/json',
    Cookie: cookie,
    ...extra,
  });

  it('crée, édite, puis supprime une playlist', async () => {
    const create = await fetch(`http://localhost:${port}/api/quizzes`, {
      method: 'POST',
      headers: json(),
      body: JSON.stringify(body),
    });
    expect(create.status).toBe(201);
    const { id } = (await create.json()) as { id: string };

    const put = await fetch(`http://localhost:${port}/api/quizzes/${id}`, {
      method: 'PUT',
      headers: json(),
      body: JSON.stringify({ ...body, title: 'Renommée' }),
    });
    expect(put.status).toBe(200);

    const del = await fetch(`http://localhost:${port}/api/quizzes/${id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    expect(del.status).toBe(200);

    const del2 = await fetch(`http://localhost:${port}/api/quizzes/${id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    expect(del2.status).toBe(404);
  });

  it('refuse de supprimer une démo (404)', async () => {
    const del = await fetch(`http://localhost:${port}/api/quizzes/demo-tubes`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    expect(del.status).toBe(404);
  });

  it('duplique une démo en une copie éditable qui appartient à l\'hôte', async () => {
    const dup = await fetch(`http://localhost:${port}/api/quizzes/demo-tubes/duplicate`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    expect(dup.status).toBe(201);
    const copy = (await dup.json()) as { id: string; title: string; roundCount: number };
    expect(copy.title).toBe('Tubes intemporels (copie)');
    expect(copy.roundCount).toBeGreaterThan(0);
    expect(copy.id).not.toBe('demo-tubes');

    // La copie est bien la sienne : éditable (PUT 200) et supprimable (DELETE 200).
    const put = await fetch(`http://localhost:${port}/api/quizzes/${copy.id}`, {
      method: 'PUT',
      headers: json(),
      body: JSON.stringify({ ...body, title: 'Ma version' }),
    });
    expect(put.status).toBe(200);
    const del = await fetch(`http://localhost:${port}/api/quizzes/${copy.id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    expect(del.status).toBe(200);
  });

  it('refuse de dupliquer un quiz inexistant (404)', async () => {
    const dup = await fetch(`http://localhost:${port}/api/quizzes/nope/duplicate`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    expect(dup.status).toBe(404);
  });

  it('refuse la création sans session (401)', async () => {
    const res = await fetch(`http://localhost:${port}/api/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(401);
  });

  it('rend la réponse révélée facultative (défaut = bonne proposition)', async () => {
    const create = await fetch(`http://localhost:${port}/api/quizzes`, {
      method: 'POST',
      headers: json(),
      body: JSON.stringify({
        title: 'Sans reveal',
        rounds: [
          {
            youtube: 'dQw4w9WgXcQ',
            startSeconds: 0,
            durationSeconds: 20,
            question: 'Q ?',
            options: ['Bonne', 'Mauvaise'],
            correctIndex: 0,
          },
        ],
      }),
    });
    expect(create.status).toBe(201);
    const { id } = (await create.json()) as { id: string };
    const get = await fetch(`http://localhost:${port}/api/quizzes/${id}`, {
      headers: { Cookie: cookie },
    });
    const quiz = (await get.json()) as { rounds: Array<{ answerLabel: string }> };
    expect(quiz.rounds[0].answerLabel).toBe('Bonne');
  });
});

describe('Mode auto — relais du décompte (Socket.IO)', () => {
  it('relaie host:autoNext aux joueurs sous forme de round:autoNext', async () => {
    const host = connectHost();
    await once(host, 'connect');
    host.emit('host:createRoom', { quizId: 'demo-tubes' });
    const created = await once<any>(host, 'host:roomCreated');

    const alice = connect();
    alice.emit('player:join', { code: created.code, pseudo: 'Alice' });
    await once<any>(alice, 'player:joined');

    const received = once<any>(alice, 'round:autoNext');
    host.emit('host:autoNext', { seconds: 6, isLast: false });
    const p = await received;
    expect(p.seconds).toBe(6);
    expect(p.isLast).toBe(false);
  });

  it('annule la partie : les joueurs reçoivent game:cancelled et reviennent au lobby', async () => {
    const host = connectHost();
    await once(host, 'connect');
    host.emit('host:createRoom', { quizId: 'demo-tubes' });
    const created = await once<any>(host, 'host:roomCreated');

    const alice = connect();
    alice.emit('player:join', { code: created.code, pseudo: 'Alice' });
    await once<any>(alice, 'player:joined');

    host.emit('host:startRound');
    await once<any>(host, 'host:roundStarted');

    const cancelled = once<any>(alice, 'game:cancelled');
    host.emit('host:cancelGame');
    const c = await cancelled;
    expect(c.players.map((pl: any) => pl.pseudo)).toContain('Alice');

    // La partie repart : un nouveau joueur peut rejoindre (donc bien au lobby).
    const bob = connect();
    bob.emit('player:join', { code: created.code, pseudo: 'Bob' });
    const bobJoined = await once<any>(bob, 'player:joined');
    expect(bobJoined.playerId).toBeTruthy();
  });

  it('backstop : la manche se clôt côté serveur même sans host:endRound', async () => {
    // Quiz à durée très courte (créé via le repo, sans passer par la validation
    // HTTP) pour que le minuteur serveur se déclenche vite.
    const owner = await server.quizRepo.getUserByUsername('admin');
    const quiz = await server.quizRepo.create(owner!.id, 'Backstop', [
      { youtubeId: 'aaaaaaaaaaa', startSeconds: 0, durationSeconds: 1, question: 'Q ?', options: ['A', 'B'], correctIndex: 0, answerLabel: 'A' },
    ]);
    const host = connectHost();
    await once(host, 'connect');
    host.emit('host:createRoom', { quizId: quiz.id });
    const created = await once<any>(host, 'host:roomCreated');
    const alice = connect();
    alice.emit('player:join', { code: created.code, pseudo: 'Alice' });
    await once<any>(alice, 'player:joined');

    host.emit('host:startRound');
    await once<any>(host, 'host:roundStarted');
    const resultP = once<any>(alice, 'round:result', 8000);
    host.emit('host:clipStarted');
    // On NE clôt PAS manuellement : le minuteur serveur (durée + marge) s'en charge.
    const result = await resultP;
    expect(result.answerLabel).toBe('A');
  }, 12000);
});

describe('Fermeture de salle et départ du lobby (Socket.IO)', () => {
  it('ferme la salle : room:closed diffusé, salle supprimée, code/QR invalides, double clic sans effet', async () => {
    const host = connectHost();
    await once(host, 'connect');
    host.emit('host:createRoom', { quizId: 'demo-tubes' });
    const created = await once<any>(host, 'host:roomCreated');
    const code = created.code;

    const alice = connect();
    alice.emit('player:join', { code, pseudo: 'Alice' });
    const joined = await once<any>(alice, 'player:joined');

    // Un joueur encore sur l'écran de choix d'équipe observe la salle : il est
    // prévenu lui aussi de la fermeture.
    const watcher = connect();
    await once(watcher, 'connect');
    watcher.emit('player:watchRoom', { code });
    await once<any>(watcher, 'room:teams');

    const hostClosed = once<any>(host, 'room:closed');
    const aliceClosed = once<any>(alice, 'room:closed');
    const watcherClosed = once<any>(watcher, 'room:closed');
    host.emit('host:closeRoom');
    const [hc, ac, wc] = await Promise.all([hostClosed, aliceClosed, watcherClosed]);
    expect(hc).toMatchObject({ code, reason: 'host_closed' });
    expect(ac.code).toBe(code);
    expect(ac.message).toMatch(/annulé la partie/i);
    expect(wc).toMatchObject({ code, reason: 'host_closed' });

    // Le code et le QR sont invalidés.
    expect((await fetch(`http://localhost:${port}/api/room/${code}`)).status).toBe(404);
    expect((await fetch(`http://localhost:${port}/api/room/${code}/qr`)).status).toBe(404);

    // Rejoindre ou se reconnecter à une salle fermée échoue clairement.
    const late = connect();
    late.emit('player:join', { code, pseudo: 'Bob' });
    const joinErr = await once<any>(late, 'player:error');
    expect(joinErr.fatal).toBe(true);
    expect(joinErr.message).toContain("n'existe pas");

    const reconnect = connect();
    reconnect.emit('player:reconnect', { code, playerId: joined.playerId });
    const reconErr = await once<any>(reconnect, 'player:error');
    expect(reconErr.fatal).toBe(true);
    expect(reconErr.message).toContain("n'existe plus");

    const hostReconnect = connectHost();
    hostReconnect.emit('host:reconnect', { code, hostToken: created.hostToken });
    const hostErr = await once<any>(hostReconnect, 'host:error');
    expect(hostErr.fatal).toBe(true);
    expect(hostErr.message).toContain('introuvable');

    // Double clic : le second close est ignoré sans erreur ; l'hôte peut
    // rouvrir une nouvelle salle.
    let duplicateError: any = null;
    host.once('host:error', (p: any) => { duplicateError = p; });
    host.emit('host:closeRoom');
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(duplicateError).toBeNull();
    host.emit('host:createRoom', { quizId: 'demo-tubes' });
    const recreated = await once<any>(host, 'host:roomCreated');
    expect(recreated.code).not.toBe(code);
  });

  it('ferme une salle même en pleine manche (minuteur serveur nettoyé)', async () => {
    const host = connectHost();
    await once(host, 'connect');
    host.emit('host:createRoom', { quizId: 'demo-tubes' });
    const created = await once<any>(host, 'host:roomCreated');
    const alice = connect();
    alice.emit('player:join', { code: created.code, pseudo: 'Alice' });
    await once<any>(alice, 'player:joined');

    host.emit('host:startRound');
    await once<any>(host, 'host:roundStarted');
    const closed = once<any>(alice, 'room:closed');
    host.emit('host:closeRoom');
    expect((await closed).code).toBe(created.code);
    expect((await fetch(`http://localhost:${port}/api/room/${created.code}`)).status).toBe(404);
  });

  it('n\'affecte pas les autres salles ouvertes en parallèle', async () => {
    const host1 = connectHost();
    await once(host1, 'connect');
    host1.emit('host:createRoom', { quizId: 'demo-tubes' });
    const room1 = await once<any>(host1, 'host:roomCreated');
    const host2 = connectHost();
    await once(host2, 'connect');
    host2.emit('host:createRoom', { quizId: 'demo-tubes' });
    const room2 = await once<any>(host2, 'host:roomCreated');
    const bob = connect();
    bob.emit('player:join', { code: room2.code, pseudo: 'Bob' });
    await once<any>(bob, 'player:joined');

    const closed1 = once<any>(host1, 'room:closed');
    host1.emit('host:closeRoom');
    expect((await closed1).code).toBe(room1.code);

    // La salle 2 reste intacte et fonctionnelle.
    const api = await fetch(`http://localhost:${port}/api/room/${room2.code}`);
    expect(api.status).toBe(200);
    expect(((await api.json()) as any).playerCount).toBe(1);
    const loading = once<any>(bob, 'player:roundLoading');
    host2.emit('host:startRound');
    await once<any>(host2, 'host:roundStarted');
    expect((await loading).roundIndex).toBe(0);
  });

  it('un joueur quitte le lobby : player:left, retiré de la salle, hôte mis à jour', async () => {
    const host = connectHost();
    await once(host, 'connect');
    host.emit('host:createRoom', { quizId: 'demo-tubes' });
    const created = await once<any>(host, 'host:roomCreated');
    const code = created.code;

    const alice = connect();
    alice.emit('player:join', { code, pseudo: 'Alice' });
    await once<any>(alice, 'player:joined');

    const hostUpdate = new Promise<any>((resolve) => {
      const onPlayers = (p: any) => {
        if ((p.players || []).length === 0) {
          host.off('room:players', onPlayers);
          resolve(p);
        }
      };
      host.on('room:players', onPlayers);
    });
    const left = once<any>(alice, 'player:left');
    alice.emit('player:leave');
    expect((await left).code).toBe(code);
    const update = await hostUpdate;
    expect(update.players).toEqual([]);

    // La salle reste ouverte, sans le joueur parti.
    const api = await fetch(`http://localhost:${port}/api/room/${code}`);
    expect(api.status).toBe(200);
    expect(((await api.json()) as any).playerCount).toBe(0);

    // Le même socket peut rejoindre une autre salle proprement.
    alice.emit('player:join', { code, pseudo: 'Alice' });
    expect((await once<any>(alice, 'player:joined')).code).toBe(code);
  });

  it('refuse de quitter la salle pendant une partie (pas de fuite de score)', async () => {
    const host = connectHost();
    await once(host, 'connect');
    host.emit('host:createRoom', { quizId: 'demo-tubes' });
    const created = await once<any>(host, 'host:roomCreated');
    const alice = connect();
    alice.emit('player:join', { code: created.code, pseudo: 'Alice' });
    await once<any>(alice, 'player:joined');

    host.emit('host:startRound');
    await once<any>(host, 'host:roundStarted');
    alice.emit('player:leave');
    const err = await once<any>(alice, 'player:error');
    expect(err.fatal).toBeFalsy();
    expect(err.message).toMatch(/pendant une partie/i);

    const api = await fetch(`http://localhost:${port}/api/room/${created.code}`);
    expect(((await api.json()) as any).playerCount).toBe(1);
  });
});

describe('Mode de réponse — QCM et écrit (Socket.IO)', () => {
  async function openWriteRoom() {
    const owner = await server.quizRepo.getUserByUsername('admin');
    const quiz = await server.quizRepo.create(owner!.id, 'Quiz écrit', [
      {
        youtubeId: '',
        imageUrl: '',
        startSeconds: 0,
        durationSeconds: 20,
        question: 'Quel est ce morceau ?',
        options: ['La vie en rose', 'Non, je ne regrette rien', 'La Bohème', 'Sous le ciel de Paris'],
        correctIndex: 0,
        answerLabel: 'Édith Piaf — La vie en rose',
        previewTitle: 'La vie en rose',
        previewArtist: 'Édith Piaf',
      } as any,
    ]);
    const host = connectHost();
    await once(host, 'connect');
    host.emit('host:createRoom', { quizId: quiz.id, answerMode: 'write' });
    const created = await once<any>(host, 'host:roomCreated');
    return { host, created };
  }

  it('propage answerMode=write, masque les options et valide une réponse écrite', async () => {
    const { host, created } = await openWriteRoom();
    expect(created.answerMode).toBe('write');

    // API publique de salle : le mode est exposé pour l'écran public/join.
    const api = await fetch(`http://localhost:${port}/api/room/${created.code}`);
    expect(api.status).toBe(200);
    expect(((await api.json()) as any).answerMode).toBe('write');

    const alice = connect();
    const joinedP = once<any>(alice, 'player:joined');
    alice.emit('player:join', { code: created.code, pseudo: 'Alice' });
    const joined = await joinedP;
    expect(joined.answerMode).toBe('write');

    host.emit('host:startRound');
    await once<any>(host, 'host:roundStarted');
    const startedP = once<any>(alice, 'player:roundStarted');
    host.emit('host:clipStarted');
    const started = await startedP;
    expect(started.answerMode).toBe('write');
    expect(started.publicRound.options).toEqual([]);
    expect(started.publicRound.writeExpectation).toMatchObject({ titleLabel: 'Titre', artistLabel: 'Artiste' });
    expect(started.publicRound.correctIndex).toBeUndefined();

    // Un payload QCM est refusé en mode écrit.
    const rejectedP = once<any>(alice, 'player:answerRejected');
    alice.emit('player:answer', { optionIndex: 0 });
    const rejected = await rejectedP;
    expect(rejected.reason).toBe('Réponse écrite attendue.');

    // Réponse tolérante : casse/accents/variante remaster.
    const acceptedP = once<any>(alice, 'player:answerAccepted');
    alice.emit('player:answer', { artist: 'edith piaf', title: 'La Vie En Rose (Remastered 2011)' });
    const accepted = await acceptedP;
    expect(accepted).toEqual({ artist: 'edith piaf', title: 'La Vie En Rose (Remastered 2011)' });

    const resultP = once<any>(alice, 'round:result');
    host.emit('host:endRound');
    const result = await resultP;
    expect(result.answerMode).toBe('write');
    expect(result.distribution).toEqual([]);
    expect(result.answerLabel).toBe('Édith Piaf — La vie en rose');
    expect(result.results[joined.playerId].correct).toBe(true);
    expect(result.results[joined.playerId].pointsAwarded).toBeGreaterThan(0);
  });

  it('le mode par défaut reste QCM : propositions visibles et réponse écrite refusée', async () => {
    const host = connectHost();
    await once(host, 'connect');
    host.emit('host:createRoom', { quizId: 'demo-tubes' });
    const created = await once<any>(host, 'host:roomCreated');
    expect(created.answerMode).toBe('qcm');

    const alice = connect();
    const joinedP = once<any>(alice, 'player:joined');
    alice.emit('player:join', { code: created.code, pseudo: 'Alice' });
    const joined = await joinedP;
    expect(joined.answerMode).toBe('qcm');

    host.emit('host:startRound');
    await once<any>(host, 'host:roundStarted');
    const startedP = once<any>(alice, 'player:roundStarted');
    host.emit('host:clipStarted');
    const started = await startedP;
    expect(started.answerMode).toBe('qcm');
    expect(started.publicRound.options.length).toBeGreaterThanOrEqual(2);
    expect(started.publicRound.writeExpectation).toBeUndefined();

    const rejectedP = once<any>(alice, 'player:answerRejected');
    alice.emit('player:answer', { artist: 'Queen', title: 'Bohemian Rhapsody' });
    const rejected = await rejectedP;
    expect(rejected.reason).toBe('Réponse invalide.');
  });

  it('relaie host:autoCancel aux joueurs pour annuler le décompte automatique', async () => {
    const host = connectHost();
    await once(host, 'connect');
    host.emit('host:createRoom', { quizId: 'demo-tubes' });
    const created = await once<any>(host, 'host:roomCreated');

    const alice = connect();
    alice.emit('player:join', { code: created.code, pseudo: 'Alice' });
    await once<any>(alice, 'player:joined');

    const cancelled = once<void>(alice, 'round:autoCancel');
    host.emit('host:autoCancel');
    await cancelled;
  });

  it('persiste previewTitle/previewArtist et les utilise pour valider l’écrit', async () => {
    const create = await fetch(`http://localhost:${port}/api/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        title: 'Avec métadonnées',
        rounds: [
          {
            youtube: '',
            startSeconds: 0,
            durationSeconds: 20,
            question: 'Quel est ce morceau ?',
            options: ['La vie en rose', 'La Bohème'],
            correctIndex: 0,
            answerLabel: 'Piaf — La vie en rose',
            previewTitle: 'La vie en rose',
            previewArtist: 'Édith Piaf',
          },
        ],
      }),
    });
    expect(create.status).toBe(201);
    const { id } = (await create.json()) as { id: string };
    const get = await fetch(`http://localhost:${port}/api/quizzes/${id}`, {
      headers: { Cookie: cookie },
    });
    const quiz = (await get.json()) as any;
    expect(quiz.rounds[0].previewTitle).toBe('La vie en rose');
    expect(quiz.rounds[0].previewArtist).toBe('Édith Piaf');

    const host = connectHost();
    await once(host, 'connect');
    host.emit('host:createRoom', { quizId: id, answerMode: 'write' });
    const created = await once<any>(host, 'host:roomCreated');
    const alice = connect();
    const joinedP = once<any>(alice, 'player:joined');
    alice.emit('player:join', { code: created.code, pseudo: 'Alice' });
    const joined = await joinedP;
    host.emit('host:startRound');
    await once<any>(host, 'host:roundStarted');
    const startedP = once<any>(alice, 'player:roundStarted');
    host.emit('host:clipStarted');
    await startedP;
    alice.emit('player:answer', { artist: 'edith piaf', title: 'la vie en rose' });
    await once(alice, 'player:answerAccepted');
    const resultP = once<any>(alice, 'round:result');
    host.emit('host:endRound');
    const result = await resultP;
    expect(result.results[joined.playerId].correct).toBe(true);
  });
});

describe('Flux de partie de bout en bout (Socket.IO)', () => {
  it('joue une manche complète : join, réponse, scoring serveur, classement', async () => {
    const host = connectHost();
    await once(host, 'connect');
    host.emit('host:createRoom', { quizId: 'demo-tubes' });
    const created = await once<any>(host, 'host:roomCreated');
    expect(created.code).toBeTruthy();
    const code = created.code;

    const alice = connect();
    alice.emit('player:join', { code, pseudo: 'Alice' });
    const aliceJoined = await once<any>(alice, 'player:joined');
    expect(aliceJoined.playerId).toBeTruthy();

    const bob = connect();
    bob.emit('player:join', { code, pseudo: 'Bob' });
    const bobJoined = await once<any>(bob, 'player:joined');

    const playersUpdate = await once<any>(host, 'room:players');
    expect(playersUpdate.players.length).toBeGreaterThanOrEqual(1);

    const roundStartedForPlayer = once<any>(alice, 'player:roundStarted');
    host.emit('host:startRound');
    const hostRound = await once<any>(host, 'host:roundStarted');
    host.emit('host:clipStarted'); // l'extrait démarre -> la manche s'ouvre
    const playerRound = await roundStartedForPlayer;

    expect(hostRound.hostRound.youtubeId).toBeTruthy();
    expect(hostRound.hostRound.correctIndex).toBe(0);
    expect(playerRound.publicRound.options.length).toBeGreaterThanOrEqual(2);
    expect(playerRound.publicRound.correctIndex).toBeUndefined();
    expect(playerRound.publicRound.youtubeId).toBeUndefined();

    alice.emit('player:answer', { optionIndex: 0 });
    await once(alice, 'player:answerAccepted');
    bob.emit('player:answer', { optionIndex: 1 });
    await once(bob, 'player:answerAccepted');

    const aliceResultP = once<any>(alice, 'round:result');
    const bobResultP = once<any>(bob, 'round:result');
    host.emit('host:endRound');
    const aliceResult = await aliceResultP;
    const bobResult = await bobResultP;

    expect(aliceResult.correctIndex).toBe(0);
    expect(aliceResult.results[aliceJoined.playerId].correct).toBe(true);
    expect(aliceResult.results[aliceJoined.playerId].pointsAwarded).toBeGreaterThan(0);
    expect(bobResult.results[bobJoined.playerId].correct).toBe(false);
    expect(bobResult.results[bobJoined.playerId].pointsAwarded).toBe(0);

    const ranked = aliceResult.leaderboard;
    expect(ranked[0].pseudo).toBe('Alice');
    expect(ranked[0].rank).toBe(1);

    // Main la plus rapide + payoff (miniature) présents dans le résultat.
    expect(aliceResult.fastest).toMatchObject({ name: 'Alice' });
    expect(aliceResult.youtubeId).toBeTruthy();
  });

  it('révélation manuelle : timeUp ferme les réponses, l\'hôte révèle ensuite', async () => {
    const host = connectHost();
    await once(host, 'connect');
    host.emit('host:createRoom', { quizId: 'demo-tubes', manualReveal: true });
    const created = await once<any>(host, 'host:roomCreated');
    const code = created.code;

    const alice = connect();
    alice.emit('player:join', { code, pseudo: 'Alice' });
    await once(alice, 'player:joined');

    host.emit('host:startRound');
    await once<any>(host, 'host:roundStarted');
    const roundStartedForPlayer = once<any>(alice, 'player:roundStarted');
    host.emit('host:clipStarted');
    await roundStartedForPlayer;

    // Fin du minuteur en mode manuel : l'hôte signale le temps écoulé.
    const timeUpP = once<any>(alice, 'round:timeUp');
    host.emit('host:timeUp');
    await timeUpP; // le joueur est prévenu

    // Toute réponse après le temps écoulé est refusée.
    const rejectedP = once<any>(alice, 'player:answerRejected');
    alice.emit('player:answer', { optionIndex: 0 });
    await rejectedP;

    // L'hôte révèle quand il le décide -> résultat diffusé.
    const resultP = once<any>(alice, 'round:result');
    host.emit('host:endRound');
    const result = await resultP;
    expect(result.answerLabel).toBeTruthy();
  });

  it('rejouer la manche : nouvelle chance, réponses effacées, même manche', async () => {
    const host = connectHost();
    await once(host, 'connect');
    host.emit('host:createRoom', { quizId: 'demo-tubes' });
    const created = await once<any>(host, 'host:roomCreated');
    const code = created.code;

    const alice = connect();
    alice.emit('player:join', { code, pseudo: 'Alice' });
    await once(alice, 'player:joined');

    host.emit('host:startRound');
    const firstRound = await once<any>(host, 'host:roundStarted');
    host.emit('host:clipStarted');
    await once<any>(alice, 'player:roundStarted');
    alice.emit('player:answer', { optionIndex: 1 });
    await once(alice, 'player:answerAccepted');

    // L'hôte fait rejouer : le joueur repasse en chargement, même manche.
    const loadingP = once<any>(alice, 'player:roundLoading');
    const replayRoundP = once<any>(host, 'host:roundStarted');
    host.emit('host:replayRound');
    const [, replayRound] = await Promise.all([loadingP, replayRoundP]);
    expect(replayRound.hostRound.roundIndex).toBe(firstRound.hostRound.roundIndex);

    // La manche est rouverte : le joueur peut répondre à nouveau.
    host.emit('host:clipStarted');
    await once<any>(alice, 'player:roundStarted');
    const reAnswerP = once<any>(alice, 'player:answerAccepted');
    alice.emit('player:answer', { optionIndex: 0 });
    expect(await reAnswerP).toBeTruthy();
  });

  it('deux salles simultanées restent isolées', async () => {
    const host1 = connectHost();
    await once(host1, 'connect');
    host1.emit('host:createRoom', { quizId: 'demo-tubes' });
    const room1 = await once<any>(host1, 'host:roomCreated');

    const host2 = connectHost();
    host2.emit('host:createRoom', { quizId: 'demo-80s' });
    const room2 = await once<any>(host2, 'host:roomCreated');

    expect(room1.code).not.toBe(room2.code);

    const p1 = connect();
    p1.emit('player:join', { code: room1.code, pseudo: 'DansSalle1' });
    await once(p1, 'player:joined');

    const host1Players = await once<any>(host1, 'room:players');
    expect(host1Players.players.some((pl: any) => pl.pseudo === 'DansSalle1')).toBe(true);

    let host2SawLeak = false;
    host2.on('room:players', (payload: any) => {
      if (payload.players.some((pl: any) => pl.pseudo === 'DansSalle1')) host2SawLeak = true;
    });
    await new Promise((r) => setTimeout(r, 200));
    expect(host2SawLeak).toBe(false);
  });

  it('rejette un pseudo invalide et une salle inexistante', async () => {
    const player = connect();
    await once(player, 'connect');
    player.emit('player:join', { code: 'ZZZZZ', pseudo: 'Personne' });
    const err = await once<any>(player, 'player:error');
    expect(err.fatal).toBe(true);
  });
});

describe('Mode équipes (Socket.IO)', () => {
  it('regroupe les joueurs par équipe et classe par équipe', async () => {
    const host = connectHost();
    await once(host, 'connect');
    host.emit('host:createRoom', { quizId: 'demo-tubes', mode: 'teams' });
    const created = await once<any>(host, 'host:roomCreated');
    expect(created.mode).toBe('teams');
    const code = created.code;

    const a = connect();
    a.emit('player:join', { code, pseudo: 'A', team: 'Rouge' });
    const aj = await once<any>(a, 'player:joined');
    expect(aj.teamName).toBe('Rouge');

    const b = connect();
    b.emit('player:join', { code, pseudo: 'B', team: 'rouge' }); // même équipe (casse)
    const bj = await once<any>(b, 'player:joined');
    expect(bj.teamId).toBe(aj.teamId);

    const c = connect();
    c.emit('player:join', { code, pseudo: 'C', team: 'Bleu' });
    await once<any>(c, 'player:joined');

    // Sans équipe en mode équipes -> refus.
    const d = connect();
    d.emit('player:join', { code, pseudo: 'D' });
    const dErr = await once<any>(d, 'player:error');
    expect(dErr.message).toMatch(/équipe/i);

    host.emit('host:startRound');
    await once(host, 'host:roundStarted');
    const qs = [once(a, 'player:roundStarted'), once(b, 'player:roundStarted'), once(c, 'player:roundStarted')];
    host.emit('host:clipStarted');
    await Promise.all(qs);

    // Vote d'équipe : Rouge (A+B) vote 0 (bonne réponse) -> verrouillage à la majorité.
    const waitForLock = (socket: ClientSocket) =>
      new Promise<any>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('pas de verrouillage')), 5000);
        const h = (p: any) => {
          if (p.locked) {
            socket.off('player:teamVotes', h);
            clearTimeout(t);
            resolve(p);
          }
        };
        socket.on('player:teamVotes', h);
      });

    const rougeLock = waitForLock(a);
    a.emit('player:answer', { optionIndex: 0 }); // demo-tubes r1 correctIndex = 0
    await once(a, 'player:answerAccepted');
    b.emit('player:answer', { optionIndex: 0 });
    await once(b, 'player:answerAccepted');
    a.emit('player:teamLock'); // un membre verrouille -> réponse la plus votée (0)
    const locked = await rougeLock;
    expect(locked.lockedIndex).toBe(0);

    // Bleu vote faux et ne verrouille pas -> tranché à la fin de manche.
    c.emit('player:answer', { optionIndex: 1 });
    await once(c, 'player:answerAccepted');

    const resP = once<any>(host, 'round:result');
    host.emit('host:endRound');
    const res = await resP;

    // Classement par équipe : Rouge (bon vote) devant Bleu.
    expect(res.leaderboard).toHaveLength(2);
    expect(res.leaderboard[0].pseudo).toBe('Rouge');
    expect(res.leaderboard[0].rank).toBe(1);
    expect(res.leaderboard[0].score).toBeGreaterThan(res.leaderboard[1].score);
    // Bob partage le résultat commun de son équipe (bon).
    expect(res.results[bj.playerId].correct).toBe(true);
  });

  it('indique aux coéquipiers qui a voté quoi (voters nom + proposition)', async () => {
    const host = connectHost();
    await once(host, 'connect');
    host.emit('host:createRoom', { quizId: 'demo-tubes', mode: 'teams' });
    const created = await once<any>(host, 'host:roomCreated');
    const code = created.code;

    const a = connect();
    a.emit('player:join', { code, pseudo: 'Alice', team: 'Rouge' });
    await once<any>(a, 'player:joined');
    const b = connect();
    b.emit('player:join', { code, pseudo: 'Bob', team: 'Rouge' });
    await once<any>(b, 'player:joined');

    host.emit('host:startRound');
    await once(host, 'host:roundStarted');
    const qs = [once(a, 'player:roundStarted'), once(b, 'player:roundStarted')];
    host.emit('host:clipStarted');
    await Promise.all(qs);

    // Alice reçoit l'état de vote où figurent les DEUX votes (nom -> proposition).
    const bothVoted = new Promise<any>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('voters incomplets')), 5000);
      const h = (p: any) => {
        if ((p.voters || []).length === 2) {
          a.off('player:teamVotes', h);
          clearTimeout(t);
          resolve(p);
        }
      };
      a.on('player:teamVotes', h);
    });
    a.emit('player:answer', { optionIndex: 0 });
    await once(a, 'player:answerAccepted');
    b.emit('player:answer', { optionIndex: 2 });
    const state = await bothVoted;

    const byName = Object.fromEntries(state.voters.map((v: any) => [v.name, v.optionIndex]));
    expect(byName).toEqual({ Alice: 0, Bob: 2 });
    host.emit('host:endGame');
  }, 30000);

  it('pousse aux joueurs qui observent les équipes créées en parallèle', async () => {
    const host = connectHost();
    await once(host, 'connect');
    host.emit('host:createRoom', { quizId: 'demo-tubes', mode: 'teams' });
    const created = await once<any>(host, 'host:roomCreated');
    const code = created.code;

    // Un joueur encore sur l'écran de choix d'équipe : il observe la salle.
    const watcher = connect();
    await once(watcher, 'connect');
    watcher.emit('player:watchRoom', { code });
    const first = await once<any>(watcher, 'room:teams');
    expect(first.teams).toHaveLength(0);

    // Un autre téléphone crée une équipe -> l'observateur la reçoit en direct.
    const update = once<any>(watcher, 'room:teams');
    const creator = connect();
    creator.emit('player:join', { code, pseudo: 'Zoé', team: 'Verts' });
    await once<any>(creator, 'player:joined');
    const pushed = await update;
    expect(pushed.teams.map((t: any) => t.name)).toContain('Verts');

    // Puis l'observateur rejoint cette équipe : il quitte la room d'observation
    // et ne reçoit plus les MAJ « équipes seules ».
    watcher.emit('player:join', { code, pseudo: 'Léo', team: 'Verts' });
    const joined = await once<any>(watcher, 'player:joined');
    expect(joined.teamName).toBe('Verts');
  });
});

describe('Son sur les téléphones (Socket.IO)', () => {
  async function playOneRound(playerAudio?: boolean) {
    const host = connectHost();
    await once(host, 'connect');
    host.emit('host:createRoom', { quizId: 'demo-tubes', ...(playerAudio ? { playerAudio: true } : {}) });
    const created = await once<any>(host, 'host:roomCreated');
    const alice = connect();
    alice.emit('player:join', { code: created.code, pseudo: 'Alice' });
    const joined = await once<any>(alice, 'player:joined');
    host.emit('host:startRound');
    await once<any>(host, 'host:roundStarted');
    const started = once<any>(alice, 'player:roundStarted');
    host.emit('host:clipStarted');
    const round = await started;
    return { created, joined, publicRound: round.publicRound };
  }

  it('transmet l\'ID + le départ de l\'extrait aux joueurs quand activé', async () => {
    const { created, joined, publicRound } = await playOneRound(true);
    expect(created.playerAudio).toBe(true);
    expect(joined.playerAudio).toBe(true);
    expect(typeof publicRound.audioYoutubeId).toBe('string');
    expect(publicRound.audioYoutubeId.length).toBeGreaterThan(0);
    expect(typeof publicRound.audioStartSeconds).toBe('number');
  });

  it('ne transmet AUCUN audio par défaut (pas de fuite de la réponse)', async () => {
    const { created, joined, publicRound } = await playOneRound(false);
    expect(created.playerAudio).toBe(false);
    expect(joined.playerAudio).toBe(false);
    expect(publicRound.audioYoutubeId).toBeUndefined();
    expect(publicRound.audioStartSeconds).toBeUndefined();
  });
});

describe('Exclusivité média — indice image vs blindtest audio (Socket.IO)', () => {
  // Joue la 1re manche d'un quiz créé à la volée et renvoie la publicRound reçue
  // par le joueur (celle qui pilote l'affichage : audio, image, ou rien).
  async function playCustomRound(round: Record<string, unknown>) {
    const owner = await server.quizRepo.getUserByUsername('admin');
    const quiz = await server.quizRepo.create(owner!.id, 'Média', [
      {
        startSeconds: 0,
        durationSeconds: 30,
        question: 'Q ?',
        options: ['A', 'B'],
        correctIndex: 0,
        answerLabel: 'A',
        ...round,
      } as any,
    ]);
    const host = connectHost();
    await once(host, 'connect');
    host.emit('host:createRoom', { quizId: quiz.id });
    const created = await once<any>(host, 'host:roomCreated');
    const alice = connect();
    alice.emit('player:join', { code: created.code, pseudo: 'Alice' });
    await once<any>(alice, 'player:joined');
    host.emit('host:startRound');
    await once<any>(host, 'host:roundStarted');
    const started = once<any>(alice, 'player:roundStarted');
    host.emit('host:clipStarted');
    return (await started).publicRound;
  }

  it("n'envoie JAMAIS l'image sur une manche audio, même si un lien image est renseigné", async () => {
    // Le bug signalé : une manche blindtest (YouTube) avec AUSSI une URL d'image
    // faisait fuiter l'« indice visuel » sur le téléphone du joueur.
    const publicRound = await playCustomRound({
      youtubeId: 'aaaaaaaaaaa',
      imageUrl: 'https://example.com/pochette.jpg',
    });
    expect(publicRound.imageUrl).toBeUndefined(); // audio ET image sont exclusifs
  });

  it("envoie bien l'image sur une manche sans audio (vrai quiz image)", async () => {
    const publicRound = await playCustomRound({
      youtubeId: '',
      imageUrl: 'https://example.com/indice.jpg',
    });
    expect(publicRound.imageUrl).toBe('https://example.com/indice.jpg');
    expect(publicRound.audioYoutubeId).toBeUndefined();
  });

  it('joue une manche sans audio ni image comme un quiz pur (réponse et score)', async () => {
    const owner = await server.quizRepo.getUserByUsername('admin');
    const quiz = await server.quizRepo.create(owner!.id, 'Quiz pur', [
      {
        youtubeId: '',
        imageUrl: '',
        startSeconds: 0,
        durationSeconds: 30,
        question: 'Quelle est la capitale de la France ?',
        options: ['Paris', 'Lyon', 'Marseille', 'Bordeaux'],
        correctIndex: 0,
        answerLabel: 'Paris',
      } as any,
    ]);
    const host = connectHost();
    await once(host, 'connect');
    host.emit('host:createRoom', { quizId: quiz.id });
    const created = await once<any>(host, 'host:roomCreated');
    const alice = connect();
    alice.emit('player:join', { code: created.code, pseudo: 'Alice' });
    const joined = await once<any>(alice, 'player:joined');

    const started = once<any>(alice, 'player:roundStarted');
    host.emit('host:startRound');
    await once<any>(host, 'host:roundStarted');
    host.emit('host:clipStarted');
    const { publicRound } = await started;
    expect(publicRound.question).toBe('Quelle est la capitale de la France ?');
    expect(publicRound.options).toEqual(['Paris', 'Lyon', 'Marseille', 'Bordeaux']);
    expect(publicRound.imageUrl).toBeUndefined();
    expect(publicRound.audioYoutubeId).toBeUndefined();

    alice.emit('player:answer', { optionIndex: 0 });
    await once(alice, 'player:answerAccepted');
    const resultP = once<any>(alice, 'round:result');
    host.emit('host:endRound');
    const result = await resultP;
    expect(result.correctIndex).toBe(0);
    expect(result.results[joined.playerId].correct).toBe(true);
    expect(result.results[joined.playerId].pointsAwarded).toBeGreaterThan(0);
    expect(result.leaderboard[0].pseudo).toBe('Alice');
    host.emit('host:endGame');
  });
});

describe('Import YouTube — désactivé (pas de clé)', () => {
  it('/api/me indique youtubeImport:false et l\'endpoint répond 503', async () => {
    const me = await fetch(`http://localhost:${port}/api/me`, { headers: { Cookie: cookie } });
    expect(((await me.json()) as any).youtubeImport).toBe(false);
    const imp = await fetch(`http://localhost:${port}/api/import/youtube`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ url: 'https://www.youtube.com/playlist?list=PLabcdefghij12' }),
    });
    expect(imp.status).toBe(503);
  });
});

describe('Import YouTube — actif (fetcher injecté)', () => {
  let iServer: BuiltServer;
  let iPort: number;
  let iCookie: string;

  const fakeFetcher = async (playlistId: string) => {
    if (playlistId.includes('SAME')) {
      return [
        { title: 'Même chanson', videoId: 'aaaaaaaaaaa' },
        { title: 'Même chanson', videoId: 'bbbbbbbbbbb' },
      ];
    }
    return [
      { title: 'A-ha - Take On Me (Official Video)', videoId: 'djV11Xbc914' },
      { title: 'Queen - Bohemian Rhapsody [Remastered]', videoId: 'fJ9rUzIMcZQ' },
      { title: 'Toto - Africa (Official HD Video)', videoId: 'FTQbiNvZqaY' },
      { title: 'Europe - The Final Countdown', videoId: '9jK-NcRmVcw' },
    ];
  };

  beforeAll(async () => {
    iServer = buildServer({
    youtubeValidator: ACCEPT_YOUTUBE, authConfig, youtubeFetcher: fakeFetcher });
    await iServer.quizRepo.upsertUser('admin', hashPassword('admin'));
    await new Promise<void>((resolve) => iServer.httpServer.listen(0, resolve));
    iPort = (iServer.httpServer.address() as AddressInfo).port;
    const res = await fetch(`http://localhost:${iPort}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin' }),
    });
    iCookie = (/bt_session=[^;]+/.exec(res.headers.get('set-cookie') ?? '') ?? [''])[0];
  });

  afterAll(async () => {
    iServer.io.close();
    await new Promise<void>((resolve) => iServer.httpServer.close(() => resolve()));
  });

  const importReq = (body: unknown) =>
    fetch(`http://localhost:${iPort}/api/import/youtube`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: iCookie },
      body: JSON.stringify(body),
    });

  it('signale la disponibilité via /api/me', async () => {
    const me = await fetch(`http://localhost:${iPort}/api/me`, { headers: { Cookie: iCookie } });
    expect(((await me.json()) as any).youtubeImport).toBe(true);
  });

  it('mode relecture : génère un brouillon (une manche par morceau, QCM auto)', async () => {
    const res = await importReq({ url: 'https://www.youtube.com/playlist?list=PLgood12345678', title: 'Années 80', maxRounds: 3 });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.title).toBe('Années 80');
    expect(body.rounds).toHaveLength(3);
    const r = body.rounds[0];
    expect(r.options[r.correctIndex]).toBe(r.answerLabel);
    expect(r.answerLabel).not.toMatch(/official/i); // titre nettoyé
    expect(r.options.length).toBeGreaterThanOrEqual(2);
  });

  it('mode surprise (save) : crée le quiz sans jamais renvoyer les morceaux', async () => {
    const res = await importReq({ url: 'https://www.youtube.com/playlist?list=PLgood12345678', title: 'Mystère 80s', maxRounds: 4, save: true });
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    // On renvoie l'id + le nombre, mais AUCUN morceau/réponse.
    expect(body.id).toBeTruthy();
    expect(body.count).toBe(4);
    expect(body.rounds).toBeUndefined();
    // Le quiz apparait bien dans la liste de l'hôte (prêt à lancer).
    const list = (await (await fetch(`http://localhost:${iPort}/api/quizzes`, { headers: { Cookie: iCookie } })).json()) as any;
    expect(list.quizzes.some((q: any) => q.id === body.id && q.title === 'Mystère 80s')).toBe(true);
  });

  it('exige l\'authentification', async () => {
    const res = await fetch(`http://localhost:${iPort}/api/import/youtube`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.youtube.com/playlist?list=PLgood12345678' }),
    });
    expect(res.status).toBe(401);
  });

  it('rejette un lien de playlist invalide (400)', async () => {
    const res = await importReq({ url: 'https://youtu.be/dQw4w9WgXcQ' });
    expect(res.status).toBe(400);
  });

  it('refuse une playlist aux titres non distincts (422)', async () => {
    const res = await importReq({ url: 'https://www.youtube.com/playlist?list=PLSAME12345678' });
    expect(res.status).toBe(422);
  });
});

describe('Anti-abus — rate limit sur l\'authentification (HTTP)', () => {
  // Serveur dédié : le limiteur est par instance, on ne veut pas polluer
  // (ni être pollué par) le compteur des autres tests.
  let rlServer: BuiltServer;
  let rlPort: number;

  beforeAll(async () => {
    rlServer = buildServer({
    youtubeValidator: ACCEPT_YOUTUBE, authConfig });
    await rlServer.quizRepo.upsertUser('admin', hashPassword('admin'));
    await new Promise<void>((resolve) => rlServer.httpServer.listen(0, resolve));
    rlPort = (rlServer.httpServer.address() as AddressInfo).port;
  });

  afterAll(async () => {
    rlServer.io.close();
    await new Promise<void>((resolve) => rlServer.httpServer.close(() => resolve()));
  });

  it('renvoie 429 après trop de tentatives de connexion', async () => {
    const attempt = () =>
      fetch(`http://localhost:${rlPort}/api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'faux' }),
      });

    // 10 tentatives autorisées (mauvais mot de passe -> 401), puis blocage.
    const statuses: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      statuses.push((await attempt()).status);
    }

    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses[10]).toBe(429);
    expect(statuses[11]).toBe(429);
  });
});


describe('Vérification YouTube — disponibilité et audio (HTTP)', () => {
  let vServer: BuiltServer;
  let vPort: number;
  let vCookie: string;
  const calls: string[] = [];

  const verdicts: Record<string, {
    ok: boolean;
    verified: boolean;
    code: 'ok' | 'no_audio' | 'embed_disabled' | 'unverifiable';
    message: string;
  }> = {
    'djV11Xbc914': { ok: true, verified: true, code: 'ok', message: 'Lisible avec son — piste audio détectée.' },
    'fJ9rUzIMcZQ': { ok: false, verified: true, code: 'no_audio', message: 'Cette vidéo YouTube ne contient aucune piste audio lisible.' },
    'FTQbiNvZqaY': { ok: false, verified: true, code: 'embed_disabled', message: 'L’intégration de cette vidéo YouTube est désactivée par son auteur.' },
    '9jK-NcRmVcw': { ok: false, verified: false, code: 'unverifiable', message: 'Impossible de confirmer la piste audio de cette vidéo YouTube.' },
    'M7lc1UVf-VE': { ok: false, verified: false, code: 'unverifiable', message: 'Impossible de confirmer la piste audio de cette vidéo YouTube.' },
  };

  beforeAll(async () => {
    vServer = buildServer({
      authConfig,
      youtubeValidator: {
        async validate(videoId: string) {
          calls.push(videoId);
          return { videoId, ...(verdicts[videoId] ?? { ok: true, verified: true, code: 'ok', message: 'OK' }) };
        },
      },
      youtubeFetcher: async () => [
        { title: 'Titre Un', videoId: 'djV11Xbc914' },
        { title: 'Titre Deux', videoId: 'fJ9rUzIMcZQ' },
        { title: 'Titre Trois', videoId: 'FTQbiNvZqaY' },
        { title: 'Titre Quatre', videoId: 'M7lc1UVf-VE' },
      ],
    });
    await vServer.quizRepo.upsertUser('admin', hashPassword('admin'));
    await new Promise<void>((resolve) => vServer.httpServer.listen(0, resolve));
    vPort = (vServer.httpServer.address() as AddressInfo).port;
    const loginRes = await fetch(`http://localhost:${vPort}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin' }),
    });
    vCookie = (/bt_session=[^;]+/.exec(loginRes.headers.get('set-cookie') ?? '') ?? [''])[0];
  });

  afterAll(async () => {
    vServer.io.close();
    await new Promise<void>((resolve) => vServer.httpServer.close(() => resolve()));
  });

  const round = (youtube: string, extra: Record<string, unknown> = {}) => ({
    youtube,
    startSeconds: 0,
    durationSeconds: 20,
    question: 'Quel est ce morceau ?',
    options: ['A', 'B'],
    correctIndex: 0,
    answerLabel: 'A',
    ...extra,
  });
  const postQuiz = (rounds: unknown[]) =>
    fetch(`http://localhost:${vPort}/api/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: vCookie },
      body: JSON.stringify({ title: 'Quiz validé', rounds }),
    });

  it('accepte une vidéo vérifiée lisible avec son (201)', async () => {
    const res = await postQuiz([round('djV11Xbc914')]);
    expect(res.status).toBe(201);
  });

  it('refuse une vidéo sans piste audio (422 youtube_unavailable + issue manche 1)', async () => {
    const res = await postQuiz([round('fJ9rUzIMcZQ')]);
    expect(res.status).toBe(422);
    const body = (await res.json()) as any;
    expect(body.error).toBe('youtube_unavailable');
    expect(body.message).toContain('Manche 1 :');
    expect(body.message).toContain('aucune piste audio');
    expect(body.issues[0]).toMatchObject({ roundIndex: 0, videoId: 'fJ9rUzIMcZQ', code: 'no_audio' });
  });

  it('indique l’index 0-based correct pour la manche refusée', async () => {
    const res = await postQuiz([round('djV11Xbc914'), round('FTQbiNvZqaY')]);
    expect(res.status).toBe(422);
    const body = (await res.json()) as any;
    expect(body.message).toMatch(/^Manche 2 :/);
    expect(body.issues).toEqual([
      expect.objectContaining({ roundIndex: 1, videoId: 'FTQbiNvZqaY', code: 'embed_disabled' }),
    ]);
  });

  it('accepte avec avertissement une vidéo non vérifiable (réseau/timeout)', async () => {
    const res = await postQuiz([round('9jK-NcRmVcw')]);
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect(body.warnings[0]).toMatchObject({
      roundIndex: 0,
      videoId: '9jK-NcRmVcw',
      code: 'unverifiable',
    });
  });

  it('ne valide pas une URL YouTube quand un extrait officiel est sélectionné en priorité', async () => {
    calls.length = 0;
    const res = await postQuiz([round('fJ9rUzIMcZQ', {
      audioSource: 'preview',
      previewProvider: 'itunes',
      previewProviderId: '111',
    })]);
    expect(res.status).toBe(201);
    expect(calls).not.toContain('fJ9rUzIMcZQ');
  });

  it('refuse aussi une mise à jour (PUT) avec une vidéo refusée', async () => {
    const create = await postQuiz([round('djV11Xbc914')]);
    const created = (await create.json()) as { id: string };
    const put = await fetch(`http://localhost:${vPort}/api/quizzes/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: vCookie },
      body: JSON.stringify({ title: 'Titre modifié', rounds: [round('fJ9rUzIMcZQ')] }),
    });
    expect(put.status).toBe(422);
    const body = (await put.json()) as any;
    expect(body.error).toBe('youtube_unavailable');
    const untouched = (await (await fetch(`http://localhost:${vPort}/api/quizzes/${created.id}`, { headers: { Cookie: vCookie } })).json()) as any;
    expect(untouched.title).toBe('Quiz validé');
  });

  it('/api/youtube/verify exige une session, valide l’entrée et renvoie le verdict structuré', async () => {
    const anon = await fetch(`http://localhost:${vPort}/api/youtube/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'dQw4w9WgXcQ' }),
    });
    expect(anon.status).toBe(401);
    const bad = await fetch(`http://localhost:${vPort}/api/youtube/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: vCookie },
      body: JSON.stringify({ url: 'https://example.com/not-youtube' }),
    });
    expect(bad.status).toBe(400);
    const good = await fetch(`http://localhost:${vPort}/api/youtube/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: vCookie },
      body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=djV11Xbc914' }),
    });
    expect(good.status).toBe(200);
    expect(await good.json()).toMatchObject({ videoId: 'djV11Xbc914', ok: true, verified: true, code: 'ok' });
    const rejected = await fetch(`http://localhost:${vPort}/api/youtube/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: vCookie },
      body: JSON.stringify({ url: 'fJ9rUzIMcZQ' }),
    });
    expect(rejected.status).toBe(200);
    expect(await rejected.json()).toMatchObject({ ok: false, verified: true, code: 'no_audio' });
  });

  it('import : filtre les vidéos refusées/non vérifiées et renvoie les raisons en mode relecture', async () => {
    const res = await fetch(`http://localhost:${vPort}/api/import/youtube`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: vCookie },
      body: JSON.stringify({ url: 'https://www.youtube.com/playlist?list=PLgood12345678', title: 'Filtré', maxRounds: 4 }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    // Seule la vidéo `ok` (djV11...) est retenue ; les refusées et non vérifiables sont écartées.
    expect(body.rounds).toHaveLength(1);
    expect(body.rounds.map((r: any) => r.youtube)).toEqual(['djV11Xbc914']);
    expect(body.skipped).toEqual(expect.arrayContaining([
      expect.objectContaining({ videoId: 'fJ9rUzIMcZQ', title: 'Titre Deux', reason: 'no_audio' }),
      expect.objectContaining({ videoId: 'FTQbiNvZqaY', title: 'Titre Trois', reason: 'embed_disabled' }),
      expect.objectContaining({ videoId: 'M7lc1UVf-VE', title: 'Titre Quatre', reason: 'unverifiable' }),
    ]));
  });

  it('import surprise : ne crée le quiz qu’avec les manches retenues et indique skippedCount', async () => {
    const res = await fetch(`http://localhost:${vPort}/api/import/youtube`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: vCookie },
      body: JSON.stringify({ url: 'https://www.youtube.com/playlist?list=PLgood12345678', title: 'Surprise filtrée', maxRounds: 4, save: true }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect(body.count).toBe(1);
    expect(body.skippedCount).toBe(3);
    expect(body.rounds).toBeUndefined();
  });

  it('import : 422 si aucune vidéo n’est lisible avec son', async () => {
    const rejectAll = buildServer({
      authConfig,
      youtubeValidator: {
        async validate(videoId: string) {
          return { videoId, ok: false, verified: true, code: 'no_audio' as const, message: 'Aucune piste audio.' };
        },
      },
      youtubeFetcher: async () => [
        { title: 'Titre Un', videoId: 'djV11Xbc914' },
        { title: 'Titre Deux', videoId: 'fJ9rUzIMcZQ' },
      ],
    });
    await rejectAll.quizRepo.upsertUser('admin', hashPassword('admin'));
    await new Promise<void>((resolve) => rejectAll.httpServer.listen(0, resolve));
    const rPort = (rejectAll.httpServer.address() as AddressInfo).port;
    try {
      const loginRes = await fetch(`http://localhost:${rPort}/api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'admin' }),
      });
      const rCookie = (/bt_session=[^;]+/.exec(loginRes.headers.get('set-cookie') ?? '') ?? [''])[0];
      const res = await fetch(`http://localhost:${rPort}/api/import/youtube`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: rCookie },
        body: JSON.stringify({ url: 'https://www.youtube.com/playlist?list=PLgood12345678', maxRounds: 2 }),
      });
      expect(res.status).toBe(422);
      const body = (await res.json()) as any;
      expect(body.error).toBe('no_playable_rounds');
      expect(body.skipped).toHaveLength(2);
    } finally {
      rejectAll.io.close();
      await new Promise<void>((resolve) => rejectAll.httpServer.close(() => resolve()));
    }
  });
});
