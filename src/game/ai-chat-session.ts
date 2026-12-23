/**
 * Conversation IA persistée par compte : modèle et limites partagés entre le
 * stockage mémoire, PostgreSQL et l'API HTTP.
 *
 * Une session est identifiée par (ownerId, scope) :
 *  - `quiz:<quizId>` pour l'édition d'un quiz existant ;
 *  - `draft:<draftId>` pour un brouillon local (nouveau/import/généré).
 * L'owner vient toujours de la session serveur, jamais du client. Aucun secret,
 * clé API ni prompt système n'est stocké : uniquement les bulles visibles.
 */
export type AiChatRole = 'user' | 'assistant';

export interface AiChatMessage {
  role: AiChatRole;
  content: string;
  at: string;
}

export interface AiChatSession {
  id: string;
  ownerId: string;
  scope: string;
  messages: AiChatMessage[];
  pendingTurn: string | null;
  draftHash: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export interface AiChatSessionInput {
  messages: AiChatMessage[];
  pendingTurn: string | null;
  draftHash: string | null;
  /** Version connue du client (0/absent = création). Contrôle optimiste. */
  expectedVersion?: number;
}

export interface AiChatGetResult {
  session: AiChatSession | null;
  expired: boolean;
}

export type AiChatSaveResult =
  | { ok: true; session: AiChatSession }
  | { ok: false; reason: 'version_conflict'; session: AiChatSession | null }
  | { ok: false; reason: 'limit_reached' };

export const AI_CHAT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const AI_CHAT_MAX_MESSAGES = 100;
export const AI_CHAT_MAX_USER_CHARS = 1000;
export const AI_CHAT_MAX_ASSISTANT_CHARS = 1200;
export const AI_CHAT_MAX_TOTAL_CHARS = 128_000;
export const AI_CHAT_MAX_PENDING_TURN_CHARS = 1000;
export const AI_CHAT_MAX_DRAFT_HASH_CHARS = 128;
export const AI_CHAT_MAX_SESSIONS_PER_OWNER = 20;

export const AI_CHAT_SCOPE_RE = /^(quiz|draft):[A-Za-z0-9_-]{1,100}$/;
export const AI_CHAT_DRAFT_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

export function isValidAiChatScope(scope: string): boolean {
  return AI_CHAT_SCOPE_RE.test(scope);
}

export function isExpired(session: Pick<AiChatSession, 'expiresAt'>, now = Date.now()): boolean {
  const ts = Date.parse(session.expiresAt);
  return !Number.isFinite(ts) || ts <= now;
}

/** Valide les limites d'une liste de messages (utilisé par l'API et les stores). */
export function chatMessagesWithinLimits(messages: AiChatMessage[]): boolean {
  if (messages.length > AI_CHAT_MAX_MESSAGES) return false;
  let total = 0;
  for (const m of messages) {
    if (m.role !== 'user' && m.role !== 'assistant') return false;
    const content = typeof m.content === 'string' ? m.content : '';
    if (!content.trim()) return false;
    if (m.role === 'user' && content.length > AI_CHAT_MAX_USER_CHARS) return false;
    if (m.role === 'assistant' && content.length > AI_CHAT_MAX_ASSISTANT_CHARS) return false;
    total += content.length;
    if (total > AI_CHAT_MAX_TOTAL_CHARS) return false;
  }
  return true;
}

export function cloneSession(session: AiChatSession): AiChatSession {
  return {
    ...session,
    messages: session.messages.map((m) => ({ ...m })),
  };
}
