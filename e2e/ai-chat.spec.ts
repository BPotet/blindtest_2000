import { test, expect, request as playwrightRequest, type BrowserContext, type Page } from '@playwright/test';

// Parcours « assistant IA conversationnel » dans le constructeur : envoi d'une
// demande (état de chargement), réponse structurée qui met à jour le brouillon,
// second tour avec historique conservé, sauvegarde manuelle, état indisponible
// sans clé et erreurs serveur/réseau/no-op sans corruption de la playlist.

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

let hostCookies: Awaited<ReturnType<BrowserContext['cookies']>> = [];
test.beforeAll(async () => {
  const port = process.env.E2E_PORT || '3210';
  const ctx = await playwrightRequest.newContext({ baseURL: `http://localhost:${port}` });
  const res = await ctx.post('/api/login', { data: { username: 'admin', password: 'admin' } });
  expect(res.ok()).toBeTruthy();
  hostCookies = (await ctx.storageState()).cookies;
  await ctx.dispose();
});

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

async function openBuilderWithRound(page: Page, title: string): Promise<void> {
  await page.click('#toggle-builder');
  await expect(page.locator('#builder')).toBeVisible();
  await expect(page.locator('#ai-chat')).toBeVisible();
  await expect(page.locator('#ai-chat-input')).toBeEnabled();
  await page.fill('#quiz-title', title);
  const block = page.locator('.builder-round').first();
  const values = ['Alpha', 'Beta', 'Gamma', 'Delta'];
  for (let i = 0; i < values.length; i += 1) {
    await block.locator('.r-opt').nth(i).fill(values[i]);
  }
}

const baseRound = {
  youtube: '',
  image: '',
  startSeconds: 0,
  durationSeconds: 20,
  question: 'Quel est ce morceau ?',
  options: ['Alpha', 'Beta', 'Gamma', 'Delta'],
  correctIndex: 0,
  answerLabel: '',
};

const addedRound = {
  youtube: '',
  audioSource: 'preview',
  previewProvider: 'itunes',
  previewProviderId: '111',
  previewUrl: 'https://preview.test/tone.wav',
  previewTitle: 'Bohemian Rhapsody',
  previewArtist: 'Queen',
  startSeconds: 0,
  durationSeconds: 20,
  question: 'Quel est ce morceau ?',
  options: ['Bohemian Rhapsody', 'ABBA', 'Toto', 'Europe'],
  correctIndex: 0,
  answerLabel: 'Queen — Bohemian Rhapsody',
};

test('dialogue avec l assistant, met à jour le brouillon, garde le second tour et enregistre manuellement', async ({ page }) => {
  let releaseFirst: (() => void) | null = null;
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const chatCalls: any[] = [];
  const firstMessage = 'Ajoute Bohemian Rhapsody et renomme le quiz';
  const firstReply = 'J’ai ajouté Bohemian Rhapsody et renommé le quiz.';
  const secondMessage = 'Rends la première question plus simple';
  const secondReply = 'J’ai simplifié la première question.';
  let savePosts = 0;
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.pathname === '/api/quizzes' && req.method() === 'POST') savePosts += 1;
  });

  await page.route('**/api/quizzes/ai-chat', async (route) => {
    chatCalls.push(route.request().postDataJSON());
    const callNumber = chatCalls.length;
    if (callNumber === 1) await firstGate;
    const isSecond = callNumber >= 2;
    const rounds = isSecond
      ? [{ ...baseRound, question: 'Quelle proposition est correcte ?' }, addedRound]
      : [baseRound, addedRound];
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        reply: isSecond ? secondReply : firstReply,
        title: 'Quiz après chat',
        theme: '',
        rounds,
        count: rounds.length,
        changed: true,
        sources: { preview: 1, youtube: 0 },
        applied: {
          added: isSecond ? 0 : 1,
          removed: 0,
          replaced: 0,
          updated: isSecond ? 1 : 0,
          moved: 0,
          titleChanged: !isSecond,
          operations: isSecond ? 1 : 2,
        },
        skipped: [],
      }),
    });
  });

  await loginHost(page, true);
  await openBuilderWithRound(page, 'Quiz avant chat');

  // Accessibilité de base du panneau conversationnel.
  await expect(page.locator('#ai-chat-title')).toHaveText(/Assistant IA/);
  await expect(page.locator('label[for="ai-chat-input"]')).toBeVisible();
  await expect(page.locator('#ai-chat-log')).toHaveAttribute('role', 'log');
  await expect(page.locator('#ai-chat-error')).toHaveAttribute('role', 'alert');
  await expect(page.locator('#ai-chat-empty')).toBeVisible();
  await expect(page.locator('#ai-chat-clear')).toBeHidden();

  // Validation cliente : message vide => alerte, aucun appel réseau.
  await page.click('#ai-chat-send');
  await expect(page.locator('#ai-chat-error')).toContainText('Saisis une demande');
  expect(chatCalls).toHaveLength(0);
  await expect(page.locator('.builder-round')).toHaveCount(1);
  await expect(page.locator('#quiz-title')).toHaveValue('Quiz avant chat');

  // Premier tour : état de chargement puis réponse.
  await page.fill('#ai-chat-input', firstMessage);
  await expect(page.locator('#ai-chat-counter')).toHaveText(`${firstMessage.length} / 1000`);
  await page.click('#ai-chat-send');
  await expect(page.locator('.ai-chat__bubble--user')).toHaveCount(1);
  await expect(page.locator('.ai-chat__bubble--user')).toContainText(firstMessage);
  await expect(page.locator('#ai-chat-send')).toBeDisabled();
  await expect(page.locator('#ai-chat-send')).toContainText('Envoi…');
  await expect(page.locator('#ai-chat-input')).toBeDisabled();
  await expect(page.locator('#ai-chat-status')).toContainText('réfléchit');
  await expect(page.locator('#ai-chat-log')).toHaveAttribute('aria-busy', 'true');
  await expect.poll(() => chatCalls.length).toBe(1);
  expect(chatCalls[0]).toMatchObject({
    message: firstMessage,
    history: [],
    draft: { title: 'Quiz avant chat', rounds: [{ options: ['Alpha', 'Beta', 'Gamma', 'Delta'] }] },
  });
  expect(chatCalls[0].draft.rounds).toHaveLength(1);
  expect(chatCalls[0].scope).toMatch(/^draft:[A-Za-z0-9_-]+$/);

  releaseFirst!();
  await expect(page.locator('.ai-chat__bubble--assistant')).toHaveCount(1);
  await expect(page.locator('.ai-chat__bubble--assistant')).toContainText(firstReply);
  await expect(page.locator('#ai-chat-send')).toBeEnabled();
  await expect(page.locator('#ai-chat-send')).toHaveText('Envoyer');
  await expect(page.locator('#ai-chat-input')).toBeEnabled();
  await expect(page.locator('#ai-chat-input')).toHaveValue('');
  await expect(page.locator('#ai-chat-log')).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('#ai-chat-status')).toContainText('Brouillon mis à jour');
  await expect(page.locator('#ai-chat-error')).toHaveText('');
  await expect(page.locator('#ai-chat-clear')).toBeVisible();

  // Le brouillon est mis à jour sans changer l'état d'édition ni la sauvegarde manuelle.
  await expect(page.locator('#quiz-title')).toHaveValue('Quiz après chat');
  await expect(page.locator('.builder-round')).toHaveCount(2);
  const firstBlock = page.locator('.builder-round').nth(0);
  const firstOptions = await firstBlock.locator('.r-opt').evaluateAll((els) =>
    els.map((el) => (el as HTMLInputElement).value),
  );
  expect(firstOptions).toEqual(['Alpha', 'Beta', 'Gamma', 'Delta']);
  await expect(firstBlock.locator('.r-q')).toHaveValue('Quel est ce morceau ?');
  await expect(firstBlock.locator('.r-answer')).toHaveValue('');
  const addedBlock = page.locator('.builder-round').nth(1);
  await page.locator('#rail-rounds .round-item').nth(1).click();
  await expect(addedBlock).toBeVisible();
  await expect(addedBlock.locator('.builder-round__meta')).toContainText('Extrait iTunes');
  await expect(addedBlock.locator('.r-preview-provider')).toHaveValue('itunes');
  await expect(addedBlock.locator('.r-preview-provider-id')).toHaveValue('111');
  await expect(addedBlock.locator('.r-preview-url')).toHaveValue('https://preview.test/tone.wav');
  await expect(addedBlock.locator('.r-preview-selected')).toBeVisible();
  await expect(addedBlock.locator('.r-preview-selected')).toContainText('Bohemian Rhapsody');
  await expect(addedBlock.locator('.r-preview-selected')).toContainText('Queen · iTunes');
  await expect(addedBlock.locator('.r-answer')).toHaveValue('Queen — Bohemian Rhapsody');
  await expect(page.locator('#builder-heading')).toHaveText('Nouveau quiz');
  await expect(page.locator('#save-quiz')).toHaveText('💾 Enregistrer le quiz');
  expect(savePosts).toBe(0);

  // Second tour : l'historique et le brouillon courant sont renvoyés, les
  // métadonnées preview du morceau ajouté sont conservées dans le draft.
  await page.fill('#ai-chat-input', secondMessage);
  await page.click('#ai-chat-send');
  await expect(page.locator('.ai-chat__bubble--assistant')).toHaveCount(2);
  await expect(page.locator('.ai-chat__bubble--assistant').last()).toContainText(secondReply);
  await expect(page.locator('.ai-chat__bubble--user')).toHaveCount(2);
  await expect.poll(() => chatCalls.length).toBe(2);
  expect(chatCalls[1].message).toBe(secondMessage);
  expect(chatCalls[1].history).toEqual([
    { role: 'user', content: firstMessage },
    { role: 'assistant', content: firstReply },
  ]);
  expect(chatCalls[1].draft.title).toBe('Quiz après chat');
  expect(chatCalls[1].draft.rounds).toHaveLength(2);
  expect(chatCalls[1].draft.rounds[1]).toMatchObject({
    previewProvider: 'itunes',
    previewProviderId: '111',
    previewUrl: 'https://preview.test/tone.wav',
    previewTitle: 'Bohemian Rhapsody',
    previewArtist: 'Queen',
  });
  expect(chatCalls[1].scope).toBe(chatCalls[0].scope);
  await expect(page.locator('.builder-round').nth(0).locator('.r-q'))
    .toHaveValue('Quelle proposition est correcte ?');
  await expect(page.locator('.builder-round').nth(1).locator('.r-preview-provider'))
    .toHaveValue('itunes');

  // Sauvegarde manuelle : une seule requête POST au clic, avec les deux tours appliqués.
  const savedPromise = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/quizzes' && r.request().method() === 'POST',
  );
  await page.click('#save-quiz');
  const savedRes = await savedPromise;
  expect(savedRes.status()).toBe(201);
  const savedPayload = savedRes.request().postDataJSON();
  expect(savedPayload.title).toBe('Quiz après chat');
  expect(savedPayload.rounds).toHaveLength(2);
  expect(savedPayload.rounds[0]).toMatchObject({
    question: 'Quelle proposition est correcte ?',
    options: ['Alpha', 'Beta', 'Gamma', 'Delta'],
  });
  expect(savedPayload.rounds[1]).toMatchObject({
    audioSource: 'preview',
    previewProvider: 'itunes',
    previewProviderId: '111',
    answerLabel: 'Queen — Bohemian Rhapsody',
  });
  expect(savePosts).toBe(1);
  await expect(page.locator('#toast')).toHaveClass(/toast--success/);
  await expect(page.locator('#builder')).toBeHidden();
});

test('affiche un état indisponible propre sans clé, sans aucun appel au serveur', async ({ page }) => {
  let chatRequests = 0;
  await page.route('**/api/quizzes/ai-chat', async (route) => {
    chatRequests += 1;
    await route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
  });
  await loginHost(page, false);
  await page.click('#toggle-builder');
  await expect(page.locator('#ai-chat')).toBeVisible();
  await expect(page.locator('#ai-chat')).toHaveClass(/ai-chat--unavailable/);
  await expect(page.locator('#ai-chat-badge')).toBeVisible();
  await expect(page.locator('#ai-chat-badge')).toHaveText('Indisponible');
  await expect(page.locator('#ai-chat-unavailable')).toBeVisible();
  await expect(page.locator('#ai-chat-unavailable')).toContainText('OPENAI_API_KEY');
  await expect(page.locator('#ai-chat-input')).toBeDisabled();
  await expect(page.locator('#ai-chat-send')).toBeDisabled();
  await page.locator('#ai-chat-input').evaluate((el) => {
    const form = document.querySelector('#ai-chat-form');
    form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(100);
  expect(chatRequests).toBe(0);
  await expect(page.locator('.ai-chat__bubble')).toHaveCount(0);
});

test('une erreur serveur, réseau ou un no-op ne corrompt jamais le brouillon et restaure la demande', async ({ page }) => {
  const chatCalls: any[] = [];
  await page.route('**/api/quizzes/ai-chat', async (route) => {
    chatCalls.push(route.request().postDataJSON());
    const callNumber = chatCalls.length;
    if (callNumber === 1) {
      await route.fulfill({
        status: 502,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'ai_chat_failed', message: "Le service d'IA est indisponible pour le moment." }),
      });
      return;
    }
    if (callNumber === 2) {
      await route.abort('failed');
      return;
    }
    if (callNumber === 3) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          reply: 'Rien à modifier.',
          title: 'Quiz stable',
          theme: '',
          rounds: [baseRound],
          count: 1,
          changed: false,
          sources: { preview: 0, youtube: 0 },
          applied: { added: 0, removed: 0, replaced: 0, updated: 0, moved: 0, titleChanged: false, operations: 0 },
          skipped: [],
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ reply: 'ok' }),
    });
  });

  await loginHost(page, true);
  await openBuilderWithRound(page, 'Quiz stable');
  const block = page.locator('.builder-round').first();

  // Erreur serveur : alerte, bulle optimiste retirée, demande restaurée, brouillon intact.
  await page.fill('#ai-chat-input', 'Ajoute un morceau');
  await page.click('#ai-chat-send');
  await expect(page.locator('#ai-chat-error')).toBeVisible();
  await expect(page.locator('#ai-chat-error')).toContainText("Le service d'IA est indisponible");
  await expect(page.locator('#ai-chat-input')).toHaveValue('Ajoute un morceau');
  await expect(page.locator('#ai-chat-send')).toBeEnabled();
  await expect(page.locator('#ai-chat-status')).toHaveText('');
  await expect(page.locator('#ai-chat-log')).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('.ai-chat__bubble')).toHaveCount(0);
  await expect(page.locator('#ai-chat-empty')).toBeVisible();
  await expect(page.locator('#quiz-title')).toHaveValue('Quiz stable');
  await expect(page.locator('.builder-round')).toHaveCount(1);
  await expect(block.locator('.r-q')).toHaveValue('Quel est ce morceau ?');
  await expect(page.locator('#ai-chat-clear')).toBeHidden();

  // Erreur réseau : même garantie.
  await page.fill('#ai-chat-input', 'Encore une demande');
  await page.click('#ai-chat-send');
  await expect(page.locator('#ai-chat-error')).toContainText('Erreur réseau');
  await expect(page.locator('#ai-chat-input')).toHaveValue('Encore une demande');
  await expect(page.locator('.ai-chat__bubble')).toHaveCount(0);
  await expect(page.locator('.builder-round')).toHaveCount(1);

  // No-op : la réponse est affichée et ajoutée à la conversation, sans toucher au brouillon.
  await page.fill('#ai-chat-input', 'Ne change rien');
  await page.click('#ai-chat-send');
  await expect(page.locator('.ai-chat__bubble--user')).toContainText('Ne change rien');
  await expect(page.locator('.ai-chat__bubble--assistant')).toContainText('Rien à modifier.');
  await expect(page.locator('#ai-chat-status')).toContainText('Aucune modification');
  await expect(page.locator('#ai-chat-input')).toHaveValue('');
  await expect(page.locator('#ai-chat-clear')).toBeVisible();
  await expect(page.locator('#quiz-title')).toHaveValue('Quiz stable');
  await expect(page.locator('.builder-round')).toHaveCount(1);
  const options = await page.locator('.builder-round .r-opt').evaluateAll((els) =>
    els.map((el) => (el as HTMLInputElement).value),
  );
  expect(options).toEqual(['Alpha', 'Beta', 'Gamma', 'Delta']);

  // Réponse 200 mal formée : erreur explicite, brouillon toujours intact.
  await page.fill('#ai-chat-input', 'Réponse cassée');
  await page.click('#ai-chat-send');
  await expect(page.locator('#ai-chat-error')).toContainText('Réponse inattendue');
  await expect(page.locator('#ai-chat-input')).toHaveValue('Réponse cassée');
  await expect(page.locator('.ai-chat__bubble--user')).toHaveCount(1);
  await expect(page.locator('.ai-chat__bubble--assistant')).toHaveCount(1);
  await expect(page.locator('.builder-round')).toHaveCount(1);
});

test('un schéma LLM incompréhensible affiche une alerte claire sans nouvelle bulle ni altération du brouillon', async ({ page }) => {
  const calls: any[] = [];
  const ownerMessage =
    'Modifie les questions pour que les jeux vidéos, et animés soit entre les années 2000-2025, avec une tolérance avec Star Wars et Terminator';
  const schemaMessage =
    "Le service d'IA a renvoyé une modification incompréhensible ou non prise en charge : aucune modification n'a été appliquée. Reformule ta demande ou réessaie.";
  await page.route('**/api/quizzes/ai-chat', async (route) => {
    calls.push(route.request().postDataJSON());
    if (calls.length === 1) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          reply: "J'ai reformulé la question.",
          title: 'Quiz science-fiction',
          theme: '',
          rounds: [{ ...baseRound, question: 'Quelle est la bonne réponse ?' }],
          count: 1,
          changed: true,
          sources: { preview: 0, youtube: 0 },
          applied: { added: 0, removed: 0, replaced: 0, updated: 1, moved: 0, titleChanged: false, operations: 1 },
          skipped: [],
        }),
      });
      return;
    }
    await route.fulfill({
      status: 502,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'ai_chat_failed', message: schemaMessage }),
    });
  });

  await loginHost(page, true);
  await openBuilderWithRound(page, 'Quiz science-fiction');

  await page.fill('#ai-chat-input', 'Reformule la question');
  await page.click('#ai-chat-send');
  await expect(page.locator('.ai-chat__bubble--assistant')).toHaveCount(1);
  await expect(page.locator('.ai-chat__bubble--assistant')).toContainText("J'ai reformulé la question.");
  await expect(page.locator('.builder-round').first().locator('.r-q')).toHaveValue('Quelle est la bonne réponse ?');
  expect(calls[0].draft.title).toBe('Quiz science-fiction');

  // Second tour en échec de schéma : alerte compréhensible, demande restaurée,
  // aucune nouvelle bulle assistant ni faux succès, brouillon et tour précédent intacts.
  await page.fill('#ai-chat-input', ownerMessage);
  await page.click('#ai-chat-send');
  await expect(page.locator('#ai-chat-error')).toBeVisible();
  await expect(page.locator('#ai-chat-error')).toContainText('incompréhensible ou non prise en charge');
  await expect(page.locator('#ai-chat-error')).toContainText("aucune modification n'a été appliquée");
  await expect(page.locator('#ai-chat-error')).toContainText('Reformule ta demande ou réessaie');
  await expect(page.locator('#ai-chat-input')).toHaveValue(ownerMessage);
  await expect(page.locator('#ai-chat-status')).toHaveText('');
  await expect(page.locator('.ai-chat__bubble--assistant')).toHaveCount(1);
  await expect(page.locator('.ai-chat__bubble--assistant').last()).not.toContainText(/harmonis|adapté les questions/i);
  await expect(page.locator('.ai-chat__bubble--user')).toHaveCount(1);
  await expect(page.locator('#ai-chat-send')).toBeEnabled();
  await expect(page.locator('#ai-chat-log')).toHaveAttribute('aria-busy', 'false');
  expect(calls[1].message).toBe(ownerMessage);
  expect(calls[1].history).toEqual([
    { role: 'user', content: 'Reformule la question' },
    { role: 'assistant', content: "J'ai reformulé la question." },
  ]);
  await expect(page.locator('.builder-round')).toHaveCount(1);
  await expect(page.locator('.builder-round').first().locator('.r-q')).toHaveValue('Quelle est la bonne réponse ?');
  await expect(page.locator('.builder-round').first().locator('.r-opt').nth(0)).toHaveValue('Alpha');
  await expect(page.locator('#quiz-title')).toHaveValue('Quiz science-fiction');

  // Après rechargement, les bulles persistées restent le tour réussi précédent
  // et la demande en échec revient dans le composer sans auto-envoi ni bulle en trop.
  await page.reload();
  await expect(page.locator('#screen-home')).toHaveClass(/screen--active/);
  await page.click('#toggle-builder');
  await expect(page.locator('#builder')).toBeVisible();
  await expect(page.locator('.ai-chat__bubble--assistant')).toHaveCount(1);
  await expect(page.locator('.ai-chat__bubble--assistant')).toContainText("J'ai reformulé la question.");
  await expect(page.locator('.ai-chat__bubble--user')).toHaveCount(1);
  await expect(page.locator('.ai-chat__bubble--user')).toContainText('Reformule la question');
  await expect(page.locator('#ai-chat-input')).toHaveValue(ownerMessage);
  await page.waitForTimeout(250);
  expect(calls).toHaveLength(2);
});

test('applique le retrait de l’artiste dans les options du DOM et reste honnête sans changement effectif', async ({ page }) => {
  const chatCalls: any[] = [];
  const removedReply =
    "J'ai retiré le nom de l'artiste des propositions de réponse pour les manches : les options ne contiennent plus que le titre du morceau (la bonne réponse reste au même index).";
  const artistRemovedRound = {
    youtube: '',
    audioSource: 'preview',
    previewProvider: 'itunes',
    previewProviderId: '222',
    previewUrl: 'https://preview.test/piaf.wav',
    artworkUrl: 'https://preview.test/piaf.jpg',
    previewTitle: 'La vie en rose',
    previewArtist: 'Édith Piaf',
    startSeconds: 0,
    durationSeconds: 20,
    question: 'Quel est ce morceau ?',
    options: ['La vie en rose', 'Non, je ne regrette rien', 'La Bohème', 'Sous le ciel de Paris'],
    correctIndex: 0,
    answerLabel: 'Édith Piaf — La vie en rose',
  };
  await page.route('**/api/quizzes/ai-chat', async (route) => {
    chatCalls.push(route.request().postDataJSON());
    const callNumber = chatCalls.length;
    if (callNumber === 1) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          reply: removedReply,
          title: 'Pixel Mélodies',
          theme: '',
          rounds: [artistRemovedRound],
          count: 1,
          changed: true,
          sources: { preview: 1, youtube: 0 },
          applied: { added: 0, removed: 0, replaced: 0, updated: 1, moved: 0, titleChanged: false, operations: 1 },
          skipped: [],
        }),
      });
      return;
    }
    // Le serveur peut renvoyer une réponse LLM trompeuse avec changed:false :
    // l'UI doit afficher une explication honnête et ne pas toucher au brouillon.
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        reply: "J'ai encore modifié les propositions de réponse.",
        title: 'Pixel Mélodies',
        theme: '',
        rounds: [artistRemovedRound],
        count: 1,
        changed: false,
        sources: { preview: 1, youtube: 0 },
        applied: { added: 0, removed: 0, replaced: 0, updated: 0, moved: 0, titleChanged: false, operations: 0 },
        skipped: [],
      }),
    });
  });

  await loginHost(page, true);
  await openBuilderWithRound(page, 'Pixel Mélodies');
  const block = page.locator('.builder-round').first();
  await block.locator('.r-answer').fill('Édith Piaf — La vie en rose');
  const withArtist = [
    'Édith Piaf — La vie en rose',
    'Non, je ne regrette rien',
    'La Bohème',
    'Sous le ciel de Paris',
  ];
  for (let i = 0; i < withArtist.length; i += 1) {
    await block.locator('.r-opt').nth(i).fill(withArtist[i]);
  }

  await page.fill('#ai-chat-input', "Tu peux retirer le nom de l'artiste dans les réponses");
  await page.click('#ai-chat-send');
  await expect(page.locator('.ai-chat__bubble--assistant')).toHaveCount(1);
  await expect(page.locator('.ai-chat__bubble--assistant')).toContainText(removedReply);
  await expect(page.locator('#ai-chat-status')).toContainText('Brouillon mis à jour');
  await expect(page.locator('#ai-chat-error')).toHaveText('');
  expect(chatCalls[0].draft.rounds[0].options).toEqual(withArtist);

  const updatedBlock = page.locator('.builder-round').first();
  expect(
    await updatedBlock.locator('.r-opt').evaluateAll((els) =>
      els.map((el) => (el as HTMLInputElement).value),
    ),
  ).toEqual(['La vie en rose', 'Non, je ne regrette rien', 'La Bohème', 'Sous le ciel de Paris']);
  await expect(updatedBlock.locator('.option-input-row').nth(0).locator('input[type="radio"]')).toBeChecked();
  await expect(updatedBlock.locator('.option-input-row').nth(2).locator('input[type="radio"]')).not.toBeChecked();
  await expect(updatedBlock.locator('.r-answer')).toHaveValue('Édith Piaf — La vie en rose');
  await expect(updatedBlock.locator('.r-preview-provider')).toHaveValue('itunes');
  await expect(updatedBlock.locator('.r-preview-provider-id')).toHaveValue('222');
  await expect(updatedBlock.locator('.r-preview-url')).toHaveValue('https://preview.test/piaf.wav');
  await expect(updatedBlock.locator('.r-preview-selected')).toContainText('La vie en rose');
  await expect(updatedBlock.locator('.r-preview-selected')).toContainText('Édith Piaf · iTunes');

  // Second tour no-op : la réponse assistant et le statut sont honnêtes, le DOM reste identique.
  await page.fill('#ai-chat-input', 'Finalement ne change rien');
  await page.click('#ai-chat-send');
  await expect(page.locator('.ai-chat__bubble--assistant')).toHaveCount(2);
  await expect(page.locator('.ai-chat__bubble--assistant').last()).toContainText(
    "Aucune modification effective n'a été appliquée au brouillon.",
  );
  await expect(page.locator('.ai-chat__bubble--assistant').last()).not.toContainText(
    "J'ai encore modifié",
  );
  await expect(page.locator('#ai-chat-status')).toHaveText('Aucune modification appliquée au brouillon.');
  await expect(page.locator('.builder-round')).toHaveCount(1);
  expect(
    await page.locator('.builder-round').first().locator('.r-opt').evaluateAll((els) =>
      els.map((el) => (el as HTMLInputElement).value),
    ),
  ).toEqual(['La vie en rose', 'Non, je ne regrette rien', 'La Bohème', 'Sous le ciel de Paris']);
  await expect(page.locator('.builder-round').first().locator('.r-answer')).toHaveValue(
    'Édith Piaf — La vie en rose',
  );
});

test('applique l harmonisation d une proposition film complétée dans le DOM sans sauvegarde automatique', async ({ page }) => {
  const chatCalls: any[] = [];
  const harmonizedRound = {
    ...baseRound,
    audioSource: 'preview',
    previewProvider: 'itunes',
    previewProviderId: '781',
    previewUrl: 'https://preview.test/imperial.wav',
    previewTitle: 'The Imperial March',
    previewArtist: 'John Williams',
    question: 'De quel film provient cette musique ?',
    options: [
      "Star Wars, épisode V : L'Empire contre-attaque",
      'Star Wars, épisode IV : Un nouvel espoir',
      'Star Wars, épisode VI : Le Retour du Jedi',
      'Rogue One: A Star Wars Story',
    ],
    correctIndex: 0,
    answerLabel: "Star Wars, épisode V : L'Empire contre-attaque — The Imperial March (John Williams)",
  };
  let savePosts = 0;
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.pathname === '/api/quizzes' && req.method() === 'POST') savePosts += 1;
  });
  await page.route('**/api/quizzes/ai-chat', async (route) => {
    chatCalls.push(route.request().postDataJSON());
    const callNumber = chatCalls.length;
    if (callNumber === 1) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          reply: "J'ai complété le titre du film de la manche.",
          title: 'Blindtest science-fiction',
          theme: '',
          rounds: [harmonizedRound],
          count: 1,
          changed: true,
          sources: { preview: 1, youtube: 0 },
          applied: { added: 0, removed: 0, replaced: 0, updated: 1, moved: 0, titleChanged: false, operations: 1 },
          skipped: [],
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        reply: "J'ai harmonisé les propositions pour que chaque titre soit complet.",
        title: 'Blindtest science-fiction',
        theme: '',
        rounds: [harmonizedRound],
        count: 1,
        changed: false,
        sources: { preview: 1, youtube: 0 },
        applied: { added: 0, removed: 0, replaced: 0, updated: 0, moved: 0, titleChanged: false, operations: 0 },
        skipped: [],
      }),
    });
  });

  await loginHost(page, true);
  await openBuilderWithRound(page, 'Blindtest science-fiction');
  const block = page.locator('.builder-round').first();
  await block.locator('.r-q').fill('De quel film provient cette musique ?');
  await block.locator('.r-answer').fill("Star Wars, épisode V : L'Empire contre-attaque — The Imperial March (John Williams)");
  const incomplete = [
    "L'Empire contre-attaque",
    'Star Wars, épisode IV : Un nouvel espoir',
    'Star Wars, épisode VI : Le Retour du Jedi',
    'Rogue One: A Star Wars Story',
  ];
  for (let i = 0; i < incomplete.length; i += 1) {
    await block.locator('.r-opt').nth(i).fill(incomplete[i]);
  }

  await page.fill('#ai-chat-input', "Repasse un peu sur toutes les propositions pour t'aligner, genre là sur l'empire contre attaque c'est pas très correct");
  await page.click('#ai-chat-send');
  await expect(page.locator('.ai-chat__bubble--assistant')).toContainText("J'ai complété le titre du film");
  await expect(page.locator('#ai-chat-status')).toContainText('Brouillon mis à jour');
  await expect(block.locator('.r-opt').nth(0)).toHaveValue("Star Wars, épisode V : L'Empire contre-attaque");
  await expect(block.locator('.r-answer')).toHaveValue("Star Wars, épisode V : L'Empire contre-attaque — The Imperial March (John Williams)");
  expect(savePosts).toBe(0);

  // Le serveur/LLM répond ensuite un texte mensonger avec changed:false :
  // l'UI n'affiche pas le faux succès et ne modifie pas le brouillon.
  await page.fill('#ai-chat-input', "Repasse encore sur toutes les propositions");
  await page.click('#ai-chat-send');
  await expect(page.locator('.ai-chat__bubble--assistant').last()).toContainText(
    "Aucune modification effective n'a été appliquée au brouillon.",
  );
  await expect(page.locator('.ai-chat__bubble--assistant').last()).not.toContainText('harmonisé');
  await expect(page.locator('#ai-chat-status')).toHaveText('Aucune modification appliquée au brouillon.');
  await expect(block.locator('.r-opt').nth(0)).toHaveValue("Star Wars, épisode V : L'Empire contre-attaque");
  expect(savePosts).toBe(0);
});

test('applique immédiatement une reformulation de questions sur plusieurs manches dans le DOM', async ({ page }) => {
  const chatCalls: any[] = [];
  const reply =
    "J'ai précisé dans les questions que ce thème est tiré d'un jeu vidéo, pour les 2 manches.";
  const newQuestion = "Ce thème est tiré d'un jeu vidéo : quel est ce morceau ?";
  let savePosts = 0;
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.pathname === '/api/quizzes' && req.method() === 'POST') savePosts += 1;
  });
  await page.route('**/api/quizzes/ai-chat', async (route) => {
    chatCalls.push(route.request().postDataJSON());
    const rounds = [
      { ...baseRound, question: newQuestion },
      {
        ...baseRound,
        question: newQuestion,
        options: ['Undertale', 'Minecraft', 'Halo', 'The Legend of Zelda'],
        answerLabel: 'Toby Fox — Megalovania',
      },
    ];
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        reply,
        title: 'Pixel Mélodies',
        theme: 'jeux vidéo',
        rounds,
        count: rounds.length,
        changed: true,
        sources: { preview: 0, youtube: 0 },
        applied: {
          added: 0, removed: 0, replaced: 0, updated: 2, moved: 0, titleChanged: false, operations: 2,
        },
        skipped: [],
      }),
    });
  });

  await loginHost(page, true);
  await openBuilderWithRound(page, 'Pixel Mélodies');
  await page.click('#add-round');
  await expect(page.locator('.builder-round')).toHaveCount(2);
  const second = page.locator('.builder-round').nth(1);
  await second.locator('.r-q').fill('Quel est ce morceau ?');
  const gameOptions = ['Undertale', 'Minecraft', 'Halo', 'The Legend of Zelda'];
  for (let i = 0; i < gameOptions.length; i += 1) {
    await second.locator('.r-opt').nth(i).fill(gameOptions[i]);
  }

  await page.fill('#ai-chat-input', "Précise dans les questions que ce thème est tiré d'un jeu vidéo");
  await page.click('#ai-chat-send');
  await expect(page.locator('.ai-chat__bubble--assistant')).toContainText(reply);
  await expect(page.locator('#ai-chat-status')).toContainText('Brouillon mis à jour');
  await expect(page.locator('#ai-chat-error')).toHaveText('');
  expect(chatCalls).toHaveLength(1);
  expect(chatCalls[0].message).toBe("Précise dans les questions que ce thème est tiré d'un jeu vidéo");
  expect(chatCalls[0].draft.rounds.map((r: any) => r.question)).toEqual([
    'Quel est ce morceau ?',
    'Quel est ce morceau ?',
  ]);
  expect(chatCalls[0].draft.rounds[1].options).toEqual(gameOptions);

  await expect(page.locator('.builder-round')).toHaveCount(2);
  const updated = page.locator('.builder-round');
  await expect(updated.nth(0).locator('.r-q')).toHaveValue(newQuestion);
  await expect(updated.nth(1).locator('.r-q')).toHaveValue(newQuestion);
  const firstOptions = await updated.nth(0).locator('.r-opt').evaluateAll((els) =>
    els.map((el) => (el as HTMLInputElement).value),
  );
  expect(firstOptions).toEqual(['Alpha', 'Beta', 'Gamma', 'Delta']);
  const secondOptions = await updated.nth(1).locator('.r-opt').evaluateAll((els) =>
    els.map((el) => (el as HTMLInputElement).value),
  );
  expect(secondOptions).toEqual(gameOptions);
  await expect(updated.nth(1).locator('.r-answer')).toHaveValue('Toby Fox — Megalovania');
  await expect(page.locator('#quiz-title')).toHaveValue('Pixel Mélodies');
  expect(savePosts).toBe(0);
});

test('applique immédiatement une question « jeu vidéo » avec options noms de jeux et réponse révélée cohérente dans le DOM', async ({ page }) => {
  const chatCalls: any[] = [];
  const reply =
    "J'ai reformulé les questions en demandant le jeu vidéo et adapté les propositions.";
  const newQuestion = 'De quel jeu vidéo provient ce thème ?';
  const gameOptions = ['Halo', 'Mass Effect', 'The Elder Scrolls', 'Uncharted'];
  const captureAnswerLabel = "Halo — Halo Theme (Martin O'Donnell & Michael Salvatori)";
  const updatedRound = {
    youtube: '',
    audioSource: 'preview',
    previewProvider: 'itunes',
    previewProviderId: '3010',
    previewUrl: 'https://preview.test/halo.wav',
    artworkUrl: 'https://preview.test/halo.jpg',
    previewTitle: 'Halo Theme Mjolnir Mix',
    previewArtist: "Martin O'Donnell & Michael Salvatori",
    startSeconds: 0,
    durationSeconds: 20,
    question: newQuestion,
    options: gameOptions,
    correctIndex: 0,
    answerLabel: captureAnswerLabel,
  };
  let savePosts = 0;
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.pathname === '/api/quizzes' && req.method() === 'POST') savePosts += 1;
  });
  await page.route('**/api/quizzes/ai-chat', async (route) => {
    chatCalls.push(route.request().postDataJSON());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        reply,
        title: 'Thèmes de jeux vidéo',
        theme: 'jeux vidéo',
        rounds: [updatedRound],
        count: 1,
        changed: true,
        sources: { preview: 1, youtube: 0 },
        applied: { added: 0, removed: 0, replaced: 0, updated: 1, moved: 0, titleChanged: false, operations: 1 },
        skipped: [],
      }),
    });
  });

  await loginHost(page, true);
  await openBuilderWithRound(page, 'Thèmes de jeux vidéo');
  const block = page.locator('.builder-round').first();
  const oldOptions = ['Halo Theme', 'Mass Effect Theme', 'Elder Scrolls Theme', 'Uncharted Theme'];
  for (let i = 0; i < oldOptions.length; i += 1) {
    await block.locator('.r-opt').nth(i).fill(oldOptions[i]);
  }
  await block.locator('.r-answer').fill("Martin O'Donnell & Michael Salvatori — Halo Theme Mjolnir Mix");

  const message = 'reformule les questions en : de quel jeu vidéo provient ce thème ?';
  await page.fill('#ai-chat-input', message);
  await page.click('#ai-chat-send');
  await expect(page.locator('.ai-chat__bubble--assistant')).toContainText(reply);
  await expect(page.locator('#ai-chat-status')).toContainText('Brouillon mis à jour');
  await expect(page.locator('#ai-chat-error')).toHaveText('');
  expect(chatCalls).toHaveLength(1);
  expect(chatCalls[0].message).toBe(message);
  expect(chatCalls[0].draft.rounds[0].question).toBe('Quel est ce morceau ?');
  expect(chatCalls[0].draft.rounds[0].options).toEqual(oldOptions);

  await expect(page.locator('.builder-round')).toHaveCount(1);
  const updated = page.locator('.builder-round').first();
  await expect(updated.locator('.r-q')).toHaveValue(newQuestion);
  expect(
    await updated.locator('.r-opt').evaluateAll((els) =>
      els.map((el) => (el as HTMLInputElement).value),
    ),
  ).toEqual(gameOptions);
  await expect(updated.locator('.option-input-row').nth(0).locator('input[type="radio"]')).toBeChecked();
  await expect(updated.locator('.option-input-row').nth(1).locator('input[type="radio"]')).not.toBeChecked();
  await expect(updated.locator('.r-answer')).toHaveValue(captureAnswerLabel);
  await expect(updated.locator('.r-preview-provider')).toHaveValue('itunes');
  await expect(updated.locator('.r-preview-provider-id')).toHaveValue('3010');
  await expect(updated.locator('.r-preview-url')).toHaveValue('https://preview.test/halo.wav');
  await expect(updated.locator('.r-preview-selected')).toContainText('Halo Theme Mjolnir Mix');
  await expect(updated.locator('.r-preview-selected')).toContainText("Martin O'Donnell & Michael Salvatori · iTunes");
  await expect(page.locator('#quiz-title')).toHaveValue('Thèmes de jeux vidéo');
  expect(savePosts).toBe(0);
});

test('le chat reste lisible sans débordement horizontal à 1280×720 et 375×812, mouvement réduit respecté', async ({ page }) => {
  await page.route('**/api/quizzes/ai-chat', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        reply: 'Réponse assez longue pour vérifier le retour à la ligne automatique dans la bulle de conversation sans provoquer de débordement horizontal.',
        title: 'Quiz responsive',
        theme: '',
        rounds: [baseRound],
        count: 1,
        changed: false,
        sources: { preview: 0, youtube: 0 },
        applied: { added: 0, removed: 0, replaced: 0, updated: 0, moved: 0, titleChanged: false, operations: 0 },
        skipped: [],
      }),
    });
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await loginHost(page, true);
  await openBuilderWithRound(page, 'Quiz responsive');
  await expect(page.locator('#host-sidebar')).toBeVisible();
  await page.fill('#ai-chat-input', 'Donne une réponse !');
  await page.click('#ai-chat-send');
  await expect(page.locator('.ai-chat__bubble--assistant')).toBeVisible();
  expect(await page.locator('.ai-chat__bubble--assistant').evaluate((el) => getComputedStyle(el).animationName))
    .toBe('none');

  for (const viewport of [{ width: 1280, height: 720 }, { width: 375, height: 812 }]) {
    await page.setViewportSize(viewport);
    if (viewport.width < 1024) {
      await page.click('.builder3__tabs .tab-btn[data-tab="chat"]');
    }
    await expect(page.locator('#ai-chat-log')).toBeVisible();
    const metrics = await page.evaluate(() => {
      const chat = document.querySelector('#ai-chat') as HTMLElement;
      const bubble = document.querySelector('.ai-chat__bubble--assistant') as HTMLElement;
      const chatRect = chat.getBoundingClientRect();
      const bubbleRect = bubble.getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        chatLeft: chatRect.left,
        chatRight: chatRect.right,
        bubbleRight: bubbleRect.right,
        innerWidth: window.innerWidth,
      };
    });
    expect(metrics.overflow).toBeLessThanOrEqual(0);
    expect(metrics.chatLeft).toBeGreaterThanOrEqual(0);
    expect(metrics.chatRight).toBeLessThanOrEqual(metrics.innerWidth);
    expect(metrics.bubbleRight).toBeLessThanOrEqual(metrics.chatRight + 1);
  }
});

test('applique une manche image du chat au brouillon sans sauvegarde automatique et préserve le no-op/erreur', async ({ page }) => {
  await page.route('https://preview.test/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1X1 });
  });

  const imageRound = {
    youtube: '',
    image: 'https://preview.test/eiffel.png',
    startSeconds: 0,
    durationSeconds: 20,
    question: 'Quel monument est représenté ?',
    options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
    correctIndex: 0,
    answerLabel: 'Paris — Tour Eiffel',
  };
  const chatCalls: any[] = [];
  let savePosts = 0;
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.pathname === '/api/quizzes' && req.method() === 'POST') savePosts += 1;
  });
  await page.route('**/api/quizzes/ai-chat', async (route) => {
    chatCalls.push(route.request().postDataJSON());
    const callNumber = chatCalls.length;
    if (callNumber === 1) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          reply: "J'ai ajouté la Tour Eiffel en indice visuel.",
          title: 'Monuments de Paris',
          theme: '',
          rounds: [imageRound],
          count: 1,
          changed: true,
          sources: { preview: 0, youtube: 0, image: 1 },
          applied: {
            added: 1, removed: 0, replaced: 0, updated: 0, moved: 0, titleChanged: true, operations: 1,
          },
          skipped: [],
        }),
      });
      return;
    }
    if (callNumber === 2) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          reply: 'Image non appliquée.',
          title: 'Monuments de Paris',
          theme: '',
          rounds: [imageRound],
          count: 1,
          changed: false,
          sources: { preview: 0, youtube: 0, image: 1 },
          applied: {
            added: 0, removed: 0, replaced: 0, updated: 0, moved: 0, titleChanged: false, operations: 1,
          },
          skipped: [
            { title: 'Louvre', reason: 'image_unavailable', detail: 'Image refusée.' },
          ],
        }),
      });
      return;
    }
    await route.fulfill({
      status: 502,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'ai_chat_failed', message: "Le service d'IA est indisponible pour le moment." }),
    });
  });

  await loginHost(page, true);
  await openBuilderWithRound(page, 'Quiz avant image');
  const block = page.locator('.builder-round').first();
  await expect(block.locator('.r-img')).toHaveValue('');
  await expect(block.locator('.r-img-preview')).toBeHidden();

  await page.fill('#ai-chat-input', 'Ajoute la Tour Eiffel en indice visuel');
  await page.click('#ai-chat-send');
  await expect(page.locator('.ai-chat__bubble--assistant')).toContainText("J'ai ajouté la Tour Eiffel");
  await expect(page.locator('#quiz-title')).toHaveValue('Monuments de Paris');
  await expect(page.locator('.builder-round')).toHaveCount(1);
  await expect(block.locator('.r-img')).toHaveValue('https://preview.test/eiffel.png');
  await expect(block.locator('.r-img-preview')).toBeVisible();
  await expect(block.locator('.r-img-preview img')).toHaveAttribute('src', 'https://preview.test/eiffel.png');
  await expect.poll(async () => block.locator('.r-img-preview img').evaluate((img: HTMLImageElement) => (
    img.complete && img.naturalWidth > 0
  ))).toBeTruthy();
  await expect(block.locator('.r-yt')).toHaveValue('');
  await expect(block.locator('.r-audio-source')).toHaveValue('');
  await expect(block.locator('.r-preview-selected')).toBeHidden();
  const options = await block.locator('.r-opt').evaluateAll((els) =>
    els.map((el) => (el as HTMLInputElement).value),
  );
  expect(options).toEqual(['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur']);
  await expect(block.locator('.r-q')).toHaveValue('Quel monument est représenté ?');
  await expect(block.locator('.r-answer')).toHaveValue('Paris — Tour Eiffel');
  await expect(page.locator('#ai-chat-status')).toContainText('Brouillon mis à jour');
  expect(savePosts).toBe(0);
  expect(chatCalls[0].draft.rounds[0].image).toBe('');

  // No-op : la réponse honnête est affichée et l'image reste dans le brouillon.
  await page.fill('#ai-chat-input', "Change l'image par le Louvre");
  await page.click('#ai-chat-send');
  await expect(page.locator('.ai-chat__bubble--assistant').last()).toContainText('Image non appliquée.');
  await expect(page.locator('.ai-chat__bubble--assistant').last())
    .toContainText("Aucune modification effective n'a été appliquée au brouillon.");
  await expect(page.locator('#ai-chat-status')).toHaveText('Aucune modification appliquée au brouillon.');
  expect(chatCalls[1].draft.rounds[0].image).toBe('https://preview.test/eiffel.png');
  await expect(block.locator('.r-img')).toHaveValue('https://preview.test/eiffel.png');
  await expect(block.locator('.r-img-preview')).toBeVisible();
  await expect(page.locator('#quiz-title')).toHaveValue('Monuments de Paris');
  expect(savePosts).toBe(0);

  // Erreur serveur : demande restaurée, brouillon image intact.
  await page.fill('#ai-chat-input', 'Remplace par une autre image');
  await page.click('#ai-chat-send');
  await expect(page.locator('#ai-chat-error')).toContainText("Le service d'IA est indisponible");
  await expect(page.locator('#ai-chat-input')).toHaveValue('Remplace par une autre image');
  await expect(block.locator('.r-img')).toHaveValue('https://preview.test/eiffel.png');
  await expect(block.locator('.r-img-preview')).toBeVisible();
  const optionsAfter = await block.locator('.r-opt').evaluateAll((els) =>
    els.map((el) => (el as HTMLInputElement).value),
  );
  expect(optionsAfter).toEqual(['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur']);
  expect(savePosts).toBe(0);
});


test('applique une manche image manquante depuis le chat, affiche le badge et permet de la compléter sans blocage', async ({ page }) => {
  await page.route('https://preview.test/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1X1 });
  });

  const missingRound = {
    youtube: '',
    imageMissing: true,
    startSeconds: 0,
    durationSeconds: 20,
    question: 'Quel musée est représenté ?',
    options: ['Louvre', 'Orsay', 'Pompidou', 'Versailles'],
    correctIndex: 0,
    answerLabel: 'Paris — Louvre',
  };
  const chatRounds = [
    {
      youtube: '',
      image: 'https://preview.test/eiffel.png',
      startSeconds: 0,
      durationSeconds: 20,
      question: 'Quel monument est représenté ?',
      options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
      correctIndex: 0,
      answerLabel: 'Paris — Tour Eiffel',
    },
    missingRound,
  ];
  const missingReply =
    "Modifications appliquées : 1 manche ajoutée, 1 manche mise à jour ; " +
    "image manquante pour la manche 2 — tu peux l'ajouter ou la modifier dans l'éditeur.";
  const chatCalls: any[] = [];
  await page.route('**/api/quizzes/ai-chat', async (route) => {
    chatCalls.push(route.request().postDataJSON());
    const callNumber = chatCalls.length;
    if (callNumber === 1) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          reply: missingReply,
          title: 'Monuments de Paris',
          theme: '',
          rounds: chatRounds,
          count: 2,
          changed: true,
          sources: { preview: 0, youtube: 0, image: 1 },
          applied: {
            added: 1, removed: 0, replaced: 0, updated: 1, moved: 0, titleChanged: true, operations: 2,
          },
          skipped: [],
          missingImages: [
            {
              title: 'Louvre',
              artist: 'Paris',
              detail: 'Recherche limitée par le fournisseur (HTTP 429).',
              failureCode: 'rate_limited',
              roundIndex: 1,
            },
          ],
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        reply: "Aucune image trouvée pour la manche 2.",
        title: 'Monuments de Paris',
        theme: '',
        rounds: chatRounds,
        count: 2,
        changed: false,
        sources: { preview: 0, youtube: 0, image: 1 },
        applied: {
          added: 0, removed: 0, replaced: 0, updated: 0, moved: 0, titleChanged: false, operations: 1,
        },
        skipped: [],
        missingImages: [
          {
            title: 'Louvre',
            artist: 'Paris',
            detail: 'Aucune image libre trouvée.',
            failureCode: 'no_result',
            roundIndex: 1,
          },
        ],
      }),
    });
  });

  await loginHost(page, true);
  await openBuilderWithRound(page, 'Quiz avant image manquante');

  await page.fill('#ai-chat-input', 'Ajoute le Louvre en indice visuel');
  await page.click('#ai-chat-send');
  const assistantBubble = page.locator('.ai-chat__bubble--assistant').last();
  await expect(assistantBubble).toContainText('Modifications appliquées : 1 manche ajoutée, 1 manche mise à jour');
  await expect(assistantBubble).toContainText("image manquante pour la manche 2 — tu peux l'ajouter ou la modifier dans l'éditeur");
  await expect(page.locator('#ai-chat-status')).toContainText('Brouillon mis à jour');
  await expect(page.locator('.builder-round')).toHaveCount(2);

  const railItems = page.locator('#rail-rounds .round-item');
  await expect(railItems).toHaveCount(2);
  await expect(railItems.nth(1).locator('.round-item__badge')).toBeVisible();
  await expect(railItems.nth(1).locator('.round-item__badge')).toHaveText('Image manquante');
  await expect(page.locator('#savebar-title')).toContainText('1 image manquante');
  await expect(page.locator('#savebar-hint')).toContainText('tu peux quand même enregistrer');
  await expect(page.locator('#save-quiz')).toBeEnabled();

  await railItems.nth(1).click();
  const block = page.locator('.builder-round').nth(1);
  await expect(block).toHaveClass(/builder-round--image-missing/);
  await expect(block.locator('.builder-round__warning')).toBeVisible();
  await expect(block.locator('.builder-round__warning')).toContainText('Image manquante');
  await expect(block.locator('.builder-round__status')).toContainText('Image manquante');
  await expect(block.locator('.r-img')).toHaveValue('');
  await expect(block.locator('.r-q')).toHaveValue('Quel musée est représenté ?');
  await expect(block.locator('.r-answer')).toHaveValue('Paris — Louvre');

  // Le brouillon envoyé au tour suivant conserve l'état imageMissing.
  await page.fill('#ai-chat-input', 'Remets une image sur la manche 2');
  await page.click('#ai-chat-send');
  await expect(page.locator('.ai-chat__bubble--assistant')).toHaveCount(2);
  await expect.poll(() => chatCalls.length).toBe(2);
  expect(chatCalls[1].draft.rounds[1]).toMatchObject({
    imageMissing: true,
    question: 'Quel musée est représenté ?',
    answerLabel: 'Paris — Louvre',
  });
  await expect(block).toHaveClass(/builder-round--image-missing/);

  // Ajouter une URL d'image valide retire le badge et permet d'enregistrer avec l'image.
  await block.locator('.r-img').fill('https://preview.test/louvre.png');
  await block.locator('.r-img').dispatchEvent('input');
  await expect(railItems.nth(1).locator('.round-item__badge')).toBeHidden();
  await expect(block.locator('.builder-round__warning')).toBeHidden();
  await expect(block.locator('.builder-round__status')).toContainText('Prête');
  await expect(block.locator('.r-img-preview')).toBeVisible();
  await expect(page.locator('#savebar-title')).toHaveText('Tout est prêt');

  const savedPromise = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/quizzes' && r.request().method() === 'POST',
  );
  await page.click('#save-quiz');
  const savedRes = await savedPromise;
  expect(savedRes.status()).toBe(201);
  const savedPayload = savedRes.request().postDataJSON();
  expect(savedPayload.title).toBe('Monuments de Paris');
  expect(savedPayload.rounds).toHaveLength(2);
  expect(savedPayload.rounds[0]).toMatchObject({
    image: 'https://preview.test/eiffel.png',
    question: 'Quel monument est représenté ?',
    options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
    answerLabel: 'Paris — Tour Eiffel',
  });
  expect(savedPayload.rounds[1]).toMatchObject({
    image: 'https://preview.test/louvre.png',
    question: 'Quel musée est représenté ?',
    options: ['Louvre', 'Orsay', 'Pompidou', 'Versailles'],
    answerLabel: 'Paris — Louvre',
  });
});


test('affiche une raison précise, le code et la référence de logs sans interpréter le HTML de l’erreur', async ({ page }) => {
  const requestId = 'ai-0123456789abcdef';
  const injected = '<img src=x onerror="window.__xss=1">';
  const reason = `Le service d'IA a renvoyé une modification incompréhensible ou non prise en charge (champ « operations » invalide) : aucune modification n'a été appliquée. Reformule ta demande ou réessaie. ${injected}`;
  const calls: any[] = [];
  await page.route('**/api/quizzes/ai-chat', async (route) => {
    calls.push(route.request().postDataJSON());
    await route.fulfill({
      status: 502,
      contentType: 'application/json',
      body: JSON.stringify({
        error: 'ai_chat_failed',
        code: 'schema_validation',
        failureType: 'schema_validation',
        requestId,
        message: reason,
      }),
    });
  });

  await loginHost(page, true);
  await openBuilderWithRound(page, 'Quiz diagnostic');
  await page.fill('#ai-chat-input', 'Repasse sur les doublons de films');
  await page.click('#ai-chat-send');

  const error = page.locator('#ai-chat-error');
  await expect(error).toBeVisible();
  await expect(error).toContainText('incompréhensible ou non prise en charge');
  await expect(error).toContainText('champ « operations » invalide');
  await expect(error).toContainText('aucune modification n\'a été appliquée');
  await expect(error).toContainText('Code : schema_validation.');
  await expect(error).toContainText(`Réf. logs : ${requestId}.`);
  await expect(error).toContainText(injected);
  expect(await error.locator('img').count()).toBe(0);
  expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
  expect(await error.evaluate((el) => el.innerHTML)).toContain('&lt;img');
  await expect(page.locator('#ai-chat-input')).toHaveValue('Repasse sur les doublons de films');
  await expect(page.locator('#ai-chat-send')).toBeEnabled();
  await expect(page.locator('.ai-chat__bubble')).toHaveCount(0);
  await expect(page.locator('#ai-chat-status')).toHaveText('');
  expect(calls).toHaveLength(1);
  expect(calls[0].scope).toMatch(/^draft:[A-Za-z0-9_-]+$/);
});

test('réponse vide du LLM : message clair, demande et pendingTurn conservés sans faux message assistant', async ({ page }) => {
  const requestId = 'ai-0123456789abcdef';
  const message = 'Repasse sur les questions du quiz';
  const sessionPosts: any[] = [];
  await page.route('**/api/ai-chat/session', async (route) => {
    if (route.request().method() === 'POST') sessionPosts.push(route.request().postDataJSON());
    await route.continue();
  });
  await page.route('**/api/quizzes/ai-chat', async (route) => {
    await route.fulfill({
      status: 502,
      contentType: 'application/json',
      body: JSON.stringify({
        error: 'ai_chat_failed',
        code: 'llm_empty_response',
        failureType: 'llm_empty_response',
        requestId,
        message: "Le service d'IA n'a pas répondu (réponse vide), réessaie dans un instant.",
      }),
    });
  });

  await loginHost(page, true);
  await openBuilderWithRound(page, 'Quiz réponse vide');
  await page.fill('#ai-chat-input', message);
  await page.click('#ai-chat-send');

  const error = page.locator('#ai-chat-error');
  await expect(error).toBeVisible();
  await expect(error).toContainText(
    "Le service d'IA n'a pas répondu (réponse vide), réessaie dans un instant.",
  );
  await expect(error).toContainText('Code : llm_empty_response.');
  await expect(error).toContainText(`Réf. logs : ${requestId}.`);
  await expect(page.locator('#ai-chat-input')).toHaveValue(message);
  await expect(page.locator('#ai-chat-input')).toBeEnabled();
  await expect(page.locator('#ai-chat-send')).toBeEnabled();
  await expect(page.locator('#ai-chat-status')).toHaveText('');
  await expect(page.locator('.ai-chat__bubble--user')).toHaveCount(0);
  await expect(page.locator('.ai-chat__bubble--assistant')).toHaveCount(0);
  await expect(page.locator('.builder-round')).toHaveCount(1);
  await expect(page.locator('.builder-round').first().locator('.r-opt').first()).toHaveValue('Alpha');

  const pendingPost = sessionPosts.find((payload) => payload?.pendingTurn === message);
  expect(pendingPost).toBeTruthy();
  const scope = String(pendingPost.scope);
  const session = await page.evaluate(async (currentScope) => {
    const res = await fetch(`/api/ai-chat/session?scope=${encodeURIComponent(currentScope)}`);
    return res.json();
  }, scope);
  expect(session.pendingTurn).toBe(message);
  expect(session.messages).toEqual([]);
});
