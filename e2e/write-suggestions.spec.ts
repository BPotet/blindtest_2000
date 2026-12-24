import { test, expect, request as playwrightRequest, type BrowserContext, type Page } from '@playwright/test';

// Autocomplétion du mode écrit (desktop + mobile 375×812). Les appels catalogue
// sont mockés : aucun réseau externe, et on vérifie qu'aucune requête ne porte
// de code de salle / réponse de manche (l'endpoint ne reçoit que q + field).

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

async function loginHost(page: Page): Promise<void> {
  await blockYouTube(page);
  await page.context().addCookies(hostCookies);
  await page.goto('/');
  await expect(page.locator('#screen-home')).toHaveClass(/screen--active/);
}

const WRITE_ROUND = () => ({
  youtube: '',
  startSeconds: 0,
  durationSeconds: 30,
  question: 'Quel est ce morceau ?',
  options: ['La vie en rose', 'Non, je ne regrette rien', 'La Bohème', 'Sous le ciel de Paris'],
  correctIndex: 0,
  answerLabel: 'Édith Piaf — La vie en rose',
  previewTitle: 'La vie en rose',
  previewArtist: 'Édith Piaf',
});

async function createQuiz(page: Page, title: string): Promise<void> {
  const res = await page.request.post('/api/quizzes', {
    data: { title, rounds: [WRITE_ROUND()] },
  });
  expect(res.status()).toBe(201);
}

async function startWriteRoom(page: Page, title: string): Promise<string> {
  await page.reload();
  const item = page.locator('.quiz-item', { hasText: title });
  await expect(item).toBeVisible();
  await item.locator('button', { hasText: 'Ouvrir une salle' }).click();
  await expect(page.locator('#room-config-modal')).toBeVisible();
  await page.click('#answer-write');
  await page.click('#room-config-confirm');
  await expect(page.locator('#screen-lobby')).toHaveClass(/screen--active/);
  return (await page.locator('#lobby-code').textContent())?.trim() ?? '';
}

async function joinPlayer(
  page: Page,
  code: string,
  opts: { mobile?: boolean; context?: BrowserContext } = {},
): Promise<{ player: Page; requests: Array<{ q: string; field: string; raw: string }>; errors: string[] }> {
  const player = opts.context ? await opts.context.newPage() : await page.context().newPage();
  if (opts.mobile && !opts.context) await player.setViewportSize({ width: 375, height: 812 });
  await blockYouTube(player);
  const requests: Array<{ q: string; field: string; raw: string }> = [];
  const errors: string[] = [];
  player.on('pageerror', (e) => errors.push(e.message));
  await player.route('**/api/write/suggestions**', async (route) => {
    const url = new URL(route.request().url());
    const q = url.searchParams.get('q') || '';
    const field = url.searchParams.get('field') || '';
    requests.push({ q, field, raw: route.request().url() });
    const norm = q.toLowerCase();
    if (norm.includes('erreur')) {
      await route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'suggestions_unavailable', suggestions: [] }) });
      return;
    }
    let suggestions: Array<Record<string, string>> = [];
    if (field === 'artist' && norm.startsWith('daft')) {
      suggestions = [
        { value: 'Daft Punk' },
        { value: 'Daft Punk & Pharrell Williams' },
      ];
    } else if (field === 'artist' && norm.startsWith('edith')) {
      suggestions = [{ value: 'Édith Piaf' }];
    } else if (field === 'title' && norm.startsWith('one more')) {
      suggestions = [
        { value: 'One More Time', artist: 'Daft Punk' },
        { value: 'One More Time (Live)', artist: 'Daft Punk' },
      ];
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ suggestions }),
    });
  });
  await player.goto(`/join?code=${code}`);
  await player.fill('#join-pseudo', 'Alice');
  await player.click('#join-btn');
  await expect(player.locator('#screen-wait')).toHaveClass(/screen--active/);
  await page.click('#start-game');
  await expect(player.locator('#q-write-form')).toBeVisible({ timeout: 20_000 });
  return { player, requests, errors };
}

test('desktop : suggestions artiste/titre, clavier, clic, Échap, erreur discrète et validation libre', async ({ page }) => {
  await loginHost(page);
  const title = `Quiz écrit suggestions desktop ${Date.now()}`;
  await createQuiz(page, title);
  const code = await startWriteRoom(page, title);
  const { player, requests, errors } = await joinPlayer(page, code);

  // Aucune réponse de la manche n'est exposée dans le DOM avant la révélation.
  const before = await player.locator('#screen-question').innerText();
  expect(before).not.toContain('La vie en rose');
  expect(before).not.toContain('Édith Piaf');
  expect(before).not.toContain('Édith Piaf — La vie en rose');

  // Attributs ARIA combobox sur le champ artiste.
  const artist = player.locator('#q-write-artist');
  await expect(artist).toHaveAttribute('role', 'combobox');
  await expect(artist).toHaveAttribute('aria-autocomplete', 'list');
  await expect(artist).toHaveAttribute('aria-controls', 'q-write-artist-list');
  await expect(artist).toHaveAttribute('aria-expanded', 'false');

  // 1 caractère : aucune requête, aucune liste.
  await artist.fill('D');
  await player.waitForTimeout(450);
  expect(requests).toHaveLength(0);
  await expect(player.locator('#q-write-artist-panel')).toBeHidden();

  // Debounce : une frappe rapide "Daft" ne déclenche qu'une seule requête.
  await artist.fill('');
  await artist.pressSequentially('Daft', { delay: 30 });
  await expect(player.locator('#q-write-artist-panel')).toBeVisible();
  const artistOptions = player.locator('#q-write-artist-list .write-suggest__option');
  await expect(artistOptions).toHaveCount(2);
  await expect(artistOptions.first()).toContainText('Daft Punk');
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ q: 'Daft', field: 'artist' });
  expect(requests[0].raw).not.toContain('code=');
  await expect(artist).toHaveAttribute('aria-expanded', 'true');

  // Navigation clavier : flèches + Entrée sélectionnent sans soumettre.
  await artist.press('ArrowDown');
  await expect(artistOptions.first()).toHaveClass(/is-active/);
  await expect(artistOptions.first()).toHaveAttribute('aria-selected', 'true');
  await expect(artist).toHaveAttribute('aria-activedescendant', 'q-write-artist-list-opt-0');
  await artist.press('ArrowDown');
  await expect(artistOptions.nth(1)).toHaveClass(/is-active/);
  await expect(artist).toHaveAttribute('aria-activedescendant', 'q-write-artist-list-opt-1');
  await artist.press('ArrowUp');
  await expect(artistOptions.first()).toHaveClass(/is-active/);
  await artist.press('Enter');
  await expect(artist).toHaveValue('Daft Punk');
  await expect(player.locator('#q-write-artist-panel')).toBeHidden();
  await expect(artist).toHaveAttribute('aria-expanded', 'false');
  await expect(artist).not.toHaveAttribute('aria-activedescendant', /.+/);
  await expect(player.locator('#q-write-form')).toBeVisible();
  await expect(player.locator('#q-write-submit')).toBeEnabled();
  await expect(player.locator('#q-status')).not.toContainText('Réponse verrouillée');

  // Champ titre : sous-titre artiste, Échap ferme sans vider ni soumettre,
  // clic sur une option remplit sans soumettre.
  const titleInput = player.locator('#q-write-title');
  await titleInput.fill('One more');
  const titleOptions = player.locator('#q-write-title-list .write-suggest__option');
  await expect(titleOptions).toHaveCount(2);
  await expect(titleOptions.first()).toContainText('One More Time');
  await expect(titleOptions.first().locator('.write-suggest__sub')).toHaveText('Daft Punk');
  await titleInput.press('Escape');
  await expect(player.locator('#q-write-title-panel')).toBeHidden();
  await expect(titleInput).toHaveValue('One more');
  await expect(player.locator('#q-write-submit')).toBeEnabled();
  // Refocus : suggestions en cache réaffichées sans nouvelle requête.
  const titleRequestCount = requests.filter((r) => r.field === 'title').length;
  await titleInput.click();
  await expect(player.locator('#q-write-title-panel')).toBeVisible();
  expect(requests.filter((r) => r.field === 'title')).toHaveLength(titleRequestCount);
  await titleOptions.first().click();
  await expect(titleInput).toHaveValue('One More Time');
  await expect(player.locator('#q-write-title-panel')).toBeHidden();
  await expect(player.locator('#q-write-submit')).toBeEnabled();
  await expect(artist).toHaveValue('Daft Punk');

  // États vides et erreur discrets (aucune alerte, saisie libre intacte).
  await titleInput.fill('zz');
  await expect(player.locator('#q-write-title-panel')).toBeVisible();
  await expect(player.locator('#q-write-title-state')).toHaveText('Aucune suggestion');
  await titleInput.fill('erreur');
  await expect(player.locator('#q-write-title-state')).toHaveText('Suggestions indisponibles');
  await expect(player.locator('#q-write-form')).toBeVisible();

  // Saisie libre : on ignore les suggestions et on valide la bonne réponse.
  await artist.fill('edith piaf');
  await player.locator('#q-write-artist-panel').waitFor({ state: 'visible' });
  await artist.press('Escape');
  await titleInput.fill('La vie en rose (Remastered 2011)');
  await player.locator('#q-write-title-panel').waitFor({ state: 'visible' });
  await titleInput.press('Escape');
  await player.click('#q-write-submit');
  await expect(player.locator('#q-status')).toContainText('Réponse verrouillée');
  await expect(artist).toBeDisabled();
  await expect(page.locator('#answer-count')).toHaveText('1 / 1');

  await page.click('#reveal-answer');
  await expect(player.locator('#screen-feedback')).toHaveClass(/screen--active/);
  await expect(player.locator('#feedback-title')).toContainText('Bonne réponse');
  await expect(player.locator('#feedback-answer')).toHaveText('Édith Piaf — La vie en rose');
  expect(errors).toEqual([]);
});

test('mobile 375×812 : tap sur suggestion, cibles 44 px, zéro overflow, thème clair et erreur silencieuse', async ({ page, browser }) => {
  await loginHost(page);
  const title = `Quiz écrit suggestions mobile ${Date.now()}`;
  await createQuiz(page, title);
  const code = await startWriteRoom(page, title);
  const mobileContext = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    isMobile: true,
  });
  const { player, errors } = await joinPlayer(page, code, { mobile: true, context: mobileContext });

  const artistInput = player.locator('#q-write-artist');
  await artistInput.fill('Daft punk');
  await player.locator('#q-write-artist-panel').waitFor({ state: 'visible' });
  await artistInput.press('Escape');
  const titleInput = player.locator('#q-write-title');
  await titleInput.fill('One more');
  const panel = player.locator('#q-write-title-panel');
  await expect(panel).toBeVisible();
  const options = player.locator('#q-write-title-list .write-suggest__option');
  await expect(options).toHaveCount(2);

  const layout = await player.evaluate(() => {
    const input = document.querySelector('#q-write-title') as HTMLElement;
    const list = document.querySelector('#q-write-title-panel') as HTMLElement;
    const opts = [...document.querySelectorAll('#q-write-title-list .write-suggest__option')] as HTMLElement[];
    const rect = list.getBoundingClientRect();
    const doc = document.documentElement;
    return {
      overflow: Math.max(doc.scrollWidth - doc.clientWidth, document.body.scrollWidth - doc.clientWidth),
      inputFont: parseFloat(getComputedStyle(input).fontSize),
      optionHeights: opts.map((el) => el.getBoundingClientRect().height),
      panelLeft: rect.left,
      panelRight: rect.right,
      panelTop: rect.top,
      panelBottom: rect.bottom,
      viewportW: window.innerWidth,
      viewportH: window.innerHeight,
      role: input.getAttribute('role'),
    };
  });
  expect(layout.overflow).toBeLessThanOrEqual(0);
  expect(layout.inputFont).toBeGreaterThanOrEqual(16);
  expect(layout.role).toBe('combobox');
  for (const h of layout.optionHeights) expect(h).toBeGreaterThanOrEqual(44);
  expect(layout.panelLeft).toBeGreaterThanOrEqual(0);
  expect(layout.panelRight).toBeLessThanOrEqual(layout.viewportW + 1);
  expect(layout.panelTop).toBeGreaterThanOrEqual(0);
  expect(layout.panelBottom).toBeLessThanOrEqual(layout.viewportH + 1);

  // Tap tactile sur la suggestion : remplit le champ sans soumettre.
  await options.first().tap();
  await expect(titleInput).toHaveValue('One More Time');
  await expect(panel).toBeHidden();
  await expect(player.locator('#q-write-submit')).toBeEnabled();
  await expect(player.locator('#q-status')).not.toContainText('Réponse verrouillée');

  // Thème clair : toujours aucun débordement ni panneau hors écran.
  await player.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await titleInput.fill('One more');
  await expect(panel).toBeVisible();
  const lightLayout = await player.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    panelRight: document.querySelector('#q-write-title-panel')!.getBoundingClientRect().right,
    panelBottom: document.querySelector('#q-write-title-panel')!.getBoundingClientRect().bottom,
  }));
  expect(lightLayout.overflow).toBeLessThanOrEqual(0);
  expect(lightLayout.panelRight).toBeLessThanOrEqual(375 + 1);
  expect(lightLayout.panelBottom).toBeLessThanOrEqual(812 + 1);

  // Erreur catalogue : état discret, champ utilisable, pas de crash.
  await titleInput.fill('erreur');
  await expect(player.locator('#q-write-title-state')).toHaveText('Suggestions indisponibles');
  await expect(titleInput).toBeEnabled();
  await player.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  expect(errors).toEqual([]);
  await mobileContext.close();
});
