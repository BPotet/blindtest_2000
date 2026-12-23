import { test, expect, request as playwrightRequest, type BrowserContext, type Page } from '@playwright/test';

// Validation YouTube de bout en bout : états du constructeur (lisible avec son,
// refusée, non vérifiée), blocage de l'enregistrement et de l'aperçu, import
// avec vidéos écartées, lecture hôte non muette / autoplay bloqué / erreur, et
// lecteur audio caché du joueur (erreur puis réessai). Aucun appel réseau
// externe : la vérification serveur et le lecteur YouTube sont simulés.

let hostCookies: Awaited<ReturnType<BrowserContext['cookies']>> = [];
test.beforeAll(async () => {
  const port = process.env.E2E_PORT || '3210';
  const ctx = await playwrightRequest.newContext({ baseURL: `http://localhost:${port}` });
  const res = await ctx.post('/api/login', { data: { username: 'admin', password: 'admin' } });
  expect(res.ok()).toBeTruthy();
  const state = await ctx.storageState();
  hostCookies = state.cookies;
  await ctx.dispose();
});

async function blockYouTube(page: Page): Promise<void> {
  await page.route(/youtube\.com|googlevideo\.com|ytimg\.com/, (r) => r.abort());
}

async function loginHost(page: Page, youtubeImport = false): Promise<void> {
  await blockYouTube(page);
  if (youtubeImport) {
    await page.route('**/api/me', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ username: 'admin', youtubeImport: true, aiGeneration: false }),
      }),
    );
  }
  await page.context().addCookies(hostCookies);
  await page.goto('/');
  await expect(page.locator('#screen-home')).toHaveClass(/screen--active/);
}

interface Verdict {
  videoId: string;
  ok: boolean;
  verified: boolean;
  code: string;
  message: string;
}

const VERDICTS: Record<string, Verdict> = {
  dQw4w9WgXcQ: {
    videoId: 'dQw4w9WgXcQ',
    ok: true,
    verified: true,
    code: 'ok',
    message: 'Lisible avec son — piste audio détectée.',
  },
  aaaaaaaaaaa: {
    videoId: 'aaaaaaaaaaa',
    ok: false,
    verified: true,
    code: 'no_audio',
    message: 'Cette vidéo YouTube ne contient pas de piste audio.',
  },
  bbbbbbbbbbb: {
    videoId: 'bbbbbbbbbbb',
    ok: false,
    verified: false,
    code: 'unverifiable',
    message: 'YouTube demande une vérification anti-bot : lecture impossible à confirmer pour le moment.',
  },
};

async function mockYouTubeVerify(page: Page): Promise<void> {
  await page.route('**/api/youtube/verify', async (route) => {
    const body = route.request().postDataJSON() as { url?: string };
    const raw = String(body.url || '');
    const id = /([a-zA-Z0-9_-]{11})/.exec(raw)?.[1] || raw;
    const verdict = VERDICTS[id] || {
      videoId: id,
      ok: false,
      verified: true,
      code: 'not_found',
      message: 'Vidéo YouTube introuvable ou supprimée.',
    };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(verdict),
    });
  });
}

test('constructeur : vérifie la vidéo, bloque le refus et avertit si non vérifiée', async ({ page }) => {
  await mockYouTubeVerify(page);
  let postCount = 0;
  let postedBody: Record<string, unknown> | null = null;
  await page.route('**/api/quizzes', async (route) => {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    postCount += 1;
    postedBody = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'quiz-youtube-e2e', title: 'Quiz vérif YouTube', warnings: [] }),
    });
  });

  await loginHost(page);
  await page.click('#toggle-builder');
  await page.fill('#quiz-title', 'Quiz vérif YouTube');
  const block = page.locator('.builder-round').first();
  const status = block.locator('.r-yt-status');
  const yt = block.locator('.r-yt');
  const verify = block.locator('.r-yt-check');
  await block.locator('.r-opt').nth(0).fill('Alpha');
  await block.locator('.r-opt').nth(1).fill('Beta');
  await block.locator('.fold--yt summary').click();

  // 1) Vidéo lisible avec son : pastille OK et aperçu autorisé.
  await yt.fill('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10s');
  await block.locator('.r-start').fill('10');
  await verify.click();
  await expect(status).toHaveClass(/r-yt-status--ok/);
  await expect(status).toContainText('Lisible avec son');
  await block.locator('.r-preview').click();
  await expect(page.locator('#preview-modal')).toBeVisible();
  await expect(page.locator('#preview-open-youtube')).toHaveAttribute(
    'href',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10s',
  );
  await expect(page.locator('#preview-note')).toContainText('autoplay');
  await page.click('#preview-close');
  await expect(page.locator('#preview-modal')).toBeHidden();

  // 2) Vidéo sans piste audio : refus explicite, aperçu refusé, enregistrement bloqué.
  await yt.fill('aaaaaaaaaaa');
  await verify.click();
  await expect(status).toHaveClass(/r-yt-status--rejected/);
  await expect(status).toContainText('pas de piste audio');
  await block.locator('.r-preview').click();
  await expect(page.locator('#toast')).toContainText('pas de piste audio');
  await expect(page.locator('#preview-modal')).toBeHidden();
  await page.click('#save-quiz');
  await expect(page.locator('#toast')).toContainText('Manche 1');
  await expect(page.locator('#builder')).toBeVisible();
  expect(postCount).toBe(0);

  // 3) Vérification incertaine : avertissement mais enregistrement autorisé.
  await yt.fill('bbbbbbbbbbb');
  await verify.click();
  await expect(status).toHaveClass(/r-yt-status--unverified/);
  await expect(status).toContainText('Son non vérifié');
  await page.click('#save-quiz');
  await expect(page.locator('#toast')).toHaveClass(/toast--success/);
  await expect(page.locator('#toast')).toContainText('Son YouTube non vérifié');
  expect(postCount).toBe(1);
  const rounds = (postedBody as unknown as { rounds: Array<Record<string, unknown>> }).rounds;
  expect(rounds[0].youtube).toBe('bbbbbbbbbbb');
});

test('import : signale les vidéos écartées et celles sans son (422)', async ({ page }) => {
  await loginHost(page, true);
  let mode: 'none' | 'mixed' = 'none';
  const skipped = [
    { videoId: 'aaaaaaaaaaa', title: 'Titre muet', reason: 'no_audio' },
  ];
  await page.route('**/api/import/youtube', async (route) => {
    if (mode === 'none') {
      await route.fulfill({
        status: 422,
        contentType: 'application/json',
        body: JSON.stringify({
          error: 'no_playable_rounds',
          message: 'Aucune vidéo de la playlist n’a pu être vérifiée comme lisible avec son.',
          skipped,
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        title: 'Playlist mixte',
        count: 1,
        skipped: [{ videoId: 'ccccccccccc', title: 'Vidéo bloquée', reason: 'embed_disabled' }],
        rounds: [
          {
            youtube: 'dQw4w9WgXcQ',
            audioSource: 'youtube',
            startSeconds: 10,
            durationSeconds: 20,
            question: 'Quel est ce morceau ?',
            options: ['Alpha', 'Beta'],
            correctIndex: 0,
            answerLabel: 'Alpha',
          },
        ],
      }),
    });
  });

  await page.click('#toggle-import');
  await expect(page.locator('#import-panel')).toBeVisible();
  await page.fill('#import-url', 'https://www.youtube.com/playlist?list=PL123');
  await page.click('#run-import-review');
  await expect(page.locator('#import-error')).toContainText('Aucune vidéo de la playlist');
  await expect(page.locator('#import-skipped')).toBeVisible();
  await expect(page.locator('#import-skipped')).toContainText('Titre muet');
  await expect(page.locator('#import-skipped')).toContainText('aucune piste audio');
  await expect(page.locator('#builder')).toBeHidden();

  mode = 'mixed';
  await page.fill('#import-url', 'https://www.youtube.com/playlist?list=PL456');
  await page.click('#run-import-review');
  await expect(page.locator('#builder')).toBeVisible();
  await expect(page.locator('#builder-draft-note')).toBeVisible();
  await expect(page.locator('#builder-draft-note')).toContainText('1 vidéo écartée');
  await expect(page.locator('#builder-draft-note')).toContainText('Vidéo bloquée (lecture intégrée désactivée)');
  await expect(page.locator('#toast')).toContainText('1 morceau importé');
  const block = page.locator('.builder-round').first();
  await expect(block.locator('.r-yt')).toHaveValue('dQw4w9WgXcQ');
  await expect(block.locator('.r-yt-status')).toHaveClass(/r-yt-status--ok/);
});

async function installYtStub(page: Page, initialMode: 'play' | 'blocked' | 'error'): Promise<void> {
  await page.addInitScript((mode: string) => {
    const w = window as unknown as {
      __ytMode: string;
      __ytLog: Array<Record<string, unknown>>;
      YT: unknown;
    };
    w.__ytMode = mode;
    w.__ytLog = [];
    class FakePlayer {
      private readonly config: {
        events?: {
          onReady?: (e: { target: FakePlayer }) => void;
          onStateChange?: (e: { data: number; target: FakePlayer }) => void;
          onError?: (e: { data: number; target: FakePlayer }) => void;
        };
      };
      private playerState = -1;
      private muted = false;
      constructor(elId: string, config: { events?: unknown; playerVars?: Record<string, unknown> }) {
        this.config = config as FakePlayer['config'];
        w.__ytLog.push({ type: 'create', elId, playerVars: config.playerVars });
        setTimeout(() => this.config.events?.onReady?.({ target: this }), 0);
      }
      playVideo(): void {
        w.__ytLog.push({ type: 'playVideo' });
        if (w.__ytMode === 'blocked') return;
        if (w.__ytMode === 'error') {
          setTimeout(() => this.config.events?.onError?.({ data: 150, target: this }), 0);
          return;
        }
        this.playerState = 1;
        this.config.events?.onStateChange?.({ data: 1, target: this });
      }
      unMute(): void {
        this.muted = false;
        w.__ytLog.push({ type: 'unMute' });
      }
      mute(): void {
        this.muted = true;
        w.__ytLog.push({ type: 'mute' });
      }
      setVolume(v: number): void {
        w.__ytLog.push({ type: 'setVolume', volume: v });
      }
      getPlayerState(): number {
        return this.playerState;
      }
      seekTo(seconds: number): void {
        w.__ytLog.push({ type: 'seekTo', seconds });
      }
      loadVideoById(opts: Record<string, unknown>): void {
        w.__ytLog.push({ type: 'loadVideoById', opts });
      }
      pauseVideo(): void {
        this.playerState = 2;
      }
    }
    w.YT = { Player: FakePlayer };
  }, initialMode);
}

async function openDemoRoom(
  page: Page,
  withPlayerAudio = false,
  playerMode: 'play' | 'blocked' | 'error' = 'play',
): Promise<{ code: string; player: Page }> {
  await page.reload();
  const item = page.locator('.quiz-item', { hasText: 'Tubes intemporels' }).first();
  await item.locator('button', { hasText: 'Ouvrir une salle' }).click();
  await expect(page.locator('#room-config-modal')).toBeVisible();
  if (withPlayerAudio) await page.click('#audio-on');
  await page.click('#room-config-confirm');
  await expect(page.locator('#screen-lobby')).toHaveClass(/screen--active/);
  const code = (await page.locator('#lobby-code').textContent())?.trim() ?? '';
  expect(code).toMatch(/^[A-Z0-9]{4,}$/);

  const player = await page.context().newPage();
  await installYtStub(player, playerMode);
  await blockYouTube(player);
  await player.goto(`/join?code=${code}`);
  await player.fill('#join-pseudo', 'Alice');
  await player.click('#join-btn');
  await expect(player.locator('#screen-wait')).toHaveClass(/screen--active/);
  await expect(page.locator('#player-count')).toHaveText('1');
  return { code, player };
}

test('hôte : démarre YouTube non muet et applique le bouton son', async ({ page }) => {
  await installYtStub(page, 'play');
  await loginHost(page);
  await openDemoRoom(page);

  await page.click('#start-game');
  await expect(page.locator('#screen-round')).toHaveClass(/screen--active/);
  await expect(page.locator('#yt-stage-overlay')).toBeHidden();
  await expect(page.locator('#round-timer')).toHaveText(/^[1-9]$|^1\d$|^20$/);

  const log = (await page.evaluate(() => (window as unknown as { __ytLog: Array<Record<string, unknown>> }).__ytLog));
  const create = log.find((e) => e.type === 'create');
  expect(create).toBeTruthy();
  expect((create!.playerVars as Record<string, unknown>).mute).toBe(0);
  expect((create!.playerVars as Record<string, unknown>).playsinline).toBe(1);
  expect(log.some((e) => e.type === 'unMute')).toBeTruthy();
  expect(log.some((e) => e.type === 'setVolume' && e.volume === 100)).toBeTruthy();
  expect(log.some((e) => e.type === 'playVideo')).toBeTruthy();

  // Le bouton mute global coupe puis réactive le lecteur YouTube.
  await page.click('#mute-btn');
  await expect.poll(() => page.evaluate(() => {
    const l = (window as unknown as { __ytLog: Array<Record<string, unknown>> }).__ytLog;
    return l.filter((e) => e.type === 'mute').length;
  })).toBeGreaterThan(0);
  await page.click('#mute-btn');
  await expect.poll(() => page.evaluate(() => {
    const l = (window as unknown as { __ytLog: Array<Record<string, unknown>> }).__ytLog;
    return l.filter((e) => e.type === 'unMute').length;
  })).toBeGreaterThan(1);
});

test('hôte : autoplay bloqué affiche un bouton de déblocage qui lance le son', async ({ page }) => {
  await installYtStub(page, 'blocked');
  await loginHost(page);
  await openDemoRoom(page);

  await page.click('#start-game');
  await expect(page.locator('#screen-round')).toHaveClass(/screen--active/);
  const unlock = page.locator('#yt-unlock-btn');
  await expect(unlock).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('#yt-stage-text')).toContainText('bloqué la lecture automatique');
  await expect(page.locator('#round-timer')).toHaveText('…');

  await page.evaluate(() => {
    (window as unknown as { __ytMode: string }).__ytMode = 'play';
  });
  await unlock.click();
  await expect(page.locator('#yt-stage-overlay')).toBeHidden();
  await expect(page.locator('#round-timer')).toHaveText(/^[1-9]$|^1\d$|^20$/);
});

test('hôte : erreur YouTube explicite puis continuité de la manche sans son', async ({ page }) => {
  await installYtStub(page, 'error');
  await loginHost(page);
  await openDemoRoom(page);

  await page.click('#start-game');
  await expect(page.locator('#screen-round')).toHaveClass(/screen--active/);
  await expect(page.locator('#yt-stage-overlay')).toBeVisible();
  await expect(page.locator('#yt-stage-text')).toContainText('interdit la lecture intégrée');
  await expect(page.locator('#yt-retry-btn')).toBeVisible();
  await expect(page.locator('#yt-continue-btn')).toBeVisible();
  await expect(page.locator('#round-status')).toContainText('Manche sans son');
  // La manche démarre quand même automatiquement après le court délai.
  await expect(page.locator('#round-timer')).toHaveText(/^[1-9]$|^1\d$|^20$/, { timeout: 6_000 });
  await page.click('#yt-continue-btn');
  await expect(page.locator('#yt-stage-overlay')).toBeHidden();
});

test('joueur : le son caché démarre non muet, signale l’erreur et réessaie', async ({ page }) => {
  await installYtStub(page, 'play');
  await loginHost(page);
  // Le joueur démarre avec une erreur YouTube (lecture intégrée interdite).
  const { player } = await openDemoRoom(page, true, 'error');

  await page.click('#start-game');
  await expect(player.locator('#screen-question')).toHaveClass(/screen--active/, { timeout: 15_000 });
  await expect(player.locator('#player-audio-section')).toBeVisible();
  await expect(player.locator('#player-audio-label')).toContainText('interdit la lecture intégrée');
  const retry = player.locator('#player-audio-btn');
  await expect(retry).toBeVisible();
  await expect(retry).toContainText('Réessayer le son');

  const playerLogBefore = await player.evaluate(() =>
    (window as unknown as { __ytLog: Array<Record<string, unknown>> }).__ytLog,
  );
  expect(playerLogBefore.some((e) => e.type === 'unMute')).toBeTruthy();
  expect(playerLogBefore.some((e) => e.type === 'setVolume' && e.volume === 100)).toBeTruthy();

  // Nouvel essai après suppression de l'erreur : le son joue et le bouton disparaît.
  await player.evaluate(() => {
    (window as unknown as { __ytMode: string }).__ytMode = 'play';
  });
  await retry.click();
  await expect(player.locator('#player-audio-label')).toContainText('Son en cours');
  await expect(retry).toBeHidden();
  await expect.poll(() => player.evaluate(() => {
    const l = (window as unknown as { __ytLog: Array<Record<string, unknown>> }).__ytLog;
    return l.filter((e) => e.type === 'loadVideoById' || e.type === 'playVideo').length;
  })).toBeGreaterThanOrEqual(2);

  await page.click('#reveal-answer');
  await expect(page.locator('#screen-result')).toHaveClass(/screen--active/);
});
