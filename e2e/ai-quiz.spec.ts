import { test, expect, request as playwrightRequest, type BrowserContext, type Page } from '@playwright/test';

// Parcours « génération de quiz par IA » : panneau dans l'accueil, appel mocké
// de /api/quizzes/generate, brouillon éditable avec extraits officiels/YouTube
// visibles et jouables, enregistrement via le flux existant, erreurs et état
// indisponible. Aucun appel réseau externe (ni LLM, ni médias).

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function makeWav(seconds = 3, rate = 8000): Buffer {
  const dataSize = seconds * rate * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

const WAV = makeWav();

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

async function mockPreviewAssets(page: Page): Promise<void> {
  await page.route('https://preview.test/**', async (route) => {
    const url = route.request().url();
    if (url.endsWith('.png')) {
      await route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1X1 });
      return;
    }
    if (url.endsWith('.wav')) {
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

async function routeMe(page: Page, aiGeneration: boolean): Promise<void> {
  await page.route('**/api/me', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ username: 'admin', youtubeImport: false, aiGeneration }),
    }),
  );
}

async function loginHost(page: Page, aiGeneration: boolean): Promise<void> {
  await page.route(/youtube\.com|googlevideo\.com|ytimg\.com/, (r) => r.abort());
  await routeMe(page, aiGeneration);
  await page.context().addCookies(hostCookies);
  await page.goto('/');
  await expect(page.locator('#screen-home')).toHaveClass(/screen--active/);
}

const draftResponse = {
  title: 'Quiz IA années 80',
  theme: 'Take On Me — a-ha',
  mode: 'song',
  requestedCount: 3,
  count: 2,
  sources: { preview: 1, youtube: 1 },
  skipped: [
    {
      title: 'Morceau X',
      artist: 'Artiste Y',
      reason: 'no_audio_source',
      detail: 'Aucun extrait officiel ni vidéo YouTube fiable trouvé.',
    },
    {
      title: 'Take On Me',
      artist: 'a-ha',
      reason: 'reference_excluded',
      detail: 'La chanson de référence sert de point de départ et ne peut pas être une manche du quiz.',
    },
  ],
  rounds: [
    {
      youtube: '',
      audioSource: 'preview',
      previewProvider: 'itunes',
      previewProviderId: '111',
      previewUrl: 'https://preview.test/tone.wav',
      artworkUrl: 'https://preview.test/art.png',
      previewTitle: 'Bohemian Rhapsody',
      previewArtist: 'Queen',
      startSeconds: 0,
      durationSeconds: 15,
      question: 'Quel est ce morceau ?',
      options: ['Bohemian Rhapsody', 'ABBA', 'Toto', 'Europe'],
      correctIndex: 0,
      answerLabel: 'Queen — Bohemian Rhapsody',
    },
    {
      youtube: 'djV11Xbc914',
      audioSource: 'youtube',
      startSeconds: 0,
      durationSeconds: 15,
      question: 'Quel est ce morceau ?',
      options: ['Take On Me', 'ABBA', 'Toto', 'Europe'],
      correctIndex: 0,
      answerLabel: 'a-ha — Take On Me',
    },
  ],
};

test('génère un brouillon IA éditable (preview + YouTube), l écoute et l enregistre', async ({ page }) => {
  await mockPreviewAssets(page);

  let capturedPayload: Record<string, unknown> | null = null;
  let releaseGenerate: (() => void) | null = null;
  const generateGate = new Promise<void>((resolve) => {
    releaseGenerate = resolve;
  });
  await page.route('**/api/quizzes/generate', async (route) => {
    capturedPayload = route.request().postDataJSON() as Record<string, unknown>;
    await generateGate;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(draftResponse),
    });
  });

  await loginHost(page, true);
  await expect(page.locator('#toggle-ai')).toBeVisible();
  await page.click('#toggle-ai');
  await expect(page.locator('#ai-panel')).toBeVisible();
  await expect(page.locator('#toggle-ai')).toHaveAttribute('aria-expanded', 'true');

  // Validation cliente : thème vide => message, pas d'appel réseau ni de constructeur.
  await page.click('#run-ai-generate');
  await expect(page.locator('#ai-error')).toContainText('2 caractères minimum');
  expect(capturedPayload).toBeNull();
  await expect(page.locator('#builder')).toBeHidden();

  // Mode « chanson de référence » : libellé, placeholder et aide adaptés.
  await page.selectOption('#ai-mode', 'song');
  await expect(page.locator('#ai-theme-label')).toHaveText('Chanson de référence');
  await expect(page.locator('#ai-theme')).toHaveAttribute('placeholder', /Bohemian Rhapsody/);
  await expect(page.locator('#ai-theme-hint')).toContainText('Titre — Artiste');
  await expect(page.locator('#ai-theme-hint')).toContainText('catalogue');
  await page.fill('#ai-theme', 'Take On Me — a-ha');
  await page.selectOption('#ai-count', '5');
  await page.fill('#ai-duration', '15');

  await page.click('#run-ai-generate');
  // État de chargement visible tant que le serveur n'a pas répondu.
  await expect(page.locator('#run-ai-generate')).toBeDisabled();
  await expect(page.locator('#run-ai-generate')).toContainText('Génération…');
  await expect(page.locator('#ai-status')).toContainText('Génération en cours');
  await expect.poll(() => capturedPayload).not.toBeNull();
  expect(capturedPayload).toEqual({
    theme: 'Take On Me — a-ha',
    mode: 'song',
    count: 5,
    mediaMode: 'audio',
    durationSeconds: 15,
  });

  releaseGenerate!();

  await expect(page.locator('#ai-result')).toBeVisible();
  await expect(page.locator('#ai-result')).toContainText('2 manches générées');
  await expect(page.locator('#ai-result')).toContainText('1 extrait officiel');
  await expect(page.locator('#ai-result')).toContainText('1 via YouTube');
  await expect(page.locator('#ai-result')).toContainText('Morceau X — Artiste Y (aucun extrait vérifié)');
  await expect(page.locator('#ai-result')).toContainText('Take On Me — a-ha (chanson de référence exclue)');
  await expect(page.locator('#run-ai-generate')).toBeEnabled();
  await expect(page.locator('#run-ai-generate')).toHaveText('✨ Générer le quiz');
  await expect(page.locator('#ai-status')).toHaveText('');

  // Le brouillon pré-remplit le constructeur sans enregistrer automatiquement.
  await expect(page.locator('#builder')).toBeVisible();
  await expect(page.locator('#builder-heading')).toContainText('généré par IA');
  await expect(page.locator('#quiz-title')).toHaveValue('Quiz IA années 80');
  await expect(page.locator('#builder-draft-note')).toBeVisible();
  await expect(page.locator('#builder-draft-note')).toContainText('1 extrait officiel');
  await expect(page.locator('#builder-draft-note')).toContainText('1 via YouTube');
  await expect(page.locator('#builder-draft-note')).toContainText('aucun extrait vérifié');

  const rounds = page.locator('.builder-round');
  await expect(rounds).toHaveCount(2);

  const previewRound = rounds.nth(0);
  await expect(previewRound.locator('.builder-round__meta')).toContainText('Extrait iTunes');
  await expect(previewRound.locator('.r-audio-source')).toHaveValue('preview');
  await expect(previewRound.locator('.r-preview-provider')).toHaveValue('itunes');
  await expect(previewRound.locator('.r-preview-provider-id')).toHaveValue('111');
  await expect(previewRound.locator('.r-preview-url')).toHaveValue('https://preview.test/tone.wav');
  await expect(previewRound.locator('.r-artwork-url')).toHaveValue('https://preview.test/art.png');
  await expect(previewRound.locator('.r-dur')).toHaveValue('15');
  await expect(previewRound.locator('.r-answer')).toHaveValue('Queen — Bohemian Rhapsody');
  await expect(previewRound.locator('.r-preview-selected')).toBeVisible();
  await expect(previewRound.locator('.r-preview-selected')).toContainText('Bohemian Rhapsody');
  await expect(previewRound.locator('.r-preview-selected')).toContainText('Queen · iTunes');
  await expect(previewRound.locator('.r-preview-selected img')).toHaveAttribute('src', 'https://preview.test/art.png');

  const youtubeRound = rounds.nth(1);
  await expect(youtubeRound.locator('.builder-round__meta')).toContainText('YouTube');
  await expect(youtubeRound.locator('.r-yt')).toHaveValue('djV11Xbc914');
  await expect(youtubeRound.locator('.r-preview-provider')).toHaveValue('');
  await expect(youtubeRound.locator('.r-answer')).toHaveValue('a-ha — Take On Me');
  await expect(youtubeRound.locator('.r-dur')).toHaveValue('15');

  // Extrait officiel jouable dans l'éditeur.
  await previewRound.locator('.r-preview-play').click();
  await expect(page.locator('#editor-preview-audio')).toHaveAttribute('src', 'https://preview.test/tone.wav');
  await expect.poll(
    () => page.evaluate(() => {
      const a = document.querySelector('#editor-preview-audio') as HTMLAudioElement | null;
      return a ? a.currentTime : 0;
    }),
  ).toBeGreaterThan(0.05);

  // Enregistrement via le flux existant : preview et YouTube sont persistés.
  const posted = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/quizzes' && r.request().method() === 'POST',
  );
  await page.click('#save-quiz');
  const res = await posted;
  expect(res.status()).toBe(201);
  const { id } = (await res.json()) as { id: string };
  await expect(page.locator('#toast')).toHaveClass(/toast--success/);

  const saved = (await (await page.request.get(`/api/quizzes/${id}`)).json()) as {
    title: string;
    rounds: Array<Record<string, unknown>>;
  };
  expect(saved.title).toBe('Quiz IA années 80');
  expect(saved.rounds[0]).toMatchObject({
    audioSource: 'preview',
    previewProvider: 'itunes',
    previewProviderId: '111',
    previewUrl: 'https://preview.test/tone.wav',
    artworkUrl: 'https://preview.test/art.png',
    durationSeconds: 15,
    answerLabel: 'Queen — Bohemian Rhapsody',
  });
  expect(saved.rounds[1]).toMatchObject({
    youtubeId: 'djV11Xbc914',
    durationSeconds: 15,
    answerLabel: 'a-ha — Take On Me',
  });
  expect(saved.rounds[1].previewProvider).toBeUndefined();
});

test('génère des manches sans vérifier les extraits (skipVerification), les marque à compléter et les enregistre sans blocage', async ({ page }) => {
  const skipDraft = {
    title: 'Quiz IA sans vérification',
    theme: 'Tubes rock',
    mode: 'theme',
    mediaMode: 'audio',
    requestedCount: 5,
    count: 2,
    sources: { preview: 0, youtube: 0, unverified: 2 },
    missingAudio: [
      {
        title: 'Titre 1',
        artist: 'Artiste 1',
        detail: "Vérification des extraits désactivée : extrait à compléter dans l'éditeur.",
        failureCode: 'verification_skipped',
        roundIndex: 0,
      },
      {
        title: 'Titre 2',
        artist: 'Artiste 2',
        detail: "Vérification des extraits désactivée : extrait à compléter dans l'éditeur.",
        failureCode: 'verification_skipped',
        roundIndex: 1,
      },
    ],
    skipped: [],
    rounds: [
      {
        youtube: '',
        audioMissing: true,
        startSeconds: 0,
        durationSeconds: 12,
        question: 'Quel est ce morceau ?',
        options: ['Titre 1', 'Leurre A', 'Leurre B', 'Leurre C'],
        correctIndex: 0,
        answerLabel: 'Artiste 1 — Titre 1',
      },
      {
        youtube: '',
        audioMissing: true,
        startSeconds: 0,
        durationSeconds: 12,
        question: 'Quel est ce morceau ?',
        options: ['Titre 2', 'Leurre A', 'Leurre B', 'Leurre C'],
        correctIndex: 0,
        answerLabel: 'Artiste 2 — Titre 2',
      },
    ],
  };
  let capturedPayload: Record<string, unknown> | null = null;
  await page.route('**/api/quizzes/generate', async (route) => {
    capturedPayload = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(skipDraft),
    });
  });

  await loginHost(page, true);
  await page.click('#toggle-ai');
  await expect(page.locator('#ai-panel')).toBeVisible();
  const skipCheckbox = page.locator('#ai-skip-verify');
  const skipRow = page.locator('#ai-skip-verify-row');
  await expect(skipRow).toBeVisible();
  await expect(skipCheckbox).toBeVisible();
  await expect(skipCheckbox).not.toBeChecked();
  await expect(skipRow).toContainText('Ne pas vérifier les extraits');
  await expect(page.locator('#ai-skip-verify-hint')).toContainText('Mode audio uniquement');
  await skipCheckbox.check();
  await expect(page.locator('#ai-theme-hint')).toContainText('Vérification des extraits désactivée');
  await expect(page.locator('#ai-theme-hint')).toContainText('Extrait à compléter');

  // En mode image, l'option est masquée et décochée : la vérification des images reste stricte.
  await page.selectOption('#ai-media-mode', 'image');
  await expect(skipRow).toBeHidden();
  await expect(skipCheckbox).not.toBeChecked();
  await page.selectOption('#ai-media-mode', 'audio');
  await expect(skipRow).toBeVisible();
  await expect(skipCheckbox).not.toBeChecked();
  await skipCheckbox.check();

  await page.fill('#ai-theme', 'Tubes rock');
  await page.selectOption('#ai-count', '5');
  await page.fill('#ai-duration', '12');
  await page.click('#run-ai-generate');
  await expect.poll(() => capturedPayload).not.toBeNull();
  expect(capturedPayload).toEqual({
    theme: 'Tubes rock',
    mode: 'theme',
    count: 5,
    mediaMode: 'audio',
    durationSeconds: 12,
    skipVerification: true,
  });

  await expect(page.locator('#ai-result')).toBeVisible();
  await expect(page.locator('#ai-result')).toContainText('2 manches générées');
  await expect(page.locator('#ai-result')).toContainText('2 extraits à compléter (manches 1, 2)');
  await expect(page.locator('#ai-result')).toContainText('5 demandées');
  await expect(page.locator('#builder')).toBeVisible();
  await expect(page.locator('#quiz-title')).toHaveValue('Quiz IA sans vérification');
  await expect(page.locator('#builder-draft-note')).toContainText('2 extraits à compléter (manches 1, 2)');

  const rounds = page.locator('.builder-round');
  await expect(rounds).toHaveCount(2);
  const railItems = page.locator('#rail-rounds .round-item');
  await expect(railItems).toHaveCount(2);
  await expect(railItems.nth(0).locator('.round-item__badge')).toBeVisible();
  await expect(railItems.nth(0).locator('.round-item__badge')).toHaveText('Extrait à compléter');
  await expect(railItems.nth(0).locator('.round-item__status')).toHaveAttribute('aria-label', 'Extrait à compléter');
  await expect(railItems.nth(1).locator('.round-item__badge')).toHaveText('Extrait à compléter');
  await expect(railItems.nth(1).locator('.round-item__meta')).toContainText('Extrait à compléter');

  const first = rounds.nth(0);
  await expect(first).toHaveClass(/builder-round--audio-missing/);
  await expect(first).toHaveAttribute('data-audio-missing', '1');
  await expect(first.locator('.builder-round__warning')).toBeVisible();
  await expect(first.locator('.builder-round__warning')).toContainText('Extrait à compléter');
  await expect(first.locator('.builder-round__status')).toContainText('Extrait à compléter');
  await expect(first.locator('.builder-round__meta')).toContainText('Extrait à compléter');
  await expect(first.locator('details.fold--yt')).toHaveJSProperty('open', true);
  await expect(first.locator('.r-yt')).toHaveValue('');
  await expect(first.locator('.r-audio-source')).toHaveValue('');
  await expect(first.locator('.r-preview-provider')).toHaveValue('');
  await expect(first.locator('.r-q')).toHaveValue('Quel est ce morceau ?');
  await expect(first.locator('.r-answer')).toHaveValue('Artiste 1 — Titre 1');
  await expect(first.locator('.r-answer')).toBeEditable();
  const options = await first.locator('.r-opt').evaluateAll((els) =>
    els.map((el) => (el as HTMLInputElement).value),
  );
  expect(options).toEqual(['Titre 1', 'Leurre A', 'Leurre B', 'Leurre C']);

  // Avertissement non bloquant dans la barre d'enregistrement.
  await expect(page.locator('#savebar-title')).toContainText('2 extraits à compléter');
  await expect(page.locator('#savebar-hint')).toContainText("Ajoute les extraits manquants dans l'éditeur");
  await expect(page.locator('#savebar-hint')).toContainText('tu peux quand même enregistrer');
  await expect(page.locator('#save-quiz')).toBeEnabled();

  // L'enregistrement d'un brouillon sans audio n'est pas bloqué et le toast le signale.
  const posted = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/quizzes' && r.request().method() === 'POST',
  );
  await page.click('#save-quiz');
  const res = await posted;
  expect(res.status()).toBe(201);
  const { id } = (await res.json()) as { id: string };
  await expect(page.locator('#toast')).toHaveClass(/toast--success/);
  await expect(page.locator('#toast')).toContainText('Extraits à compléter — manches 1, 2');

  const saved = (await (await page.request.get(`/api/quizzes/${id}`)).json()) as {
    title: string;
    rounds: Array<Record<string, unknown>>;
  };
  expect(saved.title).toBe('Quiz IA sans vérification');
  expect(saved.rounds).toHaveLength(2);
  expect(saved.rounds[0]).toMatchObject({
    youtubeId: '',
    durationSeconds: 12,
    question: 'Quel est ce morceau ?',
    options: ['Titre 1', 'Leurre A', 'Leurre B', 'Leurre C'],
    correctIndex: 0,
    answerLabel: 'Artiste 1 — Titre 1',
  });
  expect(saved.rounds[0].previewProvider).toBeUndefined();
  expect(saved.rounds[0].audioSource).toBeUndefined();
});

test('désactive la génération IA avec un message explicite quand la clé manque', async ({ page }) => {
  await loginHost(page, false);
  await expect(page.locator('#toggle-ai')).toBeVisible();
  await page.click('#toggle-ai');
  await expect(page.locator('#ai-panel')).toBeVisible();
  await expect(page.locator('#ai-unavailable')).toBeVisible();
  await expect(page.locator('#ai-unavailable')).toContainText('OPENAI_API_KEY');
  await expect(page.locator('#ai-fields')).toBeHidden();
  await expect(page.locator('#run-ai-generate')).toBeDisabled();
  await expect(page.locator('#builder')).toBeHidden();
});

test('affiche les erreurs de génération sans modifier le constructeur et réinitialise le chargement', async ({ page }) => {
  let mode: '422' | '502' | 'network' = '422';
  await page.route('**/api/quizzes/generate', async (route) => {
    if (mode === 'network') {
      await route.abort('failed');
      return;
    }
    const status = mode === '422' ? 422 : 502;
    const body = mode === '422'
      ? {
          error: 'no_rounds_generated',
          message: "Aucun morceau n'a pu être associé à un extrait audio vérifié.",
          skipped: [],
        }
      : { error: 'ai_generation_failed', message: "Le service d'IA est indisponible pour le moment." };
    await route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });

  await loginHost(page, true);
  await page.click('#toggle-ai');
  await page.fill('#ai-theme', 'Thème sans résultat');

  const scenarios: Array<{ mode: typeof mode; message: string | RegExp }> = [
    { mode: '422', message: "Aucun morceau n'a pu être associé" },
    { mode: '502', message: "Le service d'IA est indisponible" },
    { mode: 'network', message: 'Erreur réseau pendant la génération.' },
  ];
  for (const scenario of scenarios) {
    mode = scenario.mode;
    await page.fill('#ai-theme', `Thème ${scenario.mode}`);
    await page.click('#run-ai-generate');
    await expect(page.locator('#ai-error')).toContainText(scenario.message);
    await expect(page.locator('#ai-error')).toBeVisible();
    await expect(page.locator('#run-ai-generate')).toBeEnabled();
    await expect(page.locator('#run-ai-generate')).toHaveText('✨ Générer le quiz');
    await expect(page.locator('#ai-status')).toHaveText('');
    await expect(page.locator('#builder')).toBeHidden();
  }
});


test('propose jusqu à 100 manches et envoie count=100 pour remplir le brouillon', async ({ page }) => {
  const manyRounds = Array.from({ length: 100 }, (_, idx) => {
    const i = idx + 1;
    return {
      youtube: `vid${String(i).padStart(8, '0')}`,
      audioSource: 'youtube',
      startSeconds: 0,
      durationSeconds: 20,
      question: 'Quel est ce morceau ?',
      options: [`Titre ${i}`, 'Leurre A', 'Leurre B', 'Leurre C'],
      correctIndex: 0,
      answerLabel: `Artiste ${i} — Titre ${i}`,
    };
  });
  let capturedPayload: Record<string, unknown> | null = null;
  await page.route('**/api/quizzes/generate', async (route) => {
    capturedPayload = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        title: 'Quiz IA 100 manches',
        theme: 'Tubes pop',
        mode: 'theme',
        requestedCount: 100,
        count: 100,
        sources: { preview: 0, youtube: 100 },
        skipped: [],
        rounds: manyRounds,
      }),
    });
  });

  await loginHost(page, true);
  await page.click('#toggle-ai');
  await expect(page.locator('#ai-count')).toBeVisible();
  await expect(page.locator('#ai-count')).toHaveValue('10');
  await expect(page.locator('#ai-count')).toHaveAttribute('aria-describedby', 'ai-count-hint');
  await expect(page.locator('#ai-count-hint')).toContainText('100');
  const options = await page
    .locator('#ai-count option')
    .evaluateAll((els) => els.map((el) => (el as HTMLOptionElement).value));
  expect(options).toEqual([
    '5', '10', '15', '20', '25', '30', '35', '40', '45', '50',
    '55', '60', '65', '70', '75', '80', '85', '90', '95', '100',
  ]);

  await page.selectOption('#ai-count', '100');
  await page.fill('#ai-theme', 'Tubes pop');
  await page.click('#run-ai-generate');
  await expect.poll(() => capturedPayload).not.toBeNull();
  expect(capturedPayload).toMatchObject({ theme: 'Tubes pop', count: 100 });
  await expect(page.locator('#ai-result')).toContainText('100 manches générées');
  await expect(page.locator('#builder')).toBeVisible();
  await expect(page.locator('#quiz-title')).toHaveValue('Quiz IA 100 manches');
  await expect(page.locator('.builder-round')).toHaveCount(100);
  await expect(page.locator('#builder-draft-note')).toContainText('100 manches générées');
});

test('le sélecteur 100 manches tient sans débordement horizontal à 1280×720 et 375×812', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await loginHost(page, true);
  await page.click('#toggle-ai');
  await expect(page.locator('#ai-panel')).toBeVisible();
  await page.selectOption('#ai-count', '100');

  for (const viewport of [
    { width: 1280, height: 720 },
    { width: 375, height: 812 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(page.locator('#ai-count')).toBeVisible();
    const metrics = await page.evaluate(() => {
      const panel = document.querySelector('#ai-panel') as HTMLElement;
      const select = document.querySelector('#ai-count') as HTMLElement;
      const panelRect = panel.getBoundingClientRect();
      const selectRect = select.getBoundingClientRect();
      const mediaSelect = document.querySelector('#ai-media-mode') as HTMLElement;
      const mediaRect = mediaSelect.getBoundingClientRect();
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        panelLeft: panelRect.left,
        panelRight: panelRect.right,
        selectLeft: selectRect.left,
        selectRight: selectRect.right,
        mediaLeft: mediaRect.left,
        mediaRight: mediaRect.right,
      };
    });
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth);
    expect(metrics.panelLeft).toBeGreaterThanOrEqual(0);
    expect(metrics.panelRight).toBeLessThanOrEqual(metrics.innerWidth + 1);
    expect(metrics.selectLeft).toBeGreaterThanOrEqual(0);
    expect(metrics.selectRight).toBeLessThanOrEqual(metrics.innerWidth + 1);
    expect(metrics.mediaLeft).toBeGreaterThanOrEqual(0);
    expect(metrics.mediaRight).toBeLessThanOrEqual(metrics.innerWidth + 1);
  }
});

test('génère des manches image sans audio, signale les images manquantes, permet de les corriger et enregistre sans blocage', async ({ page }) => {
  await mockPreviewAssets(page);

  let capturedPayload: Record<string, unknown> | null = null;
  const imageDraft = {
    title: 'Quiz visuel monuments',
    theme: 'Monuments de Paris',
    mode: 'theme',
    mediaMode: 'image',
    requestedCount: 5,
    count: 3,
    sources: { preview: 0, youtube: 0, image: 1 },
    missingImages: [
      {
        title: 'Louvre',
        artist: 'Paris',
        detail: 'Aucune image libre trouvée.',
        failureCode: 'no_result',
        roundIndex: 1,
      },
      {
        title: 'Orsay',
        artist: 'Paris',
        detail: 'Recherche limitée par le fournisseur (HTTP 429).',
        failureCode: 'rate_limited',
        roundIndex: 2,
      },
    ],
    skipped: [],
    rounds: [
      {
        youtube: '',
        image: 'https://preview.test/eiffel.png',
        startSeconds: 0,
        durationSeconds: 15,
        question: 'Quel monument est représenté ?',
        options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
        correctIndex: 0,
        answerLabel: 'Paris — Tour Eiffel',
      },
      {
        youtube: '',
        imageMissing: true,
        startSeconds: 0,
        durationSeconds: 15,
        question: 'Quel musée est représenté ?',
        options: ['Louvre', 'Orsay', 'Pompidou', 'Versailles'],
        correctIndex: 0,
        answerLabel: 'Paris — Louvre',
      },
      {
        youtube: '',
        imageMissing: true,
        startSeconds: 0,
        durationSeconds: 15,
        question: 'Quel musée est représenté ?',
        options: ['Orsay', 'Louvre', 'Pompidou', 'Versailles'],
        correctIndex: 0,
        answerLabel: 'Paris — Orsay',
      },
    ],
  };
  await page.route('**/api/quizzes/generate', async (route) => {
    capturedPayload = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(imageDraft),
    });
  });

  await loginHost(page, true);
  await page.click('#toggle-ai');
  await expect(page.locator('#ai-panel')).toBeVisible();
  await expect(page.locator('#ai-media-mode')).toHaveValue('audio');
  await expect(page.locator('#ai-media-mode')).toHaveAttribute('aria-describedby', 'ai-media-mode-hint');
  const mediaOptions = await page
    .locator('#ai-media-mode option')
    .evaluateAll((els) => els.map((el) => (el as HTMLOptionElement).textContent));
  expect(mediaOptions).toEqual(['Extraits audio (défaut)', 'Images sans audio']);

  await page.selectOption('#ai-media-mode', 'image');
  await expect(page.locator('#ai-theme-label')).toHaveText('Thème du quiz visuel');
  await expect(page.locator('#ai-theme')).toHaveAttribute('placeholder', /Monuments de Paris/);
  await expect(page.locator('#ai-duration-label')).toHaveText('Durée des manches (s)');
  await expect(page.locator('#ai-theme-hint')).toContainText('conservées même si une image reste introuvable');
  await expect(page.locator('#ai-theme-hint')).toContainText('Image manquante');
  await expect(page.locator('#ai-media-mode-hint')).toContainText('sans son');

  await page.selectOption('#ai-count', '5');
  await page.fill('#ai-duration', '15');
  await page.fill('#ai-theme', 'Monuments de Paris');
  await page.click('#run-ai-generate');
  await expect.poll(() => capturedPayload).not.toBeNull();
  expect(capturedPayload).toEqual({
    theme: 'Monuments de Paris',
    mode: 'theme',
    count: 5,
    mediaMode: 'image',
    durationSeconds: 15,
  });

  await expect(page.locator('#ai-result')).toBeVisible();
  await expect(page.locator('#ai-result')).toContainText('3 manches générées');
  await expect(page.locator('#ai-result')).toContainText('1 image vérifiée');
  await expect(page.locator('#ai-result')).toContainText('5 demandées');
  await expect(page.locator('#ai-result')).toContainText('2 images manquantes (manches 2, 3)');
  await expect(page.locator('#builder')).toBeVisible();
  await expect(page.locator('#quiz-title')).toHaveValue('Quiz visuel monuments');
  await expect(page.locator('#builder-draft-note')).toContainText('1 image vérifiée');
  await expect(page.locator('#builder-draft-note')).toContainText('2 images manquantes');

  await expect(page.locator('.builder-round')).toHaveCount(3);
  const railItems = page.locator('#rail-rounds .round-item');
  await expect(railItems).toHaveCount(3);
  await expect(railItems.nth(1).locator('.round-item__badge')).toBeVisible();
  await expect(railItems.nth(1).locator('.round-item__badge')).toHaveText('Image manquante');
  await expect(railItems.nth(2).locator('.round-item__badge')).toBeVisible();

  const block = page.locator('.builder-round').first();
  await expect(block.locator('.r-img')).toHaveValue('https://preview.test/eiffel.png');
  await expect(block.locator('.r-img-preview')).toBeVisible();
  await expect(block.locator('.r-img-preview img')).toHaveAttribute('src', 'https://preview.test/eiffel.png');
  await expect.poll(async () => block.locator('.r-img-preview img').evaluate((img: HTMLImageElement) => (
    img.complete && img.naturalWidth > 0
  ))).toBeTruthy();
  await expect(block.locator('.r-yt')).toHaveValue('');
  await expect(block.locator('.r-audio-source')).toHaveValue('');
  await expect(block.locator('.r-preview-provider')).toHaveValue('');
  await expect(block.locator('.r-preview-selected')).toBeHidden();
  await expect(block.locator('.r-dur')).toHaveValue('15');
  await expect(block.locator('.r-q')).toHaveValue('Quel monument est représenté ?');
  const options = await block.locator('.r-opt').evaluateAll((els) =>
    els.map((el) => (el as HTMLInputElement).value),
  );
  expect(options).toEqual(['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur']);
  await expect(block.locator('.r-answer')).toHaveValue('Paris — Tour Eiffel');

  // Manche 2 sans image : badge dans le rail, avertissement visible et non bloquant.
  await expect(page.locator('#savebar-title')).toContainText('2 images manquantes');
  await expect(page.locator('#savebar-hint')).toContainText('tu peux quand même enregistrer');
  await expect(page.locator('#save-quiz')).toBeEnabled();
  await railItems.nth(1).click();
  const missingBlock = page.locator('.builder-round').nth(1);
  await expect(missingBlock).toHaveClass(/builder-round--image-missing/);
  await expect(missingBlock).toHaveAttribute('data-image-missing', '1');
  await expect(missingBlock.locator('.builder-round__warning')).toBeVisible();
  await expect(missingBlock.locator('.builder-round__warning')).toContainText('Image manquante');
  await expect(missingBlock.locator('.builder-round__status')).toContainText('Image manquante');
  await expect(missingBlock.locator('.builder-round__meta')).toContainText('Image manquante');
  await expect(missingBlock.locator('.r-img')).toHaveValue('');
  await expect(missingBlock.locator('details.fold--image')).toHaveJSProperty('open', true);
  await expect(missingBlock.locator('.r-q')).toHaveValue('Quel musée est représenté ?');
  await expect(missingBlock.locator('.r-answer')).toHaveValue('Paris — Louvre');

  // Ajouter une URL d'image valide retire le badge et l'avertissement de la manche 2.
  await missingBlock.locator('.r-img').fill('https://preview.test/louvre.png');
  await missingBlock.locator('.r-img').dispatchEvent('input');
  await expect(railItems.nth(1).locator('.round-item__badge')).toBeHidden();
  await expect(missingBlock.locator('.builder-round__warning')).toBeHidden();
  await expect(missingBlock.locator('.builder-round__status')).toContainText('Prête');
  await expect(missingBlock.locator('.r-img-preview')).toBeVisible();
  await expect(page.locator('#savebar-title')).toContainText('1 image manquante');

  // La manche 3 reste sans image : l'enregistrement n'est pas bloqué et le toast le signale.
  await railItems.nth(2).click();
  const stillMissingBlock = page.locator('.builder-round').nth(2);
  await expect(stillMissingBlock.locator('.builder-round__warning')).toBeVisible();
  await expect(stillMissingBlock.locator('.r-img')).toHaveValue('');

  const posted = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/quizzes' && r.request().method() === 'POST',
  );
  await page.click('#save-quiz');
  const res = await posted;
  expect(res.status()).toBe(201);
  const { id } = (await res.json()) as { id: string };
  await expect(page.locator('#toast')).toHaveClass(/toast--success/);
  await expect(page.locator('#toast')).toContainText('Image manquante — manche 3');

  const saved = (await (await page.request.get(`/api/quizzes/${id}`)).json()) as {
    rounds: Array<Record<string, unknown>>;
  };
  expect(saved.rounds).toHaveLength(3);
  expect(saved.rounds[0]).toMatchObject({
    youtubeId: '',
    imageUrl: 'https://preview.test/eiffel.png',
    durationSeconds: 15,
    question: 'Quel monument est représenté ?',
    options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
    correctIndex: 0,
    answerLabel: 'Paris — Tour Eiffel',
  });
  expect(saved.rounds[0].audioSource).toBeUndefined();
  expect(saved.rounds[0].previewProvider).toBeUndefined();
  expect(saved.rounds[1]).toMatchObject({
    youtubeId: '',
    imageUrl: 'https://preview.test/louvre.png',
    durationSeconds: 15,
    question: 'Quel musée est représenté ?',
    options: ['Louvre', 'Orsay', 'Pompidou', 'Versailles'],
    correctIndex: 0,
    answerLabel: 'Paris — Louvre',
  });
  expect(saved.rounds[2]).toMatchObject({
    youtubeId: '',
    imageUrl: '',
    durationSeconds: 15,
    question: 'Quel musée est représenté ?',
    options: ['Orsay', 'Louvre', 'Pompidou', 'Versailles'],
    correctIndex: 0,
    answerLabel: 'Paris — Orsay',
  });
  expect(saved.rounds[2].audioSource).toBeUndefined();
  expect(saved.rounds[2].previewProvider).toBeUndefined();
});
