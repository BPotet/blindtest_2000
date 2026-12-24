import { test, expect, request as playwrightRequest, type BrowserContext, type Page } from '@playwright/test';

// Retour terrain 36 : annulation de la partie depuis le lobby (hôte), départ
// sécurisé d'un joueur en salle d'attente, notification des joueurs et de
// l'écran public, invalidation du code/QR. Desktop + mobile 375×812.
// Un seul login API par fichier (limiteur /api/login partagé).

let hostCookies: Awaited<ReturnType<BrowserContext['cookies']>> = [];

test.beforeAll(async () => {
  const port = process.env.E2E_PORT || '3210';
  const ctx = await playwrightRequest.newContext({ baseURL: `http://localhost:${port}` });
  const res = await ctx.post('/api/login', { data: { username: 'admin', password: 'admin' } });
  expect(res.ok()).toBeTruthy();
  hostCookies = (await ctx.storageState()).cookies;
  await ctx.dispose();
});

const QCM_ROUND = {
  youtube: '',
  startSeconds: 0,
  durationSeconds: 5,
  question: 'Quel est ce morceau ?',
  options: ['Bohemian Rhapsody', 'We Will Rock You', "Don't Stop Me Now", 'Under Pressure'],
  correctIndex: 0,
  answerLabel: 'Queen — Bohemian Rhapsody',
};

async function blockYouTube(page: Page): Promise<void> {
  await page.route(/youtube\.com|googlevideo\.com|ytimg\.com/, (r) => r.abort());
}

async function loginHost(page: Page): Promise<void> {
  await blockYouTube(page);
  await page.context().addCookies(hostCookies);
  await page.goto('/');
  await expect(page.locator('#screen-home')).toHaveClass(/screen--active/);
}

async function seedQuiz(page: Page, title: string): Promise<void> {
  const res = await page.request.post('/api/quizzes', { data: { title, rounds: [QCM_ROUND] } });
  expect(res.status()).toBe(201);
}

async function openLobby(page: Page, title: string): Promise<string> {
  await page.reload();
  const item = page.locator('.quiz-item', { hasText: title });
  await expect(item).toBeVisible();
  await item.locator('.quiz-item__open').click();
  await expect(page.locator('#room-config-modal')).toBeVisible();
  await page.click('#room-config-confirm');
  await expect(page.locator('#screen-lobby')).toHaveClass(/screen--active/);
  return (await page.locator('#lobby-code').textContent())?.trim() ?? '';
}

async function joinRoom(player: Page, code: string, pseudo: string): Promise<void> {
  await blockYouTube(player);
  await player.goto(`/join?code=${code}`);
  await player.fill('#join-pseudo', pseudo);
  await player.click('#join-btn');
  await expect(player.locator('#screen-wait')).toHaveClass(/screen--active/);
}

function trackErrors(pages: Page[]): string[] {
  const errors: string[] = [];
  for (const p of pages) {
    p.on('pageerror', (e) => errors.push(`${p.url()} : ${e.message}`));
  }
  return errors;
}

// Vérifie l'absence de débordement horizontal et les cibles ≥ 44 px sur
// l'écran actif ou l'overlay modal ouvert, en 375×812.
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
    for (const el of scope.querySelectorAll('button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"]')) {
      if (!visible(el)) continue;
      if (!overlay && el.closest('.screen:not(.screen--active)')) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 43.5 || r.height < 43.5) small.push(`${describe(el)} ${Math.round(r.width)}×${Math.round(r.height)}`);
    }
    let dialogRect: { top: number; bottom: number; left: number; right: number } | null = null;
    if (overlay) {
      const modal = overlay.querySelector('.modal') as HTMLElement | null;
      if (modal) {
        const r = modal.getBoundingClientRect();
        dialogRect = { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
      }
    }
    return { overflow, small, dialogRect, vw: window.innerWidth, vh: window.innerHeight };
  });
  expect(metrics.overflow, `${label} : débordement horizontal`).toBeLessThanOrEqual(0);
  expect(metrics.small, `${label} : cibles tactiles < 44 px`).toEqual([]);
  if (metrics.dialogRect) {
    expect(metrics.dialogRect.left, `${label} : modale hors écran (gauche)`).toBeGreaterThanOrEqual(0);
    expect(metrics.dialogRect.right, `${label} : modale hors écran (droite)`).toBeLessThanOrEqual(metrics.vw);
    expect(metrics.dialogRect.top, `${label} : modale hors écran (haut)`).toBeGreaterThanOrEqual(0);
    expect(metrics.dialogRect.bottom, `${label} : modale hors écran (bas)`).toBeLessThanOrEqual(metrics.vh);
  }
}

test('desktop : l’hôte annule la partie depuis le lobby (confirmation, Échap, focus), joueurs et écran public prévenus', async ({ page, context }) => {
  const errors: string[] = [];
  await loginHost(page);
  const title = `Quiz annulation lobby ${Date.now()}`;
  await seedQuiz(page, title);
  const code = await openLobby(page, title);

  const present = await context.newPage();
  await blockYouTube(present);
  await present.setViewportSize({ width: 1280, height: 720 });
  await present.goto('/present');
  await expect(present.locator('#present-lobby')).toHaveClass(/screen--active/, { timeout: 5000 });

  const player = await context.newPage();
  await joinRoom(player, code, 'Alice');
  await expect(page.locator('#player-count')).toHaveText('1');
  errors.push(...trackErrors([page, present, player]));

  // Le bouton d'annulation est visible et explicite dans le lobby.
  const cancelBtn = page.locator('#cancel-lobby');
  await expect(cancelBtn).toBeVisible();
  await expect(cancelBtn).toContainText('Annuler la partie');
  await expect(page.locator('#screen-lobby .lobby-cancel__hint')).toContainText('les joueurs sont prévenus');

  // Confirmation : modale accessible, focus initial sur l'action sûre (Rester).
  await cancelBtn.click();
  const dialog = page.locator('#confirm-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[role="dialog"]')).toHaveAttribute('aria-modal', 'true');
  await expect(page.locator('#confirm-dialog-title')).toHaveText('Annuler la partie ?');
  await expect(page.locator('#confirm-dialog-message')).toContainText('définitivement');
  await expect(page.locator('#confirm-dialog-cancel')).toBeFocused();
  await expect(page.locator('#confirm-dialog-cancel')).toHaveText('Rester dans la salle');
  await expect(page.locator('#confirm-dialog-ok')).toHaveText('Oui, annuler la partie');
  const cancelBox = await page.locator('#confirm-dialog-cancel').boundingBox();
  const okBox = await page.locator('#confirm-dialog-ok').boundingBox();
  expect(cancelBox!.height).toBeGreaterThanOrEqual(44);
  expect(okBox!.height).toBeGreaterThanOrEqual(44);

  // Échap ferme sans rien casser : on reste au lobby, le joueur reste en attente.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#screen-lobby')).toHaveClass(/screen--active/);
  await expect(cancelBtn).toBeFocused();
  await expect(player.locator('#screen-wait')).toHaveClass(/screen--active/);

  // Confirmation réelle : la salle est fermée, l'hôte revient au menu.
  await cancelBtn.click();
  await page.click('#confirm-dialog-ok');
  await expect(page.locator('#screen-home')).toHaveClass(/screen--active/);
  await expect(page.locator('#screen-lobby')).not.toHaveClass(/screen--active/);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('bt_host'))).toBeNull();
  await expect(page.locator('#toast')).toContainText('annulé');

  // Écran public : état annulé honnête et lisible.
  await expect(present.locator('#present-idle')).toHaveClass(/screen--active/);
  await expect(present.locator('#present-idle-status')).toContainText("L'hôte a annulé la partie.");
  await expect(present.locator('#present-idle-status')).toHaveClass(/present-idle-status--cancelled/);
  await expect(present.locator('#present-lobby')).not.toHaveClass(/screen--active/);

  // Joueur : retour à l'écran de connexion avec message clair, état local nettoyé.
  await expect(player.locator('#screen-join')).toHaveClass(/screen--active/);
  await expect(player.locator('#screen-wait')).not.toHaveClass(/screen--active/);
  await expect(player.locator('#code-error')).toContainText("L'hôte a annulé la partie.");
  await expect.poll(() => player.evaluate(() => localStorage.getItem('bt_player'))).toBeNull();

  // Le code et le QR de la salle annulée ne fonctionnent plus.
  await player.fill('#join-code', code);
  await player.fill('#join-pseudo', 'Bob');
  await player.click('#join-btn');
  await expect(player.locator('#code-error')).toHaveText("Cette salle n'existe pas.");
  const api = await player.request.get(`/api/room/${code}`);
  expect(api.status()).toBe(404);
  const qr = await player.request.get(`/api/room/${code}/qr`);
  expect(qr.status()).toBe(404);

  // Recharger l'onglet hôte ne réouvre pas la salle fantôme.
  await page.reload();
  await expect(page.locator('#screen-home')).toHaveClass(/screen--active/);
  await expect(page.locator('#screen-lobby')).not.toHaveClass(/screen--active/);

  expect(errors).toEqual([]);
});

test('desktop : un joueur quitte la salle d’attente sans casser la salle, puis la partie se lance normalement', async ({ page, context }) => {
  await loginHost(page);
  const title = `Quiz départ lobby ${Date.now()}`;
  await seedQuiz(page, title);
  const code = await openLobby(page, title);

  const player = await context.newPage();
  await joinRoom(player, code, 'Alice');
  await expect(page.locator('#player-count')).toHaveText('1');

  const leaveBtn = player.locator('#wait-leave-btn');
  await expect(leaveBtn).toBeVisible();
  await expect(leaveBtn).toContainText("Quitter la salle d'attente");

  // Annulation dans la modale : on reste dans la salle.
  await leaveBtn.click();
  await expect(player.locator('#confirm-dialog-title')).toHaveText("Quitter la salle d'attente ?");
  await expect(player.locator('#confirm-dialog-cancel')).toBeFocused();
  await player.click('#confirm-dialog-cancel');
  await expect(player.locator('#confirm-dialog')).toHaveCount(0);
  await expect(player.locator('#screen-wait')).toHaveClass(/screen--active/);
  await expect(page.locator('#player-count')).toHaveText('1');

  // Départ confirmé : le joueur revient à l'accueil, l'hôte garde sa salle ouverte.
  await leaveBtn.click();
  await player.click('#confirm-dialog-ok');
  await expect(player.locator('#screen-join')).toHaveClass(/screen--active/);
  await expect(player.locator('#screen-wait')).not.toHaveClass(/screen--active/);
  await expect.poll(() => player.evaluate(() => localStorage.getItem('bt_player'))).toBeNull();
  await expect(player.locator('#toast')).toContainText("quitté la salle d'attente");
  await expect(page.locator('#player-count')).toHaveText('0');
  await expect(page.locator('#screen-lobby')).toHaveClass(/screen--active/);
  await expect(page.locator('#lobby-code')).toHaveText(code);
  const api = await page.request.get(`/api/room/${code}`);
  expect(api.status()).toBe(200);
  expect((await api.json()).playerCount).toBe(0);

  // Le joueur peut revenir, et le lancement normal de la partie n'est pas régressé.
  await player.fill('#join-code', code);
  await player.fill('#join-pseudo', 'Alice');
  await player.click('#join-btn');
  await expect(player.locator('#screen-wait')).toHaveClass(/screen--active/);
  await expect(page.locator('#player-count')).toHaveText('1');

  await page.click('#start-game');
  await expect(page.locator('#screen-round')).toHaveClass(/screen--active/);
  await expect(player.locator('#screen-question')).toHaveClass(/screen--active/, { timeout: 20_000 });
  // Pendant une manche, le bouton quitter n'est plus proposé.
  await expect(player.locator('#wait-leave-btn')).toBeHidden();
});

test('mobile 375×812 : annulation hôte (feuille de confirmation accessible) et message joueur', async ({ page, context }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await loginHost(page);
  const title = `Quiz annulation mobile ${Date.now()}`;
  await seedQuiz(page, title);
  const code = await openLobby(page, title);
  await assertMobileLayout(page, 'lobby hôte mobile');
  const cancelBtn = page.locator('#cancel-lobby');
  const lobbyCancelBox = await cancelBtn.boundingBox();
  expect(lobbyCancelBox!.height).toBeGreaterThanOrEqual(44);

  const player = await context.newPage();
  await player.setViewportSize({ width: 375, height: 812 });
  await joinRoom(player, code, 'Alice');
  await expect(page.locator('#player-count')).toHaveText('1');
  await assertMobileLayout(player, 'salle d’attente joueur mobile');
  const leaveBox = await player.locator('#wait-leave-btn').boundingBox();
  expect(leaveBox!.height).toBeGreaterThanOrEqual(44);

  const errors = trackErrors([page, player]);

  await cancelBtn.click();
  await expect(page.locator('#confirm-dialog')).toBeVisible();
  await assertMobileLayout(page, 'confirmation annulation mobile');
  // Les deux actions sont empilées en pleine largeur sur mobile.
  const cancelBox = await page.locator('#confirm-dialog-cancel').boundingBox();
  const okBox = await page.locator('#confirm-dialog-ok').boundingBox();
  expect(cancelBox!.height).toBeGreaterThanOrEqual(44);
  expect(okBox!.height).toBeGreaterThanOrEqual(44);
  expect(okBox!.y).toBeGreaterThanOrEqual(cancelBox!.y + cancelBox!.height - 1);

  await page.click('#confirm-dialog-ok');
  await expect(page.locator('#screen-home')).toHaveClass(/screen--active/);
  await expect(page.locator('#screen-lobby')).not.toHaveClass(/screen--active/);
  await assertMobileLayout(page, 'accueil hôte après annulation');

  await expect(player.locator('#screen-join')).toHaveClass(/screen--active/);
  await expect(player.locator('#code-error')).toContainText("L'hôte a annulé la partie.");
  await assertMobileLayout(player, 'écran joueur après annulation');
  await expect(player.locator('#wait-leave-btn')).toBeHidden();
  expect(errors).toEqual([]);
});

test('mobile 375×812 : un joueur quitte la salle d’attente via la confirmation tactile', async ({ page, context }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await loginHost(page);
  const title = `Quiz départ mobile ${Date.now()}`;
  await seedQuiz(page, title);
  const code = await openLobby(page, title);

  const player = await context.newPage();
  await player.setViewportSize({ width: 375, height: 812 });
  await joinRoom(player, code, 'Alice');
  await expect(page.locator('#player-count')).toHaveText('1');

  await player.locator('#wait-leave-btn').click();
  await expect(player.locator('#confirm-dialog-title')).toHaveText("Quitter la salle d'attente ?");
  await expect(player.locator('#confirm-dialog-cancel')).toBeFocused();
  await assertMobileLayout(player, 'confirmation départ mobile');

  await player.click('#confirm-dialog-ok');
  await expect(player.locator('#screen-join')).toHaveClass(/screen--active/);
  await expect(player.locator('#screen-wait')).not.toHaveClass(/screen--active/);
  await assertMobileLayout(player, 'connexion joueur après départ');
  await expect(page.locator('#player-count')).toHaveText('0');
  await expect(page.locator('#screen-lobby')).toHaveClass(/screen--active/);
  await expect(page.locator('#lobby-code')).toHaveText(code);
});
