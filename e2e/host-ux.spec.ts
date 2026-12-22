import { test, expect, request as playwrightRequest, type BrowserContext, type Page } from '@playwright/test';

// Confort hôte / UX : thème clair-sombre, aide (onboarding) et duplication de
// quiz — validés dans un vrai navigateur (bout en bout pour la duplication).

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

async function loginHost(page: Page): Promise<void> {
  await page.route(/youtube\.com|googlevideo\.com|ytimg\.com/, (r) => r.abort());
  await page.context().addCookies(hostCookies);
  await page.goto('/');
  await expect(page.locator('#screen-home')).toHaveClass(/screen--active/);
}

test('bascule le thème clair/sombre et le mémorise', async ({ page }) => {
  await loginHost(page);
  // Défaut sombre.
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.click('#theme-toggle');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  // Persistance : après rechargement, le thème clair est conservé.
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.click('#theme-toggle');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('ouvre et ferme l\'aide (onboarding hôte)', async ({ page }) => {
  await loginHost(page);
  await expect(page.locator('#help-modal')).toBeHidden();
  await page.click('#help-btn');
  await expect(page.locator('#help-modal')).toBeVisible();
  await expect(page.locator('#help-modal')).toContainText('Comment lancer une partie');
  // La modale est un vrai dialogue, focus placé dedans à l'ouverture.
  await expect(page.locator('#help-modal')).toHaveAttribute('role', 'dialog');
  await expect(page.locator('#help-close')).toBeFocused();
  // Échap ferme la modale et restitue le focus au déclencheur.
  await page.keyboard.press('Escape');
  await expect(page.locator('#help-modal')).toBeHidden();
  await expect(page.locator('#help-btn')).toBeFocused();
  // Fermeture par le bouton toujours fonctionnelle.
  await page.click('#help-btn');
  await page.click('#help-close');
  await expect(page.locator('#help-modal')).toBeHidden();
});

test('conserve l\'indice visuel (image) lors de l\'édition puis de l\'enregistrement', async ({ page }) => {
  await loginHost(page);
  const image = 'https://example.com/indice.jpg';
  const create = await page.request.post('/api/quizzes', {
    data: {
      title: 'Quiz indice visuel',
      rounds: [{
        youtube: '',
        image,
        startSeconds: 0,
        durationSeconds: 20,
        question: 'Quel est ce morceau ?',
        options: ['A', 'B'],
        correctIndex: 0,
      }],
    },
  });
  expect(create.status()).toBe(201);
  const { id } = (await create.json()) as { id: string };

  await page.reload();
  const item = page.locator('.quiz-item', { hasText: 'Quiz indice visuel' });
  await item.locator('.quiz-menu__trigger').click();
  await item.locator('.quiz-menu__item', { hasText: 'Éditer' }).click();
  await expect(page.locator('#builder .r-img')).toHaveValue(image);

  await page.click('#save-quiz');
  await expect(page.locator('#toast')).toHaveClass(/toast--success/);
  const saved = (await (await page.request.get(`/api/quizzes/${id}`)).json()) as {
    rounds: Array<{ imageUrl?: string }>;
  };
  expect(saved.rounds[0].imageUrl).toBe(image);
});

test('duplique un quiz de démo en une copie éditable', async ({ page }) => {
  await loginHost(page);
  await page.locator('.quiz-item').first().waitFor({ state: 'visible' });
  // Aucune copie au départ.
  await expect(page.locator('.quiz-item__title', { hasText: '(copie)' })).toHaveCount(0);
  // Duplique un quiz de démo depuis son menu d'actions « ⋯ ».
  const demo = page.locator('.quiz-group--demo .quiz-item').first();
  await demo.locator('.quiz-menu__trigger').click();
  await demo.locator('.quiz-menu__item', { hasText: 'Dupliquer' }).click();
  // Retour de succès annoncé (toast vert, role=status).
  const toast = page.locator('#toast');
  await expect(toast).toHaveClass(/toast--success/);
  await expect(toast).toHaveAttribute('role', 'status');
  // Une copie perso apparaît et son menu propose Éditer.
  const copy = page.locator('.quiz-item', { hasText: '(copie)' });
  await expect(copy).toHaveCount(1);
  await expect(copy.locator('.quiz-kind--personal')).toBeVisible();
  await copy.locator('.quiz-menu__trigger').click();
  await expect(copy.locator('.quiz-menu__item', { hasText: 'Éditer' })).toBeVisible();
});

test('affiche un toast d\'erreur distinct quand le quiz est incomplet', async ({ page }) => {
  await loginHost(page);
  await page.click('#toggle-builder');
  await expect(page.locator('#toggle-builder')).toHaveAttribute('aria-expanded', 'true');
  await page.click('#save-quiz'); // titre vide
  const toast = page.locator('#toast');
  await expect(toast).toBeVisible();
  await expect(toast).toHaveClass(/toast--error/);
  await expect(toast).toHaveAttribute('role', 'alert');
  await expect(toast).toContainText('titre');
});
