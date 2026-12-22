import { describe, it, expect, vi } from 'vitest';
import {
  YouTubeAvailabilityValidator,
  extractPlayerResponse,
  type YouTubeValidationResult,
} from './youtube-availability';

const ID = 'dQw4w9WgXcQ';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function htmlResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/html' } });
}

function playerPage(overrides: {
  status?: string;
  reason?: string;
  playableInEmbed?: boolean;
  title?: string;
  isLive?: boolean;
  streamingData?: unknown;
  extras?: string;
} = {}): string {
  const player: Record<string, unknown> = {
    playabilityStatus: {
      status: overrides.status ?? 'OK',
      ...(overrides.reason ? { reason: overrides.reason } : {}),
      ...(overrides.playableInEmbed === undefined ? { playableInEmbed: true } : { playableInEmbed: overrides.playableInEmbed }),
    },
    videoDetails: {
      title: overrides.title ?? 'Rick Astley - Never Gonna Give You Up',
      lengthSeconds: '213',
      ...(overrides.isLive !== undefined ? { isLive: overrides.isLive } : {}),
    },
    ...(overrides.streamingData !== undefined
      ? { streamingData: overrides.streamingData }
      : {
          streamingData: {
            formats: [],
            adaptiveFormats: [
              { mimeType: 'audio/mp4; codecs="mp4a.40.2"', audioQuality: 'AUDIO_QUALITY_MEDIUM' },
              { mimeType: 'audio/webm; codecs="opus"', audioQuality: 'AUDIO_QUALITY_LOW' },
            ],
          },
        }),
  };
  return `<html><script>var ytInitialPlayerResponse = ${JSON.stringify(player)}; var x = 1;</script>${overrides.extras ?? ''}</html>`;
}

function makeValidator(fetchFn: ReturnType<typeof vi.fn>, opts: Record<string, unknown> = {}) {
  return new YouTubeAvailabilityValidator({
    fetchFn: fetchFn as unknown as typeof fetch,
    timeoutMs: 1000,
    cacheTtlMs: 60_000,
    ...opts,
  });
}

describe('extractPlayerResponse', () => {
  it('parse un objet équilibré même quand un titre contient des accolades et guillemets échappés', () => {
    const html = playerPage({ title: 'Titre avec }; et "guillemets" \\ échappés' });
    const parsed = extractPlayerResponse(html);
    expect(parsed?.videoDetails?.title).toBe('Titre avec }; et "guillemets" \\ échappés');
    expect(parsed?.playabilityStatus?.status).toBe('OK');
  });

  it('renvoie null sans marqueur ou avec JSON invalide', () => {
    expect(extractPlayerResponse('<html>rien</html>')).toBeNull();
    expect(extractPlayerResponse('ytInitialPlayerResponse = { cassé</script>')).toBeNull();
  });
});

describe('YouTubeAvailabilityValidator', () => {
  it('rejette un ID invalide sans aucune requête réseau', async () => {
    const fetchFn = vi.fn();
    const validator = makeValidator(fetchFn);
    const res = await validator.validate('pas-un-id');
    expect(res).toMatchObject({ ok: false, verified: true, code: 'invalid_id' });
    expect(res.message).toMatch(/invalide/i);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('accepte une vidéo lisible, intégrable et avec piste audio', async () => {
    const fetchFn = vi.fn(async (_input: string | URL | Request) => htmlResponse(playerPage()));
    const validator = makeValidator(fetchFn);
    const res = await validator.validate(ID);
    expect(res).toMatchObject({
      videoId: ID,
      ok: true,
      verified: true,
      code: 'ok',
      hasAudio: true,
      playableInEmbed: true,
      title: 'Rick Astley - Never Gonna Give You Up',
    });
    expect(res.message).toContain('piste audio');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(String(fetchFn.mock.calls[0][0])).toContain(`watch?v=${ID}`);
  });

  it('accepte un format progressif vidéo+audio (codec audio détecté)', async () => {
    const html = playerPage({
      streamingData: {
        formats: [{ mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"' }],
      },
    });
    const validator = makeValidator(vi.fn(async () => htmlResponse(html)));
    const res = await validator.validate(ID);
    expect(res).toMatchObject({ ok: true, verified: true, code: 'ok', hasAudio: true });
  });

  it('rejette définitivement une vidéo sans piste audio', async () => {
    const html = playerPage({
      streamingData: {
        formats: [{ mimeType: 'video/mp4; codecs="avc1.42001E"' }],
        adaptiveFormats: [{ mimeType: 'video/webm; codecs="vp9"' }],
      },
    });
    const validator = makeValidator(vi.fn(async () => htmlResponse(html)));
    const res = await validator.validate(ID);
    expect(res).toMatchObject({ ok: false, verified: true, code: 'no_audio', hasAudio: false });
    expect(res.message).toMatch(/aucune piste audio/i);
  });

  it('rejette une vidéo dont l’intégration est désactivée', async () => {
    const html = playerPage({ playableInEmbed: false });
    const validator = makeValidator(vi.fn(async () => htmlResponse(html)));
    const res = await validator.validate(ID);
    expect(res).toMatchObject({ ok: false, verified: true, code: 'embed_disabled', playableInEmbed: false });
    expect(res.message).toMatch(/intégration.*désactivée/i);
  });

  it('rejette une vidéo privée avec un message clair', async () => {
    const html = playerPage({ status: 'LOGIN_REQUIRED', reason: 'This video is private.' });
    const validator = makeValidator(vi.fn(async () => htmlResponse(html)));
    const res = await validator.validate(ID);
    expect(res).toMatchObject({ ok: false, verified: true, code: 'private' });
    expect(res.message).toMatch(/privée/i);
  });

  it('rejette une vidéo réservée aux majeurs', async () => {
    const html = playerPage({
      status: 'LOGIN_REQUIRED',
      reason: 'Sign in to confirm your age. This video may be inappropriate for some users.',
    });
    const validator = makeValidator(vi.fn(async () => htmlResponse(html)));
    const res = await validator.validate(ID);
    expect(res).toMatchObject({ ok: false, verified: true, code: 'age_restricted' });
  });

  it('rejette une vidéo supprimée/introuvable', async () => {
    const html = playerPage({ status: 'ERROR', reason: 'Video unavailable' });
    const validator = makeValidator(vi.fn(async () => htmlResponse(html)));
    const res = await validator.validate(ID);
    expect(res).toMatchObject({ ok: false, verified: true, code: 'not_found' });
    expect(res.message).toMatch(/introuvable|supprimée/i);
  });

  it('rejette une vidéo bloquée géographiquement', async () => {
    const html = playerPage({ status: 'UNPLAYABLE', reason: 'The uploader has not made this video available in your country.' });
    const validator = makeValidator(vi.fn(async () => htmlResponse(html)));
    const res = await validator.validate(ID);
    expect(res).toMatchObject({ ok: false, verified: true, code: 'unplayable' });
    expect(res.message).toMatch(/région|pays/i);
  });

  it('rejette un direct en cours', async () => {
    const html = playerPage({ isLive: true });
    const validator = makeValidator(vi.fn(async () => htmlResponse(html)));
    const res = await validator.validate(ID);
    expect(res).toMatchObject({ ok: false, verified: true, code: 'live' });
  });

  it('marque non vérifiable un mur anti-bot localisé en français', async () => {
    const html = playerPage({
      status: 'LOGIN_REQUIRED',
      reason: "Connectez-vous pour confirmer que vous n'êtes pas un robot",
    });
    const validator = makeValidator(vi.fn(async () => htmlResponse(html)));
    const res = await validator.validate(ID);
    expect(res).toMatchObject({ ok: false, verified: false, code: 'unverifiable' });
    expect(res.message).toMatch(/anti-bot/i);
  });

  it('marque non vérifiable un mur anti-bot (sans rejeter à tort comme privé)', async () => {
    const html = playerPage({
      status: 'LOGIN_REQUIRED',
      reason: "Sign in to confirm you're not a bot",
    });
    const validator = makeValidator(vi.fn(async () => htmlResponse(html)));
    const res = await validator.validate(ID);
    expect(res).toMatchObject({ ok: false, verified: false, code: 'unverifiable' });
    expect(res.message).toMatch(/anti-bot/i);
  });

  it('marque non vérifiable une réponse sans streamingData', async () => {
    const player = {
      playabilityStatus: { status: 'OK', playableInEmbed: true },
      videoDetails: { title: 'Test' },
    };
    const html = `<script>var ytInitialPlayerResponse = ${JSON.stringify(player)};</script>`;
    const validator = makeValidator(vi.fn(async () => htmlResponse(html)));
    const res = await validator.validate(ID);
    expect(res).toMatchObject({ ok: false, verified: false, code: 'unverifiable' });
    expect(res.hasAudio).toBeUndefined();
  });

  it('repli oEmbed : vidéo existante mais lecteur illisible -> unverifiable', async () => {
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/watch')) return htmlResponse('<html>page sans lecteur</html>');
      if (url.includes('/oembed')) return jsonResponse({ title: 'Titre oEmbed' });
      throw new Error(`URL inattendue : ${url}`);
    });
    const validator = makeValidator(fetchFn);
    const res = await validator.validate(ID);
    expect(res).toMatchObject({ ok: false, verified: false, code: 'unverifiable', title: 'Titre oEmbed' });
  });

  it('repli oEmbed : 400 -> introuvable définitif', async () => {
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/watch')) return htmlResponse('<html>page sans lecteur</html>');
      if (url.includes('/oembed')) return new Response('Bad Request', { status: 400 });
      throw new Error(`URL inattendue : ${url}`);
    });
    const validator = makeValidator(fetchFn);
    const res = await validator.validate(ID);
    expect(res).toMatchObject({ ok: false, verified: true, code: 'not_found' });
  });

  it('timeout -> vérification incertaine (verified false)', async () => {
    const fetchFn = vi.fn(
      (_input: string | URL | Request, init?: { signal?: AbortSignal }) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const validator = makeValidator(fetchFn, { timeoutMs: 20 });
    const res = await validator.validate(ID);
    expect(res).toMatchObject({ ok: false, verified: false, code: 'timeout' });
  });

  it('erreur réseau -> unreachable incertain', async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    const validator = makeValidator(fetchFn);
    const res = await validator.validate(ID);
    expect(res).toMatchObject({ ok: false, verified: false, code: 'unreachable' });
  });

  it('utilise l’API Data v3 quand une clé est fournie : vidéo privée sans page watch', async () => {
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('googleapis.com/youtube/v3/videos')) {
        return jsonResponse({
          items: [{
            snippet: { title: 'Privée', liveBroadcastContent: 'none' },
            status: { privacyStatus: 'private', embeddable: true },
          }],
        });
      }
      throw new Error(`URL inattendue : ${url}`);
    });
    const validator = makeValidator(fetchFn, { apiKey: 'cle-test' });
    const res = await validator.validate(ID);
    expect(res).toMatchObject({ ok: false, verified: true, code: 'private', title: 'Privée' });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(String(fetchFn.mock.calls[0][0])).toContain('key=cle-test');
  });

  it('API Data v3 : aucun élément -> not_found ; embeddable=false -> embed_disabled ; live -> live', async () => {
    const cases: Array<{ payload: unknown; code: string }> = [
      { payload: { items: [] }, code: 'not_found' },
      {
        payload: { items: [{ snippet: { title: 'X' }, status: { privacyStatus: 'public', embeddable: false } }] },
        code: 'embed_disabled',
      },
      {
        payload: { items: [{ snippet: { title: 'Live', liveBroadcastContent: 'live' }, status: { privacyStatus: 'public', embeddable: true } }] },
        code: 'live',
      },
    ];
    for (const entry of cases) {
      const fetchFn = vi.fn(async () => jsonResponse(entry.payload));
      const res = await makeValidator(fetchFn, { apiKey: 'k' }).validate(ID);
      expect(res).toMatchObject({ ok: false, verified: true, code: entry.code });
    }
  });

  it('API Data v3 en erreur (403/quota) retombe sur la page watch', async () => {
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('googleapis.com/youtube/v3/videos')) {
        return jsonResponse({ error: { errors: [{ reason: 'quotaExceeded' }] } }, 403);
      }
      return htmlResponse(playerPage());
    });
    const res = await makeValidator(fetchFn, { apiKey: 'k' }).validate(ID);
    expect(res).toMatchObject({ ok: true, verified: true, code: 'ok' });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('met en cache le résultat et déduplique les appels concurrents', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const fetchFn = vi.fn(async () => {
      await gate;
      return htmlResponse(playerPage());
    });
    let clock = 1_000;
    const validator = makeValidator(fetchFn, { cacheTtlMs: 1000, now: () => clock });
    const p1 = validator.validate(ID);
    const p2 = validator.validate(ID);
    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    // Toujours en cache avant expiration.
    clock = 1_500;
    await validator.validate(ID);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    // Expiré -> nouvelle requête.
    clock = 2_100;
    await validator.validate(ID);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    const copy: YouTubeValidationResult = r1;
    copy.message = 'modifié';
    const again = await validator.validate(ID);
    expect(again.message).not.toBe('modifié');
  });

  it('limite la concurrence réseau', async () => {
    let active = 0;
    let peak = 0;
    const fetchFn = vi.fn(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return htmlResponse(playerPage());
    });
    const validator = makeValidator(fetchFn, { maxConcurrent: 2 });
    const ids = ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd', 'eeeeeeeeeee'];
    await Promise.all(ids.map((id) => validator.validate(id)));
    expect(peak).toBeLessThanOrEqual(2);
    expect(fetchFn).toHaveBeenCalledTimes(ids.length);
  });
});
