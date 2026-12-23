// Diagnostics structurés de l'édition conversationnelle par IA.
// Objectif : quand une requête /api/quizzes/ai-chat est refusée ou échoue, les
// logs Render contiennent la vraie raison (type d'échec, détails bornés, extrait
// de réponse LLM tronqué, chemin zod, tentative/statu de revalidation…) sans
// jamais exposer de secret (clé API, cookie, token) ni de contenu utilisateur
// complet non borné.

export type AiChatFailureType =
  | 'llm_http'
  | 'llm_timeout'
  | 'llm_network'
  | 'llm_empty_response'
  | 'llm_provider_error'
  | 'llm_invalid_response'
  | 'llm_truncated'
  | 'json_invalid'
  | 'schema_validation'
  | 'unknown_operation'
  | 'index_out_of_bounds'
  | 'empty_patch'
  | 'too_many_operations'
  | 'forbidden_field'
  | 'invalid_candidate_round'
  | 'preview_validation'
  | 'youtube_validation'
  | 'image_validation'
  | 'duplicate'
  | 'no_op'
  | 'empty_playlist'
  | 'max_rounds_exceeded'
  | 'invalid_input'
  | 'rate_limited'
  | 'ai_disabled'
  | 'unexpected_error';

export interface LlmGenerationDiagnostic {
  failureType: AiChatFailureType | string;
  code?: string;
  /** Raison courte, lisible par l'hôte (jamais de secret ni de jargon interne). */
  userReason?: string;
  /** Détails bornés/nettoyés destinés aux logs, jamais renvoyés tels quels à l'UI. */
  details?: Record<string, unknown>;
}

export interface AiChatLogEntry {
  ts: string;
  event: 'ai_chat_failure' | 'ai_chat_revalidation' | 'ai_chat_result';
  level: 'info' | 'warn' | 'error';
  requestId: string;
  accountId?: string;
  scope?: string;
  failureType?: string;
  code?: string;
  message?: string;
  roundCount?: number;
  operationsCount?: number;
  details?: Record<string, unknown>;
}

export type AiChatLogger = (entry: AiChatLogEntry) => void;

const MAX_LOG_STRING = 600;
const MAX_EXCERPT = 320;

const SECRET_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
  [/\bsk-[A-Za-z0-9._-]{4,}/gi, 'sk-[redacted]'],
  [/\beyJ[A-Za-z0-9._-]{10,}/g, '[jwt-redacted]'],
  [
    /\b((?:authorization|cookie|set-cookie|bt_session|session(?:[_-]?secret)?|token|access[_-]?token|refresh[_-]?token|api[_-]?key|openai[_-]?api[_-]?key|secret|password|passwd|pwd|hdnea)\s*[=:]\s*)[^\s;,&"'}]+/gi,
    '$1[redacted]',
  ],
  [/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[redacted]@'],
];

/** Masque les motifs de secrets connus dans une chaîne destinée aux logs. */
export function redactSecrets(value: string): string {
  let out = String(value ?? '');
  // Un en-tête Cookie complet ne doit jamais apparaître même sans nom reconnu.
  out = out.replace(/\b(?:authorization|cookie)\s*:\s*[^\n\r]+/gi, (match) => {
    const idx = match.indexOf(':');
    return `${match.slice(0, idx + 1)} [redacted]`;
  });
  for (const [pattern, replacement] of SECRET_REPLACEMENTS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

function sanitizeString(value: string, max = MAX_LOG_STRING): string {
  const redacted = redactSecrets(value);
  if (redacted.length <= max) return redacted;
  return `${redacted.slice(0, max)}… [truncated ${redacted.length} chars]`;
}

/** Nettoie récursivement une valeur de log : secrets masqués, tailles bornées. */
export function sanitizeLogValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    return sanitizeString(`${value.name}: ${value.message}`);
  }
  if (Array.isArray(value)) {
    if (depth >= 4) return `[array(${value.length})]`;
    const items = value.slice(0, 12).map((item) => sanitizeLogValue(item, depth + 1));
    if (value.length > 12) items.push(`… (${value.length - 12} de plus)`);
    return items;
  }
  if (typeof value === 'object') {
    if (depth >= 5) return '[object]';
    const out: Record<string, unknown> = {};
    const entries = Object.entries(value as Record<string, unknown>).slice(0, 40);
    for (const [key, item] of entries) {
      if (
        /^(?:api[_-]?key|openai[_-]?api[_-]?key|x-api-key|authorization|cookie|set-cookie|password|passwd|secret|session[_-]?secret|token|access[_-]?token|refresh[_-]?token)$/i.test(
          key,
        )
      ) {
        out[key] = '[redacted]';
        continue;
      }
      out[sanitizeString(key, 80)] = sanitizeLogValue(item, depth + 1);
    }
    return out;
  }
  return sanitizeString(String(value));
}

export function sanitizeLogEntry(entry: AiChatLogEntry): AiChatLogEntry {
  return sanitizeLogValue(entry) as AiChatLogEntry;
}

/** Écrit une ligne JSON structurée compatible avec les logs Render. */
export function createAiChatConsoleLogger(): AiChatLogger {
  return (entry) => {
    const sanitized = sanitizeLogEntry(entry);
    const line = `[ai-chat] ${JSON.stringify(sanitized)}`;
    if (sanitized.level === 'error' || sanitized.level === 'warn') {
      console.error(line);
    } else {
      console.log(line);
    }
  };
}

/** Émet un événement de diagnostic (ne lève jamais, même si le logger échoue). */
export function emitAiChatLog(
  logger: AiChatLogger | undefined,
  entry: Omit<AiChatLogEntry, 'ts'> & { ts?: string },
): void {
  const sink = logger ?? createAiChatConsoleLogger();
  try {
    sink(sanitizeLogEntry({ ...entry, ts: entry.ts ?? new Date().toISOString() }));
  } catch {
    // Les logs ne doivent jamais casser la requête.
  }
}

/** Extrait borné et expurgé d'une réponse LLM ou d'une valeur (jamais de secret). */
export function boundedExcerpt(value: unknown, max = MAX_EXCERPT): string {
  const raw =
    typeof value === 'string'
      ? value
      : (() => {
          try {
            return JSON.stringify(value);
          } catch {
            return String(value);
          }
        })();
  const collapsed = redactSecrets(raw ?? '').replace(/\s+/g, ' ').trim();
  if (collapsed.length <= max) return collapsed;
  return `${collapsed.slice(0, max)}… [${collapsed.length} chars]`;
}

/** Extrait de fin borné (utile pour une réponse tronquée en fin de JSON). */
export function boundedTailExcerpt(value: unknown, max = MAX_EXCERPT): string {
  const raw = typeof value === 'string' ? value : String(value ?? '');
  const collapsed = redactSecrets(raw).replace(/\s+/g, ' ').trim();
  if (collapsed.length <= max) return collapsed;
  return `[… ${collapsed.length} chars] ${collapsed.slice(-max)}`;
}

/** Type lisible d'une valeur reçue (sans exposer son contenu complet). */
export function describeReceivedType(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) return `array(${value.length})`;
  if (typeof value === 'string') return `string(${value.length} chars)`;
  if (typeof value === 'number') return Number.isFinite(value) ? 'number' : 'number(non-fini)';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'object') {
    let keys = 0;
    try {
      keys = Object.keys(value as Record<string, unknown>).length;
    } catch {
      keys = 0;
    }
    return `object(${keys} clés)`;
  }
  return typeof value;
}

/** Ajoute la référence de logs à un message utilisateur (borné). */
export function withLogReference(message: string, requestId: string): string {
  const base = String(message ?? '').trim();
  const ref = `Réf. logs : ${requestId}.`;
  if (!base) return ref;
  if (base.includes(requestId)) return base;
  const max = 1800;
  const combined = `${base} ${ref}`;
  return combined.length <= max ? combined : `${combined.slice(0, max - 1)}…`;
}
