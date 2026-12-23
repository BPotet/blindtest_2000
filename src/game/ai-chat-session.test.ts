import { describe, it, expect } from 'vitest';
import { MemoryQuizStore } from './store';
import {
  AI_CHAT_MAX_MESSAGES,
  AI_CHAT_MAX_SESSIONS_PER_OWNER,
  AI_CHAT_TTL_MS,
  chatMessagesWithinLimits,
  isValidAiChatScope,
} from './ai-chat-session';

const OWNER = 'u_owner';

function msg(role: 'user' | 'assistant', content: string) {
  return { role, content, at: '2026-01-01T00:00:00.000Z' };
}

describe('ai-chat-session — helpers', () => {
  it('valide les portées quiz/draft et rejette les autres', () => {
    expect(isValidAiChatScope('quiz:abc123')).toBe(true);
    expect(isValidAiChatScope('draft:mon_brouillon-1')).toBe(true);
    expect(isValidAiChatScope('draft:')).toBe(false);
    expect(isValidAiChatScope('quiz:abc/def')).toBe(false);
    expect(isValidAiChatScope('other:abc')).toBe(false);
    expect(isValidAiChatScope(`quiz:${'a'.repeat(101)}`)).toBe(false);
  });

  it('borne les messages par rôle, taille et nombre', () => {
    expect(chatMessagesWithinLimits([msg('user', 'Bonjour')])).toBe(true);
    expect(chatMessagesWithinLimits([msg('user', 'x'.repeat(1001))])).toBe(false);
    expect(chatMessagesWithinLimits([msg('assistant', 'x'.repeat(1201))])).toBe(false);
    expect(
      chatMessagesWithinLimits(
        Array.from({ length: AI_CHAT_MAX_MESSAGES + 1 }, () => msg('user', 'ok')),
      ),
    ).toBe(false);
    expect(chatMessagesWithinLimits([msg('user', '   ')])).toBe(false);
  });
});

describe('MemoryQuizStore — sessions chat IA', () => {
  it('crée, lit, met à jour avec version optimiste et isole les comptes', async () => {
    const store = new MemoryQuizStore();
    const created = await store.saveAiChatSession(OWNER, 'draft:d1', {
      messages: [msg('user', 'Salut')],
      pendingTurn: 'En cours',
      draftHash: 'hash1',
      expectedVersion: 0,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.session).toMatchObject({
      ownerId: OWNER,
      scope: 'draft:d1',
      version: 1,
      pendingTurn: 'En cours',
      draftHash: 'hash1',
    });
    expect(created.session.messages).toHaveLength(1);

    const got = await store.getAiChatSession(OWNER, 'draft:d1');
    expect(got.expired).toBe(false);
    expect(got.session).toMatchObject({ version: 1, scope: 'draft:d1' });

    // Un autre compte ne voit rien avec la même portée.
    expect(await store.getAiChatSession('u_other', 'draft:d1')).toEqual({
      session: null,
      expired: false,
    });

    // Version périmée → conflit avec la dernière session.
    const conflict = await store.saveAiChatSession(OWNER, 'draft:d1', {
      messages: [msg('user', 'Écrasé')],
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
    if (updated.ok) {
      expect(updated.session.version).toBe(2);
      expect(updated.session.messages).toHaveLength(2);
      expect(updated.session.pendingTurn).toBeNull();
    }
  });

  it('signale une version attendue non nulle sans session existante', async () => {
    const store = new MemoryQuizStore();
    const res = await store.saveAiChatSession(OWNER, 'quiz:q1', {
      messages: [],
      pendingTurn: null,
      draftHash: null,
      expectedVersion: 3,
    });
    expect(res).toEqual({ ok: false, reason: 'version_conflict', session: null });
  });

  it('fait glisser le TTL de 7 jours et purge les sessions expirées', async () => {
    let clock = Date.parse('2026-01-01T00:00:00.000Z');
    const store = new MemoryQuizStore({ now: () => clock });
    await store.saveAiChatSession(OWNER, 'draft:ttl', {
      messages: [msg('user', 'Premier')],
      pendingTurn: null,
      draftHash: null,
    });

    // À J+4, une mise à jour prolonge l'expiration à J+11.
    clock += 4 * 24 * 60 * 60 * 1000;
    const updated = await store.saveAiChatSession(OWNER, 'draft:ttl', {
      messages: [msg('user', 'Premier'), msg('assistant', 'Deuxième')],
      pendingTurn: null,
      draftHash: null,
      expectedVersion: 1,
    });
    expect(updated.ok).toBe(true);
    if (updated.ok) {
      expect(Date.parse(updated.session.expiresAt)).toBe(clock + AI_CHAT_TTL_MS);
    }

    // À J+8 depuis la création (mais J+4 depuis la MAJ), toujours active.
    clock += 4 * 24 * 60 * 60 * 1000;
    const stillActive = await store.getAiChatSession(OWNER, 'draft:ttl');
    expect(stillActive.session).not.toBeNull();

    // Au-delà du TTL glissant : expirée puis purgée à la lecture suivante.
    clock += AI_CHAT_TTL_MS;
    expect(await store.getAiChatSession(OWNER, 'draft:ttl')).toEqual({
      session: null,
      expired: true,
    });
    expect(await store.getAiChatSession(OWNER, 'draft:ttl')).toEqual({
      session: null,
      expired: false,
    });
  });

  it('applique le quota de 20 sessions actives par compte', async () => {
    const store = new MemoryQuizStore();
    for (let i = 0; i < AI_CHAT_MAX_SESSIONS_PER_OWNER; i += 1) {
      const res = await store.saveAiChatSession(OWNER, `draft:d${i}`, {
        messages: [msg('user', `m${i}`)],
        pendingTurn: null,
        draftHash: null,
      });
      expect(res.ok).toBe(true);
    }
    const blocked = await store.saveAiChatSession(OWNER, 'draft:extra', {
      messages: [],
      pendingTurn: null,
      draftHash: null,
    });
    expect(blocked).toEqual({ ok: false, reason: 'limit_reached' });

    // Un autre propriétaire n'est pas impacté.
    const other = await store.saveAiChatSession('u_other', 'draft:d0', {
      messages: [],
      pendingTurn: null,
      draftHash: null,
    });
    expect(other.ok).toBe(true);

    // Libérer une session permet d'en créer une nouvelle.
    expect(await store.deleteAiChatSession(OWNER, 'draft:d0')).toBe(true);
    expect(await store.deleteAiChatSession(OWNER, 'draft:d0')).toBe(false);
    const created = await store.saveAiChatSession(OWNER, 'draft:extra', {
      messages: [],
      pendingTurn: null,
      draftHash: null,
    });
    expect(created.ok).toBe(true);
  });

  it('refuse en écriture des messages hors limites', async () => {
    const store = new MemoryQuizStore();
    await expect(
      store.saveAiChatSession(OWNER, 'draft:bad', {
        messages: [msg('user', 'x'.repeat(1001))],
        pendingTurn: null,
        draftHash: null,
      }),
    ).rejects.toThrow('chat_session_limits');
  });

  it('migre une session draft vers quiz sans écraser une cible existante', async () => {
    const store = new MemoryQuizStore();
    await store.saveAiChatSession(OWNER, 'draft:draft1', {
      messages: [msg('user', 'Fil du brouillon')],
      pendingTurn: 'À reprendre',
      draftHash: null,
    });

    expect(await store.migrateAiChatSession(OWNER, 'draft:draft1', 'draft:draft1')).toBe(false);
    expect(await store.migrateAiChatSession(OWNER, 'draft:inconnu', 'quiz:q1')).toBe(false);
    expect(await store.migrateAiChatSession(OWNER, 'draft:draft1', 'quiz:q1')).toBe(true);

    expect((await store.getAiChatSession(OWNER, 'draft:draft1')).session).toBeNull();
    const migrated = (await store.getAiChatSession(OWNER, 'quiz:q1')).session;
    expect(migrated).toMatchObject({
      scope: 'quiz:q1',
      pendingTurn: 'À reprendre',
      version: 1,
    });
    expect(migrated?.messages[0].content).toBe('Fil du brouillon');

    // Une cible existante n'est jamais écrasée.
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
    expect((await store.getAiChatSession(OWNER, 'draft:draft2')).session?.messages[0].content).toBe('Source');
  });
});
