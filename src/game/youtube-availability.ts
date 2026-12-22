// Vérification de la disponibilité réelle d'une vidéo YouTube (lecture dans
// un iframe + présence d'une piste audio) avant de l'accepter dans un quiz.
//
// Deux sources complémentaires :
//  - l'API officielle YouTube Data v3 (`videos.list`) si une clé est fournie :
//    elle détecte de façon fiable les vidéos privées/supprimées, le live,
//    `status.embeddable === false` et les uploads en échec ;
//  - la page publique du lecteur (`watch?v=…`) : son `ytInitialPlayerResponse`
//    expose `playabilityStatus` (statut + `playableInEmbed`) et `streamingData`
//    (formats adaptatifs dont les pistes `audio/…`).
//
// Limite explicite : cette vérification prouve la présence d'une PISTE audio
// dans les métadonnées du lecteur et l'autorisation d'intégration, pas la
// sortie acoustique réelle. La lecture côté client reste donc contrôlée en
// direct (événements PLAYING / onError du lecteur) et affiche un message clair
// + repli si le navigateur bloque ou refuse la lecture.
//
// Toutes les entrées sont injectables (fetch, clé, timeout, horloge) pour des
// tests hors ligne et déterministes. Les résultats sont mis en cache avec
// déduplication des requêtes en cours et limitation de concurrence.

export type YouTubeValidationCode =
  | 'ok'
  | 'invalid_id'
  | 'not_found'
  | 'private'
  | 'embed_disabled'
  | 'no_audio'
  | 'live'
  | 'unplayable'
  | 'age_restricted'
  | 'timeout'
  | 'unreachable'
  | 'unverifiable';

export interface YouTubeValidationResult {
  videoId: string;
  ok: boolean;
  /** true = verdict définitif (piste audio présente ou refus certain) ; false = incertain (réseau, page illisible). */
  verified: boolean;
  code: YouTubeValidationCode;
  /** Message lisible en français, prêt à afficher dans l'interface. */
  message: string;
  title?: string;
  hasAudio?: boolean;
  playableInEmbed?: boolean;
}

export interface YouTubeValidator {
  validate(videoId: string): Promise<YouTubeValidationResult>;
}

export interface YouTubeAvailabilityValidatorOptions {
  /** Fetch injectable (tests). Défaut : `fetch` global. */
  fetchFn?: typeof fetch;
  /** Clé YouTube Data API v3 (facultative). */
  apiKey?: string;
  /** Timeout d'une requête HTTP (ms). Défaut : 5 s. */
  timeoutMs?: number;
  /** Durée de vie du cache (ms). Défaut : 10 min. */
  cacheTtlMs?: number;
  /** Nombre maximal de vérifications réseau simultanées. Défaut : 4. */
  maxConcurrent?: number;
  /** Horloge injectable (ms). Défaut : Date.now. */
  now?: () => number;
}

const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_CACHE_TTL_MS = 10 * 60_000;
const DEFAULT_MAX_CONCURRENT = 4;

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

interface PlayerResponseLike {
  playabilityStatus?: {
    status?: string;
    reason?: string;
    playableInEmbed?: boolean;
  };
  videoDetails?: {
    title?: string;
    lengthSeconds?: string;
    isLive?: boolean;
    isLiveContent?: boolean;
    isPrivate?: boolean;
  };
  microformat?: {
    playerMicroformatRenderer?: {
      title?: { simpleText?: string };
      embed?: { iframeUrl?: string };
      isEmbeddable?: boolean;
      isUnlisted?: boolean;
      liveBroadcastDetails?: { isLiveNow?: boolean };
    };
  };
  streamingData?: {
    formats?: Array<{ mimeType?: string; audioQuality?: string; audioSampleRate?: string }>;
    adaptiveFormats?: Array<{ mimeType?: string; audioQuality?: string; audioSampleRate?: string }>;
  };
}

function result(
  videoId: string,
  partial: Omit<YouTubeValidationResult, 'videoId'>,
): YouTubeValidationResult {
  return { videoId, ...partial };
}

function invalidId(videoId: string): YouTubeValidationResult {
  return result(videoId, {
    ok: false,
    verified: true,
    code: 'invalid_id',
    message: 'Identifiant de vidéo YouTube invalide (11 caractères attendus).',
  });
}

/**
 * Extrait l'objet JSON affecté à `ytInitialPlayerResponse` dans une page HTML.
 * Scan équilibré des accolades avec gestion des chaînes/échappements (une regex
 * non gourmande casserait dès qu'un titre contient « }; »).
 */
export function extractPlayerResponse(html: string): PlayerResponseLike | null {
  if (!html) return null;
  const marker = html.indexOf('ytInitialPlayerResponse');
  if (marker < 0) return null;
  const braceStart = html.indexOf('{', marker);
  if (braceStart < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  let end = -1;
  for (let i = braceStart; i < html.length; i += 1) {
    const ch = html[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  if (end < 0) return null;
  try {
    const parsed = JSON.parse(html.slice(braceStart, end));
    return parsed && typeof parsed === 'object' ? (parsed as PlayerResponseLike) : null;
  } catch {
    return null;
  }
}

function hasAudioTrack(response: PlayerResponseLike): boolean {
  const formats = [
    ...(response.streamingData?.formats ?? []),
    ...(response.streamingData?.adaptiveFormats ?? []),
  ];
  if (!formats.length) return false;
  return formats.some((format) => {
    if (!format || typeof format !== 'object') return false;
    const mime = String(format.mimeType ?? '').toLowerCase();
    if (mime.startsWith('audio/')) return true;
    if (format.audioQuality || format.audioSampleRate) return true;
    // Format progressif vidéo+audio : les codecs audio sont mentionnés.
    return mime.startsWith('video/') && /(mp4a|opus|vorbis|aac)/.test(mime);
  });
}

function titleOf(response: PlayerResponseLike): string | undefined {
  const t = response.videoDetails?.title || response.microformat?.playerMicroformatRenderer?.title?.simpleText;
  return typeof t === 'string' && t.trim() ? t.trim() : undefined;
}

function playabilityFailure(
  status: string | undefined,
  reason: string | undefined,
): Omit<YouTubeValidationResult, 'videoId'> | null {
  const s = String(status ?? '').toUpperCase();
  const r = String(reason ?? '').toLowerCase();

  // Mur anti-bot (souvent localisé : « Connectez-vous pour confirmer que vous
  // n'êtes pas un robot » sur les IP de datacenter) sans preuve de disponibilité.
  if (/not a bot|not a robot|confirm (?:you.?re|that you.?re) not|confirmer que vous n.êtes pas un robot|pas un robot|vérifier que vous n.êtes pas un robot|verify you.?re not a robot|cookies/.test(r)) {
    return {
      ok: false,
      verified: false,
      code: 'unverifiable',
      message: 'YouTube demande une vérification anti-bot : lecture impossible à confirmer pour le moment.',
    };
  }
  if (s === 'LOGIN_REQUIRED') {
    if (/private|priv[ée]e/.test(r)) {
      return {
        ok: false,
        verified: true,
        code: 'private',
        message: 'Cette vidéo YouTube est privée et ne peut pas être lue.',
      };
    }
    if (/age|mature|inappropriate/.test(r) || /age/.test(s)) {
      return {
        ok: false,
        verified: true,
        code: 'age_restricted',
        message: 'Cette vidéo YouTube est réservée à un public majeur (connexion requise).',
      };
    }
    return {
      ok: false,
      verified: true,
      code: 'private',
      message: 'Cette vidéo YouTube nécessite une connexion et ne peut pas être lue intégrée.',
    };
  }
  if (s === 'LIVE_STREAM_OFFLINE') {
    return {
      ok: false,
      verified: true,
      code: 'live',
      message: 'Ce direct YouTube est hors ligne : aucun extrait audio disponible.',
    };
  }
  if (s === 'ERROR' || s === 'UNPLAYABLE') {
    if (/private|priv[ée]e/.test(r)) {
      return {
        ok: false,
        verified: true,
        code: 'private',
        message: 'Cette vidéo YouTube est privée et ne peut pas être lue.',
      };
    }
    if (/country|region|not available in your|blocked/.test(r)) {
      return {
        ok: false,
        verified: true,
        code: 'unplayable',
        message: 'Cette vidéo YouTube est bloquée dans cette région (non lisible).',
      };
    }
    if (/live/.test(r)) {
      return {
        ok: false,
        verified: true,
        code: 'live',
        message: 'Ce direct YouTube ne peut pas être utilisé comme extrait.',
      };
    }
    if (/removed|deleted|terminated|no longer available|unavailable|does not exist|not found/.test(r)) {
      return {
        ok: false,
        verified: true,
        code: 'not_found',
        message: 'Vidéo YouTube introuvable, supprimée ou indisponible.',
      };
    }
    return {
      ok: false,
      verified: true,
      code: 'unplayable',
      message: reason
        ? `Vidéo YouTube non lisible : ${reason}`
        : 'Vidéo YouTube non lisible dans un lecteur intégré.',
    };
  }
  return null;
}

export class YouTubeAvailabilityValidator implements YouTubeValidator {
  private readonly fetchFn: typeof fetch;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly maxConcurrent: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, { result: YouTubeValidationResult; expiresAt: number }>();
  private readonly inflight = new Map<string, Promise<YouTubeValidationResult>>();
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(opts: YouTubeAvailabilityValidatorOptions = {}) {
    this.fetchFn = opts.fetchFn ?? (fetch as unknown as typeof fetch);
    this.apiKey = opts.apiKey?.trim() || undefined;
    this.timeoutMs = Math.max(100, Math.round(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS));
    this.cacheTtlMs = Math.max(0, Math.round(opts.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS));
    this.maxConcurrent = Math.max(1, Math.round(opts.maxConcurrent ?? DEFAULT_MAX_CONCURRENT));
    this.now = opts.now ?? Date.now;
  }

  async validate(videoId: string): Promise<YouTubeValidationResult> {
    const id = String(videoId ?? '').trim();
    if (!YT_ID_RE.test(id)) {
      return invalidId(id);
    }
    const cached = this.cache.get(id);
    if (cached && cached.expiresAt > this.now()) {
      return { ...cached.result };
    }
    const pending = this.inflight.get(id);
    if (pending) return { ...(await pending) };

    const task = this.check(id)
      .then((res) => {
        if (this.cacheTtlMs > 0) {
          this.cache.set(id, { result: res, expiresAt: this.now() + this.cacheTtlMs });
        }
        return res;
      })
      .finally(() => {
        this.inflight.delete(id);
      });
    this.inflight.set(id, task);
    return { ...(await task) };
  }

  private async withLimit<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
      const next = this.waiters.shift();
      if (next) next();
    }
  }

  private async fetchWithTimeout(
    url: string,
    accept: string,
  ): Promise<{ response?: Response; timedOut: boolean; networkError: boolean }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();
    try {
      const response = await this.fetchFn(url, {
        signal: controller.signal,
        redirect: 'follow',
        headers: {
          'user-agent': USER_AGENT,
          'accept-language': 'fr-FR,fr;q=0.9,en;q=0.8',
          accept,
        },
      });
      return { response, timedOut: false, networkError: false };
    } catch (err) {
      const aborted =
        controller.signal.aborted ||
        (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError'));
      return { timedOut: aborted, networkError: !aborted };
    } finally {
      clearTimeout(timer);
    }
  }

  private async check(id: string): Promise<YouTubeValidationResult> {
    // 1) API Data v3 si une clé est configurée : verdicts définitifs rapides.
    if (this.apiKey) {
      const api = await this.checkDataApi(id);
      if (api && !api.continue) return api.result;
    }

    // 2) Page publique du lecteur : playabilityStatus + streamingData.
    const watchUrl = `https://www.youtube.com/watch?v=${id}&hl=fr`;
    const watch = await this.withLimit(() =>
      this.fetchWithTimeout(watchUrl, 'text/html,application/xhtml+xml'),
    );
    if (watch.timedOut) {
      return result(id, {
        ok: false,
        verified: false,
        code: 'timeout',
        message: 'Délai dépassé en vérifiant la vidéo YouTube — réessaie.',
      });
    }
    if (watch.networkError || !watch.response) {
      return result(id, {
        ok: false,
        verified: false,
        code: 'unreachable',
        message: 'Impossible de joindre YouTube pour vérifier cette vidéo.',
      });
    }
    const response = watch.response;
    if (response.status === 404) {
      return result(id, {
        ok: false,
        verified: true,
        code: 'not_found',
        message: 'Vidéo YouTube introuvable ou supprimée.',
      });
    }
    let html = '';
    if (response.ok) {
      try {
        html = await response.text();
      } catch {
        html = '';
      }
    }
    const player = extractPlayerResponse(html);
    if (player) {
      const parsed = this.classifyPlayerResponse(id, player);
      if (parsed) return parsed;
    }

    // 3) Repli oEmbed : confirme l'existence/titre, sans preuve audio/embed.
    const oembed = await this.fetchOEmbed(id);
    if (oembed.timedOut) {
      return result(id, {
        ok: false,
        verified: false,
        code: 'timeout',
        message: 'Délai dépassé en vérifiant la vidéo YouTube — réessaie.',
      });
    }
    if (oembed.status === 400 || oembed.status === 404) {
      return result(id, {
        ok: false,
        verified: true,
        code: 'not_found',
        message: 'Vidéo YouTube introuvable, supprimée ou non intégrable.',
      });
    }
    if (oembed.data) {
      return result(id, {
        ok: false,
        verified: false,
        code: 'unverifiable',
        message:
          'Vidéo YouTube trouvée, mais sa lecture intégrée et sa piste audio n’ont pas pu être vérifiées.',
        ...(oembed.data.title ? { title: oembed.data.title } : {}),
      });
    }
    return result(id, {
      ok: false,
      verified: false,
      code: 'unreachable',
      message: 'Impossible de vérifier cette vidéo YouTube pour le moment.',
    });
  }

  private async checkDataApi(
    id: string,
  ): Promise<{ continue: false; result: YouTubeValidationResult } | { continue: true } | null> {
    const url = new URL('https://www.googleapis.com/youtube/v3/videos');
    url.searchParams.set('part', 'snippet,status,contentDetails');
    url.searchParams.set('id', id);
    url.searchParams.set('key', this.apiKey as string);
    const fetched = await this.withLimit(() =>
      this.fetchWithTimeout(url.toString(), 'application/json'),
    );
    if (!fetched.response || !fetched.response.ok) return null;
    let data: {
      items?: Array<{
        snippet?: { title?: string; liveBroadcastContent?: string };
        status?: { privacyStatus?: string; embeddable?: boolean; uploadStatus?: string };
        contentDetails?: { duration?: string };
      }>;
    };
    try {
      data = (await fetched.response.json()) as typeof data;
    } catch {
      return null;
    }
    const items = data.items ?? [];
    if (items.length === 0) {
      return {
        continue: false,
        result: result(id, {
          ok: false,
          verified: true,
          code: 'not_found',
          message: 'Vidéo YouTube introuvable ou supprimée.',
        }),
      };
    }
    const item = items[0];
    const title = item.snippet?.title?.trim() || undefined;
    const privacy = String(item.status?.privacyStatus ?? '').toLowerCase();
    if (privacy === 'private') {
      return {
        continue: false,
        result: result(id, {
          ok: false,
          verified: true,
          code: 'private',
          message: 'Cette vidéo YouTube est privée et ne peut pas être lue.',
          ...(title ? { title } : {}),
        }),
      };
    }
    if (item.status?.uploadStatus === 'failed' || item.status?.uploadStatus === 'rejected') {
      return {
        continue: false,
        result: result(id, {
          ok: false,
          verified: true,
          code: 'unplayable',
          message: 'Cette vidéo YouTube est en échec de traitement et ne peut pas être lue.',
          ...(title ? { title } : {}),
        }),
      };
    }
    if (item.status?.embeddable === false) {
      return {
        continue: false,
        result: result(id, {
          ok: false,
          verified: true,
          code: 'embed_disabled',
          message: 'L’intégration de cette vidéo YouTube est désactivée par son auteur.',
          ...(title ? { title } : {}),
        }),
      };
    }
    const live = String(item.snippet?.liveBroadcastContent ?? '').toLowerCase();
    if (live === 'live' || live === 'upcoming') {
      return {
        continue: false,
        result: result(id, {
          ok: false,
          verified: true,
          code: 'live',
          message: 'Ce direct YouTube ne peut pas être utilisé comme extrait.',
          ...(title ? { title } : {}),
        }),
      };
    }
    return { continue: true };
  }

  private classifyPlayerResponse(
    id: string,
    player: PlayerResponseLike,
  ): YouTubeValidationResult | null {
    const title = titleOf(player);
    const playability = player.playabilityStatus;
    const status = playability?.status;
    if (status && String(status).toUpperCase() !== 'OK') {
      const failure = playabilityFailure(status, playability?.reason);
      if (failure) {
        return result(id, {
          ...failure,
          ...(title ? { title } : {}),
          ...(typeof playability?.playableInEmbed === 'boolean'
            ? { playableInEmbed: playability.playableInEmbed }
            : {}),
        });
      }
    }
    if (player.videoDetails?.isLive === true) {
      return result(id, {
        ok: false,
        verified: true,
        code: 'live',
        message: 'Ce direct YouTube ne peut pas être utilisé comme extrait.',
        ...(title ? { title } : {}),
      });
    }
    const embeddable = playability?.playableInEmbed;
    const microEmbedUrl = player.microformat?.playerMicroformatRenderer?.embed?.iframeUrl;
    if (embeddable === false) {
      return result(id, {
        ok: false,
        verified: true,
        code: 'embed_disabled',
        message: 'L’intégration de cette vidéo YouTube est désactivée par son auteur.',
        ...(title ? { title } : {}),
        playableInEmbed: false,
      });
    }
    if (embeddable !== true && !microEmbedUrl) {
      return result(id, {
        ok: false,
        verified: false,
        code: 'unverifiable',
        message:
          'Impossible de confirmer que cette vidéo YouTube peut être lue en lecteur intégré.',
        ...(title ? { title } : {}),
      });
    }
    if (!player.streamingData) {
      return result(id, {
        ok: false,
        verified: false,
        code: 'unverifiable',
        message:
          'Impossible de confirmer la piste audio de cette vidéo YouTube (réponse du lecteur incomplète).',
        ...(title ? { title } : {}),
        playableInEmbed: true,
      });
    }
    if (!hasAudioTrack(player)) {
      return result(id, {
        ok: false,
        verified: true,
        code: 'no_audio',
        message: 'Cette vidéo YouTube ne contient aucune piste audio lisible.',
        ...(title ? { title } : {}),
        hasAudio: false,
        playableInEmbed: true,
      });
    }
    return result(id, {
      ok: true,
      verified: true,
      code: 'ok',
      message: 'Lisible avec son — piste audio détectée.',
      ...(title ? { title } : {}),
      hasAudio: true,
      playableInEmbed: true,
    });
  }

  private async fetchOEmbed(
    id: string,
  ): Promise<{ status: number; data?: { title?: string }; timedOut: boolean }> {
    const url =
      'https://www.youtube.com/oembed?url=' +
      encodeURIComponent(`https://www.youtube.com/watch?v=${id}`) +
      '&format=json';
    const fetched = await this.withLimit(() => this.fetchWithTimeout(url, 'application/json'));
    if (fetched.timedOut) return { status: 0, timedOut: true };
    if (!fetched.response) return { status: 0, timedOut: false };
    if (!fetched.response.ok) return { status: fetched.response.status, timedOut: false };
    try {
      const data = (await fetched.response.json()) as { title?: string };
      return {
        status: fetched.response.status,
        data: { title: typeof data?.title === 'string' ? data.title.trim() : undefined },
        timedOut: false,
      };
    } catch {
      return { status: fetched.response.status, timedOut: false };
    }
  }
}
