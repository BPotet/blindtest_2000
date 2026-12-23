import { test, expect, request as playwrightRequest, type BrowserContext, type Page } from '@playwright/test';

// Éditeur de quiz en 3 volets, tiroir assistant 1024–1279, onglets mobile et
// persistance PostgreSQL (mock mémoire E2E) de la conversation IA : restauration
// après rechargement, pendingTurn non auto-envoyé, effacement serveur, layouts
// 1280/1920/2560, conservation d'état entre onglets et zéro débordement.

let hostCookies: Awaited<ReturnType<BrowserContext['cookies']>> = [];
test.beforeAll(async () => {
  const port = process.env.E2E_PORT || '3210';
  const ctx = await playwrightRequest.newContext({ baseURL: `http://localhost:${port}` });
  const res = await ctx.post('/api/login', { data: { username: 'admin', password: 'admin' } });
  expect(res.ok()).toBeTruthy();
  hostCookies = (await ctx.storageState()).cookies;
  await ctx.dispose();
});

async function loginHost(page: Page): Promise<void> {
  await page.route('**/api/me', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ username: 'admin', youtubeImport: false, aiGeneration: true }),
    }),
  );
  await page.context().addCookies(hostCookies);
  await page.goto('/');
  await expect(page.locator('#screen-home')).toHaveClass(/screen--active/);
}

async function openBuilder(page: Page): Promise<void> {
  await page.click('#toggle-builder');
  await expect(page.locator('#builder')).toBeVisible();
  await expect(page.locator('#ai-chat-input')).toBeEnabled();
}

const baseRound = {
  youtube: '',
  image: '',
  startSeconds: 0,
  durationSeconds: 20,
  question: 'Quel est ce morceau ?',
  options: ['Alpha', 'Beta', 'Gamma', 'Delta'],
  correctIndex: 0,
  answerLabel: 'Alpha',
};

function chatResponse(reply: string, changed: boolean): string {
  return JSON.stringify({
    reply,
    title: 'Quiz restauré',
    theme: '',
    rounds: [baseRound],
    count: 1,
    changed,
    sources: { preview: 0, youtube: 0 },
    applied: {
      added: 0, removed: 0, replaced: 0, updated: 0, moved: 0, titleChanged: false, operations: 0,
    },
    skipped: [],
  });
}

test('restaure la conversation après reload, recharge le contexte LLM et persiste le tour suivant', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const chatCalls: any[] = [];
  await page.route('**/api/quizzes/ai-chat', async (route) => {
    chatCalls.push(route.request().postDataJSON());
    const n = chatCalls.length;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: chatResponse(n === 1 ? 'Première réponse persistée.' : 'Deuxième réponse.', n === 1),
    });
  });

  await loginHost(page);
  await openBuilder(page);
  await page.fill('#quiz-title', 'Brouillon local');
  const draftId = await page.evaluate(() => sessionStorage.getItem('bt_ai_chat_draft_id'));
  expect(draftId).toBeTruthy();

  const firstMessage = 'Ajoute une manche Bohemian Rhapsody';
  await page.fill('#ai-chat-input', firstMessage);
  await page.click('#ai-chat-send');
  await expect(page.locator('.ai-chat__bubble--assistant')).toHaveCount(1);
  await expect(page.locator('.ai-chat__bubble--assistant')).toContainText('Première réponse persistée.');
  await expect(page.locator('#ai-chat-clear')).toBeVisible();
  await expect.poll(() => chatCalls.length).toBe(1);

  // Rechargement : la portée brouillon est stable par onglet (sessionStorage).
  await page.reload();
  await expect(page.locator('#screen-home')).toHaveClass(/screen--active/);
  await openBuilder(page);

  // La conversation est relue depuis l'API session et annoncée clairement.
  await expect(page.locator('#ai-chat-badge')).toBeVisible();
  await expect(page.locator('#ai-chat-badge')).toHaveText('Conversation reprise');
  await expect(page.locator('#chat-restored-note')).toBeVisible();
  await expect(page.locator('#chat-restored-note')).toContainText('2 messages restaurés depuis ton compte');
  await expect(page.locator('#chat-sub')).toContainText('Contexte LLM : 2 / 20 derniers messages');
  await expect(page.locator('.ai-chat__bubble--user')).toHaveCount(1);
  await expect(page.locator('.ai-chat__bubble--assistant')).toHaveCount(1);
  await expect(page.locator('.ai-chat__bubble--user')).toContainText(firstMessage);
  await expect(page.locator('.ai-chat__bubble--assistant')).toContainText('Première réponse persistée.');
  await expect(page.locator('#ai-chat-input')).toHaveValue('');
  expect(await page.evaluate(() => sessionStorage.getItem('bt_ai_chat_draft_id'))).toBe(draftId);
  // Aucun nouvel envoi automatique au rechargement.
  expect(chatCalls).toHaveLength(1);

  // Le tour suivant renvoie exactement les deux messages restaurés en historique.
  const secondMessage = 'Rends la question plus simple';
  await page.fill('#ai-chat-input', secondMessage);
  await page.click('#ai-chat-send');
  await expect(page.locator('.ai-chat__bubble--assistant')).toHaveCount(2);
  await expect.poll(() => chatCalls.length).toBe(2);
  expect(chatCalls[1].message).toBe(secondMessage);
  expect(chatCalls[1].history).toEqual([
    { role: 'user', content: firstMessage },
    { role: 'assistant', content: 'Première réponse persistée.' },
  ]);
  await expect(page.locator('#chat-sub')).toContainText('Contexte LLM : 4 / 20 derniers messages');
});

test('remet pendingTurn dans le composer au reload sans auto-envoi', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  let releaseLlm!: () => void;
  const llmGate = new Promise<void>((resolve) => { releaseLlm = resolve; });
  let llmCalls = 0;
  await page.route('**/api/quizzes/ai-chat', async (route) => {
    llmCalls += 1;
    await llmGate;
    await route.abort();
  });

  await loginHost(page);
  await openBuilder(page);
  const pendingMessage = 'Demande interrompue par un reload';
  await page.fill('#ai-chat-input', pendingMessage);
  await page.click('#ai-chat-send');

  // Le pré-enregistrement serveur du tour en cours est effectué avant l'appel LLM.
  await expect.poll(async () => {
    return page.evaluate(async () => {
      const sid = sessionStorage.getItem('bt_ai_chat_draft_id');
      const res = await fetch(`/api/ai-chat/session?scope=${encodeURIComponent(`draft:${sid}`)}`);
      const body = await res.json();
      return body.pendingTurn;
    });
  }).toBe(pendingMessage);
  expect(llmCalls).toBe(1);

  await page.reload();
  await expect(page.locator('#screen-home')).toHaveClass(/screen--active/);
  await openBuilder(page);

  // pendingTurn est restauré dans le champ, sans être envoyé automatiquement.
  await expect(page.locator('#ai-chat-input')).toHaveValue(pendingMessage);
  await expect(page.locator('.ai-chat__bubble')).toHaveCount(0);
  await expect(page.locator('#ai-chat-empty')).toBeVisible();
  await page.waitForTimeout(250);
  expect(llmCalls).toBe(1);

  releaseLlm();
});

test('efface la conversation avec confirmation inline : DELETE serveur, fil vidé, brouillon conservé', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const deletes: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'DELETE' && new URL(req.url()).pathname === '/api/ai-chat/session') {
      deletes.push(req.url());
    }
  });
  await page.route('**/api/quizzes/ai-chat', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: chatResponse('Réponse à effacer.', false),
    });
  });

  await loginHost(page);
  await openBuilder(page);
  await page.fill('#quiz-title', 'Quiz conservé');
  await page.locator('.builder-round.is-selected .r-opt').nth(0).fill('Option conservée');
  await page.locator('.builder-round.is-selected .r-opt').nth(1).fill('Beta');
  await page.fill('#ai-chat-input', 'Message à effacer');
  await page.click('#ai-chat-send');
  await expect(page.locator('.ai-chat__bubble--assistant')).toHaveCount(1);
  await expect(page.locator('#ai-chat-clear')).toBeVisible();
  const draftId = await page.evaluate(() => sessionStorage.getItem('bt_ai_chat_draft_id'));

  // Confirmation inline : annuler garde le fil et rend le focus au bouton Effacer.
  await page.click('#ai-chat-clear');
  await expect(page.locator('#chat-confirm')).toBeVisible();
  await expect(page.locator('#chat-confirm-count')).toHaveText('2');
  await expect(page.locator('#chat-confirm-cancel')).toBeFocused();
  await page.click('#chat-confirm-cancel');
  await expect(page.locator('#chat-confirm')).toBeHidden();
  await expect(page.locator('#ai-chat-clear')).toBeFocused();
  await expect(page.locator('.ai-chat__bubble')).toHaveCount(2);
  expect(deletes).toHaveLength(0);

  // Effacer confirme → DELETE serveur + reset local, brouillon et manches intacts.
  await page.click('#ai-chat-clear');
  await page.click('#chat-confirm-ok');
  await expect.poll(() => deletes.length).toBe(1);
  expect(deletes[0]).toContain(`scope=${encodeURIComponent(`draft:${draftId}`)}`);
  await expect(page.locator('.ai-chat__bubble')).toHaveCount(0);
  await expect(page.locator('#ai-chat-empty')).toBeVisible();
  await expect(page.locator('#ai-chat-clear')).toBeHidden();
  await expect(page.locator('#ai-chat-status')).toHaveText(
    'Conversation effacée. Le brouillon et les manches sont conservés.',
  );
  await expect(page.locator('#quiz-title')).toHaveValue('Quiz conservé');
  await expect(page.locator('.builder-round.is-selected .r-opt').nth(0)).toHaveValue('Option conservée');
  expect(await page.evaluate(() => sessionStorage.getItem('bt_ai_chat_draft_id'))).toBe(draftId);

  // Le serveur ne renvoie plus aucun message ; un reload repart sur un fil vide.
  await page.reload();
  await expect(page.locator('#screen-home')).toHaveClass(/screen--active/);
  await openBuilder(page);
  await expect(page.locator('.ai-chat__bubble')).toHaveCount(0);
  await expect(page.locator('#ai-chat-empty')).toBeVisible();
  await expect(page.locator('#ai-chat-badge')).toBeHidden();
});

test('desktop 1280/1920/2560 : trois volets aux largeurs attendues, éditeur 2 colonnes ≥1760, zéro débordement', async ({ page }) => {
  await loginHost(page);
  await openBuilder(page);

  const layouts = [
    { width: 1280, height: 800, rail: 244, edit: 464, chat: 332, columns: 1 },
    { width: 1920, height: 1080, rail: 298, edit: 942, chat: 440, columns: 2 },
    { width: 2560, height: 1440, rail: 300, edit: 1580, chat: 440, columns: 2 },
  ];

  for (const layout of layouts) {
    await page.setViewportSize({ width: layout.width, height: layout.height });
    await expect(page.locator('#ai-chat')).toBeVisible();
    await expect(page.locator('#pane-rounds')).toBeVisible();
    await expect(page.locator('#pane-edit')).toBeVisible();
    await expect.poll(async () => page.locator('#editor-savebar').evaluate((el) => el.parentElement?.id))
      .toBe('pane-rounds');

    const metrics = await page.evaluate(() => {
      const rect = (selector: string) => {
        const el = document.querySelector(selector) as HTMLElement;
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom };
      };
      const editorBody = document.querySelector('.builder-round.is-selected .editor-body') as HTMLElement;
      const savebar = document.querySelector('#editor-savebar') as HTMLElement;
      const railScroll = document.querySelector('.rail-scroll') as HTMLElement;
      return {
        sidebar: rect('#host-sidebar'),
        builder: rect('#builder'),
        rail: rect('#pane-rounds'),
        edit: rect('#pane-edit'),
        chat: rect('#ai-chat'),
        savebar: rect('#editor-savebar'),
        savebarPosition: getComputedStyle(savebar).position,
        railOverflowY: getComputedStyle(railScroll).overflowY,
        editorColumns: getComputedStyle(editorBody).gridTemplateColumns.split(' ').length,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
      };
    });

    expect(metrics.overflow).toBeLessThanOrEqual(0);
    expect(metrics.sidebar.width).toBeCloseTo(240, 0);
    expect(metrics.builder.x).toBeCloseTo(240, 0);
    expect(metrics.builder.width).toBeCloseTo(layout.width - 240, 0);
    expect(metrics.rail.width).toBeCloseTo(layout.rail, 1);
    expect(metrics.edit.width).toBeCloseTo(layout.edit, 1);
    expect(metrics.chat.width).toBeCloseTo(layout.chat, 1);
    expect(metrics.rail.x).toBeCloseTo(240, 0);
    expect(metrics.edit.x).toBeCloseTo(240 + layout.rail, 1);
    expect(metrics.chat.x).toBeCloseTo(240 + layout.rail + layout.edit, 1);
    expect(metrics.chat.width + metrics.chat.x).toBeLessThanOrEqual(metrics.innerWidth + 1);
    expect(metrics.editorColumns).toBe(layout.columns);
    expect(metrics.savebarPosition).toBe('sticky');
    expect(metrics.savebar.bottom).toBeLessThanOrEqual(metrics.innerHeight + 1);
    expect(metrics.savebar.x).toBeGreaterThanOrEqual(239);
    expect(metrics.railOverflowY).toMatch(/auto|scroll/);
  }
});

test('largeur intermédiaire 1100 : assistant en tiroir droit, Échap/backdrop/focus trap et état conservé', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await loginHost(page);
  await openBuilder(page);

  await expect(page.locator('#pane-rounds')).toBeVisible();
  await expect(page.locator('#pane-edit')).toBeVisible();
  await expect(page.locator('#ai-chat')).toBeHidden();
  await expect(page.locator('#rail-open-chat')).toBeVisible();

  await page.click('#rail-open-chat');
  await expect(page.locator('#ai-chat')).toBeVisible();
  await expect(page.locator('#builder')).toHaveClass(/chat-open/);
  await expect(page.locator('#chat-backdrop')).toHaveClass(/is-open/);
  await expect(page.locator('#rail-open-chat')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#ai-chat-input')).toBeFocused();

  const draftText = 'Message en cours conservé dans le tiroir';
  await page.fill('#ai-chat-input', draftText);

  // Focus trap : Tab depuis le dernier contrôle (Envoyer) revient au premier (✕).
  await page.locator('#ai-chat-send').focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('#chat-close')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('#ai-chat-send')).toBeFocused();

  // Échap ferme le tiroir et rend le focus au bouton d'ouverture, sans perdre l'état.
  await page.keyboard.press('Escape');
  await expect(page.locator('#ai-chat')).toBeHidden();
  await expect(page.locator('#builder')).not.toHaveClass(/chat-open/);
  await expect(page.locator('#rail-open-chat')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#rail-open-chat')).toBeFocused();

  await page.click('#rail-open-chat');
  await expect(page.locator('#ai-chat-input')).toHaveValue(draftText);
  // Clic sur le backdrop (zone gauche hors tiroir) ferme le tiroir.
  await page.locator('#chat-backdrop').click({ position: { x: 20, y: 80 } });
  await expect(page.locator('#ai-chat')).toBeHidden();
  await expect(page.locator('#rail-open-chat')).toBeFocused();

  await page.click('#rail-open-chat');
  await page.click('#chat-close');
  await expect(page.locator('#ai-chat')).toBeHidden();
  await expect(page.locator('#rail-open-chat')).toBeFocused();

  const overflow = await page.evaluate(() => (
    document.documentElement.scrollWidth - document.documentElement.clientWidth
  ));
  expect(overflow).toBeLessThanOrEqual(0);
});

test('mobile 375×812 : onglets ARIA, une pane visible, sélection → Édition, état conservé, cibles 44px et zéro débordement', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route('**/api/quizzes/ai-chat', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: chatResponse('Réponse mobile.', false),
    });
  });

  await loginHost(page);
  await openBuilder(page);

  const tabs = page.locator('.builder3__tabs .tab-btn');
  await expect(tabs).toHaveCount(3);
  await expect(page.locator('.builder3__tabs')).toBeVisible();
  await expect(page.locator('#mobile-quiz-title')).toBeVisible();
  await expect(page.locator('#mobile-back')).toBeVisible();

  // Une seule pane visible ; l'onglet Édition est actif avec roving tabindex.
  await expect(page.locator('#pane-edit')).toBeVisible();
  await expect(page.locator('#pane-rounds')).toBeHidden();
  await expect(page.locator('#ai-chat')).toBeHidden();
  await expect(page.locator('#tab-edit')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#tab-edit')).toHaveAttribute('tabindex', '0');
  await expect(page.locator('#tab-rounds')).toHaveAttribute('tabindex', '-1');
  await expect(page.locator('#tab-chat')).toHaveAttribute('tabindex', '-1');

  // Savebar unique en pied d'écran mobile (hors rail desktop).
  await expect(page.locator('#editor-savebar')).toHaveCount(1);
  await expect(page.locator('#save-quiz')).toHaveCount(1);
  await expect(page.locator('#editor-savebar')).toBeVisible();
  expect(await page.locator('#editor-savebar').evaluate((el) => el.parentElement?.id)).toBe('builder');
  expect(await page.locator('#editor-savebar').evaluate((el) => getComputedStyle(el).position)).toBe('static');

  // Onglet Manches puis ajout : la nouvelle manche est sélectionnée et bascule sur Édition.
  await page.click('#tab-rounds');
  await expect(page.locator('#pane-rounds')).toBeVisible();
  await expect(page.locator('#pane-edit')).toBeHidden();
  await expect(page.locator('#rail-rounds .round-item')).toHaveCount(1);
  const railTargets = await page.evaluate(() => {
    const ids = ['#mobile-back', '#tab-rounds', '#add-round', '#save-quiz'];
    const heights: Record<string, number> = {};
    for (const sel of ids) {
      heights[sel] = (document.querySelector(sel) as HTMLElement).getBoundingClientRect().height;
    }
    heights['.round-item'] = (document.querySelector('.round-item') as HTMLElement).getBoundingClientRect().height;
    return heights;
  });
  for (const [sel, height] of Object.entries(railTargets)) {
    expect(height, `cible ${sel}`).toBeGreaterThanOrEqual(44);
  }

  await page.click('#add-round');
  await expect(page.locator('#rail-rounds .round-item')).toHaveCount(2);
  await expect(page.locator('#builder')).toHaveAttribute('data-tab', 'edit');
  await expect(page.locator('#tab-edit')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#pane-edit')).toBeVisible();
  await expect(page.locator('#pane-rounds')).toBeHidden();
  const selectedBlock = page.locator('.builder-round.is-selected');
  await expect(selectedBlock).toHaveCount(1);
  await expect(page.locator('#builder-position')).toHaveText('2 / 2');
  await selectedBlock.locator('.r-q').fill('Question mobile conservée');

  // Assistant : envoi d'un message puis changement d'onglet ; brouillon + fil survivent.
  await page.click('#tab-chat');
  await expect(page.locator('#ai-chat')).toBeVisible();
  await expect(page.locator('#pane-edit')).toBeHidden();
  await page.fill('#ai-chat-input', 'Demande mobile');
  await page.click('#ai-chat-send');
  await expect(page.locator('.ai-chat__bubble--user')).toHaveCount(1);
  await expect(page.locator('.ai-chat__bubble--assistant')).toHaveCount(1);
  await expect(page.locator('.ai-chat__bubble--assistant')).toContainText('Réponse mobile.');
  const chatTargets = await page.evaluate(() => {
    const send = document.querySelector('#ai-chat-send') as HTMLElement;
    return {
      sendHeight: send.getBoundingClientRect().height,
      textareaHeight: (document.querySelector('#ai-chat-input') as HTMLElement).getBoundingClientRect().height,
    };
  });
  expect(chatTargets.sendHeight).toBeGreaterThanOrEqual(44);
  expect(chatTargets.textareaHeight).toBeGreaterThanOrEqual(44);

  await page.click('#tab-edit');
  await expect(page.locator('#pane-edit')).toBeVisible();
  await expect(page.locator('.builder-round.is-selected .r-q')).toHaveValue('Question mobile conservée');
  await page.click('#tab-chat');
  await expect(page.locator('.ai-chat__bubble--user')).toHaveCount(1);
  await expect(page.locator('.ai-chat__bubble--assistant')).toContainText('Réponse mobile.');
  await expect(page.locator('#ai-chat-input')).toHaveValue('');
  await page.fill('#ai-chat-input', 'Brouillon de message non envoyé');

  // Navigation clavier ARIA (flèches + Home/End), focus synchronisé avec tabindex.
  await page.click('#tab-edit');
  await expect(page.locator('#tab-edit')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#tab-chat')).toBeFocused();
  await expect(page.locator('#tab-chat')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#tab-chat')).toHaveAttribute('tabindex', '0');
  await expect(page.locator('#tab-edit')).toHaveAttribute('tabindex', '-1');
  await page.keyboard.press('Home');
  await expect(page.locator('#tab-rounds')).toBeFocused();
  await expect(page.locator('#tab-rounds')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#pane-rounds')).toBeVisible();
  await page.keyboard.press('End');
  await expect(page.locator('#tab-chat')).toBeFocused();
  await expect(page.locator('#tab-chat')).toHaveAttribute('aria-selected', 'true');
  // Le texte du composer et le fil n'ont pas été démontés par la navigation.
  await expect(page.locator('#ai-chat-input')).toHaveValue('Brouillon de message non envoyé');
  await expect(page.locator('.ai-chat__bubble--user')).toHaveCount(1);

  // Retour sur Manches : sélectionner une manche bascule automatiquement sur Édition.
  await page.click('#tab-rounds');
  await page.locator('#rail-rounds .round-item').nth(0).click();
  await expect(page.locator('#builder')).toHaveAttribute('data-tab', 'edit');
  await expect(page.locator('#pane-edit')).toBeVisible();
  await expect(page.locator('#builder-position')).toHaveText('1 / 2');

  const overflow = await page.evaluate(() => {
    const builder = document.querySelector('#builder') as HTMLElement;
    return {
      document: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      builder: builder.scrollWidth - builder.clientWidth,
    };
  });
  expect(overflow.document).toBeLessThanOrEqual(0);
  expect(overflow.builder).toBeLessThanOrEqual(1);
});
