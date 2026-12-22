import { describe, it, expect, vi } from 'vitest';
import {
  AiQuizChat,
  EmptyPlaylistError,
  parseLlmChatResponse,
  AI_CHAT_MAX_HISTORY_MESSAGES,
  AI_CHAT_MAX_MESSAGE_LENGTH,
  AI_CHAT_MAX_OPERATIONS,
} from './ai-quiz-chat';
import { LLMGenerationError } from './ai-quiz';
import { PreviewService } from './previews';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function llmReply(payload: unknown, status = 200): Response {
  return jsonResponse({ choices: [{ message: { content: JSON.stringify(payload) } }] }, status);
}

function rawLlmReply(content: string, status = 200): Response {
  return jsonResponse({ choices: [{ message: { content } }] }, status);
}

function candidate(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Bohemian Rhapsody',
    artist: 'Queen',
    question: 'Quel est ce morceau ?',
    options: ['Bohemian Rhapsody', 'We Will Rock You', "Don't Stop Me Now", 'Under Pressure'],
    correctIndex: 0,
    answerLabel: 'Queen — Bohemian Rhapsody',
    ...overrides,
  };
}

function itunesTrack(overrides: Record<string, unknown> = {}) {
  return {
    wrapperType: 'track',
    kind: 'song',
    trackId: 111,
    trackName: 'Bohemian Rhapsody',
    artistName: 'Queen',
    collectionName: 'A Night At The Opera',
    artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/abc/100x100bb.jpg',
    previewUrl: 'https://audio-ssl.itunes.apple.com/preview.m4a',
    trackTimeMillis: 355000,
    ...overrides,
  };
}

function previewFetch(urls: {
  itunes?: Array<{ match: string; track: unknown }>;
  deezer?: Array<{ match: string; track: unknown }>;
}) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = decodeURIComponent(String(input));
    if (url.includes('itunes.apple.com/search')) {
      const found = (urls.itunes ?? []).find((entry) =>
        url.toLowerCase().includes(entry.match.toLowerCase()),
      );
      return jsonResponse({ results: found ? [found.track] : [] });
    }
    if (url.includes('api.deezer.com/search')) {
      const found = (urls.deezer ?? []).find((entry) =>
        url.toLowerCase().includes(entry.match.toLowerCase()),
      );
      return jsonResponse({ data: found ? [found.track] : [] });
    }
    throw new Error(`URL inattendue : ${url}`);
  });
}

function draftRound(overrides: Record<string, unknown> = {}) {
  return {
    youtube: '',
    audioSource: 'preview' as const,
    previewProvider: 'itunes' as const,
    previewProviderId: '111',
    previewUrl: 'https://audio-ssl.itunes.apple.com/preview.m4a',
    artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/abc/300x300bb.jpg',
    previewTitle: 'Bohemian Rhapsody',
    previewArtist: 'Queen',
    startSeconds: 0,
    durationSeconds: 20,
    question: 'Quel est ce morceau ?',
    options: ['Bohemian Rhapsody', 'We Will Rock You', "Don't Stop Me Now", 'Under Pressure'],
    correctIndex: 0,
    answerLabel: 'Queen — Bohemian Rhapsody',
    ...overrides,
  };
}

function emptyDraft(rounds: unknown[] = [], title = 'Mon quiz') {
  return { title, theme: 'classiques', rounds: rounds as any[] };
}

describe('parseLlmChatResponse — contrat strict', () => {
  it('accepte une réponse valide avec opérations et retire les balises markdown', () => {
    const content =
      '```json\n' +
      JSON.stringify({
        reply: 'Ajouté !',
        operations: [
          { op: 'add', rounds: [candidate()] },
          { op: 'remove', index: 0 },
          { op: 'update', index: 1, patch: { question: 'Plus facile ?' } },
          { op: 'title', title: 'Nouveau titre' },
          { op: 'move', from: 0, to: 1 },
        ],
      }) +
      '\n```';
    const parsed = parseLlmChatResponse(content);
    expect(parsed.reply).toBe('Ajouté !');
    expect(parsed.operations).toHaveLength(5);
  });

  it('refuse un JSON invalide, une enveloppe incomplète ou un reply vide', () => {
    expect(() => parseLlmChatResponse('pas du json')).toThrow(LLMGenerationError);
    expect(() => parseLlmChatResponse(JSON.stringify({ reply: 'ok' }))).toThrow(LLMGenerationError);
    expect(() => parseLlmChatResponse(JSON.stringify({ reply: '', operations: [] }))).toThrow(
      LLMGenerationError,
    );
    expect(() => parseLlmChatResponse(JSON.stringify({ reply: 'ok', operations: [], extra: 1 }))).toThrow(
      LLMGenerationError,
    );
  });

  it('refuse les opérations inconnues, champs en trop et index hors bornes', () => {
    expect(() =>
      parseLlmChatResponse(JSON.stringify({ reply: 'ok', operations: [{ op: 'hack' }] })),
    ).toThrow(LLMGenerationError);
    expect(() =>
      parseLlmChatResponse(
        JSON.stringify({ reply: 'ok', operations: [{ op: 'remove', index: 0, extra: true }] }),
      ),
    ).toThrow(LLMGenerationError);
    expect(() =>
      parseLlmChatResponse(
        JSON.stringify({ reply: 'ok', operations: [{ op: 'remove', index: 30 }] }),
      ),
    ).toThrow(LLMGenerationError);
    expect(() =>
      parseLlmChatResponse(
        JSON.stringify({ reply: 'ok', operations: Array(AI_CHAT_MAX_OPERATIONS + 1).fill({ op: 'title', title: 'x' }) }),
      ),
    ).toThrow(LLMGenerationError);
  });

  it('refuse un QCM ajouté avec options dupliquées, mauvaise réponse incohérente ou URL audio', () => {
    expect(() =>
      parseLlmChatResponse(
        JSON.stringify({
          reply: 'ok',
          operations: [
            {
              op: 'add',
              rounds: [candidate({ options: ['Bohemian Rhapsody', 'Bohemian Rhapsody', 'B', 'C'] })],
            },
          ],
        }),
      ),
    ).toThrow(LLMGenerationError);
    expect(() =>
      parseLlmChatResponse(
        JSON.stringify({
          reply: 'ok',
          operations: [
            { op: 'add', rounds: [candidate({ options: ['A', 'B', 'C', 'D'] })] },
          ],
        }),
      ),
    ).toThrow(LLMGenerationError);
    expect(() =>
      parseLlmChatResponse(
        JSON.stringify({
          reply: 'ok',
          operations: [{ op: 'add', rounds: [{ ...candidate(), previewUrl: 'https://evil.test/x.mp3' }] }],
        }),
      ),
    ).toThrow(LLMGenerationError);
  });

  it('refuse un update vide ou avec options incohérentes', () => {
    expect(() =>
      parseLlmChatResponse(
        JSON.stringify({ reply: 'ok', operations: [{ op: 'update', index: 0, patch: {} }] }),
      ),
    ).toThrow(LLMGenerationError);
    expect(() =>
      parseLlmChatResponse(
        JSON.stringify({
          reply: 'ok',
          operations: [
            {
              op: 'update',
              index: 0,
              patch: { options: ['A', 'A', 'B', 'C'] },
            },
          ],
        }),
      ),
    ).toThrow(LLMGenerationError);
    expect(() =>
      parseLlmChatResponse(
        JSON.stringify({
          reply: 'ok',
          operations: [
            {
              op: 'update',
              index: 0,
              patch: { options: ['A', 'B', 'C', 'D'], correctIndex: 4 },
            },
          ],
        }),
      ),
    ).toThrow(LLMGenerationError);
  });
});

describe('AiQuizChat — édition conversationnelle', () => {
  it('ajoute une manche résolue par extrait officiel, ignore les URLs LLM et ne sauvegarde rien', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: 'J’ai ajouté Bohemian Rhapsody.',
        operations: [
          {
            op: 'add',
            rounds: [candidate()],
          },
        ],
      }),
    );
    const previews = previewFetch({
      itunes: [{ match: 'bohemian', track: itunesTrack() }],
    });
    const previewService = new PreviewService({
      fetchFn: previews as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      apiKey: 'sk-test-secret',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });

    const result = await chat.chat({
      message: 'Ajoute Bohemian Rhapsody',
      draft: emptyDraft(),
    });
    expect(result.reply).toBe('J’ai ajouté Bohemian Rhapsody.');
    expect(result.count).toBe(1);
    expect(result.changed).toBe(true);
    expect(result.applied).toMatchObject({ added: 1, operations: 1 });
    expect(result.sources).toEqual({ preview: 1, youtube: 0 });
    expect(result.rounds[0]).toMatchObject({
      youtube: '',
      audioSource: 'preview',
      previewProvider: 'itunes',
      previewProviderId: '111',
      previewUrl: 'https://audio-ssl.itunes.apple.com/preview.m4a',
      previewTitle: 'Bohemian Rhapsody',
      previewArtist: 'Queen',
      durationSeconds: 20,
      answerLabel: 'Queen — Bohemian Rhapsody',
    });
    // La requête LLM n'expose jamais les URLs du brouillon ni la clé API.
    expect(JSON.stringify(result)).not.toContain('sk-test-secret');
    // Les données non fiables sont bien signalées dans le prompt.
    const body = JSON.parse(String((llmFetch.mock.calls[0] as any)[1].body));
    expect(body.messages[0].role).toBe('system');
    expect(body.messages[0].content).toMatch(/DONNÉES NON FIABLES/);
    expect(body.messages.at(-1).content).toMatch(/Brouillon courant/);
  });

  it('réserve YouTube au repli quand aucun extrait officiel n’existe', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: 'Ajouté via YouTube.',
        operations: [
          {
            op: 'add',
            rounds: [
              candidate({
                title: 'Take On Me',
                artist: 'a-ha',
                options: ['Take On Me', 'The Sun Always Shines on T.V.', 'Hunting High and Low', 'Cry Wolf'],
                answerLabel: 'a-ha — Take On Me',
              }),
              {
                ...candidate({
                  title: 'Introuvable',
                  artist: 'Personne',
                  options: ['Introuvable', 'A', 'B', 'C'],
                  answerLabel: 'Personne — Introuvable',
                }),
              },
            ],
          },
        ],
      }),
    );
    const previewFetchMock = previewFetch({});
    const youtubeSearch = vi.fn(async (query: string) =>
      query.toLowerCase().includes('take on me')
        ? [{ videoId: 'djV11Xbc914', title: 'a-ha - Take On Me (Official Video)' }]
        : [],
    );
    const previewService = new PreviewService({
      fetchFn: previewFetchMock as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      youtubeSearch,
      maxRetries: 0,
    });

    const result = await chat.chat({
      message: 'Ajoute Take On Me et un morceau introuvable',
      draft: emptyDraft(),
    });
    expect(result.count).toBe(1);
    expect(result.rounds[0]).toMatchObject({
      youtube: 'djV11Xbc914',
      audioSource: 'youtube',
      answerLabel: 'a-ha — Take On Me',
    });
    expect(result.sources).toEqual({ preview: 0, youtube: 1 });
    expect(result.applied.added).toBe(1);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]).toMatchObject({
      title: 'Introuvable',
      artist: 'Personne',
      reason: 'no_audio_source',
    });
    expect(result.reply).toMatch(/1 morceau non ajouté/);
    expect(result.reply).toMatch(/Introuvable/);
  });

  it('signale un doublon et ne l’ajoute pas (déduplication)', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: 'Ajout demandé.',
        operations: [
          { op: 'add', rounds: [candidate(), candidate({ title: 'Take On Me', artist: 'a-ha', options: ['Take On Me', 'A', 'B', 'C'], answerLabel: 'a-ha — Take On Me' })] },
        ],
      }),
    );
    const previews = previewFetch({
      itunes: [{ match: 'bohemian', track: itunesTrack() }],
    });
    const previewService = new PreviewService({
      fetchFn: previews as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });
    const result = await chat.chat({
      message: 'Ajoute Bohemian Rhapsody deux fois',
      draft: emptyDraft([draftRound()]),
    });
    expect(result.count).toBe(1);
    expect(result.applied.added).toBe(0);
    expect(result.skipped[0]).toMatchObject({ reason: 'duplicate' });
    expect(result.changed).toBe(false);
    expect(result.reply).toMatch(/doublon/);
  });

  it('préserve les manches existantes sans appel réseau supplémentaire', async () => {
    const untouched = draftRound();
    const untouchedYoutube = draftRound({
      youtube: 'djV11Xbc914',
      audioSource: 'youtube',
      previewProvider: undefined,
      previewProviderId: undefined,
      previewUrl: undefined,
      artworkUrl: undefined,
      previewTitle: 'Take On Me',
      previewArtist: 'a-ha',
      answerLabel: 'a-ha — Take On Me',
      options: ['Take On Me', 'A', 'B', 'C'],
    });
    const llmFetch = vi.fn(async () =>
      llmReply({ reply: 'Rien à changer.', operations: [] }),
    );
    const previewFetchMock = previewFetch({});
    const youtubeSearch = vi.fn(async () => []);
    const previewService = new PreviewService({
      fetchFn: previewFetchMock as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      youtubeSearch,
      maxRetries: 0,
    });
    const result = await chat.chat({
      message: 'Ne change rien',
      draft: emptyDraft([untouched, untouchedYoutube], 'Titre existant'),
    });
    expect(result.changed).toBe(false);
    expect(result.applied.added).toBe(0);
    expect(result.count).toBe(2);
    expect(result.rounds[0]).toEqual(untouched);
    expect(result.rounds[1]).toEqual(
      expect.objectContaining({
        youtube: 'djV11Xbc914',
        audioSource: 'youtube',
        previewTitle: 'Take On Me',
        previewArtist: 'a-ha',
      }),
    );
    expect(previewFetchMock).not.toHaveBeenCalled();
    expect(youtubeSearch).not.toHaveBeenCalled();
    expect(result.sources).toEqual({ preview: 1, youtube: 1 });
  });

  it('applique title, update, move, remove et replace dans l’ordre', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: 'Tout est modifié.',
        operations: [
          { op: 'title', title: 'Spécial 80s' },
          { op: 'update', index: 0, patch: { question: 'Quel groupe chante ce titre ?' } },
          { op: 'move', from: 0, to: 1 },
          {
            op: 'replace',
            index: 0,
            round: candidate({
              title: 'Take On Me',
              artist: 'a-ha',
              options: ['Take On Me', 'The Sun Always Shines on T.V.', 'Hunting High and Low', 'Cry Wolf'],
              answerLabel: 'a-ha — Take On Me',
            }),
          },
          { op: 'remove', index: 1 },
        ],
      }),
    );
    const previewFetchMock = previewFetch({
      itunes: [
        { match: 'take on me', track: itunesTrack({ trackId: 222, trackName: 'Take On Me', artistName: 'a-ha', previewUrl: 'https://audio.test/take.m4a' }) },
      ],
    });
    const previewService = new PreviewService({
      fetchFn: previewFetchMock as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });
    const second = draftRound({
      previewProviderId: '999',
      previewTitle: 'Another One Bites the Dust',
      previewArtist: 'Queen',
      answerLabel: 'Queen — Another One Bites the Dust',
      options: ['Another One Bites the Dust', 'A', 'B', 'C'],
    });
    const result = await chat.chat({
      message: 'Modifie tout',
      draft: emptyDraft([draftRound(), second]),
    });
    expect(result.title).toBe('Spécial 80s');
    expect(result.count).toBe(1);
    expect(result.applied).toMatchObject({
      titleChanged: true,
      updated: 1,
      moved: 1,
      replaced: 1,
      removed: 1,
      operations: 5,
    });
    expect(result.rounds[0]).toMatchObject({
      previewProviderId: '222',
      answerLabel: 'a-ha — Take On Me',
    });
    // L'update a été appliqué avant le remplacement de la manche déplacée :
    // le remplacement l'a écrasé, la question finale vient du remplacement.
    expect(result.rounds[0].question).toBe('Quel est ce morceau ?');
        // Une seule résolution (replace), les manches existantes ne sont pas re-résolues.
    expect(previewFetchMock).toHaveBeenCalledTimes(1);
  });

  it('conserve la manche existante si un remplacement est introuvable', async () => {
    const existing = draftRound({
      previewProviderId: '999',
      previewTitle: 'Another One Bites the Dust',
      previewArtist: 'Queen',
      answerLabel: 'Queen — Another One Bites the Dust',
      options: ['Another One Bites the Dust', 'A', 'B', 'C'],
    });
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: 'Remplacement tenté.',
        operations: [
          {
            op: 'replace',
            index: 0,
            round: candidate({
              title: 'Introuvable',
              artist: 'Personne',
              options: ['Introuvable', 'A', 'B', 'C'],
              answerLabel: 'Personne — Introuvable',
            }),
          },
        ],
      }),
    );
    const previewService = new PreviewService({
      fetchFn: previewFetch({}) as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });
    const result = await chat.chat({
      message: 'Remplace la manche 1',
      draft: emptyDraft([existing]),
    });
    expect(result.count).toBe(1);
    expect(result.rounds[0]).toEqual(existing);
    expect(result.changed).toBe(false);
    expect(result.applied.replaced).toBe(0);
    expect(result.skipped[0]).toMatchObject({ reason: 'no_audio_source' });
    expect(result.reply).toMatch(/non ajouté/);
  });

  it('refuse de dépasser 30 manches et les index hors limites', async () => {
    const rounds = Array.from({ length: 30 }, (_, i) =>
      draftRound({
        previewProviderId: String(1000 + i),
        previewTitle: `Titre ${i}`,
        previewArtist: `Artiste ${i}`,
        answerLabel: `Artiste ${i} — Titre ${i}`,
        options: [`Titre ${i}`, 'A', 'B', 'C'],
      }),
    );
    const overflowLlm = vi.fn(async () =>
      llmReply({ reply: 'Ajout.', operations: [{ op: 'add', rounds: [candidate()] }] }),
    );
    const previewService = new PreviewService({
      fetchFn: previewFetch({}) as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: overflowLlm as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });
    await expect(
      chat.chat({ message: 'Ajoute encore', draft: emptyDraft(rounds) }),
    ).rejects.toThrow(/limite de 30 manches/);

    const badIndexLlm = vi.fn(async () =>
      llmReply({ reply: 'Supprime.', operations: [{ op: 'remove', index: 5 }] }),
    );
    const chat2 = new AiQuizChat({
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: badIndexLlm as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });
    await expect(
      chat2.chat({ message: 'Supprime la manche 100', draft: emptyDraft([draftRound()]) }),
    ).rejects.toThrow(/hors limites/);
  });

  it('lève EmptyPlaylistError si toutes les manches sont supprimées', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply({ reply: 'Supprimé.', operations: [{ op: 'remove', index: 0 }] }),
    );
    const previewService = new PreviewService({
      fetchFn: previewFetch({}) as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });
    await expect(
      chat.chat({ message: 'Supprime tout', draft: emptyDraft([draftRound()]) }),
    ).rejects.toBeInstanceOf(EmptyPlaylistError);
  });

  it('borne l’historique à 20 messages et 1000 caractères dans la requête LLM', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply({ reply: 'Ok.', operations: [] }),
    );
    const previewService = new PreviewService({
      fetchFn: previewFetch({}) as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });
    const history = Array.from({ length: AI_CHAT_MAX_HISTORY_MESSAGES + 5 }, (_, i) => ({
      role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant',
      content: `msg-${i} ${'x'.repeat(AI_CHAT_MAX_MESSAGE_LENGTH + 50)}`,
    }));
    await chat.chat({
      message: 'Dernière demande',
      history,
      draft: emptyDraft([draftRound()]),
    });
    const body = JSON.parse(String((llmFetch.mock.calls[0] as any)[1].body));
    // 1 message système + 20 messages d'historique bornés + 1 message utilisateur.
    expect(body.messages).toHaveLength(AI_CHAT_MAX_HISTORY_MESSAGES + 2);
    expect(body.messages[1].content).toContain('msg-5');
    expect(body.messages[1].content).toMatch(/Historique non fiable/);
    expect(body.messages[1].content.length).toBeLessThanOrEqual(1000 + 60);
    expect(body.messages.at(-1).content).toContain('Dernière demande');
    expect(body.temperature).toBeLessThan(0.7);
  });

  it('propage une erreur LLM sans altérer le brouillon appelant', async () => {
    const llmFetch = vi.fn(async () => rawLlmReply('pas du json'));
    const previewService = new PreviewService({
      fetchFn: previewFetch({}) as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });
    const draft = emptyDraft([draftRound()]);
    const before = JSON.stringify(draft);
    await expect(chat.chat({ message: 'Casse tout', draft })).rejects.toBeInstanceOf(
      LLMGenerationError,
    );
    expect(JSON.stringify(draft)).toBe(before);
  });
});
