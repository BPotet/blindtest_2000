import type { Quiz, Round } from '../types';
import { cloneDemoQuizzes } from './quizzes';
import { generateId } from './codes';
import {
  AI_CHAT_MAX_SESSIONS_PER_OWNER,
  AI_CHAT_TTL_MS,
  chatMessagesWithinLimits,
  cloneSession,
  isExpired,
  type AiChatGetResult,
  type AiChatSaveResult,
  type AiChatSession,
  type AiChatSessionInput,
} from './ai-chat-session';

export interface QuizSummary {
  id: string;
  title: string;
  roundCount: number;
  isDemo: boolean;
}

export interface User {
  id: string;
  username: string;
  passwordHash: string;
}

/**
 * Stockage des quiz et des utilisateurs. Deux implémentations :
 *  - `MemoryQuizStore` : en mémoire (dev local, tests, ou secours).
 *  - `PostgresQuizStore` : persistant (playlists + comptes conservés).
 * La fabrique `createQuizRepository()` choisit selon la présence de DATABASE_URL.
 */
export interface QuizRepository {
  /** Prépare le stockage (tables + seed des démos si nécessaire). */
  init(): Promise<void>;

  // Utilisateurs
  upsertUser(username: string, passwordHash: string): Promise<User>;
  /** Crée un compte. Renvoie null si le nom est déjà pris (insensible à la casse). */
  createUser(username: string, passwordHash: string): Promise<User | null>;
  getUserByUsername(username: string): Promise<User | undefined>;
  getUserById(id: string): Promise<User | undefined>;

  // Quiz — `ownerId` est celui de l'utilisateur connecté ; les démos (ownerId null)
  // restent visibles par tous, mais ne peuvent être ni modifiées ni supprimées.
  list(ownerId: string): Promise<QuizSummary[]>;
  get(id: string): Promise<Quiz | undefined>;
  create(ownerId: string, title: string, rounds: Array<Omit<Round, 'id'>>): Promise<Quiz>;
  /** Met à jour un quiz possédé par `ownerId`. Renvoie null si absent/non autorisé. */
  update(
    id: string,
    ownerId: string,
    title: string,
    rounds: Array<Omit<Round, 'id'>>,
  ): Promise<Quiz | null>;
  /** Supprime un quiz possédé par `ownerId`. Renvoie false si absent/non autorisé. */
  delete(id: string, ownerId: string): Promise<boolean>;

  // Conversations IA persistées (une par couple ownerId + scope).
  /** Lit la session active ; purge et signale une session expirée. */
  getAiChatSession(ownerId: string, scope: string): Promise<AiChatGetResult>;
  /** Enregistre avec contrôle de version optimiste, TTL glissant et quota. */
  saveAiChatSession(
    ownerId: string,
    scope: string,
    input: AiChatSessionInput,
  ): Promise<AiChatSaveResult>;
  /** Supprime la session du couple ownerId + scope. Renvoie true si supprimée. */
  deleteAiChatSession(ownerId: string, scope: string): Promise<boolean>;
  /** Déplace une session d'une portée vers une autre (ex. draft → quiz). */
  migrateAiChatSession(ownerId: string, fromScope: string, toScope: string): Promise<boolean>;
}

/** Ajoute des identifiants de manche déterministes (r1, r2, …). */
export function withRoundIds(rounds: Array<Omit<Round, 'id'>>): Round[] {
  return rounds.map((round, index) => ({ ...round, id: `r${index + 1}` }));
}

/** Un quiz est accessible si c'est une démo ou s'il appartient à l'utilisateur. */
export function canAccessQuiz(quiz: Quiz, ownerId: string): boolean {
  return quiz.ownerId === null || quiz.ownerId === ownerId;
}

/** Implémentation en mémoire — les quiz de démo sont présents dès la construction. */
export class MemoryQuizStore implements QuizRepository {
  private readonly quizzes = new Map<string, Quiz>();
  private readonly usersByName = new Map<string, User>();
  private readonly usersById = new Map<string, User>();
  private readonly chatSessions = new Map<string, AiChatSession>();
  /** Horloge injectable (tests TTL). */
  private readonly now: () => number;

  constructor(opts: { now?: () => number } = {}) {
    this.now = opts.now ?? Date.now;
    for (const quiz of cloneDemoQuizzes()) this.quizzes.set(quiz.id, quiz);
  }

  private chatKey(ownerId: string, scope: string): string {
    return `${ownerId}\u0000${scope}`;
  }

  private purgeExpiredChatSessions(ownerId?: string, now = this.now()): void {
    for (const [key, session] of this.chatSessions) {
      if (ownerId !== undefined && session.ownerId !== ownerId) continue;
      if (isExpired(session, now)) this.chatSessions.delete(key);
    }
  }

  async init(): Promise<void> {
    /* rien à faire : les démos sont chargées dans le constructeur */
  }

  async upsertUser(username: string, passwordHash: string): Promise<User> {
    const existing = this.usersByName.get(username.toLowerCase());
    if (existing) {
      existing.passwordHash = passwordHash;
      return existing;
    }
    const user: User = { id: generateId('u'), username, passwordHash };
    this.usersByName.set(username.toLowerCase(), user);
    this.usersById.set(user.id, user);
    return user;
  }

  async createUser(username: string, passwordHash: string): Promise<User | null> {
    if (this.usersByName.has(username.toLowerCase())) return null;
    const user: User = { id: generateId('u'), username, passwordHash };
    this.usersByName.set(username.toLowerCase(), user);
    this.usersById.set(user.id, user);
    return user;
  }

  async getUserByUsername(username: string): Promise<User | undefined> {
    return this.usersByName.get(username.toLowerCase());
  }

  async getUserById(id: string): Promise<User | undefined> {
    return this.usersById.get(id);
  }

  async list(ownerId: string): Promise<QuizSummary[]> {
    return [...this.quizzes.values()]
      .filter((quiz) => quiz.ownerId === null || quiz.ownerId === ownerId)
      .map((quiz) => ({
        id: quiz.id,
        title: quiz.title,
        roundCount: quiz.rounds.length,
        isDemo: quiz.ownerId === null,
      }));
  }

  async get(id: string): Promise<Quiz | undefined> {
    return this.quizzes.get(id);
  }

  async create(ownerId: string, title: string, rounds: Array<Omit<Round, 'id'>>): Promise<Quiz> {
    const quiz: Quiz = { id: generateId('quiz'), title, ownerId, rounds: withRoundIds(rounds) };
    this.quizzes.set(quiz.id, quiz);
    return quiz;
  }

  async update(
    id: string,
    ownerId: string,
    title: string,
    rounds: Array<Omit<Round, 'id'>>,
  ): Promise<Quiz | null> {
    const existing = this.quizzes.get(id);
    if (!existing || existing.ownerId !== ownerId) return null;
    const updated: Quiz = { ...existing, title, rounds: withRoundIds(rounds) };
    this.quizzes.set(id, updated);
    return updated;
  }

  async delete(id: string, ownerId: string): Promise<boolean> {
    const existing = this.quizzes.get(id);
    if (!existing || existing.ownerId !== ownerId) return false;
    this.quizzes.delete(id);
    return true;
  }

  async getAiChatSession(ownerId: string, scope: string): Promise<AiChatGetResult> {
    const key = this.chatKey(ownerId, scope);
    const existing = this.chatSessions.get(key);
    if (!existing) return { session: null, expired: false };
    if (isExpired(existing, this.now())) {
      this.chatSessions.delete(key);
      return { session: null, expired: true };
    }
    return { session: cloneSession(existing), expired: false };
  }

  async saveAiChatSession(
    ownerId: string,
    scope: string,
    input: AiChatSessionInput,
  ): Promise<AiChatSaveResult> {
    const now = this.now();
    this.purgeExpiredChatSessions(ownerId, now);
    const key = this.chatKey(ownerId, scope);
    const existing = this.chatSessions.get(key);
    const expected = input.expectedVersion ?? 0;
    if (!chatMessagesWithinLimits(input.messages)) {
      throw new Error('chat_session_limits');
    }

    if (existing) {
      if (expected !== existing.version) {
        return { ok: false, reason: 'version_conflict', session: cloneSession(existing) };
      }
      const nowIso = new Date(now).toISOString();
      const updated: AiChatSession = {
        ...existing,
        messages: input.messages.map((m) => ({ ...m })),
        pendingTurn: input.pendingTurn,
        draftHash: input.draftHash,
        version: existing.version + 1,
        updatedAt: nowIso,
        expiresAt: new Date(now + AI_CHAT_TTL_MS).toISOString(),
      };
      this.chatSessions.set(key, updated);
      return { ok: true, session: cloneSession(updated) };
    }

    if (expected !== 0) {
      return { ok: false, reason: 'version_conflict', session: null };
    }

    let activeForOwner = 0;
    for (const session of this.chatSessions.values()) {
      if (session.ownerId === ownerId) activeForOwner += 1;
    }
    if (activeForOwner >= AI_CHAT_MAX_SESSIONS_PER_OWNER) {
      return { ok: false, reason: 'limit_reached' };
    }

    const nowIso = new Date(now).toISOString();
    const created: AiChatSession = {
      id: generateId('chat'),
      ownerId,
      scope,
      messages: input.messages.map((m) => ({ ...m })),
      pendingTurn: input.pendingTurn,
      draftHash: input.draftHash,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
      expiresAt: new Date(now + AI_CHAT_TTL_MS).toISOString(),
    };
    this.chatSessions.set(key, created);
    return { ok: true, session: cloneSession(created) };
  }

  async deleteAiChatSession(ownerId: string, scope: string): Promise<boolean> {
    this.purgeExpiredChatSessions(ownerId, this.now());
    return this.chatSessions.delete(this.chatKey(ownerId, scope));
  }

  async migrateAiChatSession(ownerId: string, fromScope: string, toScope: string): Promise<boolean> {
    if (fromScope === toScope) return false;
    const now = this.now();
    this.purgeExpiredChatSessions(ownerId, now);
    const fromKey = this.chatKey(ownerId, fromScope);
    const toKey = this.chatKey(ownerId, toScope);
    const source = this.chatSessions.get(fromKey);
    if (!source || this.chatSessions.has(toKey)) return false;
    const migrated: AiChatSession = {
      ...source,
      scope: toScope,
      updatedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + AI_CHAT_TTL_MS).toISOString(),
    };
    this.chatSessions.delete(fromKey);
    this.chatSessions.set(toKey, migrated);
    return true;
  }
}

/**
 * Choisit l'implémentation de stockage : Postgres si DATABASE_URL est défini,
 * sinon en mémoire. L'import de la version Postgres est différé pour ne charger
 * `pg` que lorsque c'est réellement nécessaire.
 */
export async function createQuizRepository(
  databaseUrl = process.env.DATABASE_URL,
): Promise<QuizRepository> {
  if (databaseUrl) {
    const { PostgresQuizStore } = await import('./store.postgres');
    return new PostgresQuizStore(databaseUrl);
  }
  return new MemoryQuizStore();
}
