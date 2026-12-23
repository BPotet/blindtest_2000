import { describe, it, expect, vi, afterEach } from 'vitest';
import { PostgresQuizStore } from './store.postgres';
import { AI_CHAT_TTL_MS, AI_CHAT_MAX_SESSIONS_PER_OWNER } from './ai-chat-session';

interface Row {
  id: string;
  owner_id: string;
  scope: string;
  messages: unknown;
  pending_turn: string | null;
  draft_hash: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  expires_at: string;
}

function createFakeChatPool() {
  const rows = new Map<string, Row>();
  const ddl: string[] = [];
  const queries: Array<{ text: string; params: unknown[] }> = [];

  const findOwnerScope = (ownerId: string, scope: string) =>
    [...rows.values()].find((r) => r.owner_id === ownerId && r.scope === scope);

  const query = async (text: string, params: unknown[] = []) => {
    queries.push({ text, params });
    if (/CREATE TABLE IF NOT EXISTS ai_chat_sessions/.test(text)) {
      ddl.push('table');
      return { rows: [], rowCount: 0 };
    }
    if (/CREATE UNIQUE INDEX IF NOT EXISTS ai_chat_sessions_owner_scope_idx/.test(text)) {
      ddl.push('unique_index');
      return { rows: [], rowCount: 0 };
    }
    if (/CREATE INDEX IF NOT EXISTS ai_chat_sessions_owner_expires_idx/.test(text)) {
      ddl.push('expires_index');
      return { rows: [], rowCount: 0 };
    }
    if (/DELETE FROM ai_chat_sessions WHERE owner_id = \$1 AND expires_at <= \$2/.test(text)) {
      const [ownerId, nowIso] = params as [string, string];
      let count = 0;
      for (const [id, row] of rows) {
        if (row.owner_id === ownerId && row.expires_at <= nowIso) {
          rows.delete(id);
          count += 1;
        }
      }
      return { rows: [], rowCount: count };
    }
    if (/DELETE FROM ai_chat_sessions WHERE id = \$1/.test(text)) {
      const [id] = params as [string];
      const existed = rows.delete(id);
      return { rows: [], rowCount: existed ? 1 : 0 };
    }
    if (/DELETE FROM ai_chat_sessions WHERE owner_id = \$1 AND scope = \$2/.test(text)) {
      const [ownerId, scope] = params as [string, string];
      const row = findOwnerScope(ownerId, scope);
      if (!row) return { rows: [], rowCount: 0 };
      rows.delete(row.id);
      return { rows: [], rowCount: 1 };
    }
    if (/SELECT count\(\*\)::int AS count FROM ai_chat_sessions/.test(text)) {
      const [ownerId, nowIso] = params as [string, string];
      const count = [...rows.values()].filter(
        (r) => r.owner_id === ownerId && r.expires_at > nowIso,
      ).length;
      return { rows: [{ count }], rowCount: 1 };
    }
    if (/UPDATE ai_chat_sessions s/.test(text)) {
      const [ownerId, fromScope, toScope, nowIso, expiresAt] = params as [
        string,
        string,
        string,
        string,
        string,
      ];
      const source = findOwnerScope(ownerId, fromScope);
      if (!source || findOwnerScope(ownerId, toScope)) return { rows: [], rowCount: 0 };
      source.scope = toScope;
      source.updated_at = nowIso;
      source.expires_at = expiresAt;
      return { rows: [{ id: source.id }], rowCount: 1 };
    }
    if (/UPDATE ai_chat_sessions\s+SET messages = \$1::jsonb/.test(text)) {
      const [messages, pendingTurn, draftHash, nowIso, expiresAt, id, expected] = params as [
        string,
        string | null,
        string | null,
        string,
        string,
        string,
        number,
      ];
      const row = rows.get(id);
      if (!row || row.version !== Number(expected)) return { rows: [], rowCount: 0 };
      row.messages = JSON.parse(messages);
      row.pending_turn = pendingTurn;
      row.draft_hash = draftHash;
      row.version += 1;
      row.updated_at = nowIso;
      row.expires_at = expiresAt;
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (/INSERT INTO ai_chat_sessions/.test(text)) {
      const [id, ownerId, scope, messages, pendingTurn, draftHash, nowIso, expiresAt] = params as [
        string,
        string,
        string,
        string,
        string | null,
        string | null,
        string,
        string,
      ];
      if (findOwnerScope(ownerId, scope)) return { rows: [], rowCount: 0 };
      const row: Row = {
        id,
        owner_id: ownerId,
        scope,
        messages: JSON.parse(messages),
        pending_turn: pendingTurn,
        draft_hash: draftHash,
        version: 1,
        created_at: nowIso,
        updated_at: nowIso,
        expires_at: expiresAt,
      };
      rows.set(id, row);
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (/FROM ai_chat_sessions WHERE owner_id = \$1 AND scope = \$2/.test(text)) {
      const [ownerId, scope] = params as [string, string];
      const row = findOwnerScope(ownerId, scope);
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }
    // Requêtes d'init (users, quizzes, seed démos) : sans objet ici.
    return { rows: [], rowCount: 0 };
  };

  return { pool: { query } as any, rows, ddl, queries };
}

const OWNER = 'u_owner';
const msg = (role: 'user' | 'assistant', content: string) => ({
  role,
  content,
  at: '2026-01-01T00:00:00.000Z',
});

afterEach(() => {
  vi.useRealTimers();
});

describe('PostgresQuizStore — sessions chat IA (pool simulé)', () => {
  it('init() crée la table et ses index de façon idempotente', async () => {
    const fake = createFakeChatPool();
    const store = new PostgresQuizStore('postgres://localhost/test', fake.pool);
    await store.init();
    await store.init();
    expect(fake.ddl.filter((d) => d === 'table')).toHaveLength(2);
    expect(fake.ddl.filter((d) => d === 'unique_index')).toHaveLength(2);
    expect(fake.ddl.filter((d) => d === 'expires_index')).toHaveLength(2);
    expect(fake.queries.some((q) => /CREATE TABLE IF NOT EXISTS ai_chat_sessions/.test(q.text))).toBe(
      true,
    );
  });

  it('crée, lit, versionne et isole les sessions par owner', async () => {
    const fake = createFakeChatPool();
    const store = new PostgresQuizStore('postgres://localhost/test', fake.pool);

    const created = await store.saveAiChatSession(OWNER, 'draft:d1', {
      messages: [msg('user', 'Salut')],
      pendingTurn: 'pending',
      draftHash: 'h1',
      expectedVersion: 0,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.session).toMatchObject({
      ownerId: OWNER,
      scope: 'draft:d1',
      version: 1,
      pendingTurn: 'pending',
      draftHash: 'h1',
    });

    const got = await store.getAiChatSession(OWNER, 'draft:d1');
    expect(got.expired).toBe(false);
    expect(got.session?.messages[0].content).toBe('Salut');
    expect(await store.getAiChatSession('u_other', 'draft:d1')).toEqual({
      session: null,
      expired: false,
    });

    const conflict = await store.saveAiChatSession(OWNER, 'draft:d1', {
      messages: [],
      pendingTurn: null,
      draftHash: null,
      expectedVersion: 0,
    });
    expect(conflict).toEqual({
      ok: false,
      reason: 'version_conflict',
      session: expect.objectContaining({ version: 1 }),
    });

    const updated = await store.saveAiChatSession(OWNER, 'draft:d1', {
      messages: [msg('user', 'Salut'), msg('assistant', 'Bonjour')],
      pendingTurn: null,
      draftHash: null,
      expectedVersion: 1,
    });
    expect(updated.ok).toBe(true);
    if (updated.ok) expect(updated.session.version).toBe(2);
  });

  it('purge et signale les sessions expirées avec TTL glissant', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const fake = createFakeChatPool();
    const store = new PostgresQuizStore('postgres://localhost/test', fake.pool);
    await store.saveAiChatSession(OWNER, 'draft:ttl', {
      messages: [msg('user', 'Premier')],
      pendingTurn: null,
      draftHash: null,
    });
    const firstExpiry = Date.now() + AI_CHAT_TTL_MS;

    // MAJ à J+4 : expiration repoussée à J+11.
    vi.setSystemTime(new Date(Date.now() + 4 * 24 * 60 * 60 * 1000));
    const updated = await store.saveAiChatSession(OWNER, 'draft:ttl', {
      messages: [msg('user', 'Premier'), msg('assistant', 'Deuxième')],
      pendingTurn: null,
      draftHash: null,
      expectedVersion: 1,
    });
    expect(updated.ok).toBe(true);
    if (updated.ok) {
      expect(Date.parse(updated.session.expiresAt)).toBe(Date.now() + AI_CHAT_TTL_MS);
      expect(Date.parse(updated.session.expiresAt)).toBeGreaterThan(firstExpiry);
    }

    vi.setSystemTime(new Date(Date.now() + 4 * 24 * 60 * 60 * 1000));
    expect((await store.getAiChatSession(OWNER, 'draft:ttl')).session).not.toBeNull();

    vi.setSystemTime(new Date(Date.now() + AI_CHAT_TTL_MS));
    expect(await store.getAiChatSession(OWNER, 'draft:ttl')).toEqual({
      session: null,
      expired: true,
    });
    expect(await store.getAiChatSession(OWNER, 'draft:ttl')).toEqual({
      session: null,
      expired: false,
    });
  });

  it('applique le quota de sessions actives et permet suppression puis recréation', async () => {
    const fake = createFakeChatPool();
    const store = new PostgresQuizStore('postgres://localhost/test', fake.pool);
    for (let i = 0; i < AI_CHAT_MAX_SESSIONS_PER_OWNER; i += 1) {
      const res = await store.saveAiChatSession(OWNER, `draft:d${i}`, {
        messages: [],
        pendingTurn: null,
        draftHash: null,
      });
      expect(res.ok).toBe(true);
    }
    expect(
      await store.saveAiChatSession(OWNER, 'draft:extra', {
        messages: [],
        pendingTurn: null,
        draftHash: null,
      }),
    ).toEqual({ ok: false, reason: 'limit_reached' });

    expect(await store.deleteAiChatSession(OWNER, 'draft:d0')).toBe(true);
    expect(await store.deleteAiChatSession(OWNER, 'draft:d0')).toBe(false);
    expect(
      (
        await store.saveAiChatSession(OWNER, 'draft:extra', {
          messages: [],
          pendingTurn: null,
          draftHash: null,
        })
      ).ok,
    ).toBe(true);
  });

  it('migre draft → quiz sans écraser la cible, et supprime par portée', async () => {
    const fake = createFakeChatPool();
    const store = new PostgresQuizStore('postgres://localhost/test', fake.pool);
    await store.saveAiChatSession(OWNER, 'draft:draft1', {
      messages: [msg('user', 'Fil')],
      pendingTurn: 'next',
      draftHash: null,
    });
    expect(await store.migrateAiChatSession(OWNER, 'draft:draft1', 'draft:draft1')).toBe(false);
    expect(await store.migrateAiChatSession(OWNER, 'draft:draft1', 'quiz:q1')).toBe(true);
    expect((await store.getAiChatSession(OWNER, 'draft:draft1')).session).toBeNull();
    expect((await store.getAiChatSession(OWNER, 'quiz:q1')).session).toMatchObject({
      scope: 'quiz:q1',
      pendingTurn: 'next',
    });

    await store.saveAiChatSession(OWNER, 'draft:draft2', {
      messages: [msg('user', 'Source')],
      pendingTurn: null,
      draftHash: null,
    });
    await store.saveAiChatSession(OWNER, 'quiz:q2', {
      messages: [msg('user', 'Cible')],
      pendingTurn: null,
      draftHash: null,
    });
    expect(await store.migrateAiChatSession(OWNER, 'draft:draft2', 'quiz:q2')).toBe(false);
    expect((await store.getAiChatSession(OWNER, 'quiz:q2')).session?.messages[0].content).toBe('Cible');

    expect(await store.deleteAiChatSession(OWNER, 'quiz:q2')).toBe(true);
    expect(await store.deleteAiChatSession(OWNER, 'quiz:q2')).toBe(false);
  });

  it('remonte les erreurs du pool (la route répondra 503)', async () => {
    const failingPool = {
      query: async () => {
        throw new Error('connexion perdue');
      },
    } as any;
    const store = new PostgresQuizStore('postgres://localhost/test', failingPool);
    await expect(store.getAiChatSession(OWNER, 'draft:x')).rejects.toThrow('connexion perdue');
    await expect(
      store.saveAiChatSession(OWNER, 'draft:x', {
        messages: [],
        pendingTurn: null,
        draftHash: null,
      }),
    ).rejects.toThrow('connexion perdue');
  });

  it('refuse en écriture des messages hors limites', async () => {
    const fake = createFakeChatPool();
    const store = new PostgresQuizStore('postgres://localhost/test', fake.pool);
    await expect(
      store.saveAiChatSession(OWNER, 'draft:bad', {
        messages: [msg('user', 'x'.repeat(1001))],
        pendingTurn: null,
        draftHash: null,
      }),
    ).rejects.toThrow('chat_session_limits');
    expect(fake.queries).toHaveLength(0);
  });
});
