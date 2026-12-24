import { test, expect, request as playwrightRequest, type BrowserContext, type Page } from '@playwright/test';

// Vague 2 + Vague 3 : éditeur en cartes, lobby héros, mobile joueur XXL,
// résultats/fin de partie, thème clair par jetons et animations réduites.

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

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

async function loginHost(page: Page): Promise<void> {
  await blockYouTube(page);
  await page.context().addCookies(hostCookies);
  await page.goto('/');
  await expect(page.locator('#screen-home')).toHaveClass(/screen--active/);
}

async function createQuiz(page: Page, title: string, rounds: unknown[]): Promise<void> {
  const res = await page.request.post('/api/quizzes', { data: { title, rounds } });
  expect(res.status()).toBe(201);
}

function round(question: string, options: string[], extra: Record<string, unknown> = {}) {
  return {
    youtube: '',
    startSeconds: 0,
    durationSeconds: 20,
    question,
    options,
    correctIndex: 0,
    ...extra,
  };
}

async function openLobbyFor(page: Page, title: string, opts: { manualReveal?: boolean } = {}): Promise<string> {
  await page.reload();
  const item = page.locator('.quiz-item', { hasText: title });
  await item.locator('button', { hasText: 'Ouvrir une salle' }).click();
  await expect(page.locator('#room-config-modal')).toBeVisible();
  if (opts.manualReveal) {
    await page.click('#reveal-manual');
    await expect(page.locator('#reveal-manual')).toHaveAttribute('aria-pressed', 'true');
  }
  await page.click('#room-config-confirm');
  await expect(page.locator('#screen-lobby')).toHaveClass(/screen--active/);
  return (await page.locator('#lobby-code').textContent())?.trim() ?? '';
}

// Instantané des deux couches de l'indice visuel (`base` = id de l'image nette :
// q-image, round-image ou p-round-image).
async function clueSnapshot(target: Page, base: string) {
  return target.evaluate((idBase) => {
    const sharp = document.getElementById(idBase)!;
    const blur = document.getElementById(`${idBase}-blur`) as HTMLCanvasElement;
    const frame = document.getElementById(`${idBase}-frame`)!;
    const cs = getComputedStyle(sharp);
    const bs = getComputedStyle(blur);
    const fs = getComputedStyle(frame);
    const sr = sharp.getBoundingClientRect();
    const br = blur.getBoundingClientRect();
    const fr = frame.getBoundingClientRect();
    return {
      sharpHidden: sharp.hidden,
      frameHidden: frame.hidden,
      opacity: Number.parseFloat(cs.opacity),
      filter: cs.filter,
      transitionProperty: cs.transitionProperty,
      transitionDuration: cs.transitionDuration,
      activeAnimations: typeof sharp.getAnimations === 'function' ? sharp.getAnimations().length : 0,
      willChange: cs.willChange,
      blurTag: blur.tagName,
      blurFilter: bs.filter,
      blurCanvasWidth: blur.width,
      blurCanvasHeight: blur.height,
      framePosition: fs.position,
      sharpRect: { x: sr.x, y: sr.y, width: sr.width, height: sr.height },
      blurRect: { x: br.x, y: br.y, width: br.width, height: br.height },
      frameRect: { x: fr.x, y: fr.y, width: fr.width, height: fr.height },
    };
  }, base);
}

// Instantané de la barre de progression : elle doit être pilotée par
// `transform: scaleX(...)` (couche compositeur) sans toucher à sa largeur CSS.
async function progressSnapshot(target: Page, barId: string) {
  return target.evaluate((id) => {
    const bar = document.getElementById(id)!;
    const wrap = bar.closest('.progress')!;
    const cs = getComputedStyle(bar);
    const br = bar.getBoundingClientRect();
    const wr = wrap.getBoundingClientRect();
    return {
      inlineTransform: bar.style.transform,
      inlineWidth: bar.style.width,
      computedWidth: Number.parseFloat(cs.width),
      transitionProperty: cs.transitionProperty,
      transformOrigin: cs.transformOrigin,
      willChange: cs.willChange,
      wrapWidth: wr.width,
      scale: wr.width > 0 ? br.width / wr.width : 0,
    };
  }, barId);
}

test('éditeur : cartes de manches, statuts, barre collante et aperçu image', async ({ page }) => {
  await page.route('**/indice-v2.png', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: PNG_1X1 }));
  await loginHost(page);
  await page.click('#toggle-builder');

  const block = page.locator('.builder-round').first();
  await expect(block.locator('.builder-round__status')).toContainText('À compléter');
  await expect(page.locator('#builder-count')).toHaveText('1 manche');
  await expect(page.locator('#builder-todo')).toBeVisible();

  await page.fill('#quiz-title', 'Quiz cartes v2');
  await expect(page.locator('#savebar-title')).toHaveText('1 manche à compléter');

  await block.locator('.r-opt').nth(0).fill('Alpha');
  await block.locator('.r-opt').nth(1).fill('Beta');
  await expect(block.locator('.builder-round__status')).toContainText('Prête');
  await expect(page.locator('#builder-ready')).toHaveText('1 prête');
  await expect(page.locator('#builder-todo')).toBeHidden();
  await expect(page.locator('#savebar-title')).toHaveText('Tout est prêt');
  await expect(page.locator('#editor-savebar')).toHaveClass(/editor-savebar--ready/);

  const position = await page.locator('#editor-savebar').evaluate((el) => getComputedStyle(el).position);
  expect(position).toBe('sticky');

  // Chaque proposition porte sa pastille de couleur (forme + couleur).
  await expect(block.locator('.option-swatch')).toHaveCount(4);

  await block.locator('.fold--image summary').click();
  await block.locator('.r-img').fill('https://example.test/indice-v2.png');
  await expect(block.locator('.r-img-preview')).toBeVisible();
  await expect.poll(async () => block.locator('.r-img-preview img').evaluate((img: HTMLImageElement) => (
    img.complete && img.naturalWidth > 0
  ))).toBe(true);
  await expect(block.locator('.builder-round__meta')).toContainText('Image');

  // La barre d'enregistrement reste dans le viewport quand on a fait défiler.
  await page.locator('#editor-savebar').scrollIntoViewIfNeeded();
  const box = await page.locator('#editor-savebar').boundingBox();
  const vh = page.viewportSize()?.height ?? 720;
  expect(box).toBeTruthy();
  expect(box!.y + box!.height).toBeLessThanOrEqual(vh + 1);

  // Le bouton reste cliquable quand c'est incomplet : la validation garde ses toasts.
  await page.fill('#quiz-title', '');
  await expect(page.locator('#editor-savebar')).toHaveClass(/editor-savebar--warn/);
  await expect(page.locator('#save-quiz')).toBeEnabled();
});

test('lobby : code et QR en héros, mur des joueurs et récap des réglages', async ({ page, context }) => {
  const title = `Lobby UX ${Date.now()}`;
  await loginHost(page);
  await createQuiz(page, title, [round('Quel est ce morceau ?', ['Alpha', 'Beta'])]);
  const code = await openLobbyFor(page, title);

  const heroCode = page.locator('#lobby-code');
  await expect(heroCode).toHaveText(code);
  const codeStyle = await heroCode.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(codeStyle).toBeGreaterThanOrEqual(40);
  await expect(page.locator('#lobby-qr')).toBeVisible();
  await expect(page.locator('#lobby-url')).toContainText(code);
  await expect(page.locator('#lobby-recap')).toContainText('Individuel');
  await expect(page.locator('#lobby-recap')).toContainText('Combo activé');
  await expect(page.locator('#lobby-teams-summary')).toBeHidden();

  const player = await context.newPage();
  await blockYouTube(player);
  await player.setViewportSize({ width: 375, height: 812 });
  await player.goto(`/join?code=${code}`);
  await player.fill('#join-pseudo', 'Alice');
  await player.click('#join-btn');
  await expect(player.locator('#screen-wait')).toHaveClass(/screen--active/);
  await expect(player.locator('#wait-avatar')).toHaveText('A');
  await expect(player.locator('#wait-quiz')).toContainText(title);
  await expect(player.locator('#wait-status')).toBeVisible();
  await expect(player.locator('#wait-tip')).toBeVisible();

  await expect(page.locator('#player-count')).toHaveText('1');
  await expect(page.locator('#lobby-players')).toContainText('Alice');
});

test('mobile joueur : options XXL, nettoyage entre manches, feedback et fin de partie', async ({ page, context }) => {
  const title = `Parcours v2 ${Date.now()}`;
  await loginHost(page);
  await createQuiz(page, title, [
    round('Première question', ['Alpha', 'Beta'], { imageUrl: 'https://example.test/indice-v2.png' }),
    round('Deuxième question', ['Gamma', 'Delta']),
  ]);
  const code = await openLobbyFor(page, title);

  const player = await context.newPage();
  await blockYouTube(player);
  await player.route('**/indice-v2.png', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: PNG_1X1 }));
  await player.setViewportSize({ width: 375, height: 812 });
  await player.goto(`/join?code=${code}`);
  await player.fill('#join-pseudo', 'Alice');
  await player.click('#join-btn');
  await expect(player.locator('#screen-wait')).toHaveClass(/screen--active/);

  await page.click('#start-game');
  await expect(player.locator('#screen-question')).toHaveClass(/screen--active/);
  await expect(player.locator('#q-options .option')).toHaveCount(2, { timeout: 10000 });

  const optionHeights = await player.locator('#q-options .option').evaluateAll((els) => (
    els.map((el) => el.getBoundingClientRect().height)
  ));
  expect(Math.min(...optionHeights)).toBeGreaterThanOrEqual(56);
  expect(await player.locator('#q-options .option__key').allTextContents()).toEqual(['A', 'B']);
  await expect(player.locator('#q-options .option__shape')).toHaveCount(2);
  await expect(player.locator('#q-options .option-check')).toHaveCount(2);
  await expect(player.locator('#team-lock-btn')).toBeHidden();
  await expect(player.locator('#q-status')).not.toBeEmpty();

  // Débordement horizontal nul sur mobile.
  const docOverflow = await player.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(docOverflow).toBeLessThanOrEqual(0);

  await player.locator('#q-options .option').first().click();
  await expect(player.locator('#q-status')).toContainText('verrouillée');
  await expect(player.locator('#q-options .option').first().locator('.option-check')).toBeVisible();
  await expect(page.locator('#answer-count')).toHaveText('1 / 1');

  // Révélation : feedback lisible (réponse, rang, score, bonnes réponses).
  await page.click('#reveal-answer');
  await expect(player.locator('#screen-feedback')).toHaveClass(/screen--active/);
  await expect(player.locator('#feedback-answer')).toHaveText('Alpha');
  await expect(player.locator('#feedback-rank')).toContainText('#');
  await expect(player.locator('#feedback-score')).toContainText('pts');
  await expect(player.locator('#feedback-correct-count')).toContainText('1 / 1');
  await expect(player.locator('#feedback-leaderboard')).toContainText('Alice');

  await expect(page.locator('#screen-result')).toHaveClass(/screen--active/);
  await expect(page.locator('#result-progress')).toHaveText('Manche 1 / 2');
  await expect(page.locator('#result-answer')).toHaveText('Alpha');
  await expect(page.locator('#result-correct-count')).toContainText('1 / 1 ont trouvé');
  await expect(page.locator('#result-leaderboard')).toContainText('Alice');

  // Nettoyage entre les manches : la 2e question n'hérite pas de l'image/options.
  await page.click('#next-round');
  await expect(page.locator('#screen-round')).toHaveClass(/screen--active/);
  await expect(player.locator('#screen-question')).toHaveClass(/screen--active/);
  await expect(player.locator('#q-options')).toContainText('Gamma', { timeout: 10000 });
  await expect(player.locator('#q-options')).not.toContainText('Alpha');
  await expect(player.locator('#q-image')).toBeHidden();
  await expect(player.locator('#player-audio-section')).toBeHidden();

  await page.click('#reveal-answer');
  await expect(page.locator('#screen-result')).toHaveClass(/screen--active/);
  await page.click('#end-game');

  // Fin de partie hôte : podium, classement complet, méta et actions.
  await expect(page.locator('#screen-ended')).toHaveClass(/screen--active/);
  await expect(page.locator('#final-podium')).toContainText('Alice');
  await expect(page.locator('#final-leaderboard .lb-row')).toHaveCount(1);
  await expect(page.locator('#final-meta')).toContainText('1 joueur');
  await expect(page.locator('#final-meta')).toContainText('2 manches');
  await expect(page.locator('#replay-game')).toBeVisible();
  await expect(page.locator('#home-game')).toBeVisible();

  // Fin de partie joueur : avatar, podium, rang/score en grand, palmarès.
  await expect(player.locator('#screen-final')).toHaveClass(/screen--active/);
  await expect(player.locator('#final-avatar')).toHaveText('A');
  await expect(player.locator('#player-podium')).toContainText('Alice');
  await expect(player.locator('#player-podium .podium-avatar')).toHaveText('A');
  await expect(player.locator('#final-rank')).toContainText('#');
  await expect(player.locator('#final-score')).toContainText('points');
  await expect(player.locator('#player-awards')).toBeVisible();

  // Rejouer rouvre la config du même quiz ; Accueil revient à la liste.
  await page.click('#replay-game');
  await expect(page.locator('#room-config-modal')).toBeVisible();
  await expect(page.locator('#room-config-title')).toContainText(title);
  await page.click('#room-config-cancel');
  await page.click('#home-game');
  await expect(page.locator('#screen-home')).toHaveClass(/screen--active/);
});

test('indice visuel progressif : deux couches fluides et net à 0 restant (mobile 375×812)', async ({ page, context }) => {
  const title = `Indice progressif ${Date.now()}`;
  const imageUrl = 'https://example.test/indice-progressif.svg';
  await context.route('**/indice-progressif.svg', (r) => r.fulfill({
    status: 200,
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">' +
      '<rect width="320" height="180" fill="#7c3aed"/><circle cx="160" cy="90" r="60" fill="#f59e0b"/></svg>',
  }));
  await loginHost(page);
  await createQuiz(page, title, [
    round('Quel est cet indice ?', ['Alpha', 'Beta'], { image: imageUrl, durationSeconds: 5 }),
  ]);
  // Révélation manuelle : la manche reste affichée à 0 restant pour inspecter
  // l'état final de l'indice sur les trois vues.
  const code = await openLobbyFor(page, title, { manualReveal: true });

  const present = await context.newPage();
  await blockYouTube(present);
  await present.setViewportSize({ width: 1280, height: 720 });
  await present.goto('/present');
  await expect(present.locator('#present-lobby')).toHaveClass(/screen--active/, { timeout: 5000 });

  const player = await context.newPage();
  await blockYouTube(player);
  await player.setViewportSize({ width: 375, height: 812 });
  await player.goto(`/join?code=${code}`);
  await player.fill('#join-pseudo', 'Alice');
  await player.click('#join-btn');
  await expect(player.locator('#screen-wait')).toHaveClass(/screen--active/);

  await page.click('#start-game');
  await expect(player.locator('#q-image-frame')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('#round-image-frame')).toBeVisible();
  await expect(present.locator('#p-round-image-frame')).toBeVisible();

  // Départ : la couche nette est masquée sans transition, le calque flou est
  // un canvas pré-flouté (sans filter CSS plein format) qui couvre exactement
  // l'image (mobile 375).
  await expect.poll(
    async () => (await clueSnapshot(player, 'q-image')).blurCanvasWidth,
    { timeout: 5000 },
  ).toBeGreaterThan(1);
  const initial = await clueSnapshot(player, 'q-image');
  expect(initial.sharpHidden).toBe(false);
  expect(initial.frameHidden).toBe(false);
  // L'animation linéaire a déjà démarré au premier tick : à peine quelques %
  // d'opacité le temps de lire l'instantané (aucun fondu d'apparition).
  expect(initial.opacity).toBeLessThan(0.15);
  expect(initial.activeAnimations).toBeGreaterThanOrEqual(1);
  expect(initial.transitionDuration).toBe('0s');
  expect(initial.filter).toBe('none');
  expect(initial.blurTag).toBe('CANVAS');
  expect(initial.blurFilter).toBe('none');
  expect(initial.blurCanvasWidth).toBeLessThanOrEqual(512);
  expect(initial.blurCanvasWidth).toBeGreaterThan(1);
  // Plus de transition CSS d'opacité : le dé-floutage est conduit par une
  // animation temporelle (même rythme en mouvement réduit).
  expect(initial.transitionProperty).not.toContain('opacity');
  expect(initial.willChange).toBe('opacity');
  expect(initial.framePosition).toBe('relative');
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    expect(initial.frameRect[key], key).toBeCloseTo(initial.sharpRect[key], 0);
    expect(initial.blurRect[key], key).toBeCloseTo(initial.frameRect[key], 0);
  }
  expect(initial.sharpRect.width).toBeGreaterThan(100);
  expect(initial.sharpRect.height).toBeGreaterThan(50);

  // Milieu de manche : l'opacité progresse via l'animation Web Animations
  // (couche compositeur, sans transition CSS), jamais le filtre flou de
  // l'image nette, et le calque flou reste statique.
  await expect.poll(
    async () => (await clueSnapshot(player, 'q-image')).opacity,
    { timeout: 4000 },
  ).toBeGreaterThan(0.05);
  const mid = await clueSnapshot(player, 'q-image');
  expect(mid.opacity).toBeGreaterThan(0);
  expect(mid.opacity).toBeLessThan(1);
  expect(mid.transitionDuration).toBe('0s');
  expect(mid.activeAnimations).toBeGreaterThanOrEqual(1);
  expect(mid.filter).toBe('none');
  expect(mid.blurTag).toBe('CANVAS');
  expect(mid.blurFilter).toBe('none');
  expect(mid.blurCanvasWidth).toBeLessThanOrEqual(512);
  expect(mid.blurCanvasWidth).toBeGreaterThan(1);

  // Les barres hôte/joueur/public progressent par transform: scaleX (couche
  // compositeur), sans jamais modifier leur largeur CSS en layout.
  for (const [target, barId] of [[page, 'round-bar'], [player, 'q-bar'], [present, 'p-round-bar']] as const) {
    await expect.poll(async () => (await progressSnapshot(target, barId)).scale, { timeout: 4000 })
      .toBeLessThan(0.999);
    const bar = await progressSnapshot(target, barId);
    expect(bar.inlineWidth, barId).toBe('');
    expect(bar.transitionProperty, barId).toBe('transform');
    expect(bar.transformOrigin, barId).toMatch(/^0px\b/);
    expect(bar.willChange, barId).toBe('transform');
    expect(bar.inlineTransform, barId).toMatch(/^scaleX\(0\.\d+\)$/);
    expect(bar.computedWidth, barId).toBeCloseTo(bar.wrapWidth, 0);
  }

  // Fin du temps (0 restant) : net instantanément sur hôte, joueur et écran public.
  await expect.poll(
    async () => (await clueSnapshot(player, 'q-image')).opacity,
    { timeout: 9000 },
  ).toBe(1);
  for (const [target, base] of [[page, 'round-image'], [player, 'q-image'], [present, 'p-round-image']] as const) {
    const done = await clueSnapshot(target, base);
    expect(done.frameHidden, base).toBe(false);
    expect(done.sharpHidden, base).toBe(false);
    expect(done.opacity, base).toBe(1);
    expect(done.transitionDuration, base).toBe('0s');
    expect(done.activeAnimations, base).toBe(0);
    expect(done.filter, base).toBe('none');
    expect(done.blurTag, base).toBe('CANVAS');
    expect(done.blurFilter, base).toBe('none');
    expect(done.blurCanvasWidth, base).toBeLessThanOrEqual(512);
  }
  for (const [target, barId] of [[page, 'round-bar'], [player, 'q-bar'], [present, 'p-round-bar']] as const) {
    expect((await progressSnapshot(target, barId)).inlineTransform, barId).toMatch(/^scaleX\(0(?:\.0+)?\)$/);
  }
  expect(await player.evaluate(() => (
    document.documentElement.scrollWidth - document.documentElement.clientWidth
  ))).toBeLessThanOrEqual(0);
});

test('indice visuel progressif : desktop 1920×1080, calque flou basse résolution et barres composited', async ({ page, context }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const title = `Indice progressif PC ${Date.now()}`;
  const imageUrl = 'https://example.test/indice-progressif-pc.svg';
  await context.route('**/indice-progressif-pc.svg', (r) => r.fulfill({
    status: 200,
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" viewBox="0 0 1600 900">' +
      '<rect width="1600" height="900" fill="#7c3aed"/><circle cx="800" cy="450" r="300" fill="#f59e0b"/></svg>',
  }));
  await loginHost(page);
  await createQuiz(page, title, [
    round('Quel est cet indice ?', ['Alpha', 'Beta'], { image: imageUrl, durationSeconds: 8 }),
  ]);
  const code = await openLobbyFor(page, title, { manualReveal: true });

  const player = await context.newPage();
  await blockYouTube(player);
  await player.setViewportSize({ width: 375, height: 812 });
  await player.goto(`/join?code=${code}`);
  await player.fill('#join-pseudo', 'Alice');
  await player.click('#join-btn');
  await expect(player.locator('#screen-wait')).toHaveClass(/screen--active/);

  // Même téléphone en mouvement réduit : la règle globale neutralise les
  // transitions décoratives, mais le dé-floutage doit garder exactement le
  // même rythme (c'était la cause du joueur perçu « plus rapide »). Contexte
  // séparé pour que ce second joueur ne récupère pas la session d'Alice.
  const reducedCtx = await context.browser()!.newContext();
  await reducedCtx.route('**/indice-progressif-pc.svg', (r) => r.fulfill({
    status: 200,
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" viewBox="0 0 1600 900">' +
      '<rect width="1600" height="900" fill="#7c3aed"/><circle cx="800" cy="450" r="300" fill="#f59e0b"/></svg>',
  }));
  const reduced = await reducedCtx.newPage();
  await reduced.emulateMedia({ reducedMotion: 'reduce' });
  await blockYouTube(reduced);
  await reduced.setViewportSize({ width: 375, height: 812 });
  await reduced.goto(`/join?code=${code}`);
  await reduced.fill('#join-pseudo', 'Bob');
  await reduced.click('#join-btn');
  await expect(reduced.locator('#screen-wait')).toHaveClass(/screen--active/);

  await page.click('#start-game');
  await expect(page.locator('#round-image-frame')).toBeVisible({ timeout: 15000 });
  await expect(player.locator('#q-image-frame')).toBeVisible({ timeout: 15000 });
  await expect(reduced.locator('#q-image-frame')).toBeVisible({ timeout: 15000 });
  await expect.poll(
    async () => (await clueSnapshot(page, 'round-image')).blurCanvasWidth,
    { timeout: 5000 },
  ).toBeGreaterThan(1);

  // Grand écran : le canvas flou reste plafonné à 512 px de bord le plus long
  // (pas de filter: blur(20px) plein format 1600×900) et couvre le cadre.
  const initial = await clueSnapshot(page, 'round-image');
  expect(initial.blurTag).toBe('CANVAS');
  expect(initial.blurFilter).toBe('none');
  expect(initial.blurCanvasWidth).toBeLessThanOrEqual(512);
  expect(initial.blurCanvasHeight).toBeLessThanOrEqual(512);
  expect(initial.blurCanvasWidth).toBeGreaterThan(1);
  expect(initial.sharpRect.width).toBeGreaterThan(500);
  expect(initial.framePosition).toBe('relative');
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    expect(initial.blurRect[key], key).toBeCloseTo(initial.frameRect[key], 0);
  }
  expect(initial.opacity).toBeLessThan(0.15);
  expect(initial.filter).toBe('none');

  // Flou initial proportionnel à l'image affichée : même flou relatif sur PC
  // 1920 et mobile 375 (un rayon fixe de 20 px paraissait 2,7× plus faible sur
  // PC, d'où un dé-floutage perçu plus lent).
  const blurMetrics = (target: Page, base: string) =>
    target.evaluate((id) => {
      const rect = document.getElementById(id)!.getBoundingClientRect();
      const w = window as unknown as { App: { clueBlurRadius(a: number, b: number): number } };
      const radius = w.App.clueBlurRadius(rect.width, rect.height);
      return { width: rect.width, radius, ratio: radius / Math.hypot(rect.width, rect.height) };
    }, base);
  const hostBlur = await blurMetrics(page, 'round-image');
  const playerBlur = await blurMetrics(player, 'q-image');
  expect(hostBlur.ratio).toBeCloseTo(0.055, 3);
  expect(playerBlur.ratio).toBeCloseTo(0.055, 3);
  expect(hostBlur.radius / playerBlur.radius).toBeGreaterThan(2.5);

  // Milieu de manche : l'hôte 1920, le joueur 375 et le joueur en mouvement
  // réduit progressent au même rythme, et la barre hôte passe par transform
  // sans repeindre la page.
  await expect.poll(
    async () => (await clueSnapshot(page, 'round-image')).opacity,
    { timeout: 4000 },
  ).toBeGreaterThan(0.05);
  const hostMid = await clueSnapshot(page, 'round-image');
  const playerMid = await clueSnapshot(player, 'q-image');
  expect(hostMid.opacity).toBeGreaterThan(0);
  expect(hostMid.opacity).toBeLessThan(1);
  expect(playerMid.opacity).toBeGreaterThan(0);
  expect(playerMid.opacity).toBeLessThan(1);
  expect(hostMid.blurFilter).toBe('none');
  expect(hostMid.transitionProperty).not.toContain('opacity');
  expect(hostMid.activeAnimations).toBeGreaterThanOrEqual(1);
  await expect.poll(async () => (await progressSnapshot(page, 'round-bar')).scale, { timeout: 4000 })
    .toBeLessThan(0.999);
  const hostBar = await progressSnapshot(page, 'round-bar');
  expect(hostBar.inlineWidth).toBe('');
  expect(hostBar.transitionProperty).toBe('transform');
  expect(hostBar.willChange).toBe('transform');
  expect(hostBar.inlineTransform).toMatch(/^scaleX\(0\.\d+\)$/);
  expect(hostBar.computedWidth).toBeCloseTo(hostBar.wrapWidth, 0);

  // Comparaison multi-instants des trois vues : courbe linéaire identique
  // (tolérance 0,08 pour le décalage de réception socket de quelques ms).
  const samples: Array<{ host: number; player: number; reduced: number }> = [];
  for (let i = 0; i < 3; i++) {
    await page.waitForTimeout(650);
    const [h, p, r] = await Promise.all([
      clueSnapshot(page, 'round-image'),
      clueSnapshot(player, 'q-image'),
      clueSnapshot(reduced, 'q-image'),
    ]);
    samples.push({ host: h.opacity, player: p.opacity, reduced: r.opacity });
  }
  for (const sample of samples) {
    expect(sample.host).toBeGreaterThan(0.1);
    expect(sample.host).toBeLessThan(0.98);
    expect(Math.abs(sample.player - sample.host)).toBeLessThanOrEqual(0.08);
    expect(Math.abs(sample.reduced - sample.host)).toBeLessThanOrEqual(0.08);
  }

  // Fin du temps (0 restant) : les trois écrans finissent nets sans transition.
  await expect.poll(
    async () => (await clueSnapshot(page, 'round-image')).opacity,
    { timeout: 12000 },
  ).toBe(1);
  for (const target of [player, reduced]) {
    await expect.poll(
      async () => (await clueSnapshot(target, 'q-image')).opacity,
      { timeout: 12000 },
    ).toBe(1);
  }
  for (const [target, base] of [[page, 'round-image'], [player, 'q-image'], [reduced, 'q-image']] as const) {
    const done = await clueSnapshot(target, base);
    expect(done.opacity, base).toBe(1);
    // 0s partout ; en mouvement réduit la règle globale force 0.01ms (1e-05s).
    expect(Number.parseFloat(done.transitionDuration), base).toBeLessThanOrEqual(0.01);
    expect(done.activeAnimations, base).toBe(0);
    expect(done.filter, base).toBe('none');
    expect(done.blurFilter, base).toBe('none');
  }
  for (const [target, barId] of [[page, 'round-bar'], [player, 'q-bar'], [reduced, 'q-bar']] as const) {
    expect((await progressSnapshot(target, barId)).inlineTransform, barId).toMatch(/^scaleX\(0(?:\.0+)?\)$/);
  }
  await reducedCtx.close();
});

test("accueil hôte : groupes de quiz, menus d'actions et bloc Nouveau quiz", async ({ page }) => {
  const title = `Accueil hôte ${Date.now()}`;
  await loginHost(page);
  await createQuiz(page, title, [round('Q1', ['A', 'B']), round('Q2', ['C', 'D'])]);
  await page.reload();
  await expect(page.locator('#quiz-list')).toHaveAttribute('aria-busy', 'false');

  // En-tête : libellés visibles, cibles tactiles ≥ 44 px, compte lisible sans emoji.
  await expect(page.locator('.header-tool__label')).toHaveText(['Son', 'Thème', 'Aide']);
  for (const id of ['#mute-btn', '#theme-toggle', '#help-btn']) {
    const box = await page.locator(id).boundingBox();
    expect(box, id).toBeTruthy();
    expect(box!.width, id).toBeGreaterThanOrEqual(44);
    expect(box!.height, id).toBeGreaterThanOrEqual(44);
  }
  // Les boutons gardent leur glyphe exact (common.js réécrit textContent).
  await expect(page.locator('#mute-btn')).toHaveText('🔊');
  await expect(page.locator('#theme-toggle')).toHaveText('☀️');
  await expect(page.locator('#host-account')).toBeVisible();
  await expect(page.locator('#host-user')).toHaveText('admin');
  await expect(page.locator('#host-user')).not.toContainText('👤');
  await expect(page.locator('#host-avatar')).toHaveText('A');

  // Groupes : quiz perso puis démo, avec pastilles et compteurs explicites.
  await expect(page.locator('.quiz-group--personal .quiz-group__title')).toHaveText('Mes quiz');
  await expect(page.locator('.quiz-group--demo .quiz-group__title')).toHaveText('Démo');
  const personal = page.locator('.quiz-group--personal .quiz-item', { hasText: title });
  await expect(personal.locator('.quiz-kind--personal')).toHaveText('Perso');
  await expect(personal.locator('.badge')).toHaveText('2 manches');
  // Contrat : le premier bouton de la rangée ouvre la salle.
  await expect(personal.locator('button').first()).toHaveText('Ouvrir une salle');
  const demo = page.locator('.quiz-group--demo .quiz-item').first();
  await expect(demo.locator('.quiz-kind--demo')).toHaveText('Démo');
  await expect(demo.locator('.badge')).toContainText('manche');

  // Largeur uniforme des CTA « Ouvrir une salle » sur toutes les rangées.
  const openWidths = await page.locator('.quiz-item__open').evaluateAll((els) => (
    els.map((el) => Math.round(el.getBoundingClientRect().width))
  ));
  expect(openWidths.length).toBeGreaterThanOrEqual(2);
  expect(new Set(openWidths).size).toBe(1);

  // Menu démo : Dupliquer seul (pas d'Éditer ni de Supprimer).
  await demo.locator('.quiz-menu__trigger').click();
  await expect(demo.locator('.quiz-menu__item')).toHaveText([/Dupliquer/]);
  await expect(demo.locator('.quiz-menu__item')).not.toContainText('Éditer');

  // Menu perso : Éditer / Dupliquer / Supprimer ; un seul menu ouvert à la fois.
  await personal.locator('.quiz-menu__trigger').click();
  await expect(personal.locator('.quiz-menu__item')).toHaveText([/Éditer/, /Dupliquer/, /Supprimer/]);
  await expect(demo.locator('.quiz-menu')).toHaveJSProperty('open', false);
  await expect(personal.locator('.quiz-menu')).toHaveJSProperty('open', true);
  // Échap ferme le menu et rend le focus au déclencheur.
  await page.keyboard.press('Escape');
  await expect(personal.locator('.quiz-menu')).toHaveJSProperty('open', false);
  await expect(personal.locator('.quiz-menu__trigger')).toBeFocused();
  // Clic extérieur ferme aussi le menu.
  await personal.locator('.quiz-menu__trigger').click();
  await expect(personal.locator('.quiz-menu')).toHaveJSProperty('open', true);
  await page.locator('.home-head h1').click();
  await expect(personal.locator('.quiz-menu')).toHaveJSProperty('open', false);

  // Bloc Nouveau quiz : trois options hiérarchisées.
  await expect(page.locator('#new-quiz')).toBeVisible();
  await expect(page.locator('#new-quiz')).toContainText('Créer un quiz');
  await expect(page.locator('#toggle-builder')).toContainText('Créer de zéro');
  await expect(page.locator('#toggle-ai')).toContainText("Générer avec l'IA");
  await expect(page.locator('#toggle-ai')).toHaveAttribute('aria-controls', 'ai-panel');
  // Sans clé OPENAI_API_KEY (env e2e), l'option reste consultable et explique
  // pourquoi la génération IA est indisponible dans son panneau.
  await expect(page.locator('#ai-option-badge')).toHaveText('Indisponible');
  await page.click('#toggle-ai');
  await expect(page.locator('#toggle-ai')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#ai-panel')).toBeVisible();
  await expect(page.locator('#ai-unavailable')).toBeVisible();
  await expect(page.locator('#ai-unavailable')).toContainText('OPENAI_API_KEY');
  await expect(page.locator('#ai-fields')).toBeHidden();
  await expect(page.locator('#run-ai-generate')).toBeDisabled();
  await expect(page.locator('.home-quiz-card')).toBeHidden();
  await page.click('#close-ai');
  await expect(page.locator('#ai-panel')).toBeHidden();
  await expect(page.locator('#toggle-ai')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.home-quiz-card')).toBeVisible();

  // Sans clé API YouTube (env e2e), l'import est explicitement indisponible.
  const importBtn = page.locator('#toggle-import');
  await expect(importBtn).toBeDisabled();
  await expect(importBtn).toHaveClass(/creation-option--unavailable/);
  await expect(page.locator('#import-sub')).toContainText('clé API YouTube');
  await expect(importBtn.locator('.creation-option__cta')).toHaveText('Indisponible');

  // Constructeur ouvert : la liste s'efface, les 3 options passent en ligne.
  await page.click('#toggle-builder');
  await expect(page.locator('#toggle-builder')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#toggle-builder .creation-option__cta')).toContainText('Fermer le constructeur');
  await expect(page.locator('#builder')).toBeVisible();
  await expect(page.locator('#screen-home')).toHaveClass(/home--panel-open/);
  await expect(page.locator('.home-quiz-card')).toBeHidden();
  const optionBoxes = await page.locator('.creation-option').evaluateAll((els) => (
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width) };
    })
  ));
  expect(new Set(optionBoxes.map((b) => b.y)).size).toBe(1);
  expect(optionBoxes[0].x).toBeLessThan(optionBoxes[1].x);
  expect(optionBoxes[1].x).toBeLessThan(optionBoxes[2].x);

  await page.click('#back-to-quiz');
  await expect(page.locator('#toggle-builder')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#builder')).toBeHidden();
  await expect(page.locator('.home-quiz-card')).toBeVisible();
  await expect(page.locator('#toggle-builder .creation-option__cta')).toHaveText('Ouvrir le constructeur →');

  // Mobile 375 px : aucun débordement horizontal, options et rangées empilées.
  await page.setViewportSize({ width: 375, height: 812 });
  const overflow = await page.evaluate(() => (
    document.documentElement.scrollWidth - document.documentElement.clientWidth
  ));
  expect(overflow).toBeLessThanOrEqual(0);
  const mobileOptions = await page.locator('.creation-option').evaluateAll((els) => (
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y) };
    })
  ));
  expect(new Set(mobileOptions.map((b) => b.x)).size).toBe(1);
  expect(mobileOptions[0].y).toBeLessThan(mobileOptions[1].y);
  expect(mobileOptions[1].y).toBeLessThan(mobileOptions[2].y);
  const mobileOpen = personal.locator('.quiz-item__open');
  const rowBox = await personal.boundingBox();
  const openBox = await mobileOpen.boundingBox();
  expect(rowBox).toBeTruthy();
  expect(openBox).toBeTruthy();
  expect(openBox!.width).toBeLessThanOrEqual(rowBox!.width);
});

test("accueil hôte : états chargement, vide, erreur et nouvel essai", async ({ page }) => {
  let mode: 'slow' | 'error' | 'real' = 'slow';
  await page.route(/\/api\/quizzes(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (mode === 'slow') {
      await new Promise((r) => setTimeout(r, 600));
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          quizzes: [{ id: 'mock-demo', title: 'Démo mock', roundCount: 3, isDemo: true }],
        }),
      });
    }
    if (mode === 'error') {
      return route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'boom' }),
      });
    }
    return route.continue();
  });

  await loginHost(page);
  // État de chargement annoncé puis remplacé par la liste.
  await expect(page.locator('#quiz-list .home-state--loading')).toBeVisible();
  await expect(page.locator('#quiz-list')).toHaveAttribute('aria-busy', 'true');

  // État vide perso : message, CTA et groupe démo toujours jouable.
  const empty = page.locator('.home-empty-state');
  await expect(empty).toBeVisible();
  await expect(empty).toContainText("Aucun quiz perso pour l'instant");
  await expect(page.locator('.quiz-group--demo .quiz-item')).toHaveCount(1);
  await expect(page.locator('.quiz-group--demo .quiz-item__title')).toHaveText('Démo mock');
  await page.click('#empty-create-btn');
  await expect(page.locator('#toggle-builder')).toBeFocused();

  // État d'erreur : message clair et bouton Réessayer.
  mode = 'error';
  await page.reload();
  await expect(page.locator('#quiz-list')).toHaveAttribute('aria-busy', 'false');
  const errorState = page.locator('.home-state--error');
  await expect(errorState).toBeVisible();
  await expect(errorState).toContainText('Impossible de charger les quiz.');
  await expect(page.locator('#quiz-retry')).toBeVisible();

  // Réessayer relance le chargement et affiche la vraie liste.
  mode = 'real';
  await page.click('#quiz-retry');
  await expect(page.locator('.quiz-group--demo')).toBeVisible();
  await expect(page.locator('.quiz-group--demo .quiz-item').first()).toBeVisible();
  await expect(page.locator('.home-state--error')).toHaveCount(0);
});

test('thème clair : jetons de contraste appliqués aux surfaces et bordures', async ({ page }) => {
  await page.addInitScript(() => {
    try { localStorage.setItem('bt-theme', 'light'); } catch (_) { /* ignore */ }
  });
  await loginHost(page);
  const tokens = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const card = document.querySelector('#screen-home .card');
    const ghost = document.querySelector('#toggle-builder');
    const read = (name: string) => root.getPropertyValue(name).trim().toLowerCase();
    return {
      theme: document.documentElement.dataset.theme,
      line: read('--line'),
      lineStrong: read('--line-strong'),
      accentInk: read('--accent-ink'),
      warningText: read('--warning-text'),
      rank1: read('--rank-1'),
      cardBorder: card ? getComputedStyle(card).borderTopColor : '',
      ghostBorder: ghost ? getComputedStyle(ghost).borderTopColor : '',
      ghostColor: ghost ? getComputedStyle(ghost).color : '',
    };
  });
  expect(tokens.theme).toBe('light');
  expect(tokens.accentInk).toBe('#6d28d9');
  expect(tokens.warningText).toBe('#92400e');
  expect(tokens.rank1).toBe('#92400e');
  expect(tokens.cardBorder).not.toContain('255, 255, 255');
  expect(tokens.ghostBorder).not.toContain('255, 255, 255');
  expect(tokens.cardBorder).toMatch(/rgba?\(35, 22, 72/);
  // Un bouton fantôme (fond transparent) reprend l'encre foncée, pas le blanc.
  expect(tokens.ghostColor).toBe('rgb(28, 19, 48)');
});

test('animations réduites : pas de confettis ni d\'animation de podium', async ({ page, context }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/present');
  const ctrl = await context.newPage();
  await ctrl.goto('/api/health');
  await ctrl.evaluate(() => {
    const ch = new BroadcastChannel('bt-present');
    ch.postMessage({
      type: 'ended',
      totalRounds: 1,
      leaderboard: [{ rank: 1, pseudo: 'Alice', score: 1000, playerId: 'p1' }],
      awards: [{ emoji: '⚡', title: "L'Éclair", winner: 'Alice', detail: '1 main la plus rapide' }],
    });
    setTimeout(() => ch.close(), 50);
  });
  await expect(page.locator('#present-ended')).toHaveClass(/screen--active/);
  await expect(page.locator('#p-final-podium')).toContainText('Alice');
  const podiumAnimation = await page.locator('#p-final-podium .podium-col').first().evaluate(
    (el) => getComputedStyle(el).animationName,
  );
  expect(podiumAnimation).toBe('none');
  // Les confettis sont programmés après 1,4 s : avec reduced-motion, rien n'apparaît.
  await page.waitForTimeout(1800);
  await expect(page.locator('.confetti-canvas')).toHaveCount(0);
});
