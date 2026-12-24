import { test, expect, request as playwrightRequest, type BrowserContext, type Page } from '@playwright/test';

// Passe mobile : parcours et garde-fous à 375×812 (et 320×568) — zéro
// débordement horizontal, cibles tactiles ≥ 44 px, champs ≥ 16 px, panneau IA
// (case « Ne pas vérifier les extraits », état chargement, brouillon docké,
// toast au-dessus de la savebar), onglets de l'éditeur, chat IA long, modale de
// salle en bottom-sheet avec CTA collant, partie QCM et fin de partie joueur.
// Un seul login API par fichier (limiteur /api/login partagé).

test.use({ viewport: { width: 375, height: 812 } });

let hostCookies: Awaited<ReturnType<BrowserContext['cookies']>> = [];
let seededQuizTitle = '';

const QCM_ROUND = {
  youtube: '',
  startSeconds: 0,
  durationSeconds: 5,
  question: 'Quel est ce morceau ?',
  options: ['Bohemian Rhapsody', 'We Will Rock You', "Don't Stop Me Now", 'Under Pressure'],
  correctIndex: 0,
  answerLabel: 'Queen — Bohemian Rhapsody',
};

test.beforeAll(async () => {
  const port = process.env.E2E_PORT || '3210';
  const ctx = await playwrightRequest.newContext({ baseURL: `http://localhost:${port}` });
  const res = await ctx.post('/api/login', { data: { username: 'admin', password: 'admin' } });
  expect(res.ok()).toBeTruthy();
  hostCookies = (await ctx.storageState()).cookies;
  seededQuizTitle = `Quiz mobile ${Date.now()}`;
  const quiz = await ctx.post('/api/quizzes', {
    data: { title: seededQuizTitle, rounds: [QCM_ROUND] },
  });
  expect(quiz.status()).toBe(201);
  await ctx.dispose();
});

async function blockYouTube(page: Page): Promise<void> {
  await page.route(/youtube\.com|googlevideo\.com|ytimg\.com/, (r) => r.abort());
}

async function routeMe(page: Page, aiGeneration = true): Promise<void> {
  await page.route('**/api/me', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ username: 'admin', youtubeImport: true, aiGeneration }),
    }),
  );
}

async function loginHost(page: Page): Promise<void> {
  await blockYouTube(page);
  await routeMe(page);
  await page.context().addCookies(hostCookies);
  await page.goto('/');
  await expect(page.locator('#screen-home')).toHaveClass(/screen--active/);
}

// Vérifie l'absence de débordement horizontal, les cibles ≥ 44 px (tolérance
// sous-pixel 43,5) et les champs ≥ 16 px sur l'écran/overlay visible.
async function assertMobileLayout(page: Page, label: string): Promise<void> {
  const metrics = await page.evaluate(() => {
    const visible = (el: Element): boolean => {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const describe = (el: Element) =>
      `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''}`;
    const overlay = [...document.querySelectorAll('.modal-overlay')].find((m) => getComputedStyle(m).display !== 'none');
    const activeScreen = document.querySelector('.screen--active');
    const scope: ParentNode = overlay || activeScreen || document.body;
    const doc = document.documentElement;
    const overflow = Math.max(doc.scrollWidth - doc.clientWidth, document.body.scrollWidth - doc.clientWidth);
    const small: string[] = [];
    const smallFonts: string[] = [];
    for (const el of scope.querySelectorAll('button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="tab"], [role="button"]')) {
      if (!visible(el)) continue;
      if (el.closest('details:not([open])') && el.tagName !== 'SUMMARY') continue;
      if (!overlay && el.closest('.screen:not(.screen--active)')) continue;
      if (el.closest('.host-sidebar:not(.is-open)')) continue;
      const r = el.getBoundingClientRect();
      const inputType = el instanceof HTMLInputElement ? el.type : '';
      if (inputType === 'checkbox' || inputType === 'radio') {
        const label = el.closest('label');
        const lr = label ? label.getBoundingClientRect() : null;
        if (lr && lr.height >= 43.5) continue;
      }
      if (r.width < 43.5 || r.height < 43.5) {
        small.push(`${describe(el)} ${Math.round(r.width)}×${Math.round(r.height)}`);
      }
      if ((el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA') && !['checkbox', 'radio'].includes(inputType)) {
        const fs = parseFloat(getComputedStyle(el).fontSize);
        if (fs < 16) smallFonts.push(`${describe(el)} ${fs}px`);
      }
    }
    return { overflow, small, smallFonts };
  });
  expect(metrics.overflow, `${label} : débordement horizontal`).toBeLessThanOrEqual(0);
  expect(metrics.small, `${label} : cibles tactiles < 44 px`).toEqual([]);
  expect(metrics.smallFonts, `${label} : champs < 16 px`).toEqual([]);
}

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

test('mobile 375×812 : connexion, accueil, panneau IA, thème clair et modale de salle', async ({ page }) => {
  await blockYouTube(page);
  await routeMe(page);

  await page.goto('/');
  await expect(page.locator('#screen-login')).toHaveClass(/screen--active/);
  await assertMobileLayout(page, 'connexion');

  await page.context().addCookies(hostCookies);
  await page.goto('/');
  await expect(page.locator('#screen-home')).toHaveClass(/screen--active/);
  await expect(page.locator('.quiz-item', { hasText: seededQuizTitle })).toBeVisible();
  await assertMobileLayout(page, 'accueil');

  // Panneau IA : la case de vérification est compacte dans une ligne ≥ 44 px
  // et le champ thème ne reçoit pas le focus automatiquement sur mobile.
  await page.click('#toggle-ai');
  await expect(page.locator('#ai-panel')).toBeVisible();
  await assertMobileLayout(page, 'panneau IA');
  const checkbox = await page.locator('#ai-skip-verify').boundingBox();
  const checkboxLabel = await page.locator('#ai-skip-verify-row .ai-skip-verify__label').boundingBox();
  expect(checkbox).toBeTruthy();
  expect(checkboxLabel).toBeTruthy();
  expect(checkbox!.width).toBeLessThanOrEqual(24);
  expect(checkbox!.height).toBeLessThanOrEqual(24);
  expect(checkboxLabel!.height).toBeGreaterThanOrEqual(43.5);
  await expect(page.locator('#ai-theme')).not.toBeFocused();
  await page.locator('#ai-skip-verify-row .ai-skip-verify__label').click();
  await expect(page.locator('#ai-skip-verify')).toBeChecked();
  await assertMobileLayout(page, 'panneau IA (skip coché)');
  await page.click('#close-ai');

  // Thème clair : aucun débordement ni libellé tronqué sur les écrans clés.
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await assertMobileLayout(page, 'accueil thème clair');
  await page.click('#toggle-ai');
  await expect(page.locator('#ai-panel')).toBeVisible();
  await assertMobileLayout(page, 'panneau IA thème clair');
  await page.click('#close-ai');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });

  // Modale de configuration : bottom-sheet, CTA collant toujours visible.
  await page.locator('.quiz-item', { hasText: seededQuizTitle }).locator('.quiz-item__open').click();
  await expect(page.locator('#room-config-modal')).toBeVisible();
  await page.waitForTimeout(250);
  const confirm = await page.locator('#room-config-confirm').boundingBox();
  expect(confirm).toBeTruthy();
  expect(confirm!.y).toBeGreaterThanOrEqual(0);
  expect(confirm!.y + confirm!.height).toBeLessThanOrEqual(812 + 1);
  await assertMobileLayout(page, 'modale de salle');
  await page.click('#mode-teams');
  await page.click('#answer-write');
  await page.click('#auto-on');
  const confirm2 = await page.locator('#room-config-confirm').boundingBox();
  expect(confirm2).toBeTruthy();
  expect(confirm2!.y + confirm2!.height).toBeLessThanOrEqual(812 + 1);
  await assertMobileLayout(page, 'modale de salle (écrit + auto)');
  await page.click('#room-config-cancel');
  await expect(page.locator('#room-config-modal')).toBeHidden();
});

test('éditeur mobile : onglets, chat IA long, génération skipVerification et brouillon docké', async ({ page }) => {
  await loginHost(page);

  let releaseGenerate: () => void = () => {};
  const generateGate = new Promise<void>((resolve) => { releaseGenerate = resolve; });
  let generatePayload: Record<string, unknown> | null = null;
  await page.route('**/api/quizzes/generate', async (route) => {
    generatePayload = route.request().postDataJSON() as Record<string, unknown>;
    await generateGate;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        title: 'Quiz IA mobile',
        theme: 'Tubes 80',
        mode: 'theme',
        requestedCount: 2,
        count: 2,
        sources: { preview: 1, youtube: 1 },
        skipped: [],
        rounds: [
          {
            youtube: '', audioSource: 'preview', previewProvider: 'itunes', previewProviderId: '1',
            previewUrl: 'https://preview.test/a.wav', artworkUrl: 'https://preview.test/art.png',
            previewTitle: 'Bohemian Rhapsody', previewArtist: 'Queen',
            startSeconds: 0, durationSeconds: 15, question: 'Quel est ce morceau ?',
            options: ['Bohemian Rhapsody', 'ABBA', 'Toto', 'Europe'], correctIndex: 0,
            answerLabel: 'Queen — Bohemian Rhapsody',
          },
          {
            youtube: 'djV11Xbc914', audioSource: 'youtube', startSeconds: 0, durationSeconds: 15,
            question: 'Et celui-là ?', options: ['Take On Me', 'ABBA', 'Toto', 'Europe'],
            correctIndex: 0, answerLabel: 'a-ha — Take On Me',
          },
        ],
      }),
    });
  });
  await page.route('https://preview.test/**', (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1X1 }),
  );

  // Génération : case « Ne pas vérifier les extraits » et état de chargement.
  await page.click('#toggle-ai');
  await expect(page.locator('#ai-panel')).toBeVisible();
  await page.locator('#ai-skip-verify-row .ai-skip-verify__label').click();
  await expect(page.locator('#ai-skip-verify')).toBeChecked();
  await page.fill('#ai-theme', 'Tubes 80');
  await page.click('#run-ai-generate');
  await expect(page.locator('#run-ai-generate')).toBeDisabled();
  await expect(page.locator('#run-ai-generate')).toContainText('Génération');
  await expect(page.locator('#ai-status')).toContainText('sans vérifier les extraits');
  await expect(page.locator('#ai-panel')).toBeVisible();
  await assertMobileLayout(page, 'génération IA en cours');
  expect(generatePayload).toMatchObject({ theme: 'Tubes 80', skipVerification: true, mediaMode: 'audio' });
  releaseGenerate();

  // Brouillon ouvert dans l'éditeur, panneau docké compact avec en-tête
  // collant, toast de succès au-dessus de la savebar (sans chevauchement).
  await expect(page.locator('#builder')).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('#ai-panel')).toHaveClass(/ai-panel--result-docked/);
  await expect(page.locator('#quiz-title')).toHaveValue('Quiz IA mobile');
  const toast = page.locator('.toast');
  await expect(toast).toBeVisible();
  const toastBox = await toast.boundingBox();
  const savebarBox = await page.locator('#editor-savebar').boundingBox();
  const closeBox = await page.locator('#close-ai').boundingBox();
  expect(toastBox).toBeTruthy();
  expect(savebarBox).toBeTruthy();
  expect(closeBox).toBeTruthy();
  expect(toastBox!.y + toastBox!.height).toBeLessThanOrEqual(savebarBox!.y + 1);
  expect(closeBox!.y).toBeGreaterThanOrEqual(0);
  expect(closeBox!.y + closeBox!.height).toBeLessThanOrEqual(812 + 1);
  const toastRadius = await toast.evaluate((el) => getComputedStyle(el).borderRadius);
  expect(toastRadius).not.toBe('999px');
  await assertMobileLayout(page, 'éditeur mobile (brouillon IA docké)');
  await page.click('#close-ai');
  await expect(page.locator('#ai-panel')).toBeHidden();

  // Onglets ARIA : une seule pane visible, état conservé.
  await expect(page.locator('#tab-edit')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#pane-edit')).toBeVisible();
  await page.click('#tab-rounds');
  await expect(page.locator('#tab-rounds')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#pane-rounds')).toBeVisible();
  await expect(page.locator('#pane-edit')).toBeHidden();
  await expect(page.locator('#builder-draft-note')).toContainText('2 manches générées');
  await assertMobileLayout(page, 'éditeur mobile (onglet Manches)');

  await page.click('#tab-chat');
  await expect(page.locator('#ai-chat')).toBeVisible();
  await expect(page.locator('#pane-edit')).toBeHidden();
  await assertMobileLayout(page, 'éditeur mobile (onglet Assistant)');

  // Chat IA : réponse très longue sans débordement ni cible cassée.
  await page.route('**/api/quizzes/ai-chat', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        reply: 'Réponse très longue pour vérifier le retour à la ligne automatique dans la bulle mobile sans provoquer de débordement horizontal. '.repeat(4),
        title: 'Quiz IA mobile', theme: '', rounds: [], count: 0, changed: false,
        sources: { preview: 0, youtube: 0 },
        applied: { added: 0, removed: 0, replaced: 0, updated: 0, moved: 0, titleChanged: false, operations: 0 },
        skipped: [],
      }),
    }),
  );
  await page.fill('#ai-chat-input', 'Une demande très longue '.repeat(10));
  await page.click('#ai-chat-send');
  await expect(page.locator('.ai-chat__bubble--assistant')).toBeVisible({ timeout: 10_000 });
  await assertMobileLayout(page, 'éditeur mobile (chat long)');
  // Retour à l'édition : le brouillon n'a pas été perdu.
  await page.click('#tab-edit');
  await expect(page.locator('#quiz-title')).toHaveValue('Quiz IA mobile');
  await expect(page.locator('#pane-edit')).toBeVisible();
});

test('partie mobile 375×812 : lobby, manche QCM, résultats et fin de partie', async ({ page, context }) => {
  await loginHost(page);
  const title = `Quiz QCM mobile ${Date.now()}`;
  const created = await page.request.post('/api/quizzes', { data: { title, rounds: [QCM_ROUND] } });
  expect(created.status()).toBe(201);
  await page.reload();
  await expect(page.locator('#screen-home')).toHaveClass(/screen--active/);
  const item = page.locator('.quiz-item', { hasText: title });
  await expect(item).toBeVisible();
  await item.locator('.quiz-item__open').click();
  await expect(page.locator('#room-config-modal')).toBeVisible();
  await page.click('#reveal-manual');
  await page.click('#room-config-confirm');
  await expect(page.locator('#screen-lobby')).toHaveClass(/screen--active/);
  await assertMobileLayout(page, 'lobby hôte');
  const code = (await page.locator('#lobby-code').textContent())?.trim() ?? '';

  const player = await context.newPage();
  await blockYouTube(player);
  await player.setViewportSize({ width: 375, height: 812 });
  await player.goto(`/join?code=${code}`);
  await expect(player.locator('#screen-join')).toHaveClass(/screen--active/);
  await assertMobileLayout(player, 'connexion joueur');
  await player.fill('#join-pseudo', 'Alice');
  await player.click('#join-btn');
  await expect(player.locator('#screen-wait')).toHaveClass(/screen--active/);
  await assertMobileLayout(player, 'salle d’attente joueur');
  await expect(page.locator('#player-count')).toHaveText('1');

  await page.click('#start-game');
  await expect(page.locator('#screen-round')).toHaveClass(/screen--active/);
  await assertMobileLayout(page, 'manche hôte');
  await expect(player.locator('#screen-question')).toHaveClass(/screen--active/, { timeout: 20_000 });
  await expect(player.locator('#q-options .option')).toHaveCount(4);
  await assertMobileLayout(player, 'question QCM joueur');
  const optionBox = await player.locator('#q-options .option').first().boundingBox();
  expect(optionBox!.height).toBeGreaterThanOrEqual(56);
  await player.locator('#q-options .option').first().click();
  await expect(player.locator('#q-status')).toContainText(/Verrouillée|Réponse/i);

  await page.waitForFunction(() => !document.querySelector('.countdown-overlay'), null, { timeout: 15_000 });
  await page.click('#reveal-answer');
  await expect(page.locator('#screen-result')).toHaveClass(/screen--active/);
  await assertMobileLayout(page, 'résultat hôte');
  await expect(player.locator('#screen-feedback')).toHaveClass(/screen--active/);
  await assertMobileLayout(player, 'feedback joueur');

  await page.click('#end-game');
  await expect(page.locator('#screen-ended')).toHaveClass(/screen--active/);
  await expect(player.locator('#screen-final')).toHaveClass(/screen--active/, { timeout: 10_000 });
  await page.waitForTimeout(400);
  await assertMobileLayout(page, 'fin de partie hôte');
  await assertMobileLayout(player, 'fin de partie joueur');
  // Score final sur une seule ligne (pas de retour à la ligne du nombre).
  const points = player.locator('#final-score .final-score__points');
  const pointsBox = await points.boundingBox();
  expect(pointsBox).toBeTruthy();
  const lineHeight = await points.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
  expect(pointsBox!.height).toBeLessThanOrEqual(lineHeight * 1.6);
  const finalOverflow = await player.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(finalOverflow).toBeLessThanOrEqual(0);
});

test('mobile 320×568 : accueil, panneau IA, éditeur et modale sans débordement', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await loginHost(page);

  await expect(page.locator('.quiz-item', { hasText: seededQuizTitle })).toBeVisible();
  await assertMobileLayout(page, 'accueil 320');

  await page.click('#toggle-ai');
  await expect(page.locator('#ai-panel')).toBeVisible();
  await assertMobileLayout(page, 'panneau IA 320');
  await page.click('#close-ai');

  await page.locator('.quiz-item', { hasText: seededQuizTitle }).locator('.quiz-item__open').click();
  await expect(page.locator('#room-config-modal')).toBeVisible();
  await page.waitForTimeout(250);
  const confirm = await page.locator('#room-config-confirm').boundingBox();
  expect(confirm!.y + confirm!.height).toBeLessThanOrEqual(568 + 1);
  await assertMobileLayout(page, 'modale de salle 320');
  await page.click('#room-config-cancel');

  await page.click('#toggle-builder');
  await expect(page.locator('#builder')).toBeVisible();
  await expect(page.locator('#pane-edit')).toBeVisible();
  await assertMobileLayout(page, 'éditeur 320 (Édition)');
  await page.click('#tab-rounds');
  await assertMobileLayout(page, 'éditeur 320 (Manches)');
  await page.click('#tab-chat');
  await assertMobileLayout(page, 'éditeur 320 (Assistant)');
  await page.click('#tab-edit');
  await page.click('#mobile-back');
  await expect(page.locator('#builder')).toBeHidden();
});
