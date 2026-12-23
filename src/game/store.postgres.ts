import pg from 'pg';
import type { Quiz, Round } from '../types';
import { cloneDemoQuizzes } from './quizzes';
import { generateId } from './codes';
import { withRoundIds, type QuizRepository, type QuizSummary, type User } from './store';
import {
  AI_CHAT_MAX_SESSIONS_PER_OWNER,
  AI_CHAT_TTL_MS,
  chatMessagesWithinLimits,
  isExpired,
  type AiChatGetResult,
  type AiChatMessage,
  type AiChatSaveResult,
  type AiChatSession,
  type AiChatSessionInput,
} from './ai-chat-session';

const { Pool } = pg;

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function mapChatRow(row: Record<string, unknown>): AiChatSession {
  const rawMessages = Array.isArray(row.messages)
    ? row.messages
    : typeof row.messages === 'string'
      ? (JSON.parse(row.messages) as unknown[])
      : [];
  const messages: AiChatMessage[] = rawMessages.map((m) => {
    const msg = m as Record<string, unknown>;
    return {
      role: msg.role === 'assistant' ? 'assistant' : 'user',
      content: String(msg.content ?? ''),
      at: String(msg.at ?? toIso(row.updated_at)),
    };
  });
  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    scope: String(row.scope),
    messages,
    pendingTurn: row.pending_turn == null ? null : String(row.pending_turn),
    draftHash: row.draft_hash == null ? null : String(row.draft_hash),
    version: Number(row.version),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    expiresAt: toIso(row.expires_at),
  };
}

/** SSL requis pour toute base distante (Neon, etc.), pas pour un Postgres local. */
function needsSsl(url: string): boolean {
  if (/sslmode=disable/.test(url)) return false;
  if (/sslmode=require/.test(url)) return true;
  return !/@(localhost|127\.0\.0\.1)/.test(url);
}

/**
 * Stockage persistant des quiz et des utilisateurs dans Postgres. Les manches
 * sont stockées en JSONB. Les quiz de démo sont ré-injectés à chaque `init()`.
 */
export class PostgresQuizStore implements QuizRepository {
  private readonly pool: pg.Pool;

  /** `poolOverride` permet d'injecter un pool (ou un double) en test. */
  constructor(databaseUrl: string, poolOverride?: pg.Pool) {
    if (poolOverride) {
      this.pool = poolOverride;
      return;
    }
    this.pool = new Pool({
      connectionString: databaseUrl,
      ssl: needsSsl(databaseUrl) ? { rejectUnauthorized: false } : undefined,
      max: 5,
      connectionTimeoutMillis: 8000,
      // Une requête ne doit jamais rester bloquée indéfiniment (base lente,
      // verrou, réveil à froid Neon) : sinon `init()` peut figer le démarrage.
      statement_timeout: 8000,
      query_timeout: 8000,
    });
    // Une erreur sur un client inactif du pool émet un évènement 'error' : sans
    // écouteur, Node ferait planter le process. On la logue et on continue.
    this.pool.on('error', (err) => {
      console.error('Erreur du pool PostgreSQL (client inactif) :', err.message);
    });
  }

  async init(): Promise<void> {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id            text PRIMARY KEY,
        username      text NOT NULL UNIQUE,
        password_hash text NOT NULL,
        created_at    timestamptz NOT NULL DEFAULT now()
      )
    `);
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS quizzes (
        id         text PRIMARY KEY,
        title      text NOT NULL,
        rounds     jsonb NOT NULL,
        is_demo    boolean NOT NULL DEFAULT false,
        owner_id   text,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    // Migration douce si la table quizzes existait sans owner_id.
    await this.pool.query(`ALTER TABLE quizzes ADD COLUMN IF NOT EXISTS owner_id text`);
    // Conversations IA persistées par compte, isolées par portée (quiz/draft).
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS ai_chat_sessions (
        id           text PRIMARY KEY,
        owner_id     text NOT NULL,
        scope        text NOT NULL,
        messages     jsonb NOT NULL DEFAULT '[]'::jsonb,
        pending_turn text,
        draft_hash   text,
        version      integer NOT NULL DEFAULT 1,
        created_at   timestamptz NOT NULL DEFAULT now(),
        updated_at   timestamptz NOT NULL DEFAULT now(),
        expires_at   timestamptz NOT NULL
      )
    `);
    await this.pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS ai_chat_sessions_owner_scope_idx
       ON ai_chat_sessions (owner_id, scope)`,
    );
    await this.pool.query(
      `CREATE INDEX IF NOT EXISTS ai_chat_sessions_owner_expires_idx
       ON ai_chat_sessions (owner_id, expires_at)`,
    );
    // Unicité insensible à la casse des noms d'utilisateur (les recherches le sont).
    try {
      await this.pool.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_idx ON users (lower(username))`,
      );
    } catch (err) {
      console.warn('Index unique lower(username) non créé :', (err as Error).message);
    }
    await this.seedDemos();
  }

  private async seedDemos(): Promise<void> {
    for (const quiz of cloneDemoQuizzes()) {
      await this.pool.query(
        `INSERT INTO quizzes (id, title, rounds, is_demo, owner_id)
         VALUES ($1, $2, $3, true, NULL)
         ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, rounds = EXCLUDED.rounds, is_demo = true`,
        [quiz.id, quiz.title, JSON.stringify(quiz.rounds)],
      );
    }
  }

  async upsertUser(username: string, passwordHash: string): Promise<User> {
    const { rows } = await this.pool.query(
      `INSERT INTO users (id, username, password_hash)
       VALUES ($1, $2, $3)
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash
       RETURNING id, username, password_hash`,
      [generateId('u'), username, passwordHash],
    );
    const row = rows[0];
    return { id: row.id, username: row.username, passwordHash: row.password_hash };
  }

  async createUser(username: string, passwordHash: string): Promise<User | null> {
    // Garde applicative (insensible à la casse) doublée du garde base (index unique).
    if (await this.getUserByUsername(username)) return null;
    try {
      const { rows } = await this.pool.query(
        `INSERT INTO users (id, username, password_hash)
         VALUES ($1, $2, $3)
         RETURNING id, username, password_hash`,
        [generateId('u'), username, passwordHash],
      );
      const row = rows[0];
      return { id: row.id, username: row.username, passwordHash: row.password_hash };
    } catch (err) {
      // 23505 = violation d'unicité (course entre deux inscriptions) : nom pris.
      if ((err as { code?: string }).code === '23505') return null;
      throw err;
    }
  }

  async getUserByUsername(username: string): Promise<User | undefined> {
    const { rows } = await this.pool.query(
      `SELECT id, username, password_hash FROM users WHERE lower(username) = lower($1)`,
      [username],
    );
    if (rows.length === 0) return undefined;
    return { id: rows[0].id, username: rows[0].username, passwordHash: rows[0].password_hash };
  }

  async getUserById(id: string): Promise<User | undefined> {
    const { rows } = await this.pool.query(
      `SELECT id, username, password_hash FROM users WHERE id = $1`,
      [id],
    );
    if (rows.length === 0) return undefined;
    return { id: rows[0].id, username: rows[0].username, passwordHash: rows[0].password_hash };
  }

  async list(ownerId: string): Promise<QuizSummary[]> {
    const { rows } = await this.pool.query(
      `SELECT id, title, jsonb_array_length(rounds) AS round_count, is_demo
       FROM quizzes WHERE is_demo = true OR owner_id = $1
       ORDER BY is_demo DESC, created_at ASC`,
      [ownerId],
    );
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      roundCount: Number(row.round_count),
      isDemo: row.is_demo,
    }));
  }

  async get(id: string): Promise<Quiz | undefined> {
    const { rows } = await this.pool.query(
      `SELECT id, title, rounds, owner_id FROM quizzes WHERE id = $1`,
      [id],
    );
    if (rows.length === 0) return undefined;
    const row = rows[0];
    return {
      id: row.id,
      title: row.title,
      rounds: row.rounds as Round[],
      ownerId: row.owner_id ?? null,
    };
  }

  async create(ownerId: string, title: string, rounds: Array<Omit<Round, 'id'>>): Promise<Quiz> {
    const quiz: Quiz = { id: generateId('quiz'), title, ownerId, rounds: withRoundIds(rounds) };
    await this.pool.query(
      `INSERT INTO quizzes (id, title, rounds, is_demo, owner_id) VALUES ($1, $2, $3, false, $4)`,
      [quiz.id, quiz.title, JSON.stringify(quiz.rounds), ownerId],
    );
    return quiz;
  }

  async update(
    id: string,
    ownerId: string,
    title: string,
    rounds: Array<Omit<Round, 'id'>>,
  ): Promise<Quiz | null> {
    const withIds = withRoundIds(rounds);
    const { rows } = await this.pool.query(
      `UPDATE quizzes SET title = $1, rounds = $2
       WHERE id = $3 AND owner_id = $4
       RETURNING id, title, rounds, owner_id`,
      [title, JSON.stringify(withIds), id, ownerId],
    );
    if (rows.length === 0) return null;
    const row = rows[0];
    return { id: row.id, title: row.title, rounds: row.rounds as Round[], ownerId: row.owner_id };
  }

  async delete(id: string, ownerId: string): Promise<boolean> {
    const res = await this.pool.query(`DELETE FROM quizzes WHERE id = $1 AND owner_id = $2`, [
      id,
      ownerId,
    ]);
    return (res.rowCount ?? 0) > 0;
  }

  private async purgeExpiredChatSessions(
    ownerId: string,
    nowIso: string,
  ): Promise<void> {
    await this.pool.query(
      `DELETE FROM ai_chat_sessions WHERE owner_id = $1 AND expires_at <= $2`,
      [ownerId, nowIso],
    );
  }

  async getAiChatSession(ownerId: string, scope: string): Promise<AiChatGetResult> {
    const nowIso = new Date().toISOString();
    const { rows } = await this.pool.query(
      `SELECT id, owner_id, scope, messages, pending_turn, draft_hash, version,
              created_at, updated_at, expires_at
       FROM ai_chat_sessions WHERE owner_id = $1 AND scope = $2`,
      [ownerId, scope],
    );
    const session = rows.length > 0 ? mapChatRow(rows[0]) : null;
    if (session && isExpired(session, Date.parse(nowIso))) {
      await this.pool.query(`DELETE FROM ai_chat_sessions WHERE id = $1`, [session.id]);
      return { session: null, expired: true };
    }
    await this.purgeExpiredChatSessions(ownerId, nowIso);
    return { session, expired: false };
  }

  async saveAiChatSession(
    ownerId: string,
    scope: string,
    input: AiChatSessionInput,
  ): Promise<AiChatSaveResult> {
    if (!chatMessagesWithinLimits(input.messages)) {
      throw new Error('chat_session_limits');
    }
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const expiresAt = new Date(now + AI_CHAT_TTL_MS).toISOString();
    await this.purgeExpiredChatSessions(ownerId, nowIso);

    const { rows: existingRows } = await this.pool.query(
      `SELECT id, owner_id, scope, messages, pending_turn, draft_hash, version,
              created_at, updated_at, expires_at
       FROM ai_chat_sessions WHERE owner_id = $1 AND scope = $2`,
      [ownerId, scope],
    );
    const existing = existingRows.length > 0 ? mapChatRow(existingRows[0]) : null;
    const expected = input.expectedVersion ?? 0;
    const messagesJson = JSON.stringify(input.messages);

    if (existing) {
      if (expected !== existing.version) {
        return { ok: false, reason: 'version_conflict', session: existing };
      }
      const { rows } = await this.pool.query(
        `UPDATE ai_chat_sessions
         SET messages = $1::jsonb, pending_turn = $2, draft_hash = $3,
             version = version + 1, updated_at = $4, expires_at = $5
         WHERE id = $6 AND version = $7
         RETURNING id, owner_id, scope, messages, pending_turn, draft_hash, version,
                   created_at, updated_at, expires_at`,
        [messagesJson, input.pendingTurn, input.draftHash, nowIso, expiresAt, existing.id, expected],
      );
      if (rows.length === 0) {
        const latest = await this.getAiChatSession(ownerId, scope);
        return { ok: false, reason: 'version_conflict', session: latest.session };
      }
      return { ok: true, session: mapChatRow(rows[0]) };
    }

    if (expected !== 0) {
      return { ok: false, reason: 'version_conflict', session: null };
    }

    const { rows: countRows } = await this.pool.query(
      `SELECT count(*)::int AS count FROM ai_chat_sessions
       WHERE owner_id = $1 AND expires_at > $2`,
      [ownerId, nowIso],
    );
    if (Number(countRows[0]?.count ?? 0) >= AI_CHAT_MAX_SESSIONS_PER_OWNER) {
      return { ok: false, reason: 'limit_reached' };
    }

    const id = generateId('chat');
    const { rows } = await this.pool.query(
      `INSERT INTO ai_chat_sessions
         (id, owner_id, scope, messages, pending_turn, draft_hash, version,
          created_at, updated_at, expires_at)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6, 1, $7, $7, $8)
       ON CONFLICT (owner_id, scope) DO NOTHING
       RETURNING id, owner_id, scope, messages, pending_turn, draft_hash, version,
                 created_at, updated_at, expires_at`,
      [id, ownerId, scope, messagesJson, input.pendingTurn, input.draftHash, nowIso, expiresAt],
    );
    if (rows.length === 0) {
      const latest = await this.getAiChatSession(ownerId, scope);
      return { ok: false, reason: 'version_conflict', session: latest.session };
    }
    return { ok: true, session: mapChatRow(rows[0]) };
  }

  async deleteAiChatSession(ownerId: string, scope: string): Promise<boolean> {
    const nowIso = new Date().toISOString();
    await this.purgeExpiredChatSessions(ownerId, nowIso);
    const res = await this.pool.query(
      `DELETE FROM ai_chat_sessions WHERE owner_id = $1 AND scope = $2`,
      [ownerId, scope],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async migrateAiChatSession(ownerId: string, fromScope: string, toScope: string): Promise<boolean> {
    if (fromScope === toScope) return false;
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const expiresAt = new Date(now + AI_CHAT_TTL_MS).toISOString();
    await this.purgeExpiredChatSessions(ownerId, nowIso);
    try {
      const res = await this.pool.query(
        `UPDATE ai_chat_sessions s
         SET scope = $3, updated_at = $4, expires_at = $5
         WHERE s.owner_id = $1 AND s.scope = $2
           AND NOT EXISTS (
             SELECT 1 FROM ai_chat_sessions t
             WHERE t.owner_id = $1 AND t.scope = $3
           )`,
        [ownerId, fromScope, toScope, nowIso, expiresAt],
      );
      return (res.rowCount ?? 0) > 0;
    } catch (err) {
      if ((err as { code?: string }).code === '23505') return false;
      throw err;
    }
  }
}
