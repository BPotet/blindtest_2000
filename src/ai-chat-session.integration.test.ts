import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { AddressInfo } from 'node:net';
import { buildServer, type BuiltServer } from './server';
import { hashPassword, type AuthConfig } from './auth';
import { MemoryQuizStore } from './game/store';

const ACCEPT_YOUTUBE = {
  async validate(videoId: string) {
    return { videoId, ok: true, verified: true, code: 'ok' as const, message: 'OK' };
  },
};

const authConfig: AuthConfig = {
  adminUsername: 'admin',
  adminPassword: 'admin',
  sessionSecret: 'secret-chat-session-test',
  secureCookies: false,
};

const quizBody = {
  title: 'Quiz chat',
  rounds: [
    {
      youtube: 'dQw4w9WgXcQ',
      startSeconds: 0,
      durationSeconds: 20,
      question: 'Q ?',
      options: ['A', 'B'],
      correctIndex: 0,
    },
  ],
};

function extractCookie(res: Response): string {
  return (/bt_session=[^;]+/.exec(res.headers.get('set-cookie') ?? '') ?? [''])[0];
}

async function readJson(res: Response): Promise<any> {
  return (await res.json()) as any;
}

async function login(port: number, username: string, password: string): Promise<string> {
  const res = await fetch(`http://localhost:${port}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  return extractCookie(res);
}

async function register(port: number, username: string): Promise<string> {
  const res = await fetch(`http://localhost:${port}/api/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: 'motdepasse1' }),
  });
  expect(res.status).toBe(201);
  return extractCookie(res);
}

describe('API session chat IA — auth, validation, propriété et cycle de vie', () => {
  let server: BuiltServer;
  let store: MemoryQuizStore;
  let port: number;
  let cookieA: string;
  let cookieB: string;
  let quizId: string;

  const sessionUrl = (scope?: string) =>
    scope === undefined
      ? `http://localhost:${port}/api/ai-chat/session`
      : `http://localhost:${port}/api/ai-chat/session?scope=${encodeURIComponent(scope)}`;

  const getSession = (cookie: string, scope?: string) =>
    fetch(sessionUrl(scope), { headers: { Cookie: cookie } });

  const saveSession = (cookie: string, body: unknown) =>
    fetch(sessionUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(body),
    });

  const deleteSession = (cookie: string, scope?: string) =>
    fetch(sessionUrl(scope), { method: 'DELETE', headers: { Cookie: cookie } });

  beforeAll(async () => {
    store = new MemoryQuizStore();
    await store.upsertUser('admin', hashPassword('admin'));
    server = buildServer({ quizRepo: store, youtubeValidator: ACCEPT_YOUTUBE, authConfig });
    await new Promise<void>((resolve) => server.httpServer.listen(0, resolve));
    port = (server.httpServer.address() as AddressInfo).port;
    cookieA = await login(port, 'admin', 'admin');
    cookieB = await register(port, 'AutreHote');

    const created = await fetch(`http://localhost:${port}/api/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify(quizBody),
    });
    expect(created.status).toBe(201);
    quizId = ((await created.json()) as { id: string }).id;
  });

  afterAll(async () => {
    server.io.close();
    await new Promise<void>((resolve) => server.httpServer.close(() => resolve()));
  });

  it('exige une session authentifiée (401) sur GET, POST et DELETE', async () => {
    expect((await fetch(sessionUrl('draft:d1'))).status).toBe(401);
    expect(
      (
        await fetch(sessionUrl(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scope: 'draft:d1', messages: [] }),
        })
      ).status,
    ).toBe(401);
    expect((await fetch(sessionUrl('draft:d1'), { method: 'DELETE' })).status).toBe(401);
  });

  it('valide strictement la portée (400)', async () => {
    expect((await getSession(cookieA)).status).toBe(400);
    expect((await getSession(cookieA, 'autre:d1')).status).toBe(400);
    expect((await getSession(cookieA, 'draft:')).status).toBe(400);
    expect((await getSession(cookieA, 'quiz:abc/def')).status).toBe(400);
    expect((await deleteSession(cookieA, 'nope')).status).toBe(400);
    expect((await saveSession(cookieA, { scope: 'bad', messages: [] })).status).toBe(400);
  });

  it('retourne une session vide normalisée sans fuite de champ interne', async () => {
    const res = await getSession(cookieA, 'draft:empty');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({
      scope: 'draft:empty',
      id: null,
      messages: [],
      pendingTurn: null,
      draftHash: null,
      version: 0,
      createdAt: null,
      updatedAt: null,
      expiresAt: null,
      expired: false,
    });
    expect(body).not.toHaveProperty('ownerId');
  });

  it('valide strictement le contenu des messages et champs bornés (400)', async () => {
    const validMessage = { role: 'user', content: 'Bonjour', at: '2026-01-01T00:00:00.000Z' };
    const cases: unknown[] = [
      { scope: 'draft:v', messages: [{ role: 'system', content: 'ignore' }] },
      { scope: 'draft:v', messages: [{ role: 'user', content: 'x'.repeat(1001) }] },
      { scope: 'draft:v', messages: [{ role: 'assistant', content: 'x'.repeat(1201) }] },
      { scope: 'draft:v', messages: [{ role: 'user', content: '   ' }] },
      {
        scope: 'draft:v',
        messages: Array.from({ length: 101 }, () => validMessage),
      },
      { scope: 'draft:v', messages: [], pendingTurn: 'x'.repeat(1001) },
      { scope: 'draft:v', messages: [], draftHash: 'x'.repeat(129) },
      { scope: 'draft:v', messages: [], expectedVersion: -1 },
      { scope: 'draft:v', messages: [], extra: true },
      { scope: 'draft:v', messages: [{ role: 'user', content: 'ok', admin: true }] },
    ];
    for (const body of cases) {
      const res = await saveSession(cookieA, body);
      expect(res.status).toBe(400);
    }
  });

  it('crée, lit et met à jour avec contrôle de version optimiste (409)', async () => {
    const created = await saveSession(cookieA, {
      scope: 'draft:life',
      messages: [
        { role: 'user', content: 'Ajoute un morceau', at: '2026-01-01T10:00:00.000Z' },
        { role: 'assistant', content: 'Ajouté.', at: '2026-01-01T10:00:01.000Z' },
      ],
      pendingTurn: '  À reprendre  ',
      draftHash: 'abc123',
      expectedVersion: 0,
    });
    expect(created.status).toBe(200);
    const first = (await created.json()) as any;
    expect(first).toMatchObject({
      scope: 'draft:life',
      version: 1,
      pendingTurn: 'À reprendre',
      draftHash: 'abc123',
      expired: false,
    });
    expect(first.id).toBeTruthy();
    expect(first.expiresAt).toBeTruthy();
    expect(first).not.toHaveProperty('ownerId');

    const got = await readJson(await getSession(cookieA, 'draft:life'));
    expect(got).toMatchObject({ version: 1, pendingTurn: 'À reprendre' });
    expect(got.messages).toHaveLength(2);

    // Version périmée → 409 avec la dernière session.
    const conflict = await saveSession(cookieA, {
      scope: 'draft:life',
      messages: [],
      expectedVersion: 0,
    });
    expect(conflict.status).toBe(409);
    const conflictBody = (await conflict.json()) as any;
    expect(conflictBody.error).toBe('version_conflict');
    expect(conflictBody.session.version).toBe(1);

    // Bonne version → v2, pendingTurn vide normalisé à null.
    const updated = await saveSession(cookieA, {
      scope: 'draft:life',
      messages: [
        { role: 'user', content: 'Ajoute un morceau', at: '2026-01-01T10:00:00.000Z' },
        { role: 'assistant', content: 'Ajouté.', at: '2026-01-01T10:00:01.000Z' },
        { role: 'user', content: 'Encore un', at: '2026-01-01T10:01:00.000Z' },
        { role: 'assistant', content: 'OK.', at: '2026-01-01T10:01:01.000Z' },
      ],
      pendingTurn: '   ',
      expectedVersion: 1,
    });
    expect(updated.status).toBe(200);
    const updatedBody = (await updated.json()) as any;
    expect(updatedBody).toMatchObject({ version: 2, pendingTurn: null });
    expect(updatedBody.messages).toHaveLength(4);
  });

  it('autorise la portée quiz seulement pour son propriétaire et refuse les démos (403)', async () => {
    const ownerSave = await saveSession(cookieA, {
      scope: `quiz:${quizId}`,
      messages: [{ role: 'user', content: 'Sur mon quiz' }],
    });
    expect(ownerSave.status).toBe(200);
    expect(((await ownerSave.json()) as any).messages).toHaveLength(1);

    // Un autre compte ne voit ni ne modifie ni ne supprime la session du quiz.
    expect((await getSession(cookieB, `quiz:${quizId}`)).status).toBe(404);
    expect(
      (
        await saveSession(cookieB, {
          scope: `quiz:${quizId}`,
          messages: [{ role: 'user', content: 'Piratage' }],
        })
      ).status,
    ).toBe(404);
    expect((await deleteSession(cookieB, `quiz:${quizId}`)).status).toBe(404);

    // Le propriétaire voit toujours son fil intact.
    const still = await readJson(await getSession(cookieA, `quiz:${quizId}`));
    expect(still.messages[0].content).toBe('Sur mon quiz');

    // Quiz de démonstration : lecture et écriture refusées.
    expect((await getSession(cookieA, 'quiz:demo-tubes')).status).toBe(403);
    expect(
      (
        await saveSession(cookieA, {
          scope: 'quiz:demo-tubes',
          messages: [{ role: 'user', content: 'Démo' }],
        })
      ).status,
    ).toBe(403);
    expect((await deleteSession(cookieA, 'quiz:demo-tubes')).status).toBe(403);

    // Quiz inexistant : 404.
    expect((await getSession(cookieA, 'quiz:inexistant')).status).toBe(404);
  });

  it('isole les brouillons de même portée entre comptes', async () => {
    const a = await saveSession(cookieA, {
      scope: 'draft:partagee',
      messages: [{ role: 'user', content: 'Secret de A' }],
    });
    expect(a.status).toBe(200);
    const bGet = await readJson(await getSession(cookieB, 'draft:partagee'));
    expect(bGet.messages).toEqual([]);
    expect(bGet.version).toBe(0);

    const b = await saveSession(cookieB, {
      scope: 'draft:partagee',
      messages: [{ role: 'user', content: 'Secret de B' }],
    });
    expect(b.status).toBe(200);
    const aGet = await readJson(await getSession(cookieA, 'draft:partagee'));
    expect(aGet.messages[0].content).toBe('Secret de A');
    const bAfter = await readJson(await getSession(cookieB, 'draft:partagee'));
    expect(bAfter.messages[0].content).toBe('Secret de B');
  });

  it('efface la conversation sans toucher au quiz', async () => {
    const saved = await saveSession(cookieA, {
      scope: 'draft:asupprimer',
      messages: [{ role: 'user', content: 'À effacer' }],
      pendingTurn: 'pending',
    });
    expect(saved.status).toBe(200);

    const del = await deleteSession(cookieA, 'draft:asupprimer');
    expect(del.status).toBe(200);
    expect(await del.json()).toEqual({ ok: true, deleted: true, scope: 'draft:asupprimer' });
    const delAgain = await deleteSession(cookieA, 'draft:asupprimer');
    expect(((await delAgain.json()) as any).deleted).toBe(false);

    const after = await (await getSession(cookieA, 'draft:asupprimer')).json();
    expect(after).toMatchObject({ messages: [], pendingTurn: null, version: 0 });

    // Un quiz existant conserve sa session quand on efface une autre portée.
    const quizStill = await fetch(`http://localhost:${port}/api/quizzes/${quizId}`, {
      headers: { Cookie: cookieA },
    });
    expect(quizStill.status).toBe(200);
  });

  it('migre la conversation draft → quiz à l’enregistrement du nouveau quiz', async () => {
    await saveSession(cookieA, {
      scope: 'draft:migrable',
      messages: [
        { role: 'user', content: 'Fil du brouillon' },
        { role: 'assistant', content: 'Réponse IA' },
      ],
      pendingTurn: 'Suite',
      draftHash: 'hash-draft',
    });

    const create = await fetch(`http://localhost:${port}/api/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ ...quizBody, title: 'Quiz migré', aiChatDraftId: 'migrable' }),
    });
    expect(create.status).toBe(201);
    const newQuizId = ((await create.json()) as { id: string }).id;

    const oldScope = await (await getSession(cookieA, 'draft:migrable')).json();
    expect(oldScope).toMatchObject({ messages: [], version: 0 });

    const migrated = await readJson(await getSession(cookieA, `quiz:${newQuizId}`));
    expect(migrated.scope).toBe(`quiz:${newQuizId}`);
    expect(migrated.messages.map((m: any) => m.content)).toEqual([
      'Fil du brouillon',
      'Réponse IA',
    ]);
    expect(migrated.pendingTurn).toBe('Suite');
    expect(migrated.draftHash).toBe('hash-draft');

    // Un identifiant de brouillon invalide est refusé avant création.
    const bad = await fetch(`http://localhost:${port}/api/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ ...quizBody, title: 'Invalide', aiChatDraftId: 'bad/id' }),
    });
    expect(bad.status).toBe(400);

    // Migration vers une portée absente : le quiz est créé sans erreur.
    const noChat = await fetch(`http://localhost:${port}/api/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ ...quizBody, title: 'Sans fil', aiChatDraftId: 'inconnu' }),
    });
    expect(noChat.status).toBe(201);
  });

  it('supprime la session de quiz quand le quiz est supprimé', async () => {
    const created = await fetch(`http://localhost:${port}/api/quizzes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ ...quizBody, title: 'À supprimer' }),
    });
    const id = ((await created.json()) as { id: string }).id;
    await saveSession(cookieA, {
      scope: `quiz:${id}`,
      messages: [{ role: 'user', content: 'Fil lié' }],
    });

    const del = await fetch(`http://localhost:${port}/api/quizzes/${id}`, {
      method: 'DELETE',
      headers: { Cookie: cookieA },
    });
    expect(del.status).toBe(200);
    // La session a bien été nettoyée côté dépôt (même owner).
    const owner = await store.getUserByUsername('admin');
    expect(await store.getAiChatSession(owner!.id, `quiz:${id}`)).toEqual({
      session: null,
      expired: false,
    });
  });
});

describe('API session chat IA — quota, TTL et panne de stockage', () => {
  it('refuse la 21e session active avec un 409 explicite', async () => {
    const store = new MemoryQuizStore();
    await store.upsertUser('admin', hashPassword('admin'));
    const server = buildServer({ quizRepo: store, youtubeValidator: ACCEPT_YOUTUBE, authConfig });
    await new Promise<void>((resolve) => server.httpServer.listen(0, resolve));
    const port = (server.httpServer.address() as AddressInfo).port;
    const cookie = await login(port, 'admin', 'admin');
    try {
      for (let i = 0; i < 20; i += 1) {
        const res = await fetch(`http://localhost:${port}/api/ai-chat/session`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ scope: `draft:q${i}`, messages: [] }),
        });
        expect(res.status).toBe(200);
      }
      const extra = await fetch(`http://localhost:${port}/api/ai-chat/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ scope: 'draft:q20', messages: [] }),
      });
      expect(extra.status).toBe(409);
      expect(((await extra.json()) as any).error).toBe('chat_session_limit');
    } finally {
      server.io.close();
      await new Promise<void>((resolve) => server.httpServer.close(() => resolve()));
    }
  });

  it('signale l’expiration TTL 7 jours et fait glisser l’expiration à la mise à jour', async () => {
    let clock = Date.parse('2026-02-01T00:00:00.000Z');
    const store = new MemoryQuizStore({ now: () => clock });
    await store.upsertUser('admin', hashPassword('admin'));
    const server = buildServer({ quizRepo: store, youtubeValidator: ACCEPT_YOUTUBE, authConfig });
    await new Promise<void>((resolve) => server.httpServer.listen(0, resolve));
    const port = (server.httpServer.address() as AddressInfo).port;
    const cookie = await login(port, 'admin', 'admin');
    try {
      const url = `http://localhost:${port}/api/ai-chat/session`;
      const create = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          scope: 'draft:ttl-api',
          messages: [{ role: 'user', content: 'Salut' }],
        }),
      });
      expect(create.status).toBe(200);
      const firstExpiry = Date.parse(((await create.json()) as any).expiresAt);

      // Mise à jour à J+4 : l'expiration glisse.
      clock += 4 * 24 * 60 * 60 * 1000;
      const update = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          scope: 'draft:ttl-api',
          messages: [{ role: 'user', content: 'Salut' }, { role: 'assistant', content: 'OK' }],
          expectedVersion: 1,
        }),
      });
      expect(update.status).toBe(200);
      const updatedExpiry = Date.parse(((await update.json()) as any).expiresAt);
      expect(updatedExpiry).toBeGreaterThan(firstExpiry);

      // À J+8 depuis la création (J+4 depuis la MAJ) : encore là.
      clock += 4 * 24 * 60 * 60 * 1000;
      const active = await readJson(
        await fetch(`${url}?scope=draft:ttl-api`, { headers: { Cookie: cookie } }),
      );
      expect(active.messages).toHaveLength(2);
      expect(active.expired).toBe(false);

      // Après J+7 sans écriture : session expirée signalée puis purgée.
      clock += 7 * 24 * 60 * 60 * 1000;
      const expired = await (await fetch(`${url}?scope=draft:ttl-api`, {
        headers: { Cookie: cookie },
      })).json();
      expect(expired).toMatchObject({
        messages: [],
        version: 0,
        expired: true,
      });
      const purged = await (await fetch(`${url}?scope=draft:ttl-api`, {
        headers: { Cookie: cookie },
      })).json();
      expect(purged).toMatchObject({ messages: [], version: 0, expired: false });
    } finally {
      server.io.close();
      await new Promise<void>((resolve) => server.httpServer.close(() => resolve()));
    }
  });

  it('dégrade proprement en 503 si le stockage des sessions échoue, sans casser l’édition', async () => {
    class BrokenChatStore extends MemoryQuizStore {
      async getAiChatSession(): Promise<never> {
        throw new Error('DB down');
      }
      async saveAiChatSession(): Promise<never> {
        throw new Error('DB down');
      }
      async deleteAiChatSession(): Promise<never> {
        throw new Error('DB down');
      }
      async migrateAiChatSession(): Promise<never> {
        throw new Error('DB down');
      }
    }
    const store = new BrokenChatStore();
    await store.upsertUser('admin', hashPassword('admin'));
    const server = buildServer({ quizRepo: store, youtubeValidator: ACCEPT_YOUTUBE, authConfig });
    await new Promise<void>((resolve) => server.httpServer.listen(0, resolve));
    const port = (server.httpServer.address() as AddressInfo).port;
    const cookie = await login(port, 'admin', 'admin');
    try {
      const url = `http://localhost:${port}/api/ai-chat/session`;
      const get = await fetch(`${url}?scope=draft:x`, { headers: { Cookie: cookie } });
      expect(get.status).toBe(503);
      expect(((await get.json()) as any).error).toBe('chat_session_unavailable');
      const post = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ scope: 'draft:x', messages: [{ role: 'user', content: 'Hi' }] }),
      });
      expect(post.status).toBe(503);
      const del = await fetch(`${url}?scope=draft:x`, {
        method: 'DELETE',
        headers: { Cookie: cookie },
      });
      expect(del.status).toBe(503);

      // La création de quiz reste possible même si la migration échoue.
      const create = await fetch(`http://localhost:${port}/api/quizzes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ ...quizBody, title: 'Toujours éditable', aiChatDraftId: 'x' }),
      });
      expect(create.status).toBe(201);
      const id = ((await create.json()) as { id: string }).id;
      const delQuiz = await fetch(`http://localhost:${port}/api/quizzes/${id}`, {
        method: 'DELETE',
        headers: { Cookie: cookie },
      });
      expect(delQuiz.status).toBe(200);
    } finally {
      server.io.close();
      await new Promise<void>((resolve) => server.httpServer.close(() => resolve()));
    }
  });
});
