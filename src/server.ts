import { createServer, type Server as HttpServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import express, { type Express, type RequestHandler, type Request } from 'express';
import { Server as IOServer, type Socket } from 'socket.io';
import QRCode from 'qrcode';
import { ZodError } from 'zod';

import { MemoryQuizStore, canAccessQuiz, type QuizRepository } from './game/store';
import { RoomManager, type Room } from './game/room';
import {
  createRoomSchema,
  joinRoomSchema,
  reconnectSchema,
  hostReconnectSchema,
  answerSchema,
  kickSchema,
  resumeSchema,
  autoNextSchema,
  watchRoomSchema,
  credentialsSchema,
  importYoutubeSchema,
  previewSearchSchema,
  writeSuggestionSchema,
  youtubeVerifySchema,
  createQuizSchema,
  generateQuizSchema,
  aiChatSchema,
  aiChatScopeSchema,
  aiChatSessionSaveSchema,
  type CreateQuizInput,
} from './validation';
import type { AiChatSession } from './game/ai-chat-session';
import {
  PreviewService,
  PreviewUnavailableError,
  hydrateQuizPreviews,
  refreshRoundPreview,
  isPreviewRound,
} from './game/previews';
import { describeWriteExpectation } from './game/write-answer';
import { SuggestionService } from './game/suggestions';
import { ImageResolver } from './game/images';
import { parseYouTubeId } from './game/youtube';
import {
  YouTubeAvailabilityValidator,
  type YouTubeValidationCode,
  type YouTubeValidationResult,
  type YouTubeValidator,
} from './game/youtube-availability';
import {
  parseYouTubePlaylistId,
  buildRoundsFromVideos,
  fetchPlaylistVideos,
  searchYouTubeVideo,
  YouTubeImportError,
  type PlaylistVideo,
  type DraftRound,
} from './game/youtube-import';
import {
  QuizGenerator,
  createAiQuizConsoleLogger,
  resolveAiGenerationConfig,
  LLMGenerationError,
  NoRoundsGeneratedError,
  type QuizGenerationLogger,
  type YouTubeSearcher,
} from './game/ai-quiz';
import { AiQuizChat, EmptyPlaylistError } from './game/ai-quiz-chat';
import {
  boundedExcerpt,
  createAiChatConsoleLogger,
  describeReceivedType,
  emitAiChatLog,
  withLogReference,
  type AiChatLogger,
  type AiChatLogEntry,
} from './game/ai-chat-diagnostics';
import {
  loadAuthConfig,
  hashPassword,
  verifyPassword,
  verifySession,
  createSession,
  parseCookies,
  buildSessionCookie,
  clearSessionCookie,
  SESSION_COOKIE,
  type AuthConfig,
} from './auth';
import type { PublicRound } from './types';
import { EVENTS } from './events';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const ROOM_IDLE_MS = 3 * 60 * 60 * 1000; // 3 h d'inactivité

// Version des assets pour le cache-busting : le commit déployé sur Render, sinon
// l'horodatage de démarrage. Injectée dans le HTML (`?v=…` sur css/js) pour que
// chaque déploiement force les navigateurs à retélécharger le nouveau front —
// sinon un téléphone peut continuer à exécuter l'ancien player.js après un push.
const ASSET_VERSION =
  (process.env.RENDER_GIT_COMMIT || '').slice(0, 8) || String(Date.now());

// Sert un fichier HTML en remplaçant le jeton de version, sans mise en cache du
// HTML lui-même (le HTML pointe vers des assets versionnés, il doit rester frais).
const htmlCache = new Map<string, string>();
function serveHtml(res: express.Response, file: string): void {
  let html = htmlCache.get(file);
  if (html === undefined) {
    html = readFileSync(path.join(PUBLIC_DIR, file), 'utf8').replaceAll(
      '__ASSET_VERSION__',
      ASSET_VERSION,
    );
    htmlCache.set(file, html);
  }
  res.set('Cache-Control', 'no-cache').type('html').send(html);
}


/** Réponse publique d'une session de chat : jamais ownerId ni champs secrets. */
function serializeAiChatSession(
  scope: string,
  session: AiChatSession | null,
  expired = false,
): Record<string, unknown> {
  if (!session) {
    return {
      scope,
      id: null,
      messages: [],
      pendingTurn: null,
      draftHash: null,
      version: 0,
      createdAt: null,
      updatedAt: null,
      expiresAt: null,
      expired,
    };
  }
  return {
    scope: session.scope,
    id: session.id,
    messages: session.messages,
    pendingTurn: session.pendingTurn,
    draftHash: session.draftHash,
    version: session.version,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    expiresAt: session.expiresAt,
    expired: false,
  };
}

interface YouTubeRoundIssue {
  roundIndex: number;
  videoId: string;
  code: YouTubeValidationCode;
  message: string;
}

type QuizRoundForValidation = CreateQuizInput['rounds'][number];

function roundIsPreview(r: QuizRoundForValidation): boolean {
  return r.audioSource === 'preview' || Boolean(r.previewProvider && r.previewProviderId);
}

async function validateQuizYouTubeRounds(
  rounds: QuizRoundForValidation[],
  validator: YouTubeValidator,
): Promise<{ issues: YouTubeRoundIssue[]; warnings: YouTubeRoundIssue[] }> {
  const unique = new Set<string>();
  rounds.forEach((r) => {
    if (r.youtube && !roundIsPreview(r)) unique.add(r.youtube);
  });
  const verdicts = new Map<string, YouTubeValidationResult>();
  await Promise.all(
    [...unique].map(async (videoId) => {
      try {
        verdicts.set(videoId, await validator.validate(videoId));
      } catch {
        verdicts.set(videoId, {
          videoId,
          ok: false,
          verified: false,
          code: 'unreachable',
          message: 'Impossible de vérifier cette vidéo YouTube pour le moment.',
        });
      }
    }),
  );
  const issues: YouTubeRoundIssue[] = [];
  const warnings: YouTubeRoundIssue[] = [];
  rounds.forEach((r, index) => {
    if (!r.youtube || roundIsPreview(r)) return;
    const verdict = verdicts.get(r.youtube);
    if (!verdict || verdict.ok) return;
    const entry: YouTubeRoundIssue = {
      roundIndex: index,
      videoId: r.youtube,
      code: verdict.code,
      message: verdict.message,
    };
    if (verdict.verified) issues.push(entry);
    else warnings.push(entry);
  });
  return { issues, warnings };
}

async function validateImportedRounds(
  rounds: DraftRound[],
  validator: YouTubeValidator,
): Promise<{
  kept: DraftRound[];
  skipped: Array<{ videoId: string; title: string; reason: YouTubeValidationCode; message: string }>;
}> {
  const verdicts = await Promise.all(
    rounds.map(async (r) => {
      try {
        return await validator.validate(r.youtube);
      } catch {
        return {
          videoId: r.youtube,
          ok: false,
          verified: false,
          code: 'unreachable' as const,
          message: 'Impossible de vérifier cette vidéo YouTube pour le moment.',
        } satisfies YouTubeValidationResult;
      }
    }),
  );
  const kept: DraftRound[] = [];
  const skipped: Array<{ videoId: string; title: string; reason: YouTubeValidationCode; message: string }> =
    [];
  rounds.forEach((r, index) => {
    const verdict = verdicts[index];
    if (verdict?.ok) {
      kept.push(r);
      return;
    }
    skipped.push({
      videoId: r.youtube,
      title: r.answerLabel || r.options[r.correctIndex] || 'Titre inconnu',
      reason: verdict?.code ?? 'unverifiable',
      message: verdict?.message ?? 'Vidéo YouTube non vérifiée.',
    });
  });
  return { kept, skipped };
}

interface SocketData {
  role?: 'host' | 'player';
  code?: string;
  playerId?: string;
  userId?: string;
  /** Marqueur d'idempotence : ce socket vient de fermer définitivement une salle. */
  closedRoom?: boolean;
}

export interface BuiltServer {
  app: Express;
  httpServer: HttpServer;
  io: IOServer;
  quizRepo: QuizRepository;
  roomManager: RoomManager;
}

/**
 * Construit l'application (HTTP + WebSocket) sans démarrer l'écoute.
 * `quizRepo` peut être injecté (Postgres en prod) ; par défaut, stockage mémoire.
 */
export function buildServer(
  opts: {
    quizRepo?: QuizRepository;
    authConfig?: AuthConfig;
    youtubeApiKey?: string;
    youtubeFetcher?: (playlistId: string) => Promise<PlaylistVideo[]>;
    previewService?: PreviewService;
    /** Service d'autocomplétion du mode écrit injectable (tests). */
    suggestionService?: SuggestionService;
    openAiApiKey?: string;
    openAiModel?: string;
    openAiBaseUrl?: string;
    openAiFallbackModels?: string[];
    llmFetch?: typeof fetch;
    youtubeSearch?: YouTubeSearcher | null;
    /** Résolveur d'images injectable (tests). */
    imageResolver?: ImageResolver;
    /** Fetch dédié à la vérification/recherche d'images (tests). */
    imageFetch?: typeof fetch;
    /** Vérificateur YouTube injectable (tests) ou fetch dédié à la vérification. */
    youtubeValidator?: YouTubeValidator;
    youtubeValidationFetch?: typeof fetch;
    /** Résolution DNS injectable pour l'anti-SSRF des images (tests). */
    imageLookup?: (hostname: string) => Promise<Array<{ address: string; family?: number }>>;
    /** Logger structuré des diagnostics du chat IA (défaut : console JSON Render). */
    aiChatLogger?: AiChatLogger;
    /** Logger structuré des diagnostics de génération IA (défaut : console [ai-quiz]). */
    aiQuizLogger?: QuizGenerationLogger;
    /** Aléa injectable pour le mélange des propositions IA (tests déterministes). */
    aiRng?: () => number;
  } = {},
): BuiltServer {
  const app = express();
  app.use(express.json({ limit: '256kb' }));

  const quizRepo = opts.quizRepo ?? new MemoryQuizStore();
  const authConfig = opts.authConfig ?? loadAuthConfig();
  const roomManager = new RoomManager();

  // Import YouTube : actif seulement si une clé API est fournie (ou un fetcher
  // injecté en test). Sinon l'endpoint répond 503 et l'UI masque la fonction.
  const youtubeApiKey = opts.youtubeApiKey ?? process.env.YOUTUBE_API_KEY;
  const youtubeFetcher =
    opts.youtubeFetcher ??
    // On récupère jusqu'à 200 morceaux : les manches jouées sont un tirage
    // aléatoire là-dedans et les mauvaises réponses viennent de toute la playlist.
    (youtubeApiKey ? (id: string) => fetchPlaylistVideos(id, youtubeApiKey, undefined, 200) : null);
  const youtubeImportEnabled = Boolean(youtubeFetcher);
  const youtubeValidator: YouTubeValidator =
    opts.youtubeValidator ??
    new YouTubeAvailabilityValidator({
      fetchFn: opts.youtubeValidationFetch,
      apiKey: youtubeApiKey,
    });
  const previewService = opts.previewService ?? new PreviewService();
  const suggestionService = opts.suggestionService ?? new SuggestionService();

  // Génération IA : active seulement si OPENAI_API_KEY est fournie (ou injectée).
  // La clé reste côté serveur ; l'UI n'apprend que le booléen `aiGeneration`.
  const aiConfig = resolveAiGenerationConfig({
    OPENAI_API_KEY: opts.openAiApiKey ?? process.env.OPENAI_API_KEY,
    OPENAI_MODEL: opts.openAiModel ?? process.env.OPENAI_MODEL,
    OPENAI_BASE_URL: opts.openAiBaseUrl ?? process.env.OPENAI_BASE_URL,
    ...(opts.openAiFallbackModels
      ? { OPENAI_FALLBACK_MODELS: opts.openAiFallbackModels.join(',') }
      : {}),
  });
  const aiGenerationEnabled = aiConfig.enabled;
  const youtubeSearch: YouTubeSearcher | null =
    'youtubeSearch' in opts
      ? opts.youtubeSearch ?? null
      : youtubeApiKey
        ? (query: string) => searchYouTubeVideo(query, youtubeApiKey)
        : null;
  const imageResolver =
    opts.imageResolver ??
    new ImageResolver({
      fetchFn: opts.imageFetch,
      lookupFn: opts.imageLookup,
    });
  const aiQuizLogger: QuizGenerationLogger =
    opts.aiQuizLogger ?? createAiQuizConsoleLogger();
  const aiGeneratorOptions = aiConfig.enabled && aiConfig.apiKey
    ? {
        apiKey: aiConfig.apiKey,
        model: aiConfig.model,
        baseUrl: aiConfig.baseUrl,
        fallbackModels: aiConfig.fallbackModels,
        fetchFn: opts.llmFetch,
        previewService,
        youtubeSearch,
        youtubeValidator,
        imageResolver,
        logger: aiQuizLogger,
        ...(opts.aiRng ? { rng: opts.aiRng } : {}),
      }
    : null;
  const quizGenerator = aiGeneratorOptions ? new QuizGenerator(aiGeneratorOptions) : null;
  const aiChatLogger: AiChatLogger = opts.aiChatLogger ?? createAiChatConsoleLogger();
  const aiQuizChat = aiGeneratorOptions
    ? new AiQuizChat({ ...aiGeneratorOptions, logger: aiChatLogger })
    : null;

  const sessionUserId = (req: Request): string | null => {
    const cookies = parseCookies(req.headers.cookie);
    return verifySession(cookies[SESSION_COOKIE], authConfig.sessionSecret)?.uid ?? null;
  };

  const requireAuth: RequestHandler = (req, res, next) => {
    const uid = sessionUserId(req);
    if (!uid) {
      res.status(401).json({ error: 'unauthenticated' });
      return;
    }
    res.locals.userId = uid;
    next();
  };

  // Anti-abus : brute-force de connexion et spam d'inscriptions (par IP).
  const loginLimiter = createRateLimiter(10, 60_000);
  const registerLimiter = createRateLimiter(10, 60_000);
  const previewSearchLimiter = createRateLimiter(30, 60_000);
  // Les joueurs partagent souvent la même IP (wifi du lieu) : limite généreuse
  // par IP, le cache serveur absorbant les requêtes identiques.
  const writeSuggestionLimiter = createRateLimiter(600, 60_000);
  const youtubeVerifyLimiter = createRateLimiter(300, 60_000);
  const aiGenerateLimiter = createRateLimiter(10, 60_000);
  const aiChatLimiter = createRateLimiter(15, 60_000);
  // Persistance de conversation : plus fréquente (chargement, sauvegarde par
  // tour, effacement) mais reste bornée contre les abus.
  const chatSessionLimiter = createRateLimiter(600, 60_000);
  const tooMany = (res: import('express').Response): void => {
    res.status(429).json({ error: 'too_many_requests', message: 'Trop de tentatives, réessaie dans une minute.' });
  };

  // ---- Routes HTTP ------------------------------------------------------

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', rooms: roomManager.size, uptime: process.uptime() });
  });

  // ---- Authentification -------------------------------------------------

  // Inscription libre : n'importe qui peut créer un compte hôte et obtient
  // aussitôt une session. Chaque hôte ne voit que ses propres playlists (+ démos).
  app.post('/api/register', async (req, res) => {
    if (!registerLimiter(req)) { tooMany(res); return; }
    const parsed = credentialsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0]?.message });
      return;
    }
    const user = await quizRepo.createUser(
      parsed.data.username,
      hashPassword(parsed.data.password),
    );
    if (!user) {
      res.status(409).json({ error: 'username_taken', message: 'Ce nom est déjà pris.' });
      return;
    }
    res.setHeader(
      'Set-Cookie',
      buildSessionCookie(createSession(user.id, authConfig.sessionSecret), authConfig),
    );
    res.status(201).json({
      username: user.username,
      youtubeImport: youtubeImportEnabled,
      aiGeneration: aiGenerationEnabled,
    });
  });

  app.post('/api/login', async (req, res) => {
    if (!loginLimiter(req)) { tooMany(res); return; }
    const username = typeof req.body?.username === 'string' ? req.body.username : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const user = await quizRepo.getUserByUsername(username);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      res.status(401).json({ error: 'invalid_credentials' });
      return;
    }
    res.setHeader(
      'Set-Cookie',
      buildSessionCookie(createSession(user.id, authConfig.sessionSecret), authConfig),
    );
    res.json({
      username: user.username,
      youtubeImport: youtubeImportEnabled,
      aiGeneration: aiGenerationEnabled,
    });
  });

  app.post('/api/logout', (_req, res) => {
    res.setHeader('Set-Cookie', clearSessionCookie(authConfig));
    res.json({ ok: true });
  });

  app.get('/api/me', async (req, res) => {
    const uid = sessionUserId(req);
    const user = uid ? await quizRepo.getUserById(uid) : undefined;
    if (!user) {
      res.status(401).json({ error: 'unauthenticated' });
      return;
    }
    res.json({
      username: user.username,
      youtubeImport: youtubeImportEnabled,
      aiGeneration: aiGenerationEnabled,
    });
  });

  // Import « semi-automatique » d'une playlist YouTube -> brouillon de quiz que
  // l'hôte relit dans le constructeur avant d'enregistrer.
  app.post('/api/import/youtube', requireAuth, async (req, res) => {
    if (!youtubeFetcher) {
      res.status(503).json({
        error: 'import_disabled',
        message: "L'import YouTube n'est pas configuré sur ce serveur (variable YOUTUBE_API_KEY).",
      });
      return;
    }
    const parsed = importYoutubeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0]?.message });
      return;
    }
    const playlistId = parseYouTubePlaylistId(parsed.data.url);
    if (!playlistId) {
      res.status(400).json({ error: 'invalid_playlist', message: 'Lien de playlist YouTube invalide.' });
      return;
    }
    try {
      const videos = await youtubeFetcher(playlistId);
      const rounds = buildRoundsFromVideos(videos, {
        startSeconds: parsed.data.startSeconds,
        durationSeconds: parsed.data.durationSeconds,
        maxRounds: parsed.data.maxRounds,
      });
      if (rounds.length === 0 || rounds.some((r) => r.options.length < 2)) {
        res.status(422).json({
          error: 'not_enough',
          message: 'Playlist trop courte ou titres trop similaires (2 morceaux distincts minimum).',
        });
        return;
      }
      // Chaque vidéo est vérifiée côté serveur (lecture intégrée + piste audio).
      // Les vidéos refusées OU non vérifiables sont écartées et signalées.
      const { kept, skipped } = await validateImportedRounds(rounds, youtubeValidator);
      if (kept.length === 0) {
        res.status(422).json({
          error: 'no_playable_rounds',
          message: 'Aucune vidéo de la playlist n’a pu être vérifiée comme lisible avec son.',
          skipped,
        });
        return;
      }
      const title = parsed.data.title?.trim() || 'Blindtest importé';
      if (parsed.data.save) {
        // Mode « surprise » : on crée le quiz directement et on ne renvoie JAMAIS
        // les morceaux — l'hôte ne connaît ni les questions ni les réponses.
        const quiz = await quizRepo.create(
          res.locals.userId as string,
          title,
          kept.map((r) => ({
            youtubeId: r.youtube,
            startSeconds: r.startSeconds,
            durationSeconds: r.durationSeconds,
            question: r.question,
            options: r.options,
            correctIndex: r.correctIndex,
            answerLabel: r.answerLabel,
          })),
        );
        res.status(201).json({
          id: quiz.id,
          title: quiz.title,
          count: quiz.rounds.length,
          skippedCount: skipped.length,
        });
        return;
      }
      res.json({ title, rounds: kept, count: kept.length, skipped });
    } catch (err) {
      if (err instanceof YouTubeImportError) {
        // 404 = lien fautif (client) ; le reste = souci en amont.
        res.status(err.status === 404 ? 404 : 502).json({ error: 'import_failed', message: err.message });
        return;
      }
      res.status(502).json({ error: 'import_failed', message: "Échec de l'import YouTube." });
    }
  });

  // Recherche d'extraits officiels de 30 s pour le constructeur de quiz.
  // Recherche éditeur : iTunes + Deezer fusionnés/reclassés (voir
  // src/game/previews.ts) pour qu'un catalogue incomplet côté iTunes (covers
  // seulement) ne masque pas le bon morceau disponible sur Deezer.
  app.get('/api/previews/search', requireAuth, async (req, res) => {
    if (!previewSearchLimiter(req)) { tooMany(res); return; }
    const parsed = previewSearchSchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_input', message: 'Recherche invalide (2 caractères minimum).' });
      return;
    }
    try {
      const results = await previewService.search(parsed.data.q, undefined, { includeDeezer: true });
      res.json({ results });
    } catch (err) {
      if (err instanceof PreviewUnavailableError) {
        res.status(502).json({ error: 'preview_unavailable', message: err.message });
        return;
      }
      res.status(502).json({ error: 'preview_unavailable', message: 'Recherche audio indisponible.' });
    }
  });

  // Autocomplétion du mode écrit joueur (champ artiste ou titre). Publique
  // (les joueurs ne sont pas connectés) et volontairement sans aucun paramètre
  // de salle/manche : la réponse est dérivée du seul catalogue musical, donc
  // aucune manche non révélée ne peut fuiter par cet endpoint. En cas de panne
  // catalogue, le client masque discrètement la liste (saisie libre intacte).
  app.get('/api/write/suggestions', async (req, res) => {
    if (!writeSuggestionLimiter(req)) { tooMany(res); return; }
    const parsed = writeSuggestionSchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_input', message: 'Recherche invalide (2 caractères minimum).', suggestions: [] });
      return;
    }
    try {
      const suggestions = await suggestionService.suggest(parsed.data.q, parsed.data.field);
      res.set('Cache-Control', 'no-store').json({ suggestions });
    } catch {
      res.status(502).json({ error: 'suggestions_unavailable', message: 'Suggestions indisponibles.', suggestions: [] });
    }
  });

  // Vérification d'une vidéo YouTube depuis le constructeur : lisible dans un
  // lecteur intégré + piste audio détectée. Réponse 200 même si la vidéo est
  // refusée (le résultat structuré porte `ok`, `verified`, `code`, `message`).
  app.post('/api/youtube/verify', requireAuth, async (req, res) => {
    if (!youtubeVerifyLimiter(req)) { tooMany(res); return; }
    const parsed = youtubeVerifySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0]?.message ?? 'Lien YouTube invalide.' });
      return;
    }
    const videoId = parseYouTubeId(parsed.data.url);
    if (!videoId) {
      res.status(400).json({
        error: 'invalid_youtube_url',
        message: 'Lien ou identifiant YouTube invalide (11 caractères attendus).',
      });
      return;
    }
    try {
      const verdict = await youtubeValidator.validate(videoId);
      res.json(verdict);
    } catch {
      res.json({
        videoId,
        ok: false,
        verified: false,
        code: 'unreachable',
        message: 'Impossible de vérifier cette vidéo YouTube pour le moment.',
      });
    }
  });

  // Génération d'un quiz par IA -> brouillon éditable dans le constructeur.
  // Le LLM ne fournit que des idées de morceaux/QCM ; le serveur vérifie chaque
  // extrait (iTunes/Deezer en priorité, YouTube en dernier recours) avant de
  // renvoyer une manche. Aucune manche sans audio n'est produite.
  app.post('/api/quizzes/generate', requireAuth, async (req, res) => {
    if (!aiGenerateLimiter(req)) { tooMany(res); return; }
    if (!quizGenerator) {
      res.status(503).json({
        error: 'ai_generation_disabled',
        message: "La génération de quiz par IA n'est pas configurée sur ce serveur (variable OPENAI_API_KEY).",
      });
      return;
    }
    const parsed = generateQuizSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'invalid_input',
        message: parsed.error.issues[0]?.message ?? 'Requête invalide.',
      });
      return;
    }
    try {
      const result = await quizGenerator.generate(parsed.data);
      res.json(result);
    } catch (err) {
      if (err instanceof NoRoundsGeneratedError) {
        res.status(422).json({
          error: 'no_rounds_generated',
          message: err.message,
          skipped: err.skipped,
        });
        return;
      }
      if (err instanceof LLMGenerationError) {
        res.status(502).json({ error: 'ai_generation_failed', message: err.message });
        return;
      }
      res.status(502).json({
        error: 'ai_generation_failed',
        message: "Échec de la génération par IA.",
      });
    }
  });


  // Édition conversationnelle d'un quiz par IA : l'hôte discute avec un
  // assistant qui renvoie des opérations structurées (ajout, retrait,
  // remplacement, modification, réordonnancement). Chaque morceau ajouté est
  // vérifié côté serveur (extraits officiels puis YouTube) et la playlist
  // résultante n'est qu'un brouillon local — aucune sauvegarde automatique.
  app.post('/api/quizzes/ai-chat', async (req, res) => {
    const requestId = `ai-${randomBytes(8).toString('hex')}`;
    res.set('X-Request-Id', requestId);
    const rawScope = (req.body as { scope?: unknown } | undefined)?.scope;
    const requestedScope =
      typeof rawScope === 'string' && aiChatScopeSchema.safeParse(rawScope).success
        ? rawScope
        : 'unknown';
    const uid = sessionUserId(req);
    const logRoute = (
      entry: Omit<AiChatLogEntry, 'ts' | 'requestId' | 'accountId' | 'scope'>,
      scope = requestedScope,
    ): void => {
      emitAiChatLog(aiChatLogger, {
        ...entry,
        requestId,
        ...(uid ? { accountId: uid } : {}),
        scope,
      });
    };
    const errorBody = (
      error: string,
      code: string,
      message: string,
      extra: Record<string, unknown> = {},
    ): Record<string, unknown> => ({
      error,
      code,
      requestId,
      message: withLogReference(message, requestId),
      ...extra,
    });

    if (!uid) {
      logRoute({
        event: 'ai_chat_failure',
        level: 'warn',
        failureType: 'unauthenticated',
        code: 'unauthenticated',
        message: 'Authentification requise pour utiliser le chat IA.',
        details: { reason: 'session_absente_ou_invalide' },
      });
      res.status(401).json(errorBody('unauthenticated', 'unauthenticated', 'Authentification requise.'));
      return;
    }
    res.locals.userId = uid;

    if (!aiChatLimiter(req)) {
      logRoute({
        event: 'ai_chat_failure',
        level: 'warn',
        failureType: 'rate_limited',
        code: 'rate_limited',
        message: 'Trop de tentatives sur le chat IA.',
        details: { limit: 15, windowMs: 60_000 },
      });
      res.status(429).json(
        errorBody('too_many_requests', 'rate_limited', 'Trop de tentatives, réessaie dans une minute.'),
      );
      return;
    }
    if (!aiQuizChat) {
      logRoute({
        event: 'ai_chat_failure',
        level: 'warn',
        failureType: 'ai_disabled',
        code: 'ai_disabled',
        message: "L'assistant IA n'est pas configuré sur ce serveur (variable OPENAI_API_KEY).",
        details: { configured: false },
      });
      res.status(503).json(
        errorBody(
          'ai_generation_disabled',
          'ai_disabled',
          "L'assistant IA n'est pas configuré sur ce serveur (variable OPENAI_API_KEY).",
        ),
      );
      return;
    }
    const parsed = aiChatSchema.safeParse(req.body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const path = issue?.path?.length ? issue.path.join('.') : '(racine)';
      const offending =
        issue && typeof issue.path !== 'undefined'
          ? (() => {
              let current: unknown = req.body;
              for (const segment of issue.path) {
                if (Array.isArray(current) && typeof segment === 'number') {
                  current = current[segment];
                } else if (current && typeof current === 'object') {
                  current = (current as Record<string, unknown>)[String(segment)];
                } else {
                  return undefined;
                }
              }
              return current;
            })()
          : undefined;
      const message = issue?.message ?? 'Requête invalide.';
      logRoute({
        event: 'ai_chat_failure',
        level: 'warn',
        failureType: 'invalid_input',
        code: 'invalid_input',
        message,
        details: {
          zodPath: path,
          zodCode: issue?.code,
          issueMessage: boundedExcerpt(message, 240),
          receivedType: describeReceivedType(offending),
        },
      });
      res.status(400).json(errorBody('invalid_input', 'invalid_input', message));
      return;
    }

    const scope = parsed.data.scope ?? requestedScope;
    try {
      const result = await aiQuizChat.chat(parsed.data, {
        requestId,
        accountId: uid,
        scope,
        logger: aiChatLogger,
      });
      res.json(result);
    } catch (err) {
      if (err instanceof EmptyPlaylistError) {
        res.status(422).json(
          errorBody('no_rounds_generated', 'empty_playlist', err.message),
        );
        return;
      }
      if (err instanceof LLMGenerationError) {
        const code = err.diagnostic?.code ?? err.diagnostic?.failureType ?? 'llm_error';
        res.status(502).json(
          errorBody('ai_chat_failed', String(code), err.message, {
            ...(err.diagnostic?.failureType ? { failureType: err.diagnostic.failureType } : {}),
          }),
        );
        return;
      }
      res.status(502).json(
        errorBody(
          'ai_chat_failed',
          'unexpected_error',
          "Échec de l'édition conversationnelle par IA.",
        ),
      );
    }
  });

  // Une portée `quiz:<id>` n'est accessible qu'au propriétaire du quiz (les
  // démos sont refusées) ; `draft:<id>` est isolée côté dépôt par ownerId.
  const canAccessChatScope = async (
    ownerId: string,
    scope: string,
  ): Promise<
    | { ok: true }
    | { ok: false; status: 403 | 404; error: string; message: string }
  > => {
    if (scope.startsWith('draft:')) return { ok: true };
    const quizId = scope.slice('quiz:'.length);
    const quiz = await quizRepo.get(quizId);
    if (!quiz || quiz.ownerId === null || quiz.ownerId !== ownerId) {
      if (quiz && quiz.ownerId === null) {
        return {
          ok: false,
          status: 403,
          error: 'demo_forbidden',
          message: "La conversation IA d'un quiz de démonstration n'est pas persistée.",
        };
      }
      return {
        ok: false,
        status: 404,
        error: 'not_found',
        message: 'Quiz introuvable.',
      };
    }
    return { ok: true };
  };

  const chatSessionUnavailable = (res: import('express').Response): void => {
    res.status(503).json({
      error: 'chat_session_unavailable',
      message: 'La conversation persistée est momentanément indisponible.',
    });
  };

  app.get('/api/ai-chat/session', requireAuth, async (req, res) => {
    if (!chatSessionLimiter(req)) { tooMany(res); return; }
    const parsed = aiChatScopeSchema.safeParse(req.query.scope);
    if (!parsed.success) {
      res.status(400).json({
        error: 'invalid_scope',
        message: parsed.error.issues[0]?.message ?? 'Portée invalide.',
      });
      return;
    }
    const ownerId = res.locals.userId as string;
    const scope = parsed.data;
    try {
      const access = await canAccessChatScope(ownerId, scope);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error, message: access.message });
        return;
      }
      const result = await quizRepo.getAiChatSession(ownerId, scope);
      res.json(serializeAiChatSession(scope, result.session, result.expired));
    } catch {
      chatSessionUnavailable(res);
    }
  });

  app.post('/api/ai-chat/session', requireAuth, async (req, res) => {
    if (!chatSessionLimiter(req)) { tooMany(res); return; }
    const parsed = aiChatSessionSaveSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'invalid_input',
        message: parsed.error.issues[0]?.message ?? 'Requête invalide.',
        issues: parsed.error.issues,
      });
      return;
    }
    const ownerId = res.locals.userId as string;
    const { scope, pendingTurn, draftHash, expectedVersion } = parsed.data;
    try {
      const access = await canAccessChatScope(ownerId, scope);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error, message: access.message });
        return;
      }
      const nowIso = new Date().toISOString();
      const messages = parsed.data.messages.map((m) => ({
        role: m.role,
        content: m.content,
        at: m.at ?? nowIso,
      }));
      const result = await quizRepo.saveAiChatSession(ownerId, scope, {
        messages,
        pendingTurn,
        draftHash,
        expectedVersion,
      });
      if (result.ok) {
        res.json(serializeAiChatSession(scope, result.session));
        return;
      }
      if (result.reason === 'version_conflict') {
        res.status(409).json({
          error: 'version_conflict',
          message: 'La conversation a été modifiée dans une autre fenêtre.',
          session: result.session ? serializeAiChatSession(scope, result.session) : null,
        });
        return;
      }
      res.status(409).json({
        error: 'chat_session_limit',
        message: 'Limite de conversations enregistrées atteinte (20 maximum).',
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'chat_session_limits') {
        res.status(400).json({
          error: 'invalid_input',
          message: 'Conversation trop longue ou message hors limites.',
        });
        return;
      }
      chatSessionUnavailable(res);
    }
  });

  app.delete('/api/ai-chat/session', requireAuth, async (req, res) => {
    if (!chatSessionLimiter(req)) { tooMany(res); return; }
    const parsed = aiChatScopeSchema.safeParse(req.query.scope);
    if (!parsed.success) {
      res.status(400).json({
        error: 'invalid_scope',
        message: parsed.error.issues[0]?.message ?? 'Portée invalide.',
      });
      return;
    }
    const ownerId = res.locals.userId as string;
    const scope = parsed.data;
    try {
      const access = await canAccessChatScope(ownerId, scope);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error, message: access.message });
        return;
      }
      const deleted = await quizRepo.deleteAiChatSession(ownerId, scope);
      res.json({ ok: true, deleted, scope });
    } catch {
      chatSessionUnavailable(res);
    }
  });

  app.get('/api/quizzes', requireAuth, async (_req, res) => {
    try {
      res.json({ quizzes: await quizRepo.list(res.locals.userId as string) });
    } catch {
      res.status(500).json({ error: 'server_error' });
    }
  });

  app.post('/api/quizzes', requireAuth, async (req, res) => {
    try {
      const input = createQuizSchema.parse(req.body);
      const validation = await validateQuizYouTubeRounds(input.rounds, youtubeValidator);
      if (validation.issues.length > 0) {
        const first = validation.issues[0];
        res.status(422).json({
          error: 'youtube_unavailable',
          message: `Manche ${first.roundIndex + 1} : ${first.message}`,
          issues: validation.issues,
          warnings: validation.warnings,
        });
        return;
      }
      const ownerId = res.locals.userId as string;
      const quiz = await quizRepo.create(
        ownerId,
        input.title,
        mapValidatedRounds(input.rounds),
      );
      // Migration best-effort du fil IA du brouillon vers le quiz enregistré.
      if (input.aiChatDraftId) {
        await quizRepo
          .migrateAiChatSession(ownerId, `draft:${input.aiChatDraftId}`, `quiz:${quiz.id}`)
          .catch(() => false);
      }
      res.status(201).json({
        id: quiz.id,
        title: quiz.title,
        roundCount: quiz.rounds.length,
        ...(validation.warnings.length ? { warnings: validation.warnings } : {}),
      });
    } catch (err) {
      if (err instanceof ZodError) {
        res.status(400).json({ error: 'invalid_quiz', issues: err.issues });
        return;
      }
      res.status(500).json({ error: 'server_error' });
    }
  });

  app.get('/api/quizzes/:id', requireAuth, async (req, res) => {
    const quiz = await quizRepo.get(req.params.id);
    if (!quiz || !canAccessQuiz(quiz, res.locals.userId as string)) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    // Les URLs Deezer expirent (~900 s) : on renvoie une copie hydratée avec
    // des URLs fraîches sans réécrire le stockage.
    try {
      res.json(await hydrateQuizPreviews(quiz, previewService));
    } catch {
      res.json(quiz);
    }
  });

  app.put('/api/quizzes/:id', requireAuth, async (req, res) => {
    try {
      const input = createQuizSchema.parse(req.body);
      const validation = await validateQuizYouTubeRounds(input.rounds, youtubeValidator);
      if (validation.issues.length > 0) {
        const first = validation.issues[0];
        res.status(422).json({
          error: 'youtube_unavailable',
          message: `Manche ${first.roundIndex + 1} : ${first.message}`,
          issues: validation.issues,
          warnings: validation.warnings,
        });
        return;
      }
      const quiz = await quizRepo.update(
        req.params.id,
        res.locals.userId as string,
        input.title,
        mapValidatedRounds(input.rounds),
      );
      if (!quiz) {
        res.status(404).json({ error: 'not_found_or_forbidden' });
        return;
      }
      res.json({
        id: quiz.id,
        title: quiz.title,
        roundCount: quiz.rounds.length,
        ...(validation.warnings.length ? { warnings: validation.warnings } : {}),
      });
    } catch (err) {
      if (err instanceof ZodError) {
        res.status(400).json({ error: 'invalid_quiz', issues: err.issues });
        return;
      }
      res.status(500).json({ error: 'server_error' });
    }
  });

  app.delete('/api/quizzes/:id', requireAuth, async (req, res) => {
    const ownerId = res.locals.userId as string;
    const ok = await quizRepo.delete(req.params.id, ownerId);
    if (!ok) {
      res.status(404).json({ error: 'not_found_or_forbidden' });
      return;
    }
    // Nettoyage best-effort de la conversation IA associée au quiz supprimé.
    await quizRepo
      .deleteAiChatSession(ownerId, `quiz:${req.params.id}`)
      .catch(() => false);
    res.json({ ok: true });
  });

  // Duplique un quiz accessible (le sien OU une démo) en une copie qui lui
  // appartient et qu'il peut éditer — pratique pour partir d'une démo ou d'un
  // quiz existant sans tout ressaisir.
  app.post('/api/quizzes/:id/duplicate', requireAuth, async (req, res) => {
    try {
      const source = await quizRepo.get(req.params.id);
      if (!source || !canAccessQuiz(source, res.locals.userId as string)) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      const copy = await quizRepo.create(
        res.locals.userId as string,
        `${source.title} (copie)`,
        source.rounds, // les ids de manche sont régénérés par le store
      );
      res.status(201).json({ id: copy.id, title: copy.title, roundCount: copy.rounds.length });
    } catch {
      res.status(500).json({ error: 'server_error' });
    }
  });

  app.get('/api/room/:code', (req, res) => {
    const room = roomManager.get(req.params.code);
    if (!room) {
      res.status(404).json({ error: 'room_not_found' });
      return;
    }
    res.json({
      code: room.code,
      state: room.getState(),
      quizTitle: room.quiz.title,
      totalRounds: room.totalRounds,
      playerCount: room.playerCount,
      mode: room.mode,
      answerMode: room.answerMode,
      teams: room.listTeams(),
    });
  });

  app.get('/api/room/:code/qr', async (req, res) => {
    const room = roomManager.get(req.params.code);
    if (!room) {
      res.status(404).json({ error: 'room_not_found' });
      return;
    }
    const joinUrl = buildJoinUrl(req, room.code);
    try {
      const png = await QRCode.toBuffer(joinUrl, { width: 320, margin: 1 });
      res.type('png').send(png);
    } catch {
      res.status(500).json({ error: 'qr_failed' });
    }
  });

  // Pages HTML : servies avec la version d'assets injectée (cache-busting) et
  // sans cache, avant express.static pour que « / » passe par le helper.
  app.get('/', (_req, res) => serveHtml(res, 'index.html'));
  app.get('/join', (_req, res) => serveHtml(res, 'join.html'));
  // Écran public (projeté / partagé) : tout sauf la vidéo YouTube.
  app.get('/present', (_req, res) => serveHtml(res, 'present.html'));
  // Fichiers statiques du front (css/js) : index désactivé (« / » ci-dessus).
  app.use(express.static(PUBLIC_DIR, { index: false }));

  const httpServer = createServer(app);
  const io = new IOServer(httpServer);

  wireSockets(io, quizRepo, roomManager, authConfig, previewService);

  // Nettoyage périodique des salles inactives/terminées.
  const pruneTimer = setInterval(() => roomManager.pruneStale(ROOM_IDLE_MS), 15 * 60 * 1000);
  pruneTimer.unref?.();

  return { app, httpServer, io, quizRepo, roomManager };
}

function mapValidatedRounds(rounds: CreateQuizInput['rounds']) {
  return rounds.map((r) => {
    const isPreview = r.audioSource === 'preview' || Boolean(r.previewProvider && r.previewProviderId);
    const base = {
      youtubeId: r.youtube,
      imageUrl: r.image,
      startSeconds: r.startSeconds,
      durationSeconds: r.durationSeconds,
      question: r.question,
      options: r.options,
      correctIndex: r.correctIndex,
      // Réponse révélée facultative : par défaut, la bonne proposition.
      answerLabel: r.answerLabel?.trim() || r.options[r.correctIndex],
      ...(r.previewTitle ? { previewTitle: r.previewTitle } : {}),
      ...(r.previewArtist ? { previewArtist: r.previewArtist } : {}),
    };
    if (!isPreview || !r.previewProvider || !r.previewProviderId) return base;
    // Deezer : on ne persiste jamais l'URL signée (jeton ~900 s), seulement
    // fournisseur + id ; iTunes peut conserver son URL (rafraîchie si absente).
    return {
      ...base,
      audioSource: 'preview' as const,
      previewProvider: r.previewProvider,
      previewProviderId: r.previewProviderId,
      ...(r.previewProvider !== 'deezer' && r.previewUrl ? { previewUrl: r.previewUrl } : {}),
      ...(r.artworkUrl ? { artworkUrl: r.artworkUrl } : {}),
    };
  });
}

function buildJoinUrl(
  req: { protocol: string; get: (h: string) => string | undefined },
  code: string,
): string {
  const envBase = process.env.PUBLIC_BASE_URL ?? process.env.RENDER_EXTERNAL_URL;
  if (envBase) return `${envBase.replace(/\/$/, '')}/join?code=${code}`;
  const proto = req.get('x-forwarded-proto') ?? req.protocol;
  const host = req.get('x-forwarded-host') ?? req.get('host') ?? 'localhost';
  return `${proto}://${host}/join?code=${code}`;
}

function toPublicRound(room: Room): PublicRound | null {
  const index = room.getCurrentRoundIndex();
  const round = room.quiz.rounds[index];
  if (!round) return null;
  const writeMode = room.answerMode === 'write';
  const pr: PublicRound = {
    roundIndex: index,
    totalRounds: room.totalRounds,
    question: round.question,
    // Mode écrit : aucune proposition envoyée aux joueurs (pas de fuite).
    options: writeMode ? [] : [...round.options],
    durationSeconds: round.durationSeconds,
  };
  if (writeMode) pr.writeExpectation = describeWriteExpectation(round.question);
  // Son sur les téléphones (opt-in) : on transmet de quoi jouer l'audio.
  // Les manches preview sont jouées par l'hôte (pas de lecteur YouTube requis).
  if (room.playerAudio && round.youtubeId && !isPreviewRound(round)) {
    pr.audioYoutubeId = round.youtubeId;
    pr.audioStartSeconds = round.startSeconds;
  }
  // Image = indice visuel, UNIQUEMENT pour une manche sans audio (le blindtest
  // audio et le quiz image sont exclusifs : une manche est audio, OU image, OU texte).
  if (round.imageUrl && !round.youtubeId && !isPreviewRound(round)) pr.imageUrl = round.imageUrl;
  return pr;
}

/**
 * Clôt la manche en cours et diffuse le résultat. Point d'entrée unique appelé
 * par la révélation manuelle de l'hôte ET par le minuteur serveur (backstop).
 * Idempotent : renvoie false si aucune manche n'était en cours.
 */
function emitRoundResult(io: IOServer, room: Room): boolean {
  const result = room.endRound();
  if (!result) return false;
  const results: Record<
    string,
    {
      correct: boolean;
      pointsAwarded: number;
      totalScore: number;
      answeredBy: string | null;
      streak: number;
      comboBonus: number;
    }
  > = {};
  for (const [playerId, r] of result.perPlayer) {
    results[playerId] = {
      correct: r.correct,
      pointsAwarded: r.pointsAwarded,
      totalScore: r.totalScore,
      answeredBy: r.answeredBy ?? null,
      streak: r.streak ?? 0,
      comboBonus: r.comboBonus ?? 0,
    };
  }
  io.to(room.code).emit(EVENTS.ROUND_RESULT, {
    answerMode: result.answerMode,
    correctIndex: result.correctIndex,
    answerLabel: result.answerLabel,
    options: result.options,
    // Payoff : la miniature/le morceau ne sont dévoilés qu'au résultat (pas de spoiler).
    youtubeId: result.youtubeId,
    artworkUrl: result.artworkUrl,
    distribution: result.distribution,
    answeredCount: result.answeredCount,
    correctCount: result.correctCount,
    totalPlayers: result.totalPlayers,
    fastest: result.fastest,
    slowest: result.slowest,
    atBuzzer: result.atBuzzer,
    slowestNoAnswer: result.slowestNoAnswer,
    soloCorrect: result.soloCorrect,
    topTrap: result.topTrap,
    allCorrect: result.allCorrect,
    noneCorrect: result.noneCorrect,
    results,
    leaderboard: room.leaderboard(),
    isLastRound: room.isLastRound(),
  });
  return true;
}

// Marge de sécurité : le minuteur serveur ne clôt la manche que ~2 s après la fin
// théorique, laissant l'hôte connecté piloter la révélation (UX/animations). Le
// backstop ne prend le relais que si l'hôte a disparu.
const ROUND_END_GRACE_MS = 2000;

function wireSockets(
  io: IOServer,
  quizRepo: QuizRepository,
  roomManager: RoomManager,
  authConfig: AuthConfig,
  previewService: PreviewService,
): void {
  // Minuteur serveur-autoritaire par salle : garantit qu'une manche se termine
  // même si le navigateur de l'hôte se ferme/gèle en plein milieu.
  const roundTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const clearRoundTimer = (code: string): void => {
    const t = roundTimers.get(code);
    if (t) { clearTimeout(t); roundTimers.delete(code); }
  };
  const scheduleRoundTimer = (room: Room, ms: number): void => {
    clearRoundTimer(room.code);
    const t = setTimeout(() => {
      roundTimers.delete(room.code);
      // Révélation manuelle : à l'échéance, on FERME les réponses sans révéler.
      // L'hôte révèle ensuite quand il veut (il peut rejouer l'extrait).
      if (room.manualReveal) {
        if (room.closeAnswers()) io.to(room.code).emit(EVENTS.ROUND_TIME_UP);
      } else {
        emitRoundResult(io, room);
      }
    }, Math.max(0, ms));
    t.unref?.();
    roundTimers.set(room.code, t);
  };
  const currentRoundDurationMs = (room: Room): number => {
    const round = room.quiz.rounds[room.getCurrentRoundIndex()];
    return round ? round.durationSeconds * 1000 : 0;
  };

  io.on('connection', (socket: Socket) => {
    const data = socket.data as SocketData;

    // Enrobe un handler async : un rejet est loggé et signalé au socket au lieu
    // de devenir un « unhandled rejection ».
    const onSafe = (event: string, handler: (payload: unknown) => Promise<void>): void => {
      socket.on(event, (payload: unknown) => {
        Promise.resolve(handler(payload)).catch((err) => {
          console.error(`Handler Socket.IO "${event}" a échoué :`, (err as Error)?.message ?? err);
          socket.emit(event.startsWith('player:') ? EVENTS.PLAYER_ERROR : EVENTS.HOST_ERROR, {
            message: 'Erreur serveur, réessaie.',
          });
        });
      });
    };

    // ---- Hôte ----------------------------------------------------------

    onSafe(EVENTS.HOST_CREATE_ROOM, async (payload: unknown) => {
      const uid = socketUserId(socket, authConfig);
      if (!uid) {
        socket.emit(EVENTS.HOST_ERROR, { message: 'Connecte-toi pour lancer une partie.', fatal: true });
        return;
      }
      const parsed = createRoomSchema.safeParse(payload);
      if (!parsed.success) {
        socket.emit(EVENTS.HOST_ERROR, { message: 'Requête invalide.' });
        return;
      }
      const quiz = await quizRepo.get(parsed.data.quizId);
      if (!quiz) {
        socket.emit(EVENTS.HOST_ERROR, { message: 'Quiz introuvable.' });
        return;
      }
      if (!canAccessQuiz(quiz, uid)) {
        socket.emit(EVENTS.HOST_ERROR, { message: "Cette playlist ne t'appartient pas." });
        return;
      }
      data.userId = uid;
      // Hydrate les URLs d'extraits (Deezer) à l'ouverture de la salle.
      const hydratedQuiz = await hydrateQuizPreviews(quiz, previewService);
      const room = roomManager.create(
        hydratedQuiz,
        parsed.data.mode ?? 'solo',
        parsed.data.combo ?? true,
        parsed.data.playerAudio ?? false,
        parsed.data.manualReveal ?? false,
        parsed.data.answerMode ?? 'qcm',
      );
      room.hostSocketId = socket.id;
      data.role = 'host';
      data.code = room.code;
      data.closedRoom = undefined;
      void socket.join(room.code);
      socket.emit(EVENTS.HOST_ROOM_CREATED, {
        code: room.code,
        hostToken: room.hostToken,
        quizTitle: quiz.title,
        totalRounds: room.totalRounds,
        mode: room.mode,
        combo: room.comboEnabled,
        playerAudio: room.playerAudio,
        manualReveal: room.manualReveal,
        answerMode: room.answerMode,
        players: room.listPlayers(),
        teams: room.listTeams(),
      });
    });

    socket.on(EVENTS.HOST_RECONNECT, (payload: unknown) => {
      const parsed = hostReconnectSchema.safeParse(payload);
      if (!parsed.success) {
        socket.emit(EVENTS.HOST_ERROR, { message: 'Requête invalide.' });
        return;
      }
      const room = roomManager.get(parsed.data.code);
      if (!room || room.hostToken !== parsed.data.hostToken) {
        socket.emit(EVENTS.HOST_ERROR, { message: 'Salle introuvable.', fatal: true });
        return;
      }
      room.hostSocketId = socket.id;
      data.role = 'host';
      data.code = room.code;
      data.closedRoom = undefined;
      void socket.join(room.code);
      socket.emit(EVENTS.HOST_SNAPSHOT, {
        code: room.code,
        quizTitle: room.quiz.title,
        totalRounds: room.totalRounds,
        mode: room.mode,
        combo: room.comboEnabled,
        playerAudio: room.playerAudio,
        manualReveal: room.manualReveal,
        answerMode: room.answerMode,
        state: room.getState(),
        currentRoundIndex: room.getCurrentRoundIndex(),
        players: room.listPlayers(),
        teams: room.listTeams(),
        leaderboard: room.leaderboard(),
      });
    });

    onSafe(EVENTS.HOST_START_ROUND, async () => {
      const room = getHostRoom(socket, roomManager);
      if (!room) return;
      clearRoundTimer(room.code);
      const state = room.getState();
      if (state === 'lobby' || state === 'roundResult') {
        const nextRound = room.quiz.rounds[room.getCurrentRoundIndex() + 1];
        if (nextRound) await refreshRoundPreview(nextRound, previewService);
      }
      const started = room.startNextRound();
      if (!started) {
        socket.emit(EVENTS.HOST_ERROR, { message: 'Plus de manche à lancer.' });
        return;
      }
      socket.emit(EVENTS.HOST_ROUND_STARTED, {
        hostRound: started.hostRound,
        answeredCount: 0,
        playerCount: room.respondentCount(),
      });
      // Les joueurs patientent pendant le chargement de la vidéo : la question
      // et le minuteur n'arrivent qu'au vrai démarrage de l'extrait.
      socket.to(room.code).emit(EVENTS.PLAYER_ROUND_LOADING, {
        roundIndex: started.publicRound.roundIndex,
        totalRounds: started.publicRound.totalRounds,
      });
    });

    // « Rejouer » : on refait la manche EN COURS — réponses effacées, minuteur
    // remis à zéro, tout le monde répond à nouveau. Même flux qu'un démarrage.
    onSafe(EVENTS.HOST_REPLAY_ROUND, async () => {
      const room = getHostRoom(socket, roomManager);
      if (!room) return;
      clearRoundTimer(room.code);
      const currentRound = room.quiz.rounds[room.getCurrentRoundIndex()];
      if (currentRound) await refreshRoundPreview(currentRound, previewService);
      const started = room.replayRound();
      if (!started) {
        socket.emit(EVENTS.HOST_ERROR, { message: 'Aucune manche à rejouer.' });
        return;
      }
      socket.emit(EVENTS.HOST_ROUND_STARTED, {
        hostRound: started.hostRound,
        answeredCount: 0,
        playerCount: room.respondentCount(),
      });
      socket.to(room.code).emit(EVENTS.PLAYER_ROUND_LOADING, {
        roundIndex: started.publicRound.roundIndex,
        totalRounds: started.publicRound.totalRounds,
      });
    });

    // L'hôte lance le décompte « 3·2·1 » -> on le diffuse aux joueurs.
    socket.on(EVENTS.HOST_BEGIN_COUNTDOWN, () => {
      const room = getHostRoom(socket, roomManager);
      if (!room) return;
      socket.to(room.code).emit(EVENTS.PLAYER_COUNTDOWN, { seconds: 3 });
    });

    // L'hôte signale que l'extrait joue réellement -> on ouvre la manche.
    socket.on(EVENTS.HOST_CLIP_STARTED, () => {
      const room = getHostRoom(socket, roomManager);
      if (!room) return;
      if (!room.markClipStarted()) return;
      const publicRound = toPublicRound(room);
      if (publicRound) {
        socket.to(room.code).emit(EVENTS.PLAYER_ROUND_STARTED, {
          publicRound,
          answerMode: room.answerMode,
        });
      }
      // Backstop serveur : la manche se clôt à sa durée + marge même si l'hôte disparaît.
      scheduleRoundTimer(room, currentRoundDurationMs(room) + ROUND_END_GRACE_MS);
    });

    socket.on(EVENTS.HOST_END_ROUND, () => {
      const room = getHostRoom(socket, roomManager);
      if (!room) return;
      clearRoundTimer(room.code);
      if (!emitRoundResult(io, room)) {
        socket.emit(EVENTS.HOST_ERROR, { message: 'Aucune manche à clôturer.' });
      }
    });

    // Révélation manuelle : fin du minuteur -> on ferme les réponses sans révéler.
    // Les joueurs voient « temps écoulé », l'hôte peut rejouer puis révéler.
    socket.on(EVENTS.HOST_TIME_UP, () => {
      const room = getHostRoom(socket, roomManager);
      if (!room) return;
      clearRoundTimer(room.code); // plus de backstop : l'hôte contrôle la révélation
      if (room.closeAnswers()) io.to(room.code).emit(EVENTS.ROUND_TIME_UP);
    });

    socket.on(EVENTS.HOST_END_GAME, () => {
      const room = getHostRoom(socket, roomManager);
      if (!room) return;
      clearRoundTimer(room.code);
      const awards = room.computeAwards();
      room.endGame();
      io.to(room.code).emit(EVENTS.GAME_ENDED, { leaderboard: room.leaderboard(), awards });
    });

    // Annule la partie en cours et renvoie tout le monde au lobby (scores remis à zéro).
    socket.on(EVENTS.HOST_CANCEL_GAME, () => {
      const room = getHostRoom(socket, roomManager);
      if (!room) return;
      clearRoundTimer(room.code);
      if (!room.cancelGame()) return;
      io.to(room.code).emit(EVENTS.GAME_CANCELLED, {
        quizTitle: room.quiz.title,
        players: room.listPlayers(),
        teams: room.listTeams(),
      });
    });

    // Ferme définitivement la salle (bouton « Annuler la partie » du lobby) :
    // prévient joueurs + observateurs, invalide le code/QR et purge la salle.
    // Idempotent : un double clic ou un événement tardif ne casse rien.
    socket.on(EVENTS.HOST_CLOSE_ROOM, () => {
      // Double clic / événement tardif après une fermeture déjà effectuée :
      // silencieux et sans effet de bord (idempotent).
      if (data.closedRoom) return;
      if (data.role !== 'host' || !data.code) {
        socket.emit(EVENTS.HOST_ERROR, { message: "Action réservée à l'hôte." });
        return;
      }
      const code = data.code;
      const room = roomManager.get(code);
      if (!room) {
        data.role = undefined;
        data.code = undefined;
        return;
      }
      clearRoundTimer(room.code);
      const payload = {
        code: room.code,
        quizTitle: room.quiz.title,
        reason: 'host_closed',
        message: "L'hôte a annulé la partie.",
      };
      io.to(room.code).emit(EVENTS.ROOM_CLOSED, payload);
      io.to(lobbyRoom(room.code)).emit(EVENTS.ROOM_CLOSED, payload);
      roomManager.remove(room.code);
      io.socketsLeave(room.code);
      io.socketsLeave(lobbyRoom(room.code));
      data.role = undefined;
      data.code = undefined;
      data.playerId = undefined;
      data.closedRoom = true;
    });

    // ---- Contrôles hôte : pause, reprise, passer, exclure ---------------

    socket.on(EVENTS.HOST_PAUSE_ROUND, () => {
      const room = getHostRoom(socket, roomManager);
      if (!room) return;
      if (room.pause()) {
        clearRoundTimer(room.code); // on gèle aussi le backstop serveur
        socket.to(room.code).emit(EVENTS.ROUND_PAUSED);
      }
    });

    socket.on(EVENTS.HOST_RESUME_ROUND, (payload: unknown) => {
      const room = getHostRoom(socket, roomManager);
      if (!room) return;
      const parsed = resumeSchema.safeParse(payload);
      const remainingSeconds = parsed.success ? Math.round(parsed.data.remainingSeconds) : 0;
      if (room.resume()) {
        scheduleRoundTimer(room, remainingSeconds * 1000 + ROUND_END_GRACE_MS);
        socket.to(room.code).emit(EVENTS.ROUND_RESUMED, { remainingSeconds });
      }
    });

    socket.on(EVENTS.HOST_SKIP_ROUND, () => {
      const room = getHostRoom(socket, roomManager);
      if (!room) return;
      clearRoundTimer(room.code);
      if (room.skipRound()) {
        io.to(room.code).emit(EVENTS.ROUND_SKIPPED, {
          leaderboard: room.leaderboard(),
          isLastRound: room.isLastRound(),
        });
      }
    });

    // Mode auto : relaie aux joueurs le décompte avant l'enchaînement de la
    // manche suivante (ils voient le temps restant sur l'écran de résultat).
    socket.on(EVENTS.HOST_AUTO_NEXT, (payload: unknown) => {
      if (data.role !== 'host' || !data.code) return;
      const room = roomManager.get(data.code);
      if (!room) return;
      const parsed = autoNextSchema.safeParse(payload);
      if (!parsed.success) return;
      socket.to(room.code).emit(EVENTS.ROUND_AUTO_NEXT, {
        seconds: parsed.data.seconds,
        isLast: Boolean(parsed.data.isLast),
      });
    });

    // Reprise en main : l'hôte annule le décompte automatique côté joueurs.
    socket.on(EVENTS.HOST_AUTO_CANCEL, () => {
      if (data.role !== 'host' || !data.code) return;
      const room = roomManager.get(data.code);
      if (!room) return;
      socket.to(room.code).emit(EVENTS.ROUND_AUTO_CANCEL);
    });

    socket.on(EVENTS.HOST_KICK_PLAYER, (payload: unknown) => {
      const room = getHostRoom(socket, roomManager);
      if (!room) return;
      const parsed = kickSchema.safeParse(payload);
      if (!parsed.success) return;
      const socketId = room.removePlayer(parsed.data.playerId);
      if (socketId) io.to(socketId).emit(EVENTS.PLAYER_KICKED);
      broadcastPlayers(io, room);
    });

    // ---- Joueur --------------------------------------------------------

    // Un joueur encore sur l'écran de choix d'équipe observe la salle pour voir
    // apparaître en direct les équipes créées sur d'autres téléphones. On le met
    // dans une room « lobby » dédiée : il reçoit les MAJ d'équipes sans être
    // exposé aux évènements de jeu (roundLoading, roundStarted…).
    socket.on(EVENTS.PLAYER_WATCH_ROOM, (payload: unknown) => {
      const parsed = watchRoomSchema.safeParse(payload);
      if (!parsed.success) return;
      const room = roomManager.get(parsed.data.code);
      if (!room) return;
      void socket.join(lobbyRoom(room.code));
      socket.emit(EVENTS.ROOM_TEAMS, { teams: room.listTeams() });
    });

    socket.on(EVENTS.PLAYER_JOIN, (payload: unknown) => {
      const parsed = joinRoomSchema.safeParse(payload);
      if (!parsed.success) {
        socket.emit(EVENTS.PLAYER_ERROR, { message: 'Code ou pseudo invalide.' });
        return;
      }
      const room = roomManager.get(parsed.data.code);
      if (!room) {
        socket.emit(EVENTS.PLAYER_ERROR, { message: "Cette salle n'existe pas.", fatal: true });
        return;
      }
      const outcome = room.addPlayer(parsed.data.pseudo, socket.id, parsed.data.team);
      if ('error' in outcome) {
        socket.emit(EVENTS.PLAYER_ERROR, { message: outcome.error });
        return;
      }
      data.role = 'player';
      data.code = room.code;
      data.playerId = outcome.player.id;
      void socket.join(room.code);
      void socket.leave(lobbyRoom(room.code)); // il devient joueur : plus besoin d'observer
      socket.emit(EVENTS.PLAYER_JOINED, {
        playerId: outcome.player.id,
        code: room.code,
        quizTitle: room.quiz.title,
        totalRounds: room.totalRounds,
        state: room.getState(),
        mode: room.mode,
        answerMode: room.answerMode,
        playerAudio: room.playerAudio,
        teamId: outcome.player.teamId ?? null,
        teamName: outcome.player.teamName ?? null,
      });
      broadcastPlayers(io, room);
    });

    // Un joueur quitte volontairement la salle d'attente (lobby uniquement :
    // en pleine partie, partir fausserait le score et le déroulé).
    socket.on(EVENTS.PLAYER_LEAVE, () => {
      if (data.role !== 'player' || !data.code || !data.playerId) {
        socket.emit(EVENTS.PLAYER_LEFT, {});
        return;
      }
      const room = roomManager.get(data.code);
      if (!room) {
        data.role = undefined;
        data.code = undefined;
        data.playerId = undefined;
        socket.emit(EVENTS.PLAYER_LEFT, {});
        return;
      }
      if (room.getState() !== 'lobby') {
        socket.emit(EVENTS.PLAYER_ERROR, {
          message: "Impossible de quitter la salle pendant une partie.",
        });
        return;
      }
      const code = room.code;
      room.removePlayer(data.playerId);
      data.role = undefined;
      data.code = undefined;
      data.playerId = undefined;
      void socket.leave(code);
      void socket.leave(lobbyRoom(code));
      socket.emit(EVENTS.PLAYER_LEFT, { code });
      broadcastPlayers(io, room);
    });

    socket.on(EVENTS.PLAYER_RECONNECT, (payload: unknown) => {
      const parsed = reconnectSchema.safeParse(payload);
      if (!parsed.success) {
        socket.emit(EVENTS.PLAYER_ERROR, { message: 'Requête invalide.' });
        return;
      }
      const room = roomManager.get(parsed.data.code);
      if (!room) {
        socket.emit(EVENTS.PLAYER_ERROR, { message: "Cette salle n'existe plus.", fatal: true });
        return;
      }
      const view = room.reconnectPlayer(parsed.data.playerId, socket.id);
      if (!view) {
        socket.emit(EVENTS.PLAYER_ERROR, { message: 'Session de joueur expirée.', fatal: true });
        return;
      }
      data.role = 'player';
      data.code = room.code;
      data.playerId = view.id;
      void socket.join(room.code);
      socket.emit(EVENTS.PLAYER_SNAPSHOT, {
        playerId: view.id,
        code: room.code,
        quizTitle: room.quiz.title,
        totalRounds: room.totalRounds,
        state: room.getState(),
        mode: room.mode,
        answerMode: room.answerMode,
        playerAudio: room.playerAudio,
        teamId: view.teamId ?? null,
        teamName: view.teamName ?? null,
        score: view.score,
        alreadyAnswered: room.hasAnswered(view.id),
        publicRound:
          room.getState() === 'playing' && room.isClipStarted() ? toPublicRound(room) : null,
        remainingSeconds: room.remainingSeconds(),
        loading: room.getState() === 'playing' && !room.isClipStarted(),
        leaderboard: room.leaderboard(),
      });
      broadcastPlayers(io, room);
    });

    socket.on(EVENTS.PLAYER_ANSWER, (payload: unknown) => {
      const parsed = answerSchema.safeParse(payload);
      if (!parsed.success || !data.code || !data.playerId) {
        socket.emit(EVENTS.PLAYER_ERROR, { message: 'Réponse invalide.' });
        return;
      }
      const room = roomManager.get(data.code);
      if (!room) return;
      const isQcmPayload = 'optionIndex' in parsed.data;
      if (room.answerMode === 'write' ? isQcmPayload : !isQcmPayload) {
        socket.emit(EVENTS.PLAYER_ANSWER_REJECTED, {
          reason: room.answerMode === 'write' ? 'Réponse écrite attendue.' : 'Réponse invalide.',
        });
        return;
      }
      const qcmData = parsed.data as { optionIndex: number };
      const writtenData = parsed.data as { artist: string; title: string };
      const answer = isQcmPayload
        ? qcmData.optionIndex
        : { artist: writtenData.artist, title: writtenData.title };
      const outcome = room.submitAnswer(data.playerId, answer);
      if (!outcome.accepted) {
        socket.emit(EVENTS.PLAYER_ANSWER_REJECTED, { reason: outcome.reason });
        return;
      }
      socket.emit(
        EVENTS.PLAYER_ANSWER_ACCEPTED,
        isQcmPayload
          ? { optionIndex: qcmData.optionIndex }
          : { artist: writtenData.artist, title: writtenData.title },
      );
      // Mode équipes : diffuse le tally de vote à toute l'équipe (et l'état de
      // verrouillage : l'équipe se verrouille à la majorité ou quand tous ont voté).
      if (room.mode === 'teams' && outcome.teamId) {
        const voteState = room.getTeamVoteState(outcome.teamId);
        for (const sid of room.getTeamMemberSocketIds(outcome.teamId)) {
          io.to(sid).emit(EVENTS.PLAYER_TEAM_VOTES, voteState);
        }
      }
      notifyHostAnswerCount(io, room);
    });

    // Mode équipes : un membre verrouille la réponse (la plus votée).
    socket.on(EVENTS.PLAYER_TEAM_LOCK, () => {
      if (!data.code || !data.playerId) return;
      const room = roomManager.get(data.code);
      if (!room || room.mode !== 'teams') return;
      const res = room.lockTeam(data.playerId);
      if (!res.locked) {
        socket.emit(EVENTS.PLAYER_ANSWER_REJECTED, { reason: res.reason });
        return;
      }
      const voteState = room.getTeamVoteState(res.teamId);
      for (const sid of room.getTeamMemberSocketIds(res.teamId)) {
        io.to(sid).emit(EVENTS.PLAYER_TEAM_VOTES, voteState);
      }
      notifyHostAnswerCount(io, room);
    });

    // ---- Déconnexion ---------------------------------------------------

    socket.on('disconnect', () => {
      if (!data.code) return;
      const room = roomManager.get(data.code);
      if (!room) return;
      if (data.role === 'player') {
        room.markDisconnected(socket.id);
        broadcastPlayers(io, room);
      } else if (data.role === 'host' && room.hostSocketId === socket.id) {
        room.hostSocketId = null;
      }
    });
  });
}

type RateLimiter = (req: Request) => boolean;

/** Limiteur simple en mémoire (par IP, fenêtre glissante). Renvoie false si dépassé. */
function createRateLimiter(maxHits: number, windowMs: number): RateLimiter {
  const hits = new Map<string, number[]>();
  return (req) => {
    const fwd = req.headers['x-forwarded-for'];
    const ip = (Array.isArray(fwd) ? fwd[0] : fwd ?? req.socket.remoteAddress ?? 'unknown')
      .split(',')[0]
      .trim();
    const now = Date.now();
    const recent = (hits.get(ip) ?? []).filter((t) => now - t < windowMs);
    recent.push(now);
    hits.set(ip, recent);
    if (hits.size > 10_000) hits.clear(); // garde-fou mémoire
    return recent.length <= maxHits;
  };
}

function socketUserId(socket: Socket, authConfig: AuthConfig): string | null {
  const cookies = parseCookies(socket.handshake.headers.cookie);
  return verifySession(cookies[SESSION_COOKIE], authConfig.sessionSecret)?.uid ?? null;
}

function getHostRoom(socket: Socket, roomManager: RoomManager): Room | null {
  const data = socket.data as SocketData;
  if (data.role !== 'host' || !data.code) {
    socket.emit(EVENTS.HOST_ERROR, { message: 'Action réservée à l\'hôte.' });
    return null;
  }
  const room = roomManager.get(data.code);
  if (!room) {
    socket.emit(EVENTS.HOST_ERROR, { message: 'Salle introuvable.', fatal: true });
    return null;
  }
  return room;
}

// Room Socket.IO dédiée aux joueurs encore sur l'écran de choix d'équipe.
function lobbyRoom(code: string): string {
  return `lobby:${code}`;
}

function broadcastPlayers(io: IOServer, room: Room): void {
  const teams = room.listTeams();
  io.to(room.code).emit(EVENTS.ROOM_PLAYERS, { players: room.listPlayers(), teams });
  // Les joueurs encore sur l'écran de choix d'équipe ne voient que les équipes.
  io.to(lobbyRoom(room.code)).emit(EVENTS.ROOM_TEAMS, { teams });
}

function notifyHostAnswerCount(io: IOServer, room: Room): void {
  if (!room.hostSocketId) return;
  io.to(room.hostSocketId).emit(EVENTS.HOST_ANSWER_UPDATE, {
    answered: room.answeredUnitCount(),
    playerCount: room.respondentCount(),
    // Répartition en direct : l'hôte voit où penchent les votes (les joueurs, eux,
    // ne la reçoivent pas -> pas d'effet de troupeau).
    distribution: room.liveDistribution(),
  });
}
