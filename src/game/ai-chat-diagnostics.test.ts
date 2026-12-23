import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  boundedExcerpt,
  boundedTailExcerpt,
  createAiChatConsoleLogger,
  describeReceivedType,
  emitAiChatLog,
  redactSecrets,
  sanitizeLogEntry,
  withLogReference,
  type AiChatLogEntry,
  type AiChatLogger,
} from './ai-chat-diagnostics';

function baseEntry(overrides: Partial<AiChatLogEntry> = {}): AiChatLogEntry {
  return {
    ts: '2026-12-23T10:00:00.000Z',
    event: 'ai_chat_failure',
    level: 'error',
    requestId: 'ai-0123456789abcdef',
    accountId: 'u_test',
    scope: 'quiz:q1',
    failureType: 'llm_http',
    code: 'http_500',
    message: 'Erreur serveur.',
    details: {},
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('diagnostics chat IA — expurgation et bornes', () => {
  it('masque les secrets connus (clé API, Bearer, cookie, token, en-têtes, URL avec identifiants)', () => {
    const raw = [
      'Authorization: Bearer abc.def-123',
      'Cookie: bt_session=session-secret; autre=valeur',
      'OPENAI_API_KEY=super-valeur-sensible',
      'token=mon-token',
      'api_key: autre-secret',
      'sk-proj-abcdef123456',
      'https://user:pass@example.test/path',
    ].join(' | ');
    const redacted = redactSecrets(raw);
    expect(redacted).not.toContain('abc.def-123');
    expect(redacted).not.toContain('session-secret');
    expect(redacted).not.toContain('super-valeur-sensible');
    expect(redacted).not.toContain('mon-token');
    expect(redacted).not.toContain('autre-secret');
    expect(redacted).not.toContain('sk-proj-abcdef123456');
    expect(redacted).not.toContain('user:pass');
    expect(redacted).toContain('[redacted]');
  });

  it('nettoie récursivement les entrées de log (clés sensibles, tableaux, profondeur, taille)', () => {
    const long = `debut ${'x'.repeat(2000)} fin`;
    const entry = baseEntry({
      message: long,
      details: {
        apiKey: 'sk-cle-direct',
        cookie: 'bt_session=abc',
        nested: { token: 'tok', password: 'pwd', authorization: 'Bearer xyz' },
        list: Array.from({ length: 20 }, (_, i) => `item-${i}`),
        deep: { a: { b: { c: { d: { e: { f: 'trop profond' } } } } } },
        raw: long,
      },
    });
    const sanitized = sanitizeLogEntry(entry);
    const serialized = JSON.stringify(sanitized);
    expect(sanitized.message).not.toContain('x'.repeat(1000));
    expect(serialized).toContain('truncated');
    expect(serialized).not.toContain('sk-cle-direct');
    expect(serialized).not.toContain('bt_session=abc');
    expect(serialized).not.toContain('"tok"');
    expect(serialized).not.toContain('"pwd"');
    expect(serialized).not.toContain('Bearer xyz');
    const details = sanitized.details as Record<string, unknown>;
    expect(details.apiKey).toBe('[redacted]');
    expect(details.cookie).toBe('[redacted]');
    expect((details.nested as Record<string, unknown>).token).toBe('[redacted]');
    const list = details.list as unknown[];
    expect(list.length).toBeLessThanOrEqual(13);
    expect(JSON.stringify(list.at(-1))).toContain('de plus');
    expect(details.deep).toEqual({ a: { b: { c: '[object]' } } });
  });

  it('bornage des extraits et type reçu, sans fuite de secret', () => {
    const secret = 'sk-tres-secret-1234';
    const excerpt = boundedExcerpt(`${secret} ${'a'.repeat(500)}`, 40);
    expect(excerpt).not.toContain(secret);
    expect(excerpt.length).toBeLessThan(110);
    expect(excerpt).toContain('chars');
    const tail = boundedTailExcerpt(`${'b'.repeat(500)} ${secret}`, 40);
    expect(tail).not.toContain(secret);
    expect(tail.length).toBeLessThan(110);
    expect(describeReceivedType('abc')).toBe('string(3 chars)');
    expect(describeReceivedType([1, 2])).toBe('array(2)');
    expect(describeReceivedType({ a: 1, b: 2 })).toBe('object(2 clés)');
    expect(describeReceivedType(null)).toBe('null');
    expect(describeReceivedType(undefined)).toBe('undefined');
  });

  it('ajoute une référence de logs bornée sans la dupliquer', () => {
    const first = withLogReference('Raison précise.', 'ai-abc');
    expect(first).toBe('Raison précise. Réf. logs : ai-abc.');
    expect(withLogReference(first, 'ai-abc')).toBe(first);
    expect(withLogReference('', 'ai-abc')).toBe('Réf. logs : ai-abc.');
    expect(withLogReference('x'.repeat(2500), 'ai-abc').length).toBeLessThanOrEqual(1800);
  });

  it('emitAiChatLog injecte ts, passe l’entrée nette au logger et ne casse jamais si le logger jette', () => {
    const received: AiChatLogEntry[] = [];
    const logger: AiChatLogger = (entry) => received.push(entry);
    emitAiChatLog(logger, {
      event: 'ai_chat_failure',
      level: 'warn',
      requestId: 'ai-test',
      message: 'Cookie: bt_session=secret',
      details: { apiKey: 'sk-secret' },
    });
    expect(received).toHaveLength(1);
    expect(received[0].ts).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(JSON.stringify(received[0])).not.toContain('sk-secret');
    expect(JSON.stringify(received[0])).not.toContain('bt_session=secret');
    expect(() =>
      emitAiChatLog(
        () => {
          throw new Error('logger cassé');
        },
        { event: 'ai_chat_result', level: 'info', requestId: 'ai-test' },
      ),
    ).not.toThrow();
  });

  it('createAiChatConsoleLogger écrit une ligne JSON préfixée, erreurs sur stderr et infos sur stdout', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logger = createAiChatConsoleLogger();
    logger(baseEntry({ level: 'error', details: { authorization: 'Bearer secret' } }));
    logger(baseEntry({ level: 'warn', code: 'warn_code' }));
    logger(baseEntry({ level: 'info', event: 'ai_chat_result', code: 'applied' }));
    expect(error).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledTimes(1);
    const line = String(log.mock.calls[0][0]);
    expect(line.startsWith('[ai-chat] ')).toBe(true);
    const parsed = JSON.parse(line.slice('[ai-chat] '.length));
    expect(parsed).toMatchObject({
      event: 'ai_chat_result',
      level: 'info',
      requestId: 'ai-0123456789abcdef',
      code: 'applied',
    });
    const errorLine = String(error.mock.calls[0][0]);
    expect(errorLine).not.toContain('Bearer secret');
    expect(JSON.parse(errorLine.slice('[ai-chat] '.length)).details.authorization).toBe('[redacted]');
  });
});
