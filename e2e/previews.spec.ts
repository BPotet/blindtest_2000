import { test, expect, request as playwrightRequest, type BrowserContext, type Page } from '@playwright/test';

// Parcours « extraits officiels 30 s » (iTunes/Deezer) : recherche + écoute dans
// l'éditeur, lecture native chez l'hôte (minuteur, mute, révélation avec
// pochette), bouton de secours si l'autoplay est bloqué, et manche qui continue
// proprement quand l'extrait est indisponible. Aucun appel réseau externe :
// l'API de recherche et les médias sont mockés.

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

// WAV PCM 16 bits mono 8 kHz, 3 s (silence) : assez long pour vérifier que la
// lecture avance sans dépendre d'un vrai fichier audio.
function makeWav(seconds = 3, rate = 8000): Buffer {
  const dataSize = seconds * rate * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

const WAV = makeWav();

// Un seul login pour tout le fichier : le limiteur de /api/login (10/min/IP)
// est partagé avec les autres specs e2e et ne doit pas être saturé.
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

// Sert les médias de test sous https://preview.test/* (pochette PNG + WAV,
// avec support Range ; `broken` renvoie 404 pour l'extrait).
async function mockPreviewAssets(page: Page, broken = false): Promise<void> {
  await page.route('https://preview.test/**', async (route) => {
    const url = route.request().url();
    if (url.endsWith('.png')) {
      await route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1X1 });
      return;
    }
    if (url.endsWith('.wav') && !broken) {
      const range = route.request().headers()['range'];
      if (range) {
        const m = /bytes=(\d*)-(\d*)/.exec(range);
        const start = m && m[1] ? Number(m[1]) : 0;
        const end = m && m[2] ? Math.min(Number(m[2]), WAV.length - 1) : WAV.length - 1;
        const chunk = WAV.subarray(start, end + 1);
        await route.fulfill({
          status: 206,
          contentType: 'audio/wav',
          headers: {
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes ${start}-${end}/${WAV.length}`,
            'Content-Length': String(chunk.length),
          },
          body: chunk,
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'audio/wav',
        headers: { 'Accept-Ranges': 'bytes', 'Content-Length': String(WAV.length) },
        body: WAV,
      });
      return;
    }
    await route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
  });
}

async function loginHost(page: Page): Promise<void> {
  await blockYouTube(page);
  await page.context().addCookies(hostCookies);
  await page.goto('/');
  await expect(page.locator('#screen-home')).toHaveClass(/screen--active/);
}

async function createPreviewQuiz(
  page: Page,
  title: string,
  round: Record<string, unknown>,
): Promise<string> {
  const res = await page.request.post('/api/quizzes', {
    data: {
      title,
      rounds: [{
        youtube: '',
        audioSource: 'preview',
        previewProvider: 'itunes',
        previewProviderId: '111',
        previewUrl: 'https://preview.test/tone.wav',
        artworkUrl: 'https://preview.test/art.png',
        startSeconds: 0,
        durationSeconds: 8,
        question: 'Quel est ce morceau ?',
        options: ['Queen', 'The Beatles'],
        correctIndex: 0,
        answerLabel: 'Queen — Bohemian Rhapsody',
        ...round,
      }],
    },
  });
  expect(res.status()).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

async function openRoom(page: Page, title: string): Promise<string> {
  await page.reload();
  const item = page.locator('.quiz-item', { hasText: title });
  await item.locator('button', { hasText: 'Ouvrir une salle' }).click();
  await expect(page.locator('#room-config-modal')).toBeVisible();
  await page.click('#room-config-confirm');
  await expect(page.locator('#screen-lobby')).toHaveClass(/screen--active/);
  const code = (await page.locator('#lobby-code').textContent())?.trim() ?? '';
  expect(code).toMatch(/^[A-Z0-9]{4,}$/);
  return code;
}

async function joinPlayer(page: Page, code: string, broken = false): Promise<Page> {
  const player = await page.context().newPage();
  await blockYouTube(player);
  await mockPreviewAssets(player, broken);
  await player.goto(`/join?code=${code}`);
  await player.fill('#join-pseudo', 'Alice');
  await player.click('#join-btn');
  await expect(player.locator('#screen-wait')).toHaveClass(/screen--active/);
  await expect(page.locator('#player-count')).toHaveText('1');
  return player;
}

test('recherche un extrait dans l\'éditeur, l\'écoute et l\'enregistre', async ({ page }) => {
  await mockPreviewAssets(page);
  await page.route(/\/api\/previews\/search/, async (route) => {
    const q = new URL(route.request().url()).searchParams.get('q');
    expect(q).toBe('Queen Bohemian');
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        results: [
          {
            provider: 'itunes',
            providerId: '111',
            title: 'Bohemian Rhapsody',
            artist: 'Queen',
            artworkUrl: 'https://preview.test/art.png',
            previewUrl: 'https://preview.test/tone.wav',
            duration: 30,
          },
          {
            provider: 'deezer',
            providerId: '222',
            title: 'Bohemian Rhapsody',
            artist: 'Queen Tribute',
            artworkUrl: 'https://preview.test/art.png',
            previewUrl: 'https://preview.test/tone2.wav',
            duration: 30,
          },
        ],
      }),
    });
  });
  await loginHost(page);

  await page.click('#toggle-builder');
  await page.fill('#quiz-title', 'Quiz extrait éditeur');
  const block = page.locator('.builder-round').first();
  await block.locator('.r-search').fill('Queen Bohemian');
  await block.locator('.r-search').press('Enter');

  await expect(block.locator('.r-pick')).toHaveCount(2);
  await expect(block.locator('.r-pick').first()).toContainText('Bohemian Rhapsody');
  await expect(block.locator('.r-pick').first()).toContainText('Queen · iTunes');
  await block.locator('.r-pick').first().click();

  await expect(block.locator('.r-preview-selected')).toBeVisible();
  await expect(block.locator('.r-preview-selected')).toContainText('Bohemian Rhapsody');
  await expect(block.locator('.r-preview-selected .preview-result__sub')).toContainText('Queen · iTunes');
  await expect(block.locator('.r-preview-selected img')).toHaveAttribute('src', 'https://preview.test/art.png');
  await expect(block.locator('.r-audio-source')).toHaveValue('preview');
  await expect(block.locator('.r-preview-provider')).toHaveValue('itunes');
  await expect(block.locator('.r-preview-provider-id')).toHaveValue('111');
  await expect(block.locator('.r-preview-url')).toHaveValue('https://preview.test/tone.wav');
  await expect(block.locator('.r-artwork-url')).toHaveValue('https://preview.test/art.png');
  await expect(block.locator('.r-dur')).toHaveAttribute('max', '30');
  await expect(block.locator('.r-answer')).toHaveValue('Bohemian Rhapsody — Queen');

  // Écoute dans l'éditeur : le lecteur natif joue l'URL sélectionnée.
  await expect(page.locator('#editor-preview-audio')).toHaveAttribute('src', 'https://preview.test/tone.wav');
  await expect.poll(
    () => page.evaluate(() => {
      const a = document.querySelector('#editor-preview-audio') as HTMLAudioElement | null;
      return a ? a.currentTime : 0;
    }),
  ).toBeGreaterThan(0.05);

  await block.locator('.r-opt').nth(0).fill('Queen');
  await block.locator('.r-opt').nth(1).fill('The Beatles');
  const posted = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/quizzes' && r.request().method() === 'POST',
  );
  await page.click('#save-quiz');
  const res = await posted;
  expect(res.status()).toBe(201);
  const { id } = (await res.json()) as { id: string };
  await expect(page.locator('#toast')).toHaveClass(/toast--success/);

  const saved = (await (await page.request.get(`/api/quizzes/${id}`)).json()) as {
    rounds: Array<Record<string, unknown>>;
  };
  expect(saved.rounds[0]).toMatchObject({
    audioSource: 'preview',
    previewProvider: 'itunes',
    previewProviderId: '111',
    previewUrl: 'https://preview.test/tone.wav',
    artworkUrl: 'https://preview.test/art.png',
    durationSeconds: 20,
    answerLabel: 'Bohemian Rhapsody — Queen',
  });
});

test('joue une manche preview : audio natif, minuteur, mute et révélation avec pochette', async ({ page }) => {
  await mockPreviewAssets(page);
  await loginHost(page);
  await createPreviewQuiz(page, 'Quiz preview lecture', {});
  const code = await openRoom(page, 'Quiz preview lecture');
  const player = await joinPlayer(page, code);

  await page.click('#start-game');
  await expect(page.locator('#screen-round')).toHaveClass(/screen--active/);
  await expect(page.locator('#round-preview-stage')).toBeVisible();
  await expect(page.locator('#preview-audio')).toHaveAttribute('src', 'https://preview.test/tone.wav');

  // Après le décompte 3·2·1, l'audio démarre et le minuteur part (durée 8 s).
  await expect(page.locator('.countdown-overlay')).toHaveCount(0);
  await expect(page.locator('#round-timer')).toHaveText(/^[1-8]$/);
  await expect.poll(
    () => page.evaluate(() => {
      const a = document.querySelector('#preview-audio') as HTMLAudioElement | null;
      return a ? a.currentTime : 0;
    }),
  ).toBeGreaterThan(0.05);
  await expect(page.locator('#preview-audio')).toHaveJSProperty('paused', false);
  await expect(page.locator('#preview-unlock-btn')).toBeHidden();

  // Les joueurs reçoivent les propositions au démarrage de l'extrait.
  await player.locator('#q-options .option').first().waitFor({ state: 'visible', timeout: 20_000 });
  await player.locator('#q-options .option').first().click();

  // Le bouton mute global pilote le lecteur natif.
  await expect(page.locator('#preview-audio')).toHaveJSProperty('muted', false);
  await page.click('#mute-btn');
  await expect(page.locator('#preview-audio')).toHaveJSProperty('muted', true);
  await expect(page.locator('#mute-btn')).toHaveText('🔇');
  await page.click('#mute-btn');
  await expect(page.locator('#preview-audio')).toHaveJSProperty('muted', false);
  await expect(page.locator('#mute-btn')).toHaveText('🔊');

  // Révélation : la pochette s'affiche chez l'hôte et chez le joueur.
  await page.click('#reveal-answer');
  await expect(page.locator('#screen-result')).toHaveClass(/screen--active/);
  await expect(page.locator('#result-answer')).toHaveText('Queen — Bohemian Rhapsody');
  await expect(page.locator('#result-artwork')).toBeVisible();
  await expect(page.locator('#result-artwork')).toHaveAttribute('src', 'https://preview.test/art.png');
  await expect(page.locator('#preview-audio')).toHaveJSProperty('paused', true);

  await expect(player.locator('#screen-feedback')).toHaveClass(/screen--active/);
  await expect(player.locator('#feedback-thumb')).toBeVisible();
  await expect(player.locator('#feedback-thumb')).toHaveAttribute('src', 'https://preview.test/art.png');
});

test('propose un bouton de secours quand la lecture automatique est bloquée', async ({ page }) => {
  await mockPreviewAssets(page);
  // Refuse la première lecture de l'extrait réel (pas le WAV silencieux de
  // déverrouillage) pour simuler une politique autoplay stricte.
  await page.addInitScript(() => {
    const originalPlay = HTMLMediaElement.prototype.play;
    (window as unknown as { __rejectNextPreviewPlay?: boolean }).__rejectNextPreviewPlay = true;
    HTMLMediaElement.prototype.play = function patchedPlay(this: HTMLMediaElement) {
      const w = window as unknown as { __rejectNextPreviewPlay?: boolean };
      if (this.id === 'preview-audio' && this.src && this.src.includes('preview.test') && w.__rejectNextPreviewPlay) {
        w.__rejectNextPreviewPlay = false;
        return Promise.reject(new DOMException('Autoplay bloqué', 'NotAllowedError'));
      }
      return originalPlay.apply(this, arguments as unknown as []);
    };
  });
  await loginHost(page);
  await createPreviewQuiz(page, 'Quiz preview autoplay', { durationSeconds: 10 });
  const code = await openRoom(page, 'Quiz preview autoplay');
  await joinPlayer(page, code);

  await page.click('#start-game');
  await expect(page.locator('#screen-round')).toHaveClass(/screen--active/);
  await expect(page.locator('.countdown-overlay')).toHaveCount(0);

  const unlock = page.locator('#preview-unlock-btn');
  await expect(unlock).toBeVisible();
  await expect(unlock).toContainText('Appuie ici pour lancer le son');
  await expect(page.locator('#round-timer')).toHaveText('…');

  // Un clic sur le bouton relance la lecture et démarre la manche.
  await unlock.click();
  await expect(unlock).toBeHidden();
  await expect(page.locator('#round-timer')).toHaveText(/^(?:[1-9]|10)$/);
  await expect.poll(
    () => page.evaluate(() => {
      const a = document.querySelector('#preview-audio') as HTMLAudioElement | null;
      return a ? a.currentTime : 0;
    }),
  ).toBeGreaterThan(0.05);

  await page.click('#reveal-answer');
  await expect(page.locator('#screen-result')).toHaveClass(/screen--active/);
});

test('extrait indisponible sans YouTube : message clair et la manche continue', async ({ page }) => {
  await mockPreviewAssets(page, true);
  await loginHost(page);
  await createPreviewQuiz(page, 'Quiz preview indisponible', {
    previewUrl: 'https://preview.test/broken.wav',
    durationSeconds: 6,
  });
  const code = await openRoom(page, 'Quiz preview indisponible');
  await joinPlayer(page, code, true);

  await page.click('#start-game');
  await expect(page.locator('#screen-round')).toHaveClass(/screen--active/);
  await expect(page.locator('#preview-unlock-btn')).toBeHidden();
  await expect(page.locator('#preview-stage-label')).toContainText('indisponible', { timeout: 10_000 });
  await expect(page.locator('#round-status')).toContainText('indisponible');
  // Repli : la manche s'ouvre quand même et le minuteur démarre.
  await expect(page.locator('#round-timer')).toHaveText(/^[1-6]$/);

  await page.click('#reveal-answer');
  await expect(page.locator('#screen-result')).toHaveClass(/screen--active/);
  await expect(page.locator('#result-answer')).toHaveText('Queen — Bohemian Rhapsody');
});
