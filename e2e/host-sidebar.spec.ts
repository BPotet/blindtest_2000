import { test, expect, request as playwrightRequest, type BrowserContext, type Page } from '@playwright/test';

// Sidebar hôte persistante (desktop ≥ 1024 px) et drawer mobile accessible
// (< 1024 px) : navigation, état actif, focus, Échap, fond, cibles 44 px.

let hostCookies: Awaited<ReturnType<BrowserContext['cookies']>> = [];
test.beforeAll(async () => {
  const port = process.env.E2E_PORT || '3210';
  const ctx = await playwrightRequest.newContext({ baseURL: `http://localhost:${port}` });
  const res = await ctx.post('/api/login', { data: { username: 'admin', password: 'admin' } });
  expect(res.ok()).toBeTruthy();
  hostCookies = (await ctx.storageState()).cookies;
  await ctx.dispose();
});

async function blockYouTube(page: Page): Promise<void> {
  await page.route(/youtube\.com|googlevideo\.com|ytimg\.com/, (r) => r.abort());
}

async function mockMe(page: Page, opts: { youtubeImport?: boolean; aiGeneration?: boolean } = {}): Promise<void> {
  const body = {
    username: 'admin',
    youtubeImport: !!opts.youtubeImport,
    aiGeneration: !!opts.aiGeneration,
  };
  await page.route('**/api/me', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(body),
  }));
}

async function loginHost(
  page: Page,
  opts: { youtubeImport?: boolean; aiGeneration?: boolean } = {},
): Promise<void> {
  await blockYouTube(page);
  await page.context().addCookies(hostCookies);
  await mockMe(page, opts);
  await page.goto('/');
  await expect(page.locator('#screen-home')).toHaveClass(/screen--active/);
}

async function expectNoOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => (
    document.documentElement.scrollWidth - document.documentElement.clientWidth
  ));
  expect(overflow).toBeLessThanOrEqual(0);
}

// La sidebar desktop est à gauche et le contenu principal commence après elle.
async function expectDesktopShell(page: Page, screenId: string): Promise<void> {
  await expect(page.locator(`#${screenId}`)).toHaveClass(/screen--active/);
  const sidebar = page.locator('#host-sidebar');
  await expect(sidebar).toBeVisible();
  const sidebarBox = await sidebar.boundingBox();
  const mainBox = await page.locator('#host-main').boundingBox();
  expect(sidebarBox && mainBox).toBeTruthy();
  expect(mainBox!.x).toBeGreaterThanOrEqual(sidebarBox!.x + sidebarBox!.width - 1);
  await expectNoOverflow(page);
}

test('sidebar desktop : landmarks, contrôle unique, navigation active et partie complète', async ({ page, context }) => {
  await page.setViewportSize({ width: 1280, height: 720 });

  // Écran de connexion : la coque hôte (sidebar, top bar, fond) reste masquée.
  await blockYouTube(page);
  await page.goto('/');
  await expect(page.locator('#screen-login')).toHaveClass(/screen--active/);
  await expect(page.locator('#host-sidebar')).toBeHidden();
  await expect(page.locator('.host-mobilebar')).toBeHidden();

  await loginHost(page);

  const sidebar = page.locator('#host-sidebar');
  await expect(sidebar).toBeVisible();
  const box = await sidebar.boundingBox();
  expect(box).toBeTruthy();
  expect(box!.x).toBeLessThanOrEqual(1);
  expect(box!.width).toBeGreaterThanOrEqual(220);
  expect(box!.width).toBeLessThanOrEqual(260);
  expect(box!.height).toBeGreaterThanOrEqual(700);
  expect(await sidebar.evaluate((el) => getComputedStyle(el).position)).toBe('sticky');
  expect(await sidebar.evaluate((el) => getComputedStyle(el).overflowY)).toBe('auto');

  // Landmarks explicites et marque compacte.
  await expect(page.getByRole('complementary', { name: /Navigation de l'espace hôte/ })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Navigation principale' })).toBeVisible();
  await expect(page.locator('main#host-main')).toBeVisible();
  await expect(sidebar.locator('.brand__logo')).toHaveText('Blindtest 2000');
  await expect(sidebar.locator('.brand__tag')).toHaveText("Écran de l'hôte");
  await expect(page.locator('#host-sidebar-close')).toBeHidden();

  // Une seule source de vérité par contrôle (aucun doublon d'ID).
  for (const id of [
    '#mute-btn', '#theme-toggle', '#help-btn', '#open-present', '#host-account',
    '#host-avatar', '#host-user', '#logout-btn', '#nav-home', '#nav-new-quiz',
    '#nav-ai', '#nav-import', '#ai-panel', '#builder-draft-note', '#new-quiz',
    '#screen-home',
  ]) {
    await expect(page.locator(id), id).toHaveCount(1);
  }
  await expect(page.locator('#host-account')).toBeVisible();
  await expect(page.locator('#host-user')).toHaveText('admin');
  await expect(page.locator('#host-avatar')).toHaveText('A');
  await expect(page.locator('#open-present')).toBeVisible();
  await expect(page.locator('.header-tool__label')).toHaveText(['Son', 'Thème', 'Aide']);

  // Nav : Accueil actif par défaut ; IA et import indisponibles (mock disponibilité).
  await expect(page.locator('#nav-home')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#nav-new-quiz')).not.toHaveAttribute('aria-current');
  await expect(page.locator('#nav-ai')).not.toHaveAttribute('aria-current');
  await expect(page.locator('#nav-ai-badge')).toHaveText('Indisponible');
  await expect(page.locator('#nav-import-badge')).toHaveText('Indisponible');
  await expect(page.locator('#nav-import')).toBeDisabled();
  await expectNoOverflow(page);

  // IA (panneau consultable même indisponible) puis Nouveau quiz : état actif suivi.
  await page.click('#nav-ai');
  await expect(page.locator('#ai-panel')).toBeVisible();
  await expect(page.locator('#nav-ai')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#nav-home')).not.toHaveAttribute('aria-current');
  await page.click('#nav-new-quiz');
  await expect(page.locator('#builder')).toBeVisible();
  await expect(page.locator('#ai-panel')).toBeHidden();
  await expect(page.locator('#nav-new-quiz')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#nav-ai')).not.toHaveAttribute('aria-current');

  // Création rapide toujours fonctionnelle depuis le constructeur.
  const title = `Sidebar quiz ${Date.now()}`;
  await page.fill('#quiz-title', title);
  const block = page.locator('.builder-round').first();
  await block.locator('.r-opt').nth(0).fill('Alpha');
  await block.locator('.r-opt').nth(1).fill('Beta');
  await page.click('#save-quiz');
  await expect(page.locator('#toast')).toHaveClass(/toast--success/);
  await expect(page.locator('#builder')).toBeHidden();
  await expect(page.locator('#nav-home')).toHaveAttribute('aria-current', 'page');

  await page.locator('#quiz-list').getByText(title).waitFor();
  await expect(page.locator('#nav-home')).toHaveAttribute('aria-current', 'page');

  // Ouvre une salle avec ce quiz, un joueur rejoint : la sidebar reste visible
  // et ne chevauche pas le contenu sur lobby, manche, résultat et fin de partie.
  const item = page.locator('.quiz-item', { hasText: title });
  await item.locator('button', { hasText: 'Ouvrir une salle' }).click();
  await expect(page.locator('#room-config-modal')).toBeVisible();
  await page.click('#room-config-confirm');
  await expect(page.locator('#screen-lobby')).toHaveClass(/screen--active/);
  await expectDesktopShell(page, 'screen-lobby');
  await expect(page.locator('.nav-item[aria-current]')).toHaveCount(0);
  const code = (await page.locator('#lobby-code').textContent())?.trim() ?? '';
  expect(code.length).toBeGreaterThan(0);

  const player = await context.newPage();
  await blockYouTube(player);
  await player.setViewportSize({ width: 375, height: 812 });
  await player.goto(`/join?code=${code}`);
  await player.fill('#join-pseudo', 'Alice');
  await player.click('#join-btn');
  await expect(player.locator('#screen-wait')).toHaveClass(/screen--active/);
  await expect(page.locator('#player-count')).toHaveText('1');

  await page.click('#start-game');
  await expect(page.locator('#screen-round')).toHaveClass(/screen--active/);
  // Attend la fin du décompte 3·2·1 avant de mesurer la manche.
  const countdown = page.locator('.countdown-overlay');
  await countdown.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
  await countdown.waitFor({ state: 'detached', timeout: 10000 });
  await expectDesktopShell(page, 'screen-round');
  await expect(page.locator('.nav-item[aria-current]')).toHaveCount(0);
  const railBox = await page.locator('.host-rail').boundingBox();
  const stageBox = await page.locator('.host-stage').boundingBox();
  expect(railBox && stageBox).toBeTruthy();
  expect(railBox!.width).toBeGreaterThanOrEqual(300);
  expect(railBox!.width).toBeLessThanOrEqual(340);
  expect(railBox!.x).toBeGreaterThan(stageBox!.x + stageBox!.width - 1);

  await expect(player.locator('#screen-question')).toHaveClass(/screen--active/);
  await player.locator('#q-options .option').first().click();
  await page.click('#reveal-answer');
  await expectDesktopShell(page, 'screen-result');
  await expect(page.locator('.nav-item[aria-current]')).toHaveCount(0);

  await page.click('#end-game');
  await expectDesktopShell(page, 'screen-ended');
  await expect(page.locator('.nav-item[aria-current]')).toHaveCount(0);

  // Retour à l'accueil depuis la sidebar en fin de partie.
  await page.click('#nav-home');
  await expect(page.locator('#screen-home')).toHaveClass(/screen--active/);
  await expect(page.locator('#nav-home')).toHaveAttribute('aria-current', 'page');
  await player.close();
});

test('drawer mobile : masqué par défaut, piège de focus, Échap, fond, cibles et mouvement réduit', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await loginHost(page);

  const sidebar = page.locator('#host-sidebar');
  const menuBtn = page.locator('#host-menu-btn');
  const backdrop = page.locator('#host-sidebar-backdrop');
  await expect(sidebar).toBeHidden();
  await expect(backdrop).toBeHidden();
  await expect(menuBtn).toBeVisible();
  await expect(menuBtn).toHaveAttribute('aria-controls', 'host-sidebar');
  await expect(menuBtn).toHaveAttribute('aria-expanded', 'false');
  const menuBox = await menuBtn.boundingBox();
  expect(menuBox).toBeTruthy();
  expect(menuBox!.width).toBeGreaterThanOrEqual(44);
  expect(menuBox!.height).toBeGreaterThanOrEqual(44);
  const barBox = await page.locator('.host-mobilebar').boundingBox();
  expect(barBox).toBeTruthy();
  expect(barBox!.height).toBeGreaterThanOrEqual(44);
  await expect(page.locator('.host-mobilebar .brand__logo')).toHaveText('Blindtest 2000');
  await expectNoOverflow(page);

  // Ouverture : fond visible, focus placé dans le drawer, aria-expanded mis à jour.
  await menuBtn.click();
  await expect(menuBtn).toHaveAttribute('aria-expanded', 'true');
  await expect(sidebar).toBeVisible();
  await expect(backdrop).toBeVisible();
  await expect(page.locator('#host-sidebar-close')).toBeFocused();
  await expect(page.locator('body')).toHaveClass(/host-drawer-open/);

  // Toutes les cibles tactiles du drawer font au moins 44 px.
  const targets = await sidebar.locator('button:not([disabled])').evaluateAll((els) => (
    els.filter((el) => el.getClientRects().length > 0).map((el) => {
      const r = el.getBoundingClientRect();
      return { id: el.id, w: r.width, h: r.height };
    })
  ));
  expect(targets.length).toBeGreaterThanOrEqual(8);
  for (const t of targets) {
    expect(t.w, `${t.id} largeur`).toBeGreaterThanOrEqual(44);
    expect(t.h, `${t.id} hauteur`).toBeGreaterThanOrEqual(44);
  }

  // Piège de focus : Maj+Tab depuis le premier élément boucle vers le dernier,
  // Tab depuis le dernier revient au premier.
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('#logout-btn')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('#host-sidebar-close')).toBeFocused();

  // Échap ferme et restitue le focus au bouton menu.
  await page.keyboard.press('Escape');
  await expect(menuBtn).toHaveAttribute('aria-expanded', 'false');
  await expect(sidebar).toBeHidden();
  await expect(backdrop).toBeHidden();
  await expect(menuBtn).toBeFocused();
  await expect(page.locator('body')).not.toHaveClass(/host-drawer-open/);

  // Clic sur le fond (hors drawer) ferme et restitue le focus.
  await menuBtn.click();
  await expect(sidebar).toBeVisible();
  await page.mouse.click(350, 400);
  await expect(menuBtn).toHaveAttribute('aria-expanded', 'false');
  await expect(sidebar).toBeHidden();
  await expect(menuBtn).toBeFocused();

  // Bouton ✕ du drawer.
  await menuBtn.click();
  await expect(page.locator('#host-sidebar-close')).toBeFocused();
  await page.click('#host-sidebar-close');
  await expect(sidebar).toBeHidden();
  await expect(menuBtn).toBeFocused();

  // Action de navigation : le drawer se ferme et l'entrée active se met à jour.
  await menuBtn.click();
  await page.click('#nav-ai');
  await expect(sidebar).toBeHidden();
  await expect(page.locator('#ai-panel')).toBeVisible();
  await expect(page.locator('#nav-ai')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#nav-home')).not.toHaveAttribute('aria-current');

  await menuBtn.click();
  await page.click('#nav-home');
  await expect(sidebar).toBeHidden();
  await expect(page.locator('#ai-panel')).toBeHidden();
  await expect(page.locator('#nav-home')).toHaveAttribute('aria-current', 'page');

  // Aide depuis le drawer : ferme le menu puis ouvre la modale au-dessus.
  await menuBtn.click();
  await page.click('#help-btn');
  await expect(sidebar).toBeHidden();
  await expect(page.locator('#help-modal')).toBeVisible();
  await expect(page.locator('#help-close')).toBeFocused();
  const zIndexes = await page.evaluate(() => ({
    modal: Number(getComputedStyle(document.querySelector('#help-modal') as Element).zIndex),
    sidebar: Number(getComputedStyle(document.querySelector('#host-sidebar') as Element).zIndex),
  }));
  expect(zIndexes.modal).toBeGreaterThan(zIndexes.sidebar);
  await page.keyboard.press('Escape');
  await expect(page.locator('#help-modal')).toBeHidden();
  await expect(menuBtn).toBeFocused();

  // Mouvement réduit : les transitions du drawer et du fond sont neutralisées.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await menuBtn.click();
  await expect(sidebar).toBeVisible();
  const durations = await page.evaluate(() => {
    const sidebarEl = document.querySelector('#host-sidebar') as Element;
    const backdropEl = document.querySelector('#host-sidebar-backdrop') as Element;
    return [sidebarEl, backdropEl].map((el) => (
      getComputedStyle(el).transitionDuration.split(',').map((d) => parseFloat(d))
    ));
  });
  for (const list of durations) {
    for (const d of list) expect(d).toBeLessThan(0.01);
  }
  await page.keyboard.press('Escape');
  await expect(sidebar).toBeHidden();
  await expectNoOverflow(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
});

test('sidebar : pleine largeur sur grand écran (1920×1080 et 2560×1440)', async ({ page }) => {
  for (const viewport of [
    { width: 1920, height: 1080 },
    { width: 2560, height: 1440 },
  ]) {
    await page.setViewportSize(viewport);
    await page.context().clearCookies();

    // Écran de connexion : la carte reste centrée et compacte, pas étirée.
    await blockYouTube(page);
    await page.goto('/');
    await expect(page.locator('#screen-login')).toHaveClass(/screen--active/);
    const loginCard = await page.locator('#screen-login .card').boundingBox();
    expect(loginCard).toBeTruthy();
    expect(loginCard!.width).toBeLessThanOrEqual(480);
    const loginCenter = loginCard!.x + loginCard!.width / 2;
    expect(Math.abs(loginCenter - viewport.width / 2)).toBeLessThanOrEqual(2);
    await expectNoOverflow(page);

    await loginHost(page);

    // La coque hôte occupe toute la fenêtre et la sidebar est collée au bord gauche.
    const sidebar = page.locator('#host-sidebar');
    await expect(sidebar).toBeVisible();
    const shellBox = await page.locator('#host-shell').boundingBox();
    const sidebarBox = await sidebar.boundingBox();
    const mainBox = await page.locator('#host-main').boundingBox();
    expect(shellBox && sidebarBox && mainBox).toBeTruthy();
    expect(shellBox!.x).toBeLessThanOrEqual(1);
    expect(Math.abs(shellBox!.width - viewport.width)).toBeLessThanOrEqual(1);
    expect(sidebarBox!.x).toBeLessThanOrEqual(1);
    expect(sidebarBox!.width).toBeGreaterThanOrEqual(220);
    expect(sidebarBox!.width).toBeLessThanOrEqual(260);
    expect(mainBox!.x).toBeGreaterThanOrEqual(sidebarBox!.x + sidebarBox!.width - 1);
    expect(mainBox!.x + mainBox!.width).toBeGreaterThanOrEqual(viewport.width - 1);
    expect(mainBox!.width).toBeGreaterThan(viewport.width - 280);
    await expectNoOverflow(page);

    // Les écrans clés restent sans débordement horizontal sur ultra-large.
    await page.click('#nav-new-quiz');
    await expect(page.locator('#builder')).toBeVisible();
    await expectNoOverflow(page);
    await page.click('#nav-ai');
    await expect(page.locator('#ai-panel')).toBeVisible();
    await expectNoOverflow(page);
    await page.click('#nav-home');
    await expect(page.locator('#screen-home')).toHaveClass(/screen--active/);
    await expectNoOverflow(page);
  }
});

test('sidebar : IA et import disponibles (pas de badge, panneaux pilotés)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await loginHost(page, { youtubeImport: true, aiGeneration: true });

  await expect(page.locator('#nav-ai-badge')).toBeHidden();
  await expect(page.locator('#nav-import-badge')).toBeHidden();
  await expect(page.locator('#nav-import')).toBeEnabled();

  await page.click('#nav-import');
  await expect(page.locator('#import-panel')).toBeVisible();
  await expect(page.locator('#nav-import')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#nav-home')).not.toHaveAttribute('aria-current');

  await page.click('#nav-ai');
  await expect(page.locator('#ai-panel')).toBeVisible();
  await expect(page.locator('#import-panel')).toBeHidden();
  await expect(page.locator('#nav-ai')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#nav-import')).not.toHaveAttribute('aria-current');

  await page.click('#nav-home');
  await expect(page.locator('#ai-panel')).toBeHidden();
  await expect(page.locator('#import-panel')).toBeHidden();
  await expect(page.locator('#nav-home')).toHaveAttribute('aria-current', 'page');
  await expectNoOverflow(page);
});
