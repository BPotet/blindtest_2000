import { test, expect, request as playwrightRequest, type BrowserContext, type Page } from '@playwright/test';

// Modes de réponse (QCM / écrit), mode automatique, pause et reprise en main.
// Un seul login API pour tout le fichier (limiteur /api/login partagé).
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

async function createQuiz(page: Page, title: string, rounds: Array<Record<string, unknown>>): Promise<void> {
  const res = await page.request.post('/api/quizzes', { data: { title, rounds } });
  expect(res.status()).toBe(201);
}

async function openRoomFromList(page: Page, title: string): Promise<string> {
  await page.reload();
  const item = page.locator('.quiz-item', { hasText: title });
  await expect(item).toBeVisible();
  await item.locator('button', { hasText: 'Ouvrir une salle' }).click();
  await expect(page.locator('#room-config-modal')).toBeVisible();
  return title;
}

const QCM_ROUND = (overrides: Record<string, unknown> = {}) => ({
  youtube: '',
  startSeconds: 0,
  durationSeconds: 5,
  question: 'Quel est ce morceau ?',
  options: ['Bohemian Rhapsody', 'We Will Rock You', "Don't Stop Me Now", 'Under Pressure'],
  correctIndex: 0,
  answerLabel: 'Queen — Bohemian Rhapsody',
  ...overrides,
});

const WRITE_ROUND = () => ({
  youtube: '',
  startSeconds: 0,
  durationSeconds: 10,
  question: 'Quel est ce morceau ?',
  options: ['La vie en rose', 'Non, je ne regrette rien', 'La Bohème', 'Sous le ciel de Paris'],
  correctIndex: 0,
  answerLabel: 'Édith Piaf — La vie en rose',
  previewTitle: 'La vie en rose',
  previewArtist: 'Édith Piaf',
});

test('mode écrit : sélection, lancement, saisie mobile, écran public et résultat', async ({ page, context }) => {
  await loginHost(page);
  const title = 'Quiz écrit e2e';
  await createQuiz(page, title, [WRITE_ROUND()]);
  await openRoomFromList(page, title);

  // Sélecteur de mode de réponse : écrit actif, rappel des règles affiché.
  await page.click('#answer-write');
  await expect(page.locator('#answer-write')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#answer-qcm')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#answer-hint')).toBeVisible();
  await expect(page.locator('#room-config-summary')).toContainText('Réponses écrites');
  await page.click('#room-config-confirm');
  await expect(page.locator('#screen-lobby')).toHaveClass(/screen--active/);

  const code = (await page.locator('#lobby-code').textContent())?.trim() ?? '';
  await expect(page.locator('#lobby-recap')).toContainText('Réponses écrites');
  await expect(page.locator('#lobby-quiz-title')).toContainText('réponses écrites');

  // Écran public synchronisé : lobby puis manche en mode écrit.
  const present = await context.newPage();
  await blockYouTube(present);
  await present.setViewportSize({ width: 1280, height: 720 });
  await present.goto('/present');
  await expect(present.locator('#present-lobby')).toHaveClass(/screen--active/, { timeout: 5000 });
  await expect(present.locator('#p-lobby-title')).toContainText('réponses écrites');

  // Joueur sur téléphone 375×812.
  const player = await context.newPage();
  await blockYouTube(player);
  await player.setViewportSize({ width: 375, height: 812 });
  await player.goto(`/join?code=${code}`);
  await player.fill('#join-pseudo', 'Alice');
  await player.click('#join-btn');
  await expect(player.locator('#screen-wait')).toHaveClass(/screen--active/);
  await expect(player.locator('#wait-quiz')).toContainText('réponses écrites');

  await page.click('#start-game');
  await expect(player.locator('#q-write-form')).toBeVisible({ timeout: 20_000 });
  await expect(player.locator('#q-options')).toBeHidden();
  await expect(player.locator('#q-write-artist-label')).toHaveText('Artiste');
  await expect(player.locator('#q-write-title-label')).toHaveText('Titre');
  await expect(player.locator('#q-write-hint')).toContainText(/artiste et le titre/i);
  // Lisible et sans débordement horizontal sur mobile.
  const layout = await player.evaluate(() => {
    const input = document.querySelector('#q-write-artist') as HTMLElement;
    return {
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      fontSize: parseFloat(getComputedStyle(input).fontSize),
    };
  });
  expect(layout.overflow).toBeLessThanOrEqual(0);
  expect(layout.fontSize).toBeGreaterThanOrEqual(16);

  // Écran public : pas de propositions QCM (pas de fuite), consigne écrite.
  await expect(present.locator('#present-round')).toHaveClass(/screen--active/);
  await expect(present.locator('#p-round-write')).toBeVisible();
  await expect(present.locator('#p-round-options .option')).toHaveCount(0);

  // Saisie tolérante : accents/casse/variante remaster.
  await player.fill('#q-write-artist', 'edith piaf');
  await player.fill('#q-write-title', 'La Vie En Rose (Remastered 2011)');
  await player.click('#q-write-submit');
  await expect(player.locator('#q-status')).toContainText('Réponse verrouillée');
  await expect(player.locator('#q-write-artist')).toBeDisabled();
  await expect(page.locator('#answer-count')).toHaveText('1 / 1');

  await page.click('#reveal-answer');
  await expect(page.locator('#screen-result')).toHaveClass(/screen--active/);
  await expect(page.locator('#result-answer')).toHaveText('Édith Piaf — La vie en rose');
  await expect(page.locator('#result-dist-card')).toBeHidden();
  await expect(page.locator('#result-correct-count')).toContainText('1 / 1');

  await expect(player.locator('#screen-feedback')).toHaveClass(/screen--active/);
  await expect(player.locator('#feedback-title')).toContainText('Bonne réponse');
  await expect(player.locator('#feedback-answer')).toHaveText('Édith Piaf — La vie en rose');
  const feedbackDistHidden = await player.evaluate(() => {
    const box = document.querySelector('#feedback-distribution');
    const card = box ? box.closest('.card') : null;
    return !card || getComputedStyle(card).display === 'none';
  });
  expect(feedbackDistHidden).toBe(true);

  await expect(present.locator('#present-result')).toHaveClass(/screen--active/);
  await expect(present.locator('#p-result-answer')).toHaveText('Édith Piaf — La vie en rose');
  await expect(present.locator('#p-result-pill')).toHaveText('Révélation · ✍️');
  await expect(present.locator('#p-result-dist-card')).toBeHidden();
});

test('mode auto : enchaîne révélation, manche suivante et fin sans clic (QCM 4 choix)', async ({ page, context }) => {
  await loginHost(page);
  const title = 'Quiz auto e2e';
  await createQuiz(page, title, [QCM_ROUND(), QCM_ROUND({ question: 'Et celui-là ?' })]);
  await openRoomFromList(page, title);

  await page.click('#auto-on');
  await page.fill('#auto-delay', '2');
  await expect(page.locator('#room-config-summary')).toContainText('Auto');
  await page.click('#room-config-confirm');
  await expect(page.locator('#screen-lobby')).toHaveClass(/screen--active/);
  const code = (await page.locator('#lobby-code').textContent())?.trim() ?? '';
  await expect(page.locator('#lobby-recap')).toContainText('Partie automatique');
  await expect(page.locator('#lobby-auto-hint')).toBeVisible();

  const player = await context.newPage();
  await blockYouTube(player);
  await player.goto(`/join?code=${code}`);
  await player.fill('#join-pseudo', 'Alice');
  await player.click('#join-btn');
  await expect(player.locator('#screen-wait')).toHaveClass(/screen--active/);

  await page.click('#start-game');
  // Contrôles manuels masqués au profit des contrôles auto (pause + reprise).
  await expect(page.locator('#auto-controls')).toBeVisible();
  await expect(page.locator('#reveal-answer')).toBeHidden();
  await expect(page.locator('#manual-controls')).toBeHidden();

  // QCM : exactement 4 choix côté joueur et côté hôte.
  await expect(player.locator('#screen-question')).toHaveClass(/screen--active/, { timeout: 20_000 });
  await expect(player.locator('#q-options .option')).toHaveCount(4);
  await expect(page.locator('#round-live-dist .live-dist-row')).toHaveCount(4);
  await player.locator('#q-options .option').first().click();

  // Révélation automatique (aucun clic sur #reveal-answer).
  await expect(page.locator('#screen-result')).toHaveClass(/screen--active/, { timeout: 10_000 });
  await expect(page.locator('#result-dist-card')).toBeVisible();
  await expect(page.locator('#auto-takeover-result')).toBeVisible();
  await expect(page.locator('#auto-next-hint')).toBeVisible();
  await expect(player.locator('#screen-feedback')).toHaveClass(/screen--active/);
  await expect(player.locator('#feedback-autonext')).toContainText('Prochaine chanson');

  // Enchaînement automatique vers la manche 2 (aucun clic sur #next-round).
  await expect(player.locator('#q-progress')).toHaveText('Manche 2 / 2', { timeout: 10_000 });
  await expect(page.locator('#round-progress')).toHaveText('Manche 2 / 2');
  await expect(player.locator('#q-options .option')).toHaveCount(4);
  await player.locator('#q-options .option').first().click();

  // Dernière manche : révélation puis fin de partie automatiques.
  await expect(page.locator('#screen-result')).toHaveClass(/screen--active/, { timeout: 10_000 });
  await expect(page.locator('#auto-next-hint')).toContainText('Classement final');
  await expect(page.locator('#screen-ended')).toHaveClass(/screen--active/, { timeout: 10_000 });
  await expect(player.locator('#screen-final')).toHaveClass(/screen--active/, { timeout: 10_000 });
});

test('mode auto : pause, reprise et prise en main d’urgence qui annule le décompte joueur', async ({ page, context }) => {
  await loginHost(page);
  const title = 'Quiz auto reprise e2e';
  await createQuiz(page, title, [QCM_ROUND({ durationSeconds: 6 }), QCM_ROUND({ durationSeconds: 6 })]);
  await openRoomFromList(page, title);

  await page.click('#auto-on');
  await page.fill('#auto-delay', '8');
  await page.click('#room-config-confirm');
  await expect(page.locator('#screen-lobby')).toHaveClass(/screen--active/);
  const code = (await page.locator('#lobby-code').textContent())?.trim() ?? '';

  const player = await context.newPage();
  await blockYouTube(player);
  await player.goto(`/join?code=${code}`);
  await player.fill('#join-pseudo', 'Alice');
  await player.click('#join-btn');
  await expect(player.locator('#screen-wait')).toHaveClass(/screen--active/);

  await page.click('#start-game');
  await expect(page.locator('#screen-round')).toHaveClass(/screen--active/);
  await expect(player.locator('#screen-question')).toHaveClass(/screen--active/, { timeout: 20_000 });

  // Pause de l'enchaînement automatique : le joueur est aussi en pause.
  await page.click('#auto-pause-round');
  await expect(page.locator('#auto-pause-round')).toHaveText('▶ Reprendre');
  await expect(player.locator('#q-status')).toContainText('En pause');
  const frozenTimer = await page.locator('#round-timer').textContent();
  await page.waitForTimeout(1200);
  await expect(page.locator('#screen-round')).toHaveClass(/screen--active/);
  await expect(page.locator('#round-timer')).toHaveText(frozenTimer ?? '');
  await expect(player.locator('#q-status')).toContainText('En pause');

  // Reprise : le joueur peut répondre et l'auto révèle sans clic.
  await page.click('#auto-pause-round');
  await expect(player.locator('#q-status')).not.toContainText('En pause');
  await player.locator('#q-options .option').first().click();
  await expect(page.locator('#screen-result')).toHaveClass(/screen--active/, { timeout: 10_000 });
  await expect(player.locator('#feedback-autonext')).toBeVisible();

  // Reprise en main d'urgence depuis l'écran de résultat.
  await page.click('#auto-takeover-result');
  await expect(page.locator('#auto-next-hint')).toBeHidden();
  await expect(page.locator('#auto-takeover-result')).toBeHidden();
  await expect(page.locator('#next-round')).toBeVisible();
  await expect(page.locator('#auto-controls')).toBeHidden();
  // Le décompte automatique côté joueur est annulé immédiatement.
  await expect(player.locator('#feedback-autonext')).toBeHidden();
  await page.waitForTimeout(1500);
  await expect(page.locator('#screen-result')).toHaveClass(/screen--active/);

  // Les contrôles manuels reprennent la main sur la manche 2.
  await page.click('#next-round');
  await expect(page.locator('#screen-round')).toHaveClass(/screen--active/);
  await expect(page.locator('#manual-controls')).toBeVisible();
  await expect(page.locator('#reveal-answer')).toBeVisible();
  await expect(player.locator('#q-options .option').first()).toBeVisible();
  await player.locator('#q-options .option').first().click();
  // Plus de révélation automatique : la manche attend l'hôte.
  await page.waitForTimeout(4200);
  await expect(page.locator('#screen-round')).toHaveClass(/screen--active/);
  await page.click('#reveal-answer');
  await expect(page.locator('#screen-result')).toHaveClass(/screen--active/);
  await page.click('#end-game');
  await expect(page.locator('#screen-ended')).toHaveClass(/screen--active/);
});
