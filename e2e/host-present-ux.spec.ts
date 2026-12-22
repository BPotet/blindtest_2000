import { test, expect, type Page } from '@playwright/test';

// Vague 1 (derniers écarts) + Vague 2 pilote : écran hôte (scène dominante +
// rail de contrôle) et écran public (une scène 16:9, trois états).
async function blockYouTube(page: Page): Promise<void> {
  await page.route(/youtube\.com|googlevideo\.com|ytimg\.com/, (r) => r.abort());
}

async function loginHost(page: Page): Promise<void> {
  await blockYouTube(page);
  await page.goto('/');
  await page.fill('#login-username', 'admin');
  await page.fill('#login-password', 'admin');
  await page.click('#login-btn');
  await expect(page.locator('#screen-home')).toHaveClass(/screen--active/);
}

// Vérifie que la scène publique garde son ratio 16:9 et ne déborde pas.
async function sceneMetrics(page: Page, selector: string) {
  return page.locator(selector).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return {
      ratio: r.width / r.height,
      overflow: el.scrollHeight - el.clientHeight,
    };
  });
}

async function noHorizontalOverflow(page: Page) {
  return page.evaluate(() => ({
    doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
}

test('hôte + écran public : rail en direct, alerte dernières secondes, révélation et podium', async ({ page, context }) => {
  await loginHost(page);
  const create = await page.request.post('/api/quizzes', {
    data: {
      title: 'Quiz pilote UX',
      rounds: [{
        youtube: '',
        startSeconds: 0,
        durationSeconds: 8,
        question: 'Quel est ce morceau ?',
        options: ['Alpha', 'Beta', 'Gamma', 'Delta'],
        correctIndex: 0,
      }],
    },
  });
  expect(create.status()).toBe(201);

  await page.reload();
  const item = page.locator('.quiz-item', { hasText: 'Quiz pilote UX' });
  await item.locator('button', { hasText: 'Ouvrir une salle' }).click();
  await expect(page.locator('#room-config-modal')).toBeVisible();
  await page.click('#room-config-confirm');
  await expect(page.locator('#screen-lobby')).toHaveClass(/screen--active/);
  const code = (await page.locator('#lobby-code').textContent())?.trim() ?? '';

  // Écran public de contrôle (même navigateur, BroadcastChannel).
  const present = await context.newPage();
  await blockYouTube(present);
  await present.setViewportSize({ width: 1280, height: 720 });
  await present.goto('/present');
  await expect(present.locator('#present-lobby')).toHaveClass(/screen--active/, { timeout: 5000 });

  // Un joueur rejoint et répond.
  const player = await context.newPage();
  await blockYouTube(player);
  await player.goto(`/join?code=${code}`);
  await player.fill('#join-pseudo', 'Alice');
  await player.click('#join-btn');
  await expect(player.locator('#screen-wait')).toHaveClass(/screen--active/);
  await page.click('#start-game');

  // Scène hôte : scène dominante + rail de contrôle côte à côte.
  await expect(page.locator('#screen-round')).toHaveClass(/screen--active/);
  const stageBox = await page.locator('.host-stage').boundingBox();
  const railBox = await page.locator('.host-rail').boundingBox();
  expect(stageBox && railBox).toBeTruthy();
  expect(railBox!.x).toBeGreaterThan(stageBox!.x + stageBox!.width - 1);
  // Le rail affiche les 4 propositions (lettre + barre + effectif) sans spoiler.
  await expect(page.locator('#round-live-dist .live-dist-row')).toHaveCount(4);
  await expect(page.locator('#round-live-dist .dist-tag')).toHaveCount(0);

  // Écran public état « Écoute » : scène 16:9 sans débordement ni chevauchement.
  await expect(present.locator('#present-round')).toHaveClass(/screen--active/);
  await expect(present.locator('#p-round-state')).toHaveClass(/pill--green/);
  const ecoute = await sceneMetrics(present, '#present-round .present-scene');
  expect(ecoute.ratio).toBeCloseTo(16 / 9, 2);
  expect(ecoute.overflow).toBeLessThanOrEqual(2);
  const audioBox = await present.locator('#p-audio-stage').boundingBox();
  const progressBox = await present.locator('#present-round .present-progress').boundingBox();
  expect(audioBox && progressBox).toBeTruthy();
  expect(audioBox!.y).toBeGreaterThanOrEqual(progressBox!.y + progressBox!.height - 1);
  await expect(present.locator('#p-round-options .option')).toHaveCount(4);

  // Le joueur répond : compteur + répartition en direct dans le rail.
  await player.locator('#q-options .option').first().click();
  await expect(page.locator('#answer-count')).toHaveText('1 / 1');
  await expect(page.locator('#round-pending')).toHaveText('Tout le monde a répondu.');
  await expect(page.locator('#round-live-dist .live-dist-row').first())
    .toHaveAttribute('aria-label', /A · Alpha : 1 réponse/);
  await expect(present.locator('#p-answer-count')).toHaveText('1 / 1');

  // Alerte « dernières secondes » : minuteur ET barre de progression (hôte + public).
  await expect(page.locator('#round-timer')).toHaveClass(/timer--low/, { timeout: 9000 });
  await expect(page.locator('#round-low')).toBeVisible();
  await expect(page.locator('.host-progress')).toHaveClass(/progress--warn/);
  await expect(present.locator('#p-round-timer')).toHaveClass(/timer--low/);
  await expect(present.locator('#p-round-low')).toBeVisible();
  await expect(present.locator('.present-progress')).toHaveClass(/progress--warn/);

  // 375 px : hôte empilé (pas de débordement horizontal) + public dans la largeur.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(150);
  expect((await noHorizontalOverflow(page)).doc).toBeLessThanOrEqual(0);
  const stageMobile = await page.locator('.host-stage').boundingBox();
  const railMobile = await page.locator('.host-rail').boundingBox();
  expect(stageMobile && railMobile).toBeTruthy();
  expect(railMobile!.y).toBeGreaterThanOrEqual(stageMobile!.y + stageMobile!.height - 1);
  await present.setViewportSize({ width: 375, height: 812 });
  await present.waitForTimeout(150);
  expect((await noHorizontalOverflow(present)).doc).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 720 });
  await present.setViewportSize({ width: 1280, height: 720 });

  // Révélation : l'hôte révèle, l'écran public passe à l'état « Révélation ».
  await page.click('#reveal-answer');
  await expect(page.locator('#screen-result')).toHaveClass(/screen--active/);
  await expect(present.locator('#present-result')).toHaveClass(/screen--active/);
  await expect(present.locator('#p-result-pill')).toHaveText('Révélation');
  await expect(present.locator('#p-result-progress')).toHaveText('Manche 1 / 1');
  await expect(present.locator('#p-result-dist-card')).toBeVisible();
  await expect(present.locator('#p-result-correct-count')).toContainText('1 / 1 ont trouvé');
  await expect(present.locator('#p-result-leaderboard')).toContainText('Alice');
  const revelation = await sceneMetrics(present, '#present-result .present-scene');
  expect(revelation.ratio).toBeCloseTo(16 / 9, 2);
  expect(revelation.overflow).toBeLessThanOrEqual(2);
  // La pastille de bonnes réponses reste dans la scène (pas masquée par un panneau).
  const pillBox = await present.locator('#p-result-correct-count').boundingBox();
  const sceneBox = await present.locator('#present-result .present-scene').boundingBox();
  expect(pillBox && sceneBox).toBeTruthy();
  expect(pillBox!.y + pillBox!.height).toBeLessThanOrEqual(sceneBox!.y + sceneBox!.height);

  // Fin de partie : état « Podium » (podium + palmarès + méta).
  await page.click('#end-game');
  await expect(present.locator('#present-ended')).toHaveClass(/screen--active/);
  await expect(present.locator('#p-final-podium')).toContainText('Alice');
  await expect(present.locator('#p-final-awards-wrap')).toBeVisible({ timeout: 5000 });
  await expect(present.locator('#p-final-meta')).toContainText('1 joueur · 1 manche');
  const podium = await sceneMetrics(present, '#present-ended .present-scene');
  expect(podium.ratio).toBeCloseTo(16 / 9, 2);
  expect(podium.overflow).toBeLessThanOrEqual(2);
});

test('écran public : les trois états tiennent dans la scène 16:9 et sur 375 px', async ({ page, context }) => {
  await blockYouTube(page);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/present');

  const ctrl = await context.newPage();
  await ctrl.goto('/api/health');
  const send = async (msg: Record<string, unknown>) => {
    await ctrl.evaluate((m) => {
      const ch = new BroadcastChannel('bt-present');
      ch.postMessage(m);
      setTimeout(() => ch.close(), 50);
    }, msg);
  };

  const options = ['Alpha', 'Beta', 'Gamma', 'Delta'];
  await send({ type: 'round', roundIndex: 0, totalRounds: 2, question: 'Quel est ce morceau ?', options, playerCount: 6, hasClip: true, started: true });
  await send({ type: 'roundGo', preloadThumbId: null });
  await expect(page.locator('#present-round')).toHaveClass(/screen--active/);
  await expect(page.locator('#p-round-options .option')).toHaveCount(4);
  await expect(page.locator('#p-round-state')).toHaveText("♪ À l'écoute");
  await send({ type: 'timer', remaining: 4, total: 20 });
  await expect(page.locator('#p-round-low')).toBeVisible();
  await expect(page.locator('#present-round .present-progress')).toHaveClass(/progress--warn/);
  let m = await sceneMetrics(page, '#present-round .present-scene');
  expect(m.ratio).toBeCloseTo(16 / 9, 2);
  expect(m.overflow).toBeLessThanOrEqual(2);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(100);
  expect((await noHorizontalOverflow(page)).doc).toBeLessThanOrEqual(0);

  // Révélation avec 6 joueurs : top 5 seulement dans le classement de scène.
  const leaderboard = Array.from({ length: 6 }, (_, i) => ({
    rank: i + 1, pseudo: `Joueur ${i + 1}`, score: 2000 - i * 100, playerId: `p${i}`,
  }));
  await send({
    type: 'result', roundIndex: 1, totalRounds: 2, answerLabel: 'Alpha', options,
    distribution: [4, 1, 1, 0], correctIndex: 0, correctCount: 4, totalPlayers: 6,
    leaderboard, fastest: { name: 'Joueur 1' }, allCorrect: false, noneCorrect: false,
  });
  await expect(page.locator('#present-result')).toHaveClass(/screen--active/);
  await expect(page.locator('#p-result-progress')).toHaveText('Manche 2 / 2');
  await expect(page.locator('#p-result-distribution .dist-row')).toHaveCount(4);
  await expect(page.locator('#p-result-leaderboard .lb-row')).toHaveCount(5);
  expect((await noHorizontalOverflow(page)).doc).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.waitForTimeout(100);
  m = await sceneMetrics(page, '#present-result .present-scene');
  expect(m.ratio).toBeCloseTo(16 / 9, 2);
  expect(m.overflow).toBeLessThanOrEqual(2);

  // Podium : palmarès + reste du classement (rangs 4+) + méta.
  await send({
    type: 'ended', totalRounds: 2, leaderboard,
    awards: [{ emoji: '⚡', title: "L'Éclair", winner: 'Joueur 1', detail: '1 main(s) la plus rapide' }],
  });
  await expect(page.locator('#present-ended')).toHaveClass(/screen--active/);
  await expect(page.locator('#p-final-awards-wrap')).toBeVisible({ timeout: 5000 });
  await expect(page.locator('#p-final-rankings')).toBeVisible();
  await expect(page.locator('#p-final-leaderboard .lb-row')).toHaveCount(3);
  await expect(page.locator('#p-final-meta')).toHaveText('6 joueurs · 2 manches · 1 récompense');
  m = await sceneMetrics(page, '#present-ended .present-scene');
  expect(m.ratio).toBeCloseTo(16 / 9, 2);
  expect(m.overflow).toBeLessThanOrEqual(2);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(100);
  expect((await noHorizontalOverflow(page)).doc).toBeLessThanOrEqual(0);
});
