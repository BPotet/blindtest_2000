import { describe, it, expect, vi } from 'vitest';
import {
  AiQuizChat,
  EmptyPlaylistError,
  parseLlmChatResponse,
  AI_CHAT_MAX_HISTORY_MESSAGES,
  AI_CHAT_MAX_MESSAGE_LENGTH,
  AI_CHAT_MAX_OPERATIONS,
  CHAT_SYSTEM_PROMPT,
} from './ai-quiz-chat';
import { LLMGenerationError } from './ai-quiz';
import type { AiChatLogEntry } from './ai-chat-diagnostics';
import { PreviewService } from './previews';
import { optionDuplicateKey } from './quiz-options';
import { ImageResolver, type ImageResolverOptions } from './images';

const ACCEPT_YOUTUBE = {
  async validate(videoId: string) {
    return { videoId, ok: true, verified: true, code: 'ok' as const, message: 'OK' };
  },
};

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

describe('parseLlmChatResponse — contrat normalisé et strict', () => {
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

  it('accepte un replace de question film cohérent (Tenet / The Plan) sans rejeter la requête', () => {
    const parsed = parseLlmChatResponse(
      JSON.stringify({
        reply: 'Manche 13 remplacée.',
        operations: [
          {
            op: 'replace',
            index: 12,
            round: candidate({
              title: 'The Plan (Ludwig Göransson)',
              artist: 'Tenet',
              question: 'De quel film provient ce thème ?',
              options: ['Tenet', 'Dunkerque', 'Memento', 'Insomnia'],
              correctIndex: 0,
              answerLabel: 'Tenet — The Plan (Ludwig Göransson)',
            }),
          },
        ],
      }),
      { roundCount: 13 },
    );
    expect(parsed.operations).toHaveLength(1);
    expect(parsed.operations[0]).toMatchObject({
      op: 'replace',
      index: 12,
      round: {
        options: ['Tenet', 'Dunkerque', 'Memento', 'Insomnia'],
        answerLabel: 'Tenet — The Plan (Ludwig Göransson)',
      },
    });
  });

  it('accepte les champs image stricts sur add, replace et update', () => {
    const imageRound = {
      title: 'Tour Eiffel',
      artist: 'Paris',
      question: 'Quel monument est représenté ?',
      options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
      correctIndex: 0,
      answerLabel: 'Paris — Tour Eiffel',
      imageUrl: 'https://images.test/eiffel.png',
      imageQuery: 'Tour Eiffel Paris',
    };
    const parsed = parseLlmChatResponse(
      JSON.stringify({
        reply: 'Manches image ajoutées.',
        operations: [
          { op: 'add', rounds: [imageRound] },
          { op: 'replace', index: 0, round: { ...imageRound, imageUrl: undefined, imageQuery: 'Louvre' } },
          { op: 'update', index: 0, patch: { imageUrl: 'https://images.test/new.png' } },
          { op: 'update', index: 0, patch: { image: '' } },
          { op: 'update', index: 0, patch: { imageQuery: ' Versailles ' } },
        ],
      }),
    );
    expect(parsed.operations).toHaveLength(5);
    expect(parsed.operations[0]).toMatchObject({
      op: 'add',
      rounds: [{ imageUrl: 'https://images.test/eiffel.png', imageQuery: 'Tour Eiffel Paris' }],
    });
  });

  it('refuse les champs image invalides ou des URL audio déguisées', () => {
    const imageRound = candidate({
      title: 'Tour Eiffel',
      artist: 'Paris',
      options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
      answerLabel: 'Paris — Tour Eiffel',
      imageUrl: 'https://images.test/eiffel.png',
    });
    expect(() =>
      parseLlmChatResponse(
        JSON.stringify({
          reply: 'ok',
          operations: [
            { op: 'add', rounds: [{ ...imageRound, youtube: 'djV11Xbc914' }] },
          ],
        }),
      ),
    ).toThrow(LLMGenerationError);
    expect(() =>
      parseLlmChatResponse(
        JSON.stringify({
          reply: 'ok',
          operations: [
            { op: 'add', rounds: [{ ...imageRound, imageUrl: 'x'.repeat(501) }] },
          ],
        }),
      ),
    ).toThrow(LLMGenerationError);
    expect(() =>
      parseLlmChatResponse(
        JSON.stringify({
          reply: 'ok',
          operations: [{ op: 'update', index: 0, patch: { imageUrl: 42 } }],
        }),
      ),
    ).toThrow(LLMGenerationError);
  });

  it('refuse un JSON invalide ou tronqué, une enveloppe incomplète ou un reply vide', () => {
    expect(() => parseLlmChatResponse('pas du json')).toThrow(LLMGenerationError);
    expect(() => parseLlmChatResponse('{"reply":"ok","operations":[{"op":"update"')).toThrow(
      /illisible.*aucune modification n'a été appliquée/i,
    );
    expect(() => parseLlmChatResponse(JSON.stringify({ reply: 'ok' }))).toThrow(LLMGenerationError);
    expect(() => parseLlmChatResponse(JSON.stringify({ reply: '', operations: [] }))).toThrow(
      LLMGenerationError,
    );
  });

  it('ignore les champs supplémentaires bénins de l’enveloppe, des opérations et des patchs', () => {
    const parsed = parseLlmChatResponse(
      JSON.stringify({
        reply: 'Question adaptée.',
        summary: 'Résumé ajouté par le modèle',
        notes: ['hors schéma'],
        operations: [
          { op: 'remove', index: 0, extra: true, reason: 'hors période' },
          {
            op: 'update',
            index: 1,
            reason: 'jeu hors période',
            patch: {
              question: 'De quel jeu vidéo sorti entre 2000 et 2025 provient ce thème ?',
              title: 'Titre inchangé',
              artist: 'Artiste inchangé',
              year: 2011,
              explanation: 'métadonnée ignorée',
            },
          },
        ],
      }),
    );
    expect(parsed.reply).toBe('Question adaptée.');
    expect(parsed.operations).toEqual([
      { op: 'remove', index: 0 },
      {
        op: 'update',
        index: 1,
        patch: { question: 'De quel jeu vidéo sorti entre 2000 et 2025 provient ce thème ?' },
      },
    ]);
  });

  it('accepte les variantes réalistes de schéma LLM (alias, update à plat, number/id, indices groupés, réponse longue)', () => {
    const longReply = 'x'.repeat(1500);
    const parsed = parseLlmChatResponse(
      JSON.stringify({
        message: longReply,
        edits: [
          {
            type: 'edit',
            number: 2,
            question: 'De quel jeu vidéo provient ce thème ?',
            choices: ['Halo', 'Mass Effect', 'The Elder Scrolls', 'Uncharted'],
            answerIndex: 0,
            answer: "Halo — Halo Theme (Martin O'Donnell & Michael Salvatori)",
          },
          {
            op: 'update',
            id: 3,
            change: {
              question: 'De quel animé provient ce thème ?',
              options: ['Naruto', 'Bleach', 'One Piece', 'Berserk'],
              correct: 0,
              correctAnswer: 'Naruto — Sadness and Sorrow',
            },
          },
          {
            op: 'update',
            indices: [4, 5],
            patch: { question: 'Question harmonisée ?' },
          },
          {
            op: 'update',
            updates: [
              { index: 6, patch: { question: 'Question 7 ?' } },
              { index: 7, patch: { question: 'Question 8 ?' } },
            ],
          },
          {
            type: 'update',
            index: 8,
            old: { question: 'Ancienne question ?' },
            new: { question: 'Nouvelle question ?' },
          },
          {
            action: 'remove',
            number: 10,
            reason: 'hors période',
          },
          {
            op: 'replace',
            index: 11,
            old: candidate(),
            new: candidate({
              title: 'Take On Me',
              artist: 'a-ha',
              options: ['Take On Me', 'The Sun Always Shines on T.V.', 'Hunting High and Low', 'Cry Wolf'],
              answerLabel: 'a-ha — Take On Me',
            }),
          },
          {
            op: 'title',
            newTitle: 'Blindtest science-fiction 2000-2025',
          },
          {
            op: 'move',
            from: 12,
            to: 13,
          },
        ],
      }),
      { roundCount: 40 },
    );
    expect(parsed.reply).toHaveLength(1200);
    expect(parsed.operations).toHaveLength(11);
    expect(parsed.operations[0]).toEqual({
      op: 'update',
      index: 1,
      patch: {
        question: 'De quel jeu vidéo provient ce thème ?',
        options: ['Halo', 'Mass Effect', 'The Elder Scrolls', 'Uncharted'],
        correctIndex: 0,
        answerLabel: "Halo — Halo Theme (Martin O'Donnell & Michael Salvatori)",
      },
    });
    expect(parsed.operations[1]).toMatchObject({
      op: 'update',
      index: 2,
      patch: {
        question: 'De quel animé provient ce thème ?',
        options: ['Naruto', 'Bleach', 'One Piece', 'Berserk'],
        correctIndex: 0,
        answerLabel: 'Naruto — Sadness and Sorrow',
      },
    });
    expect(parsed.operations[2]).toEqual({
      op: 'update',
      index: 4,
      patch: { question: 'Question harmonisée ?' },
    });
    expect(parsed.operations[3]).toEqual({
      op: 'update',
      index: 5,
      patch: { question: 'Question harmonisée ?' },
    });
    expect(parsed.operations[4]).toEqual({
      op: 'update',
      index: 6,
      patch: { question: 'Question 7 ?' },
    });
    expect(parsed.operations[5]).toEqual({
      op: 'update',
      index: 7,
      patch: { question: 'Question 8 ?' },
    });
    expect(parsed.operations[6]).toEqual({
      op: 'update',
      index: 8,
      patch: { question: 'Nouvelle question ?' },
    });
    expect(parsed.operations[7]).toEqual({ op: 'remove', index: 9 });
    expect(parsed.operations[8]).toMatchObject({
      op: 'replace',
      index: 11,
      round: { title: 'Take On Me' },
    });
    expect(parsed.operations[9]).toEqual({
      op: 'title',
      title: 'Blindtest science-fiction 2000-2025',
    });
    expect(parsed.operations[10]).toEqual({ op: 'move', from: 12, to: 13 });
  });

  it('tolère les options en objets {text, correct} et les index 0-based fournis via id', () => {
    const parsed = parseLlmChatResponse(
      JSON.stringify({
        reply: 'Options adaptées.',
        operations: [
          {
            op: 'update',
            index: 0,
            patch: {
              options: [
                { text: 'Cyberpunk 2077', correct: true },
                { text: 'The Witcher 3' },
                { text: 'Elden Ring' },
                { text: 'Mass Effect' },
              ],
            },
          },
          { type: 'set', id: 0, patch: { question: 'Question 1 ?' } },
          { op: 'move', from: 0, to: 2 },
        ],
      }),
    );
    expect(parsed.operations[0]).toEqual({
      op: 'update',
      index: 0,
      patch: {
        options: ['Cyberpunk 2077', 'The Witcher 3', 'Elden Ring', 'Mass Effect'],
        correctIndex: 0,
      },
    });
    // Un id à 0 indique une numérotation 0-based pour toutes les opérations.
    expect(parsed.operations[1]).toEqual({
      op: 'update',
      index: 0,
      patch: { question: 'Question 1 ?' },
    });
    expect(parsed.operations[2]).toEqual({ op: 'move', from: 0, to: 2 });
  });

  it('accepte une opération unique en objet, les alias operation/operation_question et une enveloppe response imbriquée', () => {
    const single = parseLlmChatResponse(
      JSON.stringify({
        reply: 'Question adaptée.',
        operations: {
          operation: 'update_question',
          number: 2,
          question: 'De quel jeu vidéo sorti entre 2000 et 2025 provient ce thème ?',
        },
      }),
      { roundCount: 40 },
    );
    expect(single.operations).toEqual([
      {
        op: 'update',
        index: 1,
        patch: { question: 'De quel jeu vidéo sorti entre 2000 et 2025 provient ce thème ?' },
      },
    ]);

    const nested = parseLlmChatResponse(
      JSON.stringify({
        response: {
          message: 'Question 1 adaptée.',
          operations: [
            {
              type: 'update_questions',
              number: 1,
              patch: { question: 'Question adaptée ?' },
            },
          ],
        },
      }),
      { roundCount: 2 },
    );
    expect(nested.reply).toBe('Question 1 adaptée.');
    expect(nested.operations).toEqual([
      { op: 'update', index: 0, patch: { question: 'Question adaptée ?' } },
    ]);
  });

  it('infère une liste groupée 1-based quand sa borne haute égale le nombre de manches sans index 0', () => {
    const indices = Array.from({ length: 40 }, (_, i) => i + 1);
    const updated = parseLlmChatResponse(
      JSON.stringify({
        reply: 'Les 40 questions sont adaptées.',
        operations: [
          {
            op: 'update',
            indices,
            patch: { question: 'Question adaptée à la période 2000-2025 ?' },
          },
        ],
      }),
      { roundCount: 40 },
    );
    expect(updated.operations).toHaveLength(40);
    expect(updated.operations[0]).toEqual({
      op: 'update',
      index: 0,
      patch: { question: 'Question adaptée à la période 2000-2025 ?' },
    });
    expect(updated.operations[39]).toEqual({
      op: 'update',
      index: 39,
      patch: { question: 'Question adaptée à la période 2000-2025 ?' },
    });

    // Un retrait groupé 1-based (manche 40) est également ramené à l'index 39.
    const removed = parseLlmChatResponse(
      JSON.stringify({
        reply: 'Manche 40 retirée.',
        operations: [{ op: 'remove', indices: [40] }],
      }),
      { roundCount: 40 },
    );
    expect(removed.operations).toEqual([{ op: 'remove', index: 39 }]);

    // Liste explicitement 0-based : aucun décalage.
    const zeroBased = parseLlmChatResponse(
      JSON.stringify({
        reply: 'Manches adaptées.',
        operations: [
          { op: 'update', indices: [0, 39], patch: { question: 'Question adaptée ?' } },
        ],
      }),
      { roundCount: 40 },
    );
    expect(zeroBased.operations.map((op) => (op.op === 'update' ? op.index : -1))).toEqual([
      0, 39,
    ]);
  });

  it('refuse les opérations inconnues, index hors bornes et champs audio interdits', () => {
    expect(() =>
      parseLlmChatResponse(JSON.stringify({ reply: 'ok', operations: [{ op: 'hack' }] })),
    ).toThrow(LLMGenerationError);
    expect(() =>
      parseLlmChatResponse(
        JSON.stringify({ reply: 'ok', operations: [{ op: 'filter', years: [2000, 2025] }] }),
      ),
    ).toThrow(LLMGenerationError);
    expect(() =>
      parseLlmChatResponse(
        JSON.stringify({ reply: 'ok', operations: [{ op: 'remove', index: 100 }] }),
      ),
    ).toThrow(LLMGenerationError);
    expect(() =>
      parseLlmChatResponse(
        JSON.stringify({ reply: 'ok', operations: [{ op: 'update', index: 0, patch: { title: 'x' } }] }),
      ),
    ).toThrow(LLMGenerationError);
    expect(() =>
      parseLlmChatResponse(
        JSON.stringify({ reply: 'ok', operations: Array(AI_CHAT_MAX_OPERATIONS + 1).fill({ op: 'title', title: 'x' }) }),
      ),
    ).toThrow(LLMGenerationError);
    expect(() =>
      parseLlmChatResponse(
        JSON.stringify({
          reply: 'ok',
          operations: [
            { op: 'update', indices: Array.from({ length: AI_CHAT_MAX_OPERATIONS }, (_, i) => i), patch: { question: 'x' } },
            { op: 'update', index: 0, patch: { question: 'y' } },
          ],
        }),
      ),
    ).toThrow(/trop d'opérations/);
  });

  it('donne un message d’erreur compréhensible quand le schéma reste invalide', () => {
    expect(() =>
      parseLlmChatResponse(JSON.stringify({ reply: 'ok', operations: [{ op: 'hack' }] })),
    ).toThrow(/incompréhensible ou non prise en charge.*aucune modification n'a été appliquée/i);
    expect(() =>
      parseLlmChatResponse(JSON.stringify({ reply: 'ok', operations: [{ op: 'update', index: 0, patch: {} }] })),
    ).toThrow(/incompréhensible ou non prise en charge/i);
  });

  it('accepte au parsing un QCM ajouté avec options dupliquées ou sémantiquement incohérent, mais refuse une URL audio', () => {
    const duplicate = parseLlmChatResponse(
      JSON.stringify({
        reply: 'ok',
        operations: [
          {
            op: 'add',
            rounds: [candidate({ options: ['Bohemian Rhapsody', 'Bohemian Rhapsody', 'B', 'C'] })],
          },
        ],
      }),
    );
    expect(duplicate.operations[0]).toMatchObject({
      op: 'add',
      rounds: [{ options: ['Bohemian Rhapsody', 'Bohemian Rhapsody', 'B', 'C'] }],
    });

    const incoherent = parseLlmChatResponse(
      JSON.stringify({
        reply: 'ok',
        operations: [
          { op: 'add', rounds: [candidate({ options: ['A', 'B', 'C', 'D'] })] },
        ],
      }),
    );
    expect(incoherent.operations[0]).toMatchObject({
      op: 'add',
      rounds: [{ options: ['A', 'B', 'C', 'D'] }],
    });

    expect(() =>
      parseLlmChatResponse(
        JSON.stringify({
          reply: 'ok',
          operations: [{ op: 'add', rounds: [{ ...candidate(), previewUrl: 'https://evil.test/x.mp3' }] }],
        }),
      ),
    ).toThrow(LLMGenerationError);
  });

  it('refuse un update vide ou avec un index de bonne réponse hors proposition, mais accepte les options dupliquées', () => {
    expect(() =>
      parseLlmChatResponse(
        JSON.stringify({ reply: 'ok', operations: [{ op: 'update', index: 0, patch: {} }] }),
      ),
    ).toThrow(LLMGenerationError);
    const duplicate = parseLlmChatResponse(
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
    );
    expect(duplicate.operations[0]).toEqual({
      op: 'update',
      index: 0,
      patch: { options: ['A', 'A', 'B', 'C'] },
    });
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
      rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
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
    expect(body.messages[0].content).toMatch(/titres de morceaux seuls/i);
    expect(body.messages[0].content).toMatch(/intitulé complet/i);
    expect(body.messages[0].content).toContain("Tron : L'héritage");
    expect(body.messages[0].content).toMatch(/L'héritage.*seul/i);
    expect(body.messages[0].content).toContain('X-Files : Aux frontières du réel');
    expect(body.messages[0].content).toMatch(/Aux frontières du réel.*seul/i);
    expect(body.messages[0].content).toMatch(/jamais la partie située après/i);
    expect(body.messages.at(-1).content).toMatch(/Brouillon courant/);
    expect(result.rounds[0].options).toEqual([
      'Bohemian Rhapsody',
      'We Will Rock You',
      "Don't Stop Me Now",
      'Under Pressure',
    ]);
  });

  it('conserve telles quelles les options d’un ajout LLM et signale seulement un format mélangé', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: 'Ajouté.',
        operations: [
          {
            op: 'add',
            rounds: [
              candidate({
                options: [
                  'Queen — Bohemian Rhapsody',
                  'We Will Rock You',
                  "Don't Stop Me Now",
                  'Under Pressure',
                ],
              }),
            ],
          },
        ],
      }),
    );
    const previewService = new PreviewService({
      fetchFn: previewFetch({
        itunes: [{ match: 'bohemian', track: itunesTrack() }],
      }) as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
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
    expect(result.rounds[0]).toMatchObject({
      options: [
        'Queen — Bohemian Rhapsody',
        'We Will Rock You',
        "Don't Stop Me Now",
        'Under Pressure',
      ],
      correctIndex: 0,
      answerLabel: 'Queen — Bohemian Rhapsody',
    });
    expect(result.skipped).toEqual([]);
    expect(result.warnings).toEqual([
      expect.objectContaining({ code: 'option_format', operation: 'add' }),
    ]);
    expect(result.reply).toMatch(/Points à vérifier/);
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
      rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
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

  it('résout un titre Remastered et un featuring multi-artiste comme la génération', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: 'Ajout demandé.',
        operations: [
          {
            op: 'add',
            rounds: [
              candidate({
                title: 'Bohemian Rhapsody - Remastered 2011',
                artist: 'Queen',
                options: ['Bohemian Rhapsody', 'Leurre A', 'Leurre B', 'Leurre C'],
                answerLabel: 'Queen — Bohemian Rhapsody - Remastered 2011',
              }),
              candidate({
                title: 'Get Lucky',
                artist: 'Daft Punk feat. Pharrell Williams',
                options: ['Get Lucky', 'Leurre D', 'Leurre E', 'Leurre F'],
                answerLabel: 'Daft Punk feat. Pharrell Williams — Get Lucky',
              }),
            ],
          },
        ],
      }),
    );
    const previewFetchMock = previewFetch({
      itunes: [
        { match: 'bohemian', track: itunesTrack() },
        {
          match: 'get lucky',
          track: itunesTrack({
            trackId: 222,
            trackName: 'Get Lucky (feat. Pharrell Williams)',
            artistName: 'Daft Punk, Pharrell Williams & Nile Rodgers',
            previewUrl: 'https://audio.test/get-lucky.m4a',
          }),
        },
      ],
    });
    const previewService = new PreviewService({
      fetchFn: previewFetchMock as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      rng: () => 0.999999,
      youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });
    const result = await chat.chat({
      message: 'Ajoute ces deux tubes',
      draft: emptyDraft(),
    });
    expect(result.skipped).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.rounds).toHaveLength(2);
    expect(result.rounds[0]).toMatchObject({
      audioSource: 'preview',
      previewProvider: 'itunes',
      previewProviderId: '111',
      previewTitle: 'Bohemian Rhapsody',
      previewArtist: 'Queen',
      answerLabel: 'Queen — Bohemian Rhapsody - Remastered 2011',
    });
    expect(result.rounds[1]).toMatchObject({
      audioSource: 'preview',
      previewProvider: 'itunes',
      previewProviderId: '222',
      previewTitle: 'Get Lucky (feat. Pharrell Williams)',
      previewArtist: 'Daft Punk, Pharrell Williams & Nile Rodgers',
    });
  });

  it('trace requête, compteurs et failureCode quand aucun extrait officiel n’est trouvé', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: 'Ajout demandé.',
        operations: [
          {
            op: 'add',
            rounds: [
              candidate({
                title: 'Introuvable',
                artist: 'Personne',
                options: ['Introuvable', 'A', 'B', 'C'],
                answerLabel: 'Personne — Introuvable',
              }),
            ],
          },
        ],
      }),
    );
    const previews = previewFetch({ itunes: [], deezer: [] });
    const previewService = new PreviewService({
      fetchFn: previews as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const logs: AiChatLogEntry[] = [];
    const chat = new AiQuizChat({
      rng: () => 0.999999,
      youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });
    const result = await chat.chat(
      { message: 'Ajoute Introuvable', draft: emptyDraft([draftRound()]) },
      { requestId: 'ai-diag-1', logger: (entry) => logs.push(entry) },
    );
    expect(result.changed).toBe(false);
    expect(result.rounds).toHaveLength(1);
    expect(result.skipped[0]).toMatchObject({
      title: 'Introuvable',
      artist: 'Personne',
      reason: 'no_audio_source',
      failureCode: 'no_result',
      roundIndex: 1,
    });
    expect(result.reply).toContain('aucun extrait vérifié');
    const attempts = logs.filter(
      (entry) =>
        entry.event === 'ai_chat_revalidation' &&
        entry.details?.stage === 'preview_search',
    );
    expect(attempts.length).toBeGreaterThan(0);
    expect(attempts[0].details).toMatchObject({
      status: 'no_match',
      query: 'Introuvable Personne',
      provider: 'auto',
      resultsCount: 0,
      matchingCount: 0,
      code: 'no_result',
      reason: 'no_result',
    });
    const skippedLog = logs.find((entry) => entry.code === 'skipped_no_audio_source');
    expect(skippedLog).toMatchObject({
      failureType: 'preview_validation',
      requestId: 'ai-diag-1',
      details: {
        failureCode: 'no_result',
        roundIndex: 1,
      },
    });
    const resultLog = logs.find((entry) => entry.event === 'ai_chat_result');
    expect(resultLog?.details).toMatchObject({
      changed: false,
      skippedCount: 1,
      skipped: [
        {
          title: 'Introuvable',
          artist: 'Personne',
          reason: 'no_audio_source',
          failureCode: 'no_result',
          roundIndex: 1,
        },
      ],
    });
  });

  it('écarte une vidéo YouTube non vérifiée et explique la raison dans la réponse', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: 'Ajout demandé.',
        operations: [
          { op: 'add', rounds: [candidate({ title: 'Take On Me', artist: 'a-ha', options: ['Take On Me', 'A', 'B', 'C'], answerLabel: 'a-ha — Take On Me' })] },
        ],
      }),
    );
    const previews = previewFetch({ itunes: [], deezer: [] });
    const previewService = new PreviewService({
      fetchFn: previews as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const youtubeSearch = vi.fn(async () => [{ videoId: 'djV11Xbc914', title: 'a-ha - Take On Me (Official Video)' }]);
    const chat = new AiQuizChat({
      rng: () => 0.999999,
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      youtubeSearch,
      youtubeValidator: {
        async validate(videoId: string) {
          return { videoId, ok: false, verified: true, code: 'no_audio', message: 'Aucune piste audio lisible.' };
        },
      },
      maxRetries: 0,
    });

    const result = await chat.chat({
      message: 'Ajoute Take On Me',
      draft: emptyDraft([draftRound()]),
    });
    expect(result.count).toBe(1);
    expect(result.skipped[0]).toMatchObject({ reason: 'youtube_unavailable' });
    expect(result.reply).toContain('vidéo YouTube indisponible ou non vérifiée');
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
      rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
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
    expect(result.skipped[0]).toMatchObject({
      reason: 'duplicate',
      failureCode: 'duplicate_round',
      conflictOccurrences: 2,
    });
    expect(result.changed).toBe(false);
    expect(result.reply).toMatch(/doublon/);
  });

  it('accepte une bonne réponse réutilisée comme leurre puis une bonne réponse après un leurre (règle de 2 occurrences)', async () => {
    const existing = draftRound({
      previewTitle: 'La Bohème',
      previewArtist: 'Charles Aznavour',
      options: ['La Bohème', 'Emmenez-moi', 'Hier encore', 'For me formidable'],
      correctIndex: 0,
      answerLabel: 'Charles Aznavour — La Bohème',
    });
    const added = candidate({
      title: 'Emmenez-moi',
      artist: 'Charles Aznavour',
      options: ['Emmenez-moi', 'La Bohème', 'Sur ma vie', 'À ma fille'],
      correctIndex: 0,
      answerLabel: 'Charles Aznavour — Emmenez-moi',
    });
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai ajouté Emmenez-moi.",
        operations: [{ op: 'add', rounds: [added] }],
      }),
    );
    const previews = previewFetch({
      itunes: [
        {
          match: 'emmenez',
          track: itunesTrack({
            trackId: 902,
            trackName: 'Emmenez-moi',
            artistName: 'Charles Aznavour',
            previewUrl: 'https://audio.test/emmenez.m4a',
          }),
        },
      ],
    });
    const previewService = new PreviewService({
      fetchFn: previews as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      rng: () => 0.999999,
      youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });

    const result = await chat.chat({
      message: 'Ajoute Emmenez-moi',
      draft: emptyDraft([existing]),
    });

    expect(llmFetch).toHaveBeenCalledTimes(1);
    expect(result.changed).toBe(true);
    expect(result.applied.added).toBe(1);
    expect(result.skipped).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.rounds.map((round) => round.answerLabel)).toEqual([
      'Charles Aznavour — La Bohème',
      'Charles Aznavour — Emmenez-moi',
    ]);
    const options = result.rounds.flatMap((round) => round.options);
    expect(options.filter((option) => optionDuplicateKey(option) === optionDuplicateKey('Emmenez-moi'))).toHaveLength(2);
    expect(options.filter((option) => optionDuplicateKey(option) === optionDuplicateKey('La Bohème'))).toHaveLength(2);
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
      rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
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
      rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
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
      rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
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

  it('refuse de dépasser 100 manches et les index hors limites', async () => {
    const rounds = Array.from({ length: 100 }, (_, i) =>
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
      rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: overflowLlm as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });
    await expect(
      chat.chat({ message: 'Ajoute encore', draft: emptyDraft(rounds) }),
    ).rejects.toThrow(/limite de 100 manches/);

    const badIndexLlm = vi.fn(async () =>
      llmReply({ reply: 'Supprime.', operations: [{ op: 'remove', index: 5 }] }),
    );
    const chat2 = new AiQuizChat({
      rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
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
      rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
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
      rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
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
      rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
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

  it('retire l’artiste des propositions des 30 manches sans réécrire la bonne réponse avec answerLabel', async () => {
    const rounds = Array.from({ length: 30 }, (_, i) => {
      const artist = i === 0 ? 'Édith Piaf' : `Artiste ${i + 1}`;
      const title = i === 0 ? 'La vie en rose' : `Titre ${i + 1}`;
      return draftRound({
        previewProviderId: String(2000 + i),
        previewUrl: `https://audio.test/${i}.m4a`,
        previewTitle: title,
        previewArtist: artist,
        answerLabel: `${artist} — ${title}`,
        options: [`${artist} — ${title}`, `Leurre A ${i}`, `Leurre B ${i}`, `Leurre C ${i}`],
        correctIndex: 0,
        question: `Question ${i + 1}`,
      });
    });
    const artistFreeOptions = rounds.map((_, i) => {
      const title = i === 0 ? 'La vie en rose' : `Titre ${i + 1}`;
      const distractors =
        i === 0
          ? ['Non, je ne regrette rien', 'La Bohème', 'Sous le ciel de Paris']
          : [`Leurre A ${i}`, `Leurre B ${i}`, `Leurre C ${i}`];
      return [title, ...distractors];
    });
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply:
          "J'ai retiré le nom de l'artiste des propositions de réponse pour les 30 manches : les options ne contiennent plus que le titre du morceau (la bonne réponse reste au même index).",
        operations: artistFreeOptions.map((options, index) => ({
          op: 'update',
          index,
          patch: { options },
        })),
      }),
    );
    const previewFetchMock = previewFetch({});
    const previewService = new PreviewService({
      fetchFn: previewFetchMock as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });

    const result = await chat.chat({
      message: "Tu peux retirer le nom de l'artiste dans les réponses",
      draft: emptyDraft(rounds, 'Pixel Mélodies'),
    });

    expect(result.changed).toBe(true);
    expect(result.applied).toMatchObject({ updated: 30, operations: 30 });
    expect(result.count).toBe(30);
    expect(result.reply).toContain("J'ai retiré le nom de l'artiste");
    expect(result.reply).not.toMatch(/Aucune modification/);
    expect(result.rounds[0]).toMatchObject({
      question: 'Question 1',
      options: ['La vie en rose', 'Non, je ne regrette rien', 'La Bohème', 'Sous le ciel de Paris'],
      correctIndex: 0,
      answerLabel: 'Édith Piaf — La vie en rose',
      audioSource: 'preview',
      previewProvider: 'itunes',
      previewProviderId: '2000',
      previewUrl: 'https://audio.test/0.m4a',
      artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/abc/300x300bb.jpg',
      previewTitle: 'La vie en rose',
      previewArtist: 'Édith Piaf',
      startSeconds: 0,
      durationSeconds: 20,
    });
    expect(result.rounds[29]).toMatchObject({
      options: ['Titre 30', 'Leurre A 29', 'Leurre B 29', 'Leurre C 29'],
      correctIndex: 0,
      answerLabel: 'Artiste 30 — Titre 30',
      previewProviderId: '2029',
      previewUrl: 'https://audio.test/29.m4a',
    });
    expect(result.rounds.every((r) => !r.options[r.correctIndex].includes(' — '))).toBe(true);
    expect(previewFetchMock).not.toHaveBeenCalled();
  });

  it('conserve correctIndex mis à jour et n’altère que les options fournies', async () => {
    const round = draftRound({
      previewTitle: 'La vie en rose',
      previewArtist: 'Édith Piaf',
      answerLabel: 'Édith Piaf — La vie en rose',
      options: ['Édith Piaf — La vie en rose', 'Leurre A', 'Leurre B', 'Leurre C'],
      correctIndex: 0,
    });
    const options = ['Leurre A', 'Leurre B', 'La vie en rose', 'Leurre C'];
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: 'Leurre réordonné.',
        operations: [{ op: 'update', index: 0, patch: { options, correctIndex: 2 } }],
      }),
    );
    const previewService = new PreviewService({
      fetchFn: previewFetch({}) as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });
    const result = await chat.chat({
      message: 'Mets le titre en troisième proposition',
      draft: emptyDraft([round]),
    });
    expect(result.changed).toBe(true);
    expect(result.applied.updated).toBe(1);
    expect(result.rounds[0]).toEqual({
      ...round,
      options,
      correctIndex: 2,
      answerLabel: 'Édith Piaf — La vie en rose',
    });
  });

  it('applique les modifications de réponse révélée et n’injecte jamais answerLabel dans les options, avec avertissements non bloquants', async () => {
    const round = draftRound({
      previewTitle: 'La vie en rose',
      previewArtist: 'Édith Piaf',
      answerLabel: 'Édith Piaf — La vie en rose',
      options: ['La vie en rose', 'Leurre A', 'Leurre B', 'Leurre C'],
      correctIndex: 0,
    });
    const previewService = new PreviewService({
      fetchFn: previewFetch({}) as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const run = async (patch: Record<string, unknown>) => {
      const llmFetch = vi.fn(async () =>
        llmReply({ reply: 'Modification.', operations: [{ op: 'update', index: 0, patch }] }),
      );
      const chat = new AiQuizChat({
        rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
        apiKey: 'sk-test',
        baseUrl: 'https://llm.test/v1',
        fetchFn: llmFetch as unknown as typeof fetch,
        previewService,
        maxRetries: 0,
      });
      return chat.chat({
        message: 'Modifie la manche',
        draft: emptyDraft([round]),
      });
    };

    // Réponse révélée cohérente avec le titre : acceptée.
    const coherentLabel = await run({ answerLabel: 'La vie en rose' });
    expect(coherentLabel.changed).toBe(true);
    expect(coherentLabel.rounds[0].answerLabel).toBe('La vie en rose');
    expect(coherentLabel.rounds[0].options).toEqual(round.options);

    // Bonne proposition = titre seul sans answerLabel : acceptée sans réécriture.
    const titleOnly = await run({
      options: ['La vie en rose', 'Leurre A', 'Leurre B', 'Leurre C'],
    });
    expect(titleOnly.rounds[0].options[0]).toBe('La vie en rose');
    expect(titleOnly.rounds[0].answerLabel).toBe('Édith Piaf — La vie en rose');

    // Options + answerLabel explicitement fournis : la réponse révélée est mise
    // à jour mais n'est jamais réinjectée dans les options (titres seuls).
    const canonical = await run({
      options: ['La vie en rose', 'Leurre A', 'Leurre B', 'Leurre C'],
      answerLabel: 'Édith Piaf — La vie en rose (1946)',
    });
    expect(canonical.rounds[0].options[0]).toBe('La vie en rose');
    expect(canonical.rounds[0].answerLabel).toBe('Édith Piaf — La vie en rose (1946)');

    // Même avec un préfixe artiste envoyé par le LLM sur la bonne proposition,
    // les options restent telles qu'envoyées (aucune normalisation abusive),
    // avec un simple avertissement de format mélangé.
    const normalized = await run({
      options: ['Édith Piaf — La vie en rose', 'Leurre A', 'Leurre B', 'Leurre C'],
    });
    expect(normalized.changed).toBe(true);
    expect(normalized.rounds[0].options).toEqual([
      'Édith Piaf — La vie en rose',
      'Leurre A',
      'Leurre B',
      'Leurre C',
    ]);
    expect(normalized.rounds[0].correctIndex).toBe(0);
    expect(normalized.rounds[0].answerLabel).toBe('Édith Piaf — La vie en rose');
    expect(normalized.warnings).toEqual([
      expect.objectContaining({ code: 'option_format' }),
    ]);

    // Options + answerLabel avec préfixe artiste sur la bonne option : le
    // libellé révélé mis à jour n'est pas réinjecté dans les options.
    const relabeled = await run({
      options: ['Édith Piaf — La vie en rose', 'Leurre A', 'Leurre B', 'Leurre C'],
      answerLabel: 'Édith Piaf — La vie en rose (1946)',
    });
    expect(relabeled.changed).toBe(true);
    expect(relabeled.rounds[0].options[0]).toBe('Édith Piaf — La vie en rose');
    expect(relabeled.rounds[0].answerLabel).toBe('Édith Piaf — La vie en rose (1946)');

    // AnswerLabel incohérent avec le morceau : appliqué avec avertissement.
    const incoherentLabel = await run({ answerLabel: 'Autre Artiste — Autre Chanson' });
    expect(incoherentLabel.changed).toBe(true);
    expect(incoherentLabel.rounds[0].answerLabel).toBe('Autre Artiste — Autre Chanson');
    expect(incoherentLabel.warnings.map((warning) => warning.code)).toContain(
      'answer_label_title_mismatch',
    );
    expect(incoherentLabel.warnings.map((warning) => warning.code)).toContain(
      'answer_title_mismatch',
    );
    expect(incoherentLabel.reply).toMatch(/Points à vérifier/);

    // Bonne proposition incohérente avec le titre (même limitée à l'artiste
    // seul) : appliquée avec avertissement, jamais rejetée.
    const otherSong = await run({
      options: ['Autre chanson', 'Leurre A', 'Leurre B', 'Leurre C'],
    });
    expect(otherSong.changed).toBe(true);
    expect(otherSong.rounds[0].options[0]).toBe('Autre chanson');
    expect(otherSong.warnings.map((warning) => warning.code)).toContain(
      'answer_title_mismatch',
    );

    const artistOnly = await run({
      options: ['Édith Piaf', 'Leurre A', 'Leurre B', 'Leurre C'],
    });
    expect(artistOnly.changed).toBe(true);
    expect(artistOnly.rounds[0].options[0]).toBe('Édith Piaf');
    expect(artistOnly.warnings.map((warning) => warning.code)).toContain(
      'answer_title_mismatch',
    );
  });

  it('remplace une manche par un thème de film (Tenet / The Plan) et conserve le QCM film', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: 'Manche remplacée.',
        operations: [
          {
            op: 'replace',
            index: 0,
            round: candidate({
              title: 'The Plan (Ludwig Göransson)',
              artist: 'Tenet',
              question: 'De quel film provient ce thème ?',
              options: ['Tenet', 'Dunkerque', 'Memento', 'Insomnia'],
              correctIndex: 0,
              answerLabel: 'Tenet — The Plan (Ludwig Göransson)',
            }),
          },
        ],
      }),
    );
    const previewFetchMock = previewFetch({
      itunes: [
        {
          match: 'the plan',
          track: itunesTrack({
            trackId: 777,
            trackName: 'The Plan',
            artistName: 'Ludwig Göransson',
            previewUrl: 'https://audio.test/tenet.m4a',
          }),
        },
      ],
    });
    const previewService = new PreviewService({
      fetchFn: previewFetchMock as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      rng: () => 0.999999,
      youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });
    const result = await chat.chat({
      message: 'Remplace la manche 1 par le thème de Tenet',
      draft: emptyDraft([draftRound()]),
    });
    expect(result.changed).toBe(true);
    expect(result.applied).toMatchObject({ replaced: 1, operations: 1 });
    expect(result.skipped).toEqual([]);
    expect(result.rounds[0]).toMatchObject({
      question: 'De quel film provient ce thème ?',
      options: ['Tenet', 'Dunkerque', 'Memento', 'Insomnia'],
      correctIndex: 0,
      answerLabel: 'Tenet — The Plan (Ludwig Göransson)',
      previewProviderId: '777',
      previewTitle: 'The Plan',
      previewArtist: 'Ludwig Göransson',
      previewUrl: 'https://audio.test/tenet.m4a',
    });
    expect(previewFetchMock).toHaveBeenCalledTimes(1);
  });

  it('remplace une manche en conservant les options envoyées par le LLM et answerLabel « Artiste — Titre »', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: 'Remplacé.',
        operations: [
          {
            op: 'replace',
            index: 0,
            round: candidate({
              title: 'Take On Me',
              artist: 'a-ha',
              options: [
                'a-ha - Take On Me',
                'The Sun Always Shines on T.V.',
                'Hunting High and Low',
                'Cry Wolf',
              ],
              answerLabel: 'a-ha — Take On Me',
            }),
          },
        ],
      }),
    );
    const previewService = new PreviewService({
      fetchFn: previewFetch({
        itunes: [
          {
            match: 'take on me',
            track: itunesTrack({
              trackId: 222,
              trackName: 'Take On Me',
              artistName: 'a-ha',
              previewUrl: 'https://audio.test/take.m4a',
            }),
          },
        ],
      }) as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });
    const result = await chat.chat({
      message: 'Remplace la manche 1',
      draft: emptyDraft([draftRound()]),
    });
    expect(result.rounds[0]).toMatchObject({
      options: [
        'a-ha - Take On Me',
        'The Sun Always Shines on T.V.',
        'Hunting High and Low',
        'Cry Wolf',
      ],
      correctIndex: 0,
      answerLabel: 'a-ha — Take On Me',
    });
    expect(result.skipped).toEqual([]);
    expect(result.warnings).toEqual([
      expect.objectContaining({ code: 'option_format', operation: 'replace' }),
    ]);
    expect(result.reply).toMatch(/Points à vérifier/);
  });

  it('ajoute une note honnête quand aucune modification effective n’est appliquée', async () => {
    const round = draftRound({
      previewTitle: 'La vie en rose',
      previewArtist: 'Édith Piaf',
      answerLabel: 'Édith Piaf — La vie en rose',
      options: ['Édith Piaf — La vie en rose', 'Leurre A', 'Leurre B', 'Leurre C'],
      correctIndex: 0,
    });
    const previewService = new PreviewService({
      fetchFn: previewFetch({}) as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const run = async (payload: unknown) => {
      const llmFetch = vi.fn(async () => llmReply(payload));
      const chat = new AiQuizChat({
        rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
        apiKey: 'sk-test',
        baseUrl: 'https://llm.test/v1',
        fetchFn: llmFetch as unknown as typeof fetch,
        previewService,
        maxRetries: 0,
      });
      return chat.chat({
        message: 'Ne change rien',
        draft: emptyDraft([round], 'Pixel Mélodies'),
      });
    };

    const empty = await run({
      reply: "J'ai retiré le nom de l'artiste des réponses.",
      operations: [],
    });
    expect(empty.changed).toBe(false);
    expect(empty.applied.operations).toBe(0);
    expect(empty.reply).not.toContain("J'ai retiré le nom de l'artiste");
    expect(empty.reply).toMatch(/Aucune modification effective n'a été appliquée au brouillon\./);
    expect(empty.rounds).toEqual([round]);

    const noopUpdate = await run({
      reply: "J'ai modifié la question.",
      operations: [{ op: 'update', index: 0, patch: { question: round.question } }],
    });
    expect(noopUpdate.changed).toBe(false);
    expect(noopUpdate.applied).toMatchObject({ updated: 0, operations: 1 });
    expect(noopUpdate.reply).not.toContain("J'ai modifié la question");
    expect(noopUpdate.reply).toMatch(/Aucune modification effective n'a été appliquée au brouillon\./);
    expect(noopUpdate.rounds).toEqual([round]);
  });

  it('ne présente jamais comme un succès un texte LLM qui affirme des modifications sans opération valide', async () => {
    const round = draftRound({
      previewProviderId: '4099',
      previewTitle: 'The Imperial March',
      previewArtist: 'John Williams',
      answerLabel: "L'Empire contre-attaque — The Imperial March",
      question: 'De quel film provient cette musique ?',
      options: [
        "L'Empire contre-attaque",
        'Star Wars, épisode IV : Un nouvel espoir',
        'Star Wars, épisode VI : Le Retour du Jedi',
        'Rogue One: A Star Wars Story',
      ],
      correctIndex: 0,
    });
    const previewService = new PreviewService({
      fetchFn: previewFetch({}) as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const run = async (reply: string, operations: unknown[]) => {
      const llmFetch = vi.fn(async () => llmReply({ reply, operations }));
      const chat = new AiQuizChat({
        rng: () => 0.999999,
        youtubeValidator: ACCEPT_YOUTUBE,
        apiKey: 'sk-test',
        baseUrl: 'https://llm.test/v1',
        fetchFn: llmFetch as unknown as typeof fetch,
        previewService,
        maxRetries: 0,
      });
      return chat.chat({
        message: 'Repasse sur toutes les propositions pour les harmoniser',
        draft: emptyDraft([round], 'Pixel Mélodies'),
      });
    };

    const lyingText =
      "J'ai harmonisé les propositions : « Star Wars, épisode V : L'Empire contre-attaque » au lieu de « L'Empire contre-attaque ». Les bonnes réponses et les autres manches restent inchangées.";
    const noOps = await run(lyingText, []);
    expect(noOps.changed).toBe(false);
    expect(noOps.reply).not.toContain('harmonisé');
    expect(noOps.reply).toBe("Aucune modification effective n'a été appliquée au brouillon.");
    expect(noOps.rounds).toEqual([round]);

    // Opération envoyée mais écartée par la revalidation structurelle (image
    // sur une manche audio) : note honnête, pas de faux succès.
    const rejected = await run(lyingText, [
      {
        op: 'update',
        index: 0,
        patch: { imageUrl: 'https://images.test/eiffel.png' },
      },
    ]);
    expect(rejected.changed).toBe(false);
    expect(rejected.rounds).toEqual([round]);
    expect(rejected.skipped[0]).toMatchObject({ reason: 'image_unavailable' });
    expect(rejected.reply).not.toContain('harmonisé');
    expect(rejected.reply).toMatch(/image non appliquée/);
    expect(rejected.reply).toMatch(/Aucune modification effective n'a été appliquée au brouillon\./);

    // Réponse honnête du LLM (refus/alternative) : conservée avec la note.
    const honest = await run('Je ne peux pas appliquer cette demande.', []);
    expect(honest.reply).toContain('Je ne peux pas appliquer cette demande.');
    expect(honest.reply).toMatch(/Aucune modification effective n'a été appliquée au brouillon\./);
  });

  it('applique l’harmonisation d’une manche film (« L’Empire contre-attaque » → titre complet) sans toucher à answerLabel', async () => {
    const original = draftRound({
      previewProviderId: '4001',
      previewTitle: 'The Imperial March',
      previewArtist: 'John Williams',
      answerLabel: "L'Empire contre-attaque — The Imperial March",
      question: 'De quel film provient cette musique ?',
      options: [
        "L'Empire contre-attaque",
        'Star Wars, épisode IV : Un nouvel espoir',
        'Star Wars, épisode VI : Le Retour du Jedi',
        'Rogue One: A Star Wars Story',
      ],
      correctIndex: 0,
    });
    const fullTitle = "Star Wars, épisode V : L'Empire contre-attaque";
    const expectedOptions = [
      fullTitle,
      'Star Wars, épisode IV : Un nouvel espoir',
      'Star Wars, épisode VI : Le Retour du Jedi',
      'Rogue One: A Star Wars Story',
    ];
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai complété le titre du film de la manche 2.",
        operations: [
          { op: 'update', index: 0, patch: { options: expectedOptions } },
        ],
      }),
    );
    const previewService = new PreviewService({
      fetchFn: previewFetch({}) as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      rng: () => 0.999999,
      youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });

    const result = await chat.chat({
      message:
        "Repasse un peu sur toutes les propositions pour t'aligner, genre là sur l'empire contre attaque c'est pas très correct",
      draft: emptyDraft([original], 'Blindtest science-fiction'),
    });

    expect(result.changed).toBe(true);
    expect(result.applied).toMatchObject({ updated: 1, operations: 1 });
    expect(result.skipped).toEqual([]);
    expect(result.rounds[0]).toMatchObject({
      question: 'De quel film provient cette musique ?',
      options: expectedOptions,
      correctIndex: 0,
      answerLabel: "L'Empire contre-attaque — The Imperial March",
      previewProviderId: '4001',
      previewTitle: 'The Imperial March',
      previewArtist: 'John Williams',
    });
    expect(result.reply).toContain("J'ai complété");
    expect(result.reply).not.toMatch(/Aucune modification/);
  });

  it('applique la harmonisation réelle de la manche 2 sur 40 manches même avec answerLabel complet et patch identical', async () => {
    const ownerLabel =
      "Star Wars, épisode V : L'Empire contre-attaque — The Imperial March (John Williams)";
    const fullTitle = "Star Wars, épisode V : L'Empire contre-attaque";
    const expectedOptions = [
      fullTitle,
      'Star Wars, épisode IV : Un nouvel espoir',
      'Star Wars, épisode VI : Le Retour du Jedi',
      'Rogue One: A Star Wars Story',
    ];
    const filler = (i: number) =>
      draftRound({
        previewProviderId: `4100-${i}`,
        previewTitle: `Titre ${i}`,
        previewArtist: `Artiste ${i}`,
        answerLabel: `Artiste ${i} — Titre ${i}`,
        question: 'Quel est ce morceau ?',
        options: [`Titre ${i}`, `Leurre A ${i}`, `Leurre B ${i}`, `Leurre C ${i}`],
        correctIndex: 0,
      });
    const makeTarget = (withArtist: boolean) =>
      draftRound({
        previewProviderId: '4004',
        previewTitle: 'The Imperial March',
        ...(withArtist ? { previewArtist: 'John Williams' } : {}),
        answerLabel: ownerLabel,
        question: 'De quel film provient cette musique ?',
        options: [
          "L'Empire contre-attaque",
          'Star Wars, épisode IV : Un nouvel espoir',
          'Star Wars, épisode VI : Le Retour du Jedi',
          'Rogue One: A Star Wars Story',
        ],
        correctIndex: 0,
      });
    const run = async (withArtist: boolean, includeAnswerLabelInPatch: boolean) => {
      const target = makeTarget(withArtist);
      const rounds = Array.from({ length: 40 }, (_, i) => (i === 1 ? target : filler(i)));
      const patch: Record<string, unknown> = { options: expectedOptions };
      if (includeAnswerLabelInPatch) patch.answerLabel = ownerLabel;
      const llmFetch = vi.fn(async () =>
        llmReply({
          reply: "J'ai harmonisé les propositions de la manche 2.",
          operations: [{ op: 'update', index: 1, patch }],
        }),
      );
      const previewService = new PreviewService({
        fetchFn: previewFetch({}) as unknown as typeof fetch,
        cacheTtlMs: 0,
      });
      const chat = new AiQuizChat({
        rng: () => 0.999999,
        youtubeValidator: ACCEPT_YOUTUBE,
        apiKey: 'sk-test',
        baseUrl: 'https://llm.test/v1',
        fetchFn: llmFetch as unknown as typeof fetch,
        previewService,
        maxRetries: 0,
      });
      return chat.chat({
        message:
          "Repasse un peu sur toutes les propositions pour t'aligner, genre là sur l'empire contre attaque c'est pas très correct",
        draft: emptyDraft(rounds, 'Blindtest science-fiction : jeux vidéo, films, séries et animés'),
      });
    };

    // Cas 1 : answerLabel inchangé mais répété dans le patch, avec previewArtist.
    const withArtist = await run(true, true);
    expect(withArtist.changed).toBe(true);
    expect(withArtist.applied).toMatchObject({ updated: 1, operations: 1 });
    expect(withArtist.skipped).toEqual([]);
    expect(withArtist.count).toBe(40);
    expect(withArtist.rounds[1]).toMatchObject({
      options: expectedOptions,
      correctIndex: 0,
      answerLabel: ownerLabel,
      previewArtist: 'John Williams',
    });
    expect(withArtist.reply).toContain("J'ai harmonisé");
    expect(withArtist.reply).not.toMatch(/Aucune modification/);

    // Cas 2 : draft sans previewArtist et patch sans answerLabel (fallback de
    // l'artiste depuis answerLabel = titre complet du film).
    const withoutArtist = await run(false, false);
    expect(withoutArtist.changed).toBe(true);
    expect(withoutArtist.applied).toMatchObject({ updated: 1, operations: 1 });
    expect(withoutArtist.skipped).toEqual([]);
    expect(withoutArtist.rounds[1]).toMatchObject({
      options: expectedOptions,
      correctIndex: 0,
      answerLabel: ownerLabel,
    });
  });

  it('applique une demande simple ciblée « mets le titre complet pour L’Empire contre-attaque » de bout en bout', async () => {
    const ownerLabel =
      "Star Wars, épisode V : L'Empire contre-attaque — The Imperial March (John Williams)";
    const target = draftRound({
      previewProviderId: '4005',
      previewTitle: 'The Imperial March',
      previewArtist: 'John Williams',
      answerLabel: ownerLabel,
      question: 'De quel film provient cette musique ?',
      options: [
        "L'Empire contre-attaque",
        'Star Wars, épisode IV : Un nouvel espoir',
        'Star Wars, épisode VI : Le Retour du Jedi',
        'Rogue One: A Star Wars Story',
      ],
      correctIndex: 0,
    });
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai remplacé « L'Empire contre-attaque » par son titre complet.",
        operations: [
          {
            op: 'update',
            index: 0,
            patch: {
              options: [
                "Star Wars, épisode V : L'Empire contre-attaque",
                'Star Wars, épisode IV : Un nouvel espoir',
                'Star Wars, épisode VI : Le Retour du Jedi',
                'Rogue One: A Star Wars Story',
              ],
            },
          },
        ],
      }),
    );
    const previewService = new PreviewService({
      fetchFn: previewFetch({}) as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      rng: () => 0.999999,
      youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });

    const result = await chat.chat({
      message: "mets le titre complet pour L'Empire contre-attaque",
      draft: emptyDraft([target], 'Blindtest science-fiction'),
    });

    expect(result.changed).toBe(true);
    expect(result.applied).toMatchObject({ updated: 1, operations: 1 });
    expect(result.skipped).toEqual([]);
    expect(result.rounds[0]).toMatchObject({
      options: [
        "Star Wars, épisode V : L'Empire contre-attaque",
        'Star Wars, épisode IV : Un nouvel espoir',
        'Star Wars, épisode VI : Le Retour du Jedi',
        'Rogue One: A Star Wars Story',
      ],
      correctIndex: 0,
      answerLabel: ownerLabel,
    });
    expect(result.reply).not.toMatch(/Aucune modification/);
  });

  it('donne un bilan honnête en cas de succès partiel (appliqué + écarté)', async () => {
    const filmRound = draftRound({
      previewProviderId: '4002',
      previewTitle: 'The Imperial March',
      previewArtist: 'John Williams',
      answerLabel: "L'Empire contre-attaque — The Imperial March",
      question: 'De quel film provient cette musique ?',
      options: [
        "L'Empire contre-attaque",
        'Star Wars, épisode IV : Un nouvel espoir',
        'Star Wars, épisode VI : Le Retour du Jedi',
        'Rogue One: A Star Wars Story',
      ],
      correctIndex: 0,
    });
    const badRound = draftRound({
      previewProviderId: '4003',
      previewTitle: 'Time',
      previewArtist: 'Hans Zimmer',
      answerLabel: 'Hans Zimmer — Time',
      question: 'De quel film provient cette musique ?',
      options: ['Time', 'Cornfield Chase', 'Day One', 'Mountains'],
      correctIndex: 0,
    });
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai harmonisé toutes les propositions des deux manches.",
        operations: [
          {
            op: 'update',
            index: 0,
            patch: {
              options: [
                "Star Wars, épisode V : L'Empire contre-attaque",
                'Star Wars, épisode IV : Un nouvel espoir',
                'Star Wars, épisode VI : Le Retour du Jedi',
                'Rogue One: A Star Wars Story',
              ],
            },
          },
          {
            op: 'update',
            index: 1,
            patch: { imageUrl: 'https://images.test/eiffel.png' },
          },
        ],
      }),
    );
    const previewService = new PreviewService({
      fetchFn: previewFetch({}) as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      rng: () => 0.999999,
      youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });

    const result = await chat.chat({
      message: 'Repasse sur toutes les propositions',
      draft: emptyDraft([filmRound, badRound], 'Blindtest science-fiction'),
    });

    expect(result.changed).toBe(true);
    expect(result.applied).toMatchObject({ updated: 1, operations: 2 });
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]).toMatchObject({ reason: 'image_unavailable' });
    expect(result.rounds[0].options[0]).toBe("Star Wars, épisode V : L'Empire contre-attaque");
    expect(result.rounds[1]).toEqual(badRound);
    expect(result.reply).toMatch(/Modifications appliquées : 1 manche mise à jour\./);
    expect(result.reply).toMatch(/1 image non appliquée/);
    expect(result.reply).not.toContain("J'ai harmonisé toutes les propositions");
  });

  it('reformule ou précise les questions sur plusieurs manches sans toucher aux options ni rejeter leur format existant', async () => {
    const videoGameRounds = [
      draftRound({
        previewProviderId: '2001',
        previewTitle: 'Megalovania',
        previewArtist: 'Toby Fox',
        answerLabel: 'Toby Fox — Megalovania',
        options: ['Undertale', 'Minecraft', 'Halo', 'The Legend of Zelda'],
        correctIndex: 0,
        question: 'Quel est ce morceau ?',
      }),
      draftRound({
        previewProviderId: '2002',
        previewUrl: 'https://audio.test/2.m4a',
        previewTitle: 'Super Mario Bros. Theme',
        previewArtist: 'Koji Kondo',
        answerLabel: 'Koji Kondo — Super Mario Bros. Theme',
        options: ['Super Mario Bros', 'Sonic', 'Kirby', 'Metroid'],
        correctIndex: 0,
        question: 'Quel est ce morceau ?',
      }),
    ];
    const newQuestion = "Ce thème est tiré d'un jeu vidéo : quel est ce morceau ?";
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply:
          "J'ai précisé dans les questions que ce thème est tiré d'un jeu vidéo, pour les 2 manches.",
        operations: videoGameRounds.map((_, index) => ({
          op: 'update',
          index,
          patch: { question: newQuestion },
        })),
      }),
    );
    const previewFetchMock = previewFetch({});
    const previewService = new PreviewService({
      fetchFn: previewFetchMock as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });

    const result = await chat.chat({
      message: "Précise dans les questions que ce thème est tiré d'un jeu vidéo",
      draft: emptyDraft(videoGameRounds, 'Pixel Mélodies'),
    });

    expect(result.changed).toBe(true);
    expect(result.applied).toMatchObject({ updated: 2, operations: 2 });
    expect(result.reply).toContain("J'ai précisé dans les questions");
    expect(result.reply).not.toMatch(/Aucune modification/);
    expect(result.rounds[0]).toMatchObject({
      question: newQuestion,
      options: ['Undertale', 'Minecraft', 'Halo', 'The Legend of Zelda'],
      correctIndex: 0,
      answerLabel: 'Toby Fox — Megalovania',
      previewProviderId: '2001',
      previewTitle: 'Megalovania',
      previewArtist: 'Toby Fox',
    });
    expect(result.rounds[1]).toMatchObject({
      question: newQuestion,
      options: ['Super Mario Bros', 'Sonic', 'Kirby', 'Metroid'],
      correctIndex: 0,
      answerLabel: 'Koji Kondo — Super Mario Bros. Theme',
      previewProviderId: '2002',
    });
    expect(previewFetchMock).not.toHaveBeenCalled();
  });

  it('applique la demande « jeux vidéo et animés entre 2000 et 2025 » avec des variantes réalistes de réponse LLM sur un quiz de 40 manches', async () => {
    const gameRound = draftRound({
      previewProviderId: '5101',
      previewTitle: "Chippin' In",
      previewArtist: 'SAMURAI',
      answerLabel: "Cyberpunk 2077 — Chippin' In (SAMURAI)",
      question: 'De quel jeu vidéo provient ce thème ?',
      options: ['Cyberpunk 2077', 'The Witcher 3', 'Elden Ring', 'Mass Effect'],
      correctIndex: 0,
    });
    const animeRound = draftRound({
      previewProviderId: '5102',
      previewTitle: 'Sadness and Sorrow',
      previewArtist: 'Toshio Masuda',
      answerLabel: 'Naruto — Sadness and Sorrow (Toshio Masuda)',
      question: 'De quel animé provient ce thème ?',
      options: ['Naruto', 'Bleach', 'One Piece', 'Berserk'],
      correctIndex: 0,
    });
    const otherGameRound = draftRound({
      previewProviderId: '5103',
      previewTitle: 'Halo Theme',
      previewArtist: "Martin O'Donnell & Michael Salvatori",
      answerLabel: 'Halo — Halo Theme (Martin O\'Donnell & Michael Salvatori)',
      question: 'Quel est ce morceau ?',
      options: ['Halo', 'Destiny', 'The Elder Scrolls', 'Uncharted'],
      correctIndex: 0,
    });
    const filler = (i: number) =>
      draftRound({
        previewProviderId: `5200-${i}`,
        previewTitle: `Titre ${i}`,
        previewArtist: `Artiste ${i}`,
        answerLabel: `Artiste ${i} — Titre ${i}`,
        question: 'Quel est ce morceau ?',
        options: [`Titre ${i}`, `Leurre A ${i}`, `Leurre B ${i}`, `Leurre C ${i}`],
        correctIndex: 0,
      });
    const rounds = Array.from({ length: 40 }, (_, i) =>
      i === 0 ? gameRound : i === 1 ? animeRound : i === 2 ? otherGameRound : filler(i),
    );
    const gameQuestion = 'De quel jeu vidéo sorti entre 2000 et 2025 provient ce thème ?';
    const animeQuestion = 'De quel animé sorti entre 2000 et 2025 provient ce thème ?';
    let capturedRequest = '';
    const llmFetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      capturedRequest = String(init?.body ?? '');
      // Réponse réaliste : alias d'enveloppe (message/edits), update à plat
      // avec number 1-based, answerIndex/answer, champs supplémentaires title/
      // artist/year, index groupés et op `type` au lieu de `op`.
      return llmReply({
        message:
          "J'ai adapté les questions des jeux vidéo et animés pour cibler la période 2000-2025 (avec tolérance Star Wars et Terminator).",
        edits: [
          {
            type: 'edit',
            number: 1,
            question: gameQuestion,
            options: ['Cyberpunk 2077', 'The Witcher 3', 'Elden Ring', 'Mass Effect'],
            answerIndex: 0,
            answer: "Cyberpunk 2077 — Chippin' In (SAMURAI)",
            title: "Chippin' In",
            artist: 'SAMURAI',
            year: 2020,
            reason: 'jeu sorti en 2020',
          },
          {
            op: 'update',
            index: 1,
            patch: {
              question: animeQuestion,
              options: ['Naruto', 'Bleach', 'One Piece', 'Berserk'],
              correctIndex: 0,
              answerLabel: 'Naruto — Sadness and Sorrow (Toshio Masuda)',
              year: 2002,
            },
          },
          {
            op: 'update',
            indices: [2],
            patch: { question: 'De quel jeu vidéo sorti entre 2000 et 2025 provient ce thème ?' },
          },
        ],
      });
    });
    const previewFetchMock = previewFetch({});
    const previewService = new PreviewService({
      fetchFn: previewFetchMock as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      rng: () => 0.999999,
      youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });

    const message =
      'Modifie les questions pour que les jeux vidéos, et animés soit entre les années 2000-2025, avec une tolérance avec Star Wars et Terminator';
    const result = await chat.chat({
      message,
      draft: emptyDraft(rounds, 'Blindtest science-fiction'),
    });

    expect(result.changed).toBe(true);
    expect(result.applied).toMatchObject({ updated: 3, operations: 3 });
    expect(result.skipped).toEqual([]);
    expect(result.count).toBe(40);
    expect(result.reply).toContain('adapté les questions');
    expect(result.reply).not.toMatch(/Aucune modification/);
    expect(result.rounds[0]).toMatchObject({
      question: gameQuestion,
      options: ['Cyberpunk 2077', 'The Witcher 3', 'Elden Ring', 'Mass Effect'],
      correctIndex: 0,
      answerLabel: "Cyberpunk 2077 — Chippin' In (SAMURAI)",
      previewProviderId: '5101',
    });
    expect(result.rounds[1]).toMatchObject({
      question: animeQuestion,
      options: ['Naruto', 'Bleach', 'One Piece', 'Berserk'],
      correctIndex: 0,
      answerLabel: 'Naruto — Sadness and Sorrow (Toshio Masuda)',
      previewProviderId: '5102',
    });
    expect(result.rounds[2]).toMatchObject({
      question: gameQuestion,
      options: ['Halo', 'Destiny', 'The Elder Scrolls', 'Uncharted'],
      answerLabel: 'Halo — Halo Theme (Martin O\'Donnell & Michael Salvatori)',
    });
    expect(result.rounds[3]).toEqual(filler(3));
    expect(previewFetchMock).not.toHaveBeenCalled();
    // Le prompt transmet bien la demande telle quelle et rappelle le format
    // attendu sans exposer de détail technique à l'hôte.
    expect(capturedRequest).toContain('jeux vidéos, et animés');
    expect(capturedRequest).toMatch(/reste compact/i);
    expect(capturedRequest).toMatch(/DEMANDES DE PÉRIODE \/ FILTRE/);
  });

  it('rejette proprement une réponse LLM au schéma irréparable sans appliquer ni annoncer de modification', async () => {
    const round = draftRound();
    const llmFetch = vi.fn(async () =>
      rawLlmReply(
        JSON.stringify({
          reply: "J'ai harmonisé toutes les propositions.",
          operations: [{ op: 'filter', years: [2000, 2025] }],
        }),
      ),
    );
    const previewService = new PreviewService({
      fetchFn: previewFetch({}) as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      rng: () => 0.999999,
      youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });
    await expect(
      chat.chat({
        message: 'Modifie les questions pour les jeux vidéo entre 2000 et 2025',
        draft: emptyDraft([round], 'Blindtest science-fiction'),
      }),
    ).rejects.toThrow(/incompréhensible ou non prise en charge.*aucune modification n'a été appliquée/i);
  });

  it('accepte des propositions homogènes en noms d’artistes demandées explicitement, cohérentes avec answerLabel', async () => {
    const round = draftRound({
      previewTitle: 'La vie en rose',
      previewArtist: 'Édith Piaf',
      answerLabel: 'Édith Piaf — La vie en rose',
      options: ['La vie en rose', 'Non, je ne regrette rien', 'La Bohème', 'Sous le ciel de Paris'],
      correctIndex: 0,
    });
    const artistNames = ['Édith Piaf', 'Jacques Brel', 'Charles Trenet', 'Yves Montand'];
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai remplacé les propositions par les noms des artistes.",
        operations: [{ op: 'update', index: 0, patch: { options: artistNames } }],
      }),
    );
    const previewService = new PreviewService({
      fetchFn: previewFetch({}) as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });

    const result = await chat.chat({
      message: "Remplace les propositions par les noms d'artistes",
      draft: emptyDraft([round]),
    });
    expect(result.changed).toBe(true);
    expect(result.applied).toMatchObject({ updated: 1, operations: 1 });
    expect(result.rounds[0]).toMatchObject({
      options: artistNames,
      correctIndex: 0,
      answerLabel: 'Édith Piaf — La vie en rose',
      question: 'Quel est ce morceau ?',
      previewTitle: 'La vie en rose',
      previewArtist: 'Édith Piaf',
    });
  });

  it('accepte des propositions homogènes en noms de jeux vidéo quand answerLabel est mis à jour en cohérence', async () => {
    const round = draftRound({
      previewTitle: 'Megalovania',
      previewArtist: 'Toby Fox',
      answerLabel: 'Toby Fox — Megalovania',
      options: ['Megalovania', 'Hopes and Dreams', 'Bonetrousle', 'Spider Dance'],
      correctIndex: 0,
    });
    const gameNames = ['Undertale', 'Minecraft', 'Halo', 'The Legend of Zelda'];
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai remplacé les propositions par les noms des jeux vidéo correspondants.",
        operations: [
          {
            op: 'update',
            index: 0,
            patch: { options: gameNames, answerLabel: 'Toby Fox — Undertale' },
          },
        ],
      }),
    );
    const previewService = new PreviewService({
      fetchFn: previewFetch({}) as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });

    const result = await chat.chat({
      message: 'Remplace les propositions par les noms de jeux vidéo',
      draft: emptyDraft([round], 'Pixel Mélodies'),
    });
    expect(result.changed).toBe(true);
    expect(result.applied).toMatchObject({ updated: 1, operations: 1 });
    expect(result.rounds[0]).toMatchObject({
      options: gameNames,
      correctIndex: 0,
      answerLabel: 'Toby Fox — Undertale',
      previewTitle: 'Megalovania',
      previewArtist: 'Toby Fox',
    });
  });

  it('préserve 4 propositions « Artiste — Titre » homogènes demandées explicitement', async () => {
    const round = draftRound({
      previewTitle: 'La vie en rose',
      previewArtist: 'Édith Piaf',
      answerLabel: 'Édith Piaf — La vie en rose',
      options: ['La vie en rose', 'Non, je ne regrette rien', 'La Bohème', 'Sous le ciel de Paris'],
      correctIndex: 0,
    });
    const formatted = [
      'Édith Piaf — La vie en rose',
      'Jacques Brel — Ne me quitte pas',
      'Charles Trenet — La Mer',
      'Yves Montand — Les Feuilles mortes',
    ];
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai mis les propositions au format Artiste — Titre.",
        operations: [{ op: 'update', index: 0, patch: { options: formatted } }],
      }),
    );
    const previewService = new PreviewService({
      fetchFn: previewFetch({}) as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });

    const result = await chat.chat({
      message: 'Remplace les propositions par des noms d’artistes et de titres',
      draft: emptyDraft([round]),
    });
    expect(result.changed).toBe(true);
    expect(result.rounds[0].options).toEqual(formatted);
    expect(result.rounds[0].answerLabel).toBe('Édith Piaf — La vie en rose');
  });

  it('applique un format alternatif incohérent avec answerLabel ou mélangé, avec avertissements non bloquants', async () => {
    const round = draftRound({
      previewTitle: 'Megalovania',
      previewArtist: 'Toby Fox',
      answerLabel: 'Toby Fox — Megalovania',
      options: ['Megalovania', 'Hopes and Dreams', 'Bonetrousle', 'Spider Dance'],
      correctIndex: 0,
    });
    const previewService = new PreviewService({
      fetchFn: previewFetch({}) as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const run = async (message: string, options: string[], answerLabel?: string) => {
      const llmFetch = vi.fn(async () =>
        llmReply({
          reply: 'Modification.',
          operations: [
            {
              op: 'update',
              index: 0,
              patch: { options, ...(answerLabel !== undefined ? { answerLabel } : {}) },
            },
          ],
        }),
      );
      const chat = new AiQuizChat({
        rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
        apiKey: 'sk-test',
        baseUrl: 'https://llm.test/v1',
        fetchFn: llmFetch as unknown as typeof fetch,
        previewService,
        maxRetries: 0,
      });
      return chat.chat({
        message,
        draft: emptyDraft([round]),
      });
    };

    // Noms de jeux sans mise à jour de la réponse révélée : appliqué avec
    // avertissement sur la cohérence de la bonne réponse.
    const games = await run(
      'Remplace les propositions par les noms de jeux vidéo',
      ['Undertale', 'Minecraft', 'Halo', 'The Legend of Zelda'],
    );
    expect(games.changed).toBe(true);
    expect(games.rounds[0].options).toEqual([
      'Undertale',
      'Minecraft',
      'Halo',
      'The Legend of Zelda',
    ]);
    expect(games.warnings).toEqual([
      expect.objectContaining({ code: 'answer_title_mismatch' }),
    ]);
    expect(games.reply).toMatch(/Points à vérifier/);

    // Format mélangé « X — Y » / sans séparateur : appliqué tel quel avec
    // avertissement de format.
    const mixed = await run(
      'Remplace les propositions par les noms de jeux vidéo',
      ['Undertale', 'Minecraft — Jeu', 'Halo', 'The Legend of Zelda'],
      'Toby Fox — Undertale',
    );
    expect(mixed.changed).toBe(true);
    expect(mixed.rounds[0].options).toEqual([
      'Undertale',
      'Minecraft — Jeu',
      'Halo',
      'The Legend of Zelda',
    ]);
    expect(mixed.rounds[0].answerLabel).toBe('Toby Fox — Undertale');
    expect(mixed.warnings.map((warning) => warning.code)).toContain('option_format');

    // Mise à jour de answerLabel incohérente avec la proposition correcte :
    // appliquée avec avertissements.
    const labelMismatch = await run(
      'Remplace les propositions par les noms de jeux vidéo',
      ['Undertale', 'Minecraft', 'Halo', 'The Legend of Zelda'],
      'Toby Fox — Minecraft',
    );
    expect(labelMismatch.changed).toBe(true);
    expect(labelMismatch.rounds[0].answerLabel).toBe('Toby Fox — Minecraft');
    expect(labelMismatch.warnings.map((warning) => warning.code)).toEqual(
      expect.arrayContaining(['answer_label_title_mismatch', 'answer_title_mismatch']),
    );
  });

  it('reproduit le scénario de la capture : question jeu vidéo + 4 noms de jeux + answerLabel cohérents appliqués au brouillon', async () => {
    const gameOptions = ['Halo', 'Destiny', 'Gears of War', 'Forza'];
    const secondGameOptions = ['Mass Effect', 'Dragon Age', 'Jade Empire', 'KOTOR'];
    const captureRounds = [
      draftRound({
        previewProviderId: '3001',
        previewUrl: 'https://audio.test/halo.m4a',
        previewTitle: 'Halo Theme Mjolnir Mix',
        previewArtist: "Martin O'Donnell & Michael Salvatori",
        answerLabel: "Martin O'Donnell & Michael Salvatori — Halo Theme Mjolnir Mix",
        options: ['Halo Theme', 'Elder Scrolls Theme', 'Uncharted Theme', 'Gears of War Theme'],
        correctIndex: 0,
        question: 'Quel est ce morceau ?',
      }),
      draftRound({
        previewProviderId: '3002',
        previewUrl: 'https://audio.test/mass-effect.m4a',
        previewTitle: 'Mass Effect Theme',
        previewArtist: 'Jack Wall',
        answerLabel: 'Jack Wall — Mass Effect Theme',
        options: ['Dragon Age Theme', 'Mass Effect Theme', 'Jade Empire Theme', 'KOTOR Theme'],
        correctIndex: 1,
        question: 'Quel est ce morceau ?',
      }),
    ];
    const newQuestion = 'De quel jeu vidéo provient ce thème ?';
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai reformulé les questions en demandant le jeu vidéo et adapté les propositions.",
        operations: [
          {
            op: 'update',
            index: 0,
            patch: {
              question: newQuestion,
              options: gameOptions,
              correctIndex: 0,
              answerLabel: "Halo — Halo Theme (Martin O'Donnell & Michael Salvatori)",
            },
          },
          {
            op: 'update',
            index: 1,
            patch: {
              question: newQuestion,
              options: secondGameOptions,
              correctIndex: 0,
              answerLabel: 'Mass Effect — Mass Effect Theme (Jack Wall)',
            },
          },
        ],
      }),
    );
    const previewFetchMock = previewFetch({});
    const previewService = new PreviewService({
      fetchFn: previewFetchMock as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      rng: () => 0.999999,
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });

    const result = await chat.chat({
      message: 'reformule les questions en : de quel jeu vidéo provient ce thème ?',
      draft: emptyDraft(captureRounds, 'Thèmes de jeux vidéo'),
    });

    expect(result.changed).toBe(true);
    expect(result.applied).toMatchObject({ updated: 2, operations: 2 });
    expect(result.skipped).toEqual([]);
    expect(result.reply).not.toMatch(/Aucune modification/);
    expect(result.rounds[0]).toMatchObject({
      question: newQuestion,
      options: gameOptions,
      correctIndex: 0,
      answerLabel: "Halo — Halo Theme (Martin O'Donnell & Michael Salvatori)",
      previewProviderId: '3001',
      previewTitle: 'Halo Theme Mjolnir Mix',
      previewArtist: "Martin O'Donnell & Michael Salvatori",
      previewUrl: 'https://audio.test/halo.m4a',
    });
    expect(result.rounds[1]).toMatchObject({
      question: newQuestion,
      options: secondGameOptions,
      correctIndex: 0,
      answerLabel: 'Mass Effect — Mass Effect Theme (Jack Wall)',
      previewProviderId: '3002',
      previewUrl: 'https://audio.test/mass-effect.m4a',
    });
    expect(
      result.rounds.flatMap((round) => round.options).every((option) => !/theme/i.test(option)),
    ).toBe(true);
    expect(result.rounds[0].options[result.rounds[0].correctIndex]).toBe('Halo');
    expect(result.rounds[1].options[result.rounds[1].correctIndex]).toBe('Mass Effect');
    expect(previewFetchMock).not.toHaveBeenCalled();
  });

  it('applique une question « jeu vidéo » même quand les options restent des titres de morceaux, avec avertissement', async () => {
    const captureRound = draftRound({
      previewProviderId: '3003',
      previewUrl: 'https://audio.test/halo.m4a',
      previewTitle: 'Halo Theme Mjolnir Mix',
      previewArtist: "Martin O'Donnell & Michael Salvatori",
      answerLabel: "Martin O'Donnell & Michael Salvatori — Halo Theme Mjolnir Mix",
      options: ['Halo Theme', 'Mass Effect Theme', 'Elder Scrolls Theme', 'Uncharted Theme'],
      correctIndex: 0,
      question: 'Quel est ce morceau ?',
    });
    const previewFetchMock = previewFetch({});
    const previewService = new PreviewService({
      fetchFn: previewFetchMock as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const run = async (patch: Record<string, unknown>) => {
      const llmFetch = vi.fn(async () =>
        llmReply({
          reply: "J'ai reformulé les questions.",
          operations: [{ op: 'update', index: 0, patch }],
        }),
      );
      const chat = new AiQuizChat({
        rng: () => 0.999999,
        apiKey: 'sk-test',
        baseUrl: 'https://llm.test/v1',
        fetchFn: llmFetch as unknown as typeof fetch,
        previewService,
        maxRetries: 0,
      });
      return chat.chat({
        message: 'reformule les questions en : de quel jeu vidéo provient ce thème ?',
        draft: emptyDraft([captureRound]),
      });
    };

    // Cas exact de la capture : seule la question change, les options restent
    // des titres de morceaux (« Halo Theme »…) — la modification est appliquée
    // et signalée comme point à vérifier.
    const questionOnly = await run({ question: 'De quel jeu vidéo provient ce thème ?' });
    expect(questionOnly.changed).toBe(true);
    expect(questionOnly.applied).toMatchObject({ updated: 1, operations: 1 });
    expect(questionOnly.skipped).toEqual([]);
    expect(questionOnly.rounds[0]).toMatchObject({
      ...captureRound,
      question: 'De quel jeu vidéo provient ce thème ?',
    });
    expect(questionOnly.warnings).toEqual([
      expect.objectContaining({
        code: 'question_options_incoherence',
        operation: 'update',
        roundIndex: 0,
      }),
    ]);
    expect(questionOnly.warnings[0].message).toMatch(/jeu vidéo/i);
    expect(questionOnly.reply).toMatch(/Modifications appliquées : 1 manche mise à jour\./);
    expect(questionOnly.reply).toMatch(/Points à vérifier/);
    expect(questionOnly.reply).not.toMatch(/Aucune modification/);

    // Options renvoyées mais toujours des titres suffixés « Theme ».
    const titleOptions = await run({
      question: 'De quel jeu vidéo provient ce thème ?',
      options: ['Halo Theme', 'Mass Effect Theme', 'Elder Scrolls Theme', 'Uncharted Theme'],
      answerLabel: 'Halo — Halo Theme',
    });
    expect(titleOptions.changed).toBe(true);
    expect(titleOptions.skipped).toEqual([]);
    expect(titleOptions.rounds[0]).toMatchObject({
      question: 'De quel jeu vidéo provient ce thème ?',
      answerLabel: 'Halo — Halo Theme',
    });
    expect(titleOptions.warnings).toEqual([
      expect.objectContaining({ code: 'question_options_incoherence' }),
    ]);
    expect(titleOptions.warnings[0].message).toMatch(/titres de morceaux/i);

    // Bonne proposition restée le titre du morceau malgré le nouveau type.
    const trackAsAnswer = await run({
      question: 'De quel jeu vidéo provient ce thème ?',
      options: ['Halo', 'Mass Effect', 'The Elder Scrolls', 'Uncharted'],
      answerLabel: "Martin O'Donnell & Michael Salvatori — Halo",
    });
    expect(trackAsAnswer.changed).toBe(true);
    expect(trackAsAnswer.skipped).toEqual([]);
    expect(trackAsAnswer.rounds[0]).toMatchObject({
      question: 'De quel jeu vidéo provient ce thème ?',
      options: ['Halo', 'Mass Effect', 'The Elder Scrolls', 'Uncharted'],
      answerLabel: "Martin O'Donnell & Michael Salvatori — Halo",
    });
    expect(trackAsAnswer.warnings).toEqual([
      expect.objectContaining({ code: 'question_options_incoherence' }),
    ]);
    expect(previewFetchMock).not.toHaveBeenCalled();
  });

  it('signale les incohérences pour d’autres catégories (film, artiste, année) sans bloquer et accepte les mises à jour cohérentes', async () => {
    const round = draftRound({
      previewProviderId: '3004',
      previewTitle: 'Time',
      previewArtist: 'Hans Zimmer',
      answerLabel: 'Hans Zimmer — Time',
      options: ['Time', 'Cornfield Chase', 'Day One', 'Mountains'],
      correctIndex: 0,
    });
    const previewFetchMock = previewFetch({});
    const previewService = new PreviewService({
      fetchFn: previewFetchMock as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const run = async (message: string, patch: Record<string, unknown>) => {
      const llmFetch = vi.fn(async () =>
        llmReply({
          reply: 'Questions reformulées.',
          operations: [{ op: 'update', index: 0, patch }],
        }),
      );
      const chat = new AiQuizChat({
        rng: () => 0.999999,
        apiKey: 'sk-test',
        baseUrl: 'https://llm.test/v1',
        fetchFn: llmFetch as unknown as typeof fetch,
        previewService,
        maxRetries: 0,
      });
      return chat.chat({ message, draft: emptyDraft([round]) });
    };

    // Film : question seule sans changer les titres de morceaux → appliquée
    // avec avertissement non bloquant.
    const filmWarning = await run('Reformule en : de quel film provient cette musique ?', {
      question: 'De quel film provient cette musique ?',
    });
    expect(filmWarning.changed).toBe(true);
    expect(filmWarning.skipped).toEqual([]);
    expect(filmWarning.rounds[0].question).toBe('De quel film provient cette musique ?');
    expect(filmWarning.rounds[0].options).toEqual(round.options);
    expect(filmWarning.warnings).toEqual([
      expect.objectContaining({ code: 'question_options_incoherence' }),
    ]);
    expect(filmWarning.reply).toMatch(/Points à vérifier/);

    // Film : options + answerLabel cohérents → appliqué.
    const filmOk = await run('Reformule en : de quel film provient cette musique ?', {
      question: 'De quel film provient cette musique ?',
      options: ['Inception', 'Interstellar', 'Gladiator', 'Titanic'],
      correctIndex: 0,
      answerLabel: 'Inception — Time (Hans Zimmer)',
    });
    expect(filmOk.changed).toBe(true);
    expect(filmOk.skipped).toEqual([]);
    expect(filmOk.rounds[0]).toMatchObject({
      question: 'De quel film provient cette musique ?',
      options: ['Inception', 'Interstellar', 'Gladiator', 'Titanic'],
      correctIndex: 0,
      answerLabel: 'Inception — Time (Hans Zimmer)',
      previewTitle: 'Time',
    });

    // Artiste : les titres de morceaux ne répondent pas à « quel artiste »,
    // mais la reformulation est appliquée avec avertissement.
    const artistWarning = await run('Reformule en : quel artiste interprète ce morceau ?', {
      question: 'Quel artiste interprète ce morceau ?',
    });
    expect(artistWarning.changed).toBe(true);
    expect(artistWarning.skipped).toEqual([]);
    expect(artistWarning.rounds[0].question).toBe('Quel artiste interprète ce morceau ?');
    expect(artistWarning.warnings).toEqual([
      expect.objectContaining({ code: 'question_options_incoherence' }),
    ]);

    const artistOk = await run('Reformule en : quel artiste interprète ce morceau ?', {
      question: 'Quel artiste interprète ce morceau ?',
      options: ['Hans Zimmer', 'John Williams', 'Ennio Morricone', 'Howard Shore'],
      correctIndex: 0,
      answerLabel: 'Hans Zimmer — Time',
    });
    expect(artistOk.changed).toBe(true);
    expect(artistOk.rounds[0]).toMatchObject({
      question: 'Quel artiste interprète ce morceau ?',
      options: ['Hans Zimmer', 'John Williams', 'Ennio Morricone', 'Howard Shore'],
      correctIndex: 0,
      answerLabel: 'Hans Zimmer — Time',
    });

    // Année : les propositions devraient être des années ; appliqué avec
    // avertissement explicite.
    const yearWarning = await run('Reformule en : en quelle année ce thème est-il sorti ?', {
      question: 'En quelle année ce thème est-il sorti ?',
    });
    expect(yearWarning.changed).toBe(true);
    expect(yearWarning.skipped).toEqual([]);
    expect(yearWarning.rounds[0].question).toBe('En quelle année ce thème est-il sorti ?');
    expect(yearWarning.warnings).toEqual([
      expect.objectContaining({ code: 'question_options_incoherence' }),
    ]);
    expect(yearWarning.warnings[0].message).toMatch(/année/i);

    const yearOk = await run('Reformule en : en quelle année ce thème est-il sorti ?', {
      question: 'En quelle année ce thème est-il sorti ?',
      options: ['2010', '2014', '1997', '2001'],
      correctIndex: 0,
      answerLabel: '2010 — Time (Hans Zimmer)',
    });
    expect(yearOk.changed).toBe(true);
    expect(yearOk.rounds[0].options).toEqual(['2010', '2014', '1997', '2001']);
    expect(previewFetchMock).not.toHaveBeenCalled();
  });

  it('expose dans le prompt les consignes d’application, de reformulation et de non-divulgation des règles internes', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply({ reply: 'Rien à changer.', operations: [] }),
    );
    const previewService = new PreviewService({
      fetchFn: previewFetch({}) as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      maxRetries: 0,
    });
    await chat.chat({
      message: "Précise dans les questions que ce thème est tiré d'un jeu vidéo",
      draft: emptyDraft([draftRound()]),
    });
    const body = JSON.parse(String((llmFetch.mock.calls[0] as any)[1].body));
    const systemPrompt = String(body.messages[0].content);
    expect(systemPrompt).toMatch(/Ne refuse pas une demande légitime par principe/i);
    expect(systemPrompt).toMatch(/reformuler ou préciser les questions/i);
    expect(systemPrompt).toMatch(/update de `question`/);
    expect(systemPrompt).toMatch(/COHÉRENCE QUESTION ↔ PROPOSITIONS ↔ RÉPONSE RÉVÉLÉE/);
    expect(systemPrompt).toMatch(/De quel jeu vidéo provient ce thème \?/);
    expect(systemPrompt).toMatch(/"options":\["Halo","Mass Effect","The Elder Scrolls","Uncharted"\]/);
    expect(systemPrompt).toMatch(/Ne laisse JAMAIS une question d'un type/i);
    expect(systemPrompt).toMatch(/simple reformulation qui ne change pas le type de réponse attendu/i);
    expect(systemPrompt).toMatch(/Ne divulgue ni ne mentionne jamais dans reply/i);
    expect(systemPrompt).toMatch(/NE CONFONDS JAMAIS LE TITRE DE L'ŒUVRE ET LE TITRE DU MORCEAU/);
    expect(systemPrompt).toMatch(/Star Wars, épisode V : L'Empire contre-attaque/);
    expect(systemPrompt).toMatch(/Tenet — The Plan \(Ludwig Göransson\)/);
    expect(systemPrompt).toMatch(/N'inverse jamais title/i);
    expect(systemPrompt).toMatch(/HARMONISATION DES PROPOSITIONS/);
    expect(systemPrompt).toMatch(/PROPOSITIONS DISTINCTES SANS AMBIGUÏTÉ DE FRANCHISE/);
    expect(systemPrompt).toMatch(/« Tron » et « Tron : L'héritage »/);
    expect(systemPrompt).toMatch(/« Star Wars » et « Star Wars, épisode V : L'Empire contre-attaque »/);
    expect(systemPrompt).toMatch(/une seule proposition de cette franchise/i);
    expect(systemPrompt).toMatch(/ne prétends jamais avoir modifié le brouillon/i);
    expect(systemPrompt).not.toMatch(/contrainte technique/i);
    expect(systemPrompt).not.toMatch(/décrit les changements effectués ou les refus/i);
  });

  it('explique honnêtement le dépassement du budget d’opérations LLM', () => {
    expect(() =>
      parseLlmChatResponse(
        JSON.stringify({
          reply: 'Trop de modifications.',
          operations: Array(AI_CHAT_MAX_OPERATIONS + 1).fill({ op: 'title', title: 'x' }),
        }),
      ),
    ).toThrow(/trop d'opérations.*aucune modification n'a été appliquée/i);
  });
});


describe('AiQuizChat — manches image sans audio', () => {
  function imageResponse(bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47])): Response {
    return new Response(bytes, { status: 200, headers: { 'content-type': 'image/png' } });
  }

  function publicLookup() {
    return vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
  }

  function makeImageResolver(
    fetchFn: ReturnType<typeof vi.fn>,
    options: ImageResolverOptions = {},
  ) {
    return new ImageResolver({
      fetchFn: fetchFn as unknown as typeof fetch,
      lookupFn: publicLookup(),
      ...options,
    });
  }

  function imageCandidate(overrides: Record<string, unknown> = {}) {
    return {
      title: 'Tour Eiffel',
      artist: 'Paris',
      question: 'Quel monument est représenté ?',
      options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
      correctIndex: 0,
      answerLabel: 'Paris — Tour Eiffel',
      imageUrl: 'https://images.test/eiffel.png',
      ...overrides,
    };
  }

  const visualRound = {
    youtube: '',
    image: 'https://images.test/existing.png',
    startSeconds: 0,
    durationSeconds: 20,
    question: 'Quel monument est représenté ?',
    options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
    correctIndex: 0,
    answerLabel: 'Paris — Tour Eiffel',
  };

  function makeChat(
    llmFetch: ReturnType<typeof vi.fn>,
    imageFetch: ReturnType<typeof vi.fn>,
    overrides: {
      previewFetch?: ReturnType<typeof vi.fn>;
      youtubeSearch?: ReturnType<typeof vi.fn>;
      imageResolverOptions?: ImageResolverOptions;
      rng?: () => number;
      logger?: (entry: AiChatLogEntry) => void;
    } = {},
  ) {
    const previewFetchMock =
      overrides.previewFetch ??
      vi.fn(async () => {
        throw new Error("La preview audio ne doit pas être appelée pour une manche image.");
      });
    const previewService = new PreviewService({
      fetchFn: previewFetchMock as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const chat = new AiQuizChat({
      rng: overrides.rng ?? (() => 0.999999),
    youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test-secret',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      youtubeSearch: (overrides.youtubeSearch ?? null) as any,
      imageResolver: makeImageResolver(imageFetch, overrides.imageResolverOptions),
      logger: overrides.logger,
      maxRetries: 0,
    });
    return { chat, previewFetchMock };
  }

  it('ajoute une manche image complète sans audio, avec 4 options cohérentes et sans appel preview/YouTube', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai ajouté la Tour Eiffel.",
        operations: [
          {
            op: 'add',
            rounds: [
              imageCandidate({
                artist: undefined,
                answerLabel: 'Paris — Tour Eiffel',
                options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
              }),
            ],
          },
        ],
      }),
    );
    const imageFetch = vi.fn(async () => imageResponse());
    const youtubeSearch = vi.fn(async () => {
      throw new Error('YouTube ne doit pas être appelé.');
    });
    const { chat, previewFetchMock } = makeChat(llmFetch, imageFetch, { youtubeSearch });

    const result = await chat.chat({
      message: 'Ajoute la Tour Eiffel en indice visuel',
      draft: emptyDraft(),
    });

    expect(result.changed).toBe(true);
    expect(result.count).toBe(1);
    expect(result.sources).toEqual({ preview: 0, youtube: 0, image: 1 });
    expect(result.applied).toMatchObject({ added: 1, operations: 1 });
    expect(result.skipped).toEqual([]);
    expect(result.rounds[0]).toMatchObject({
      youtube: '',
      image: 'https://images.test/eiffel.png',
      durationSeconds: 20,
      options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
      correctIndex: 0,
      answerLabel: 'Paris — Tour Eiffel',
    });
    expect(result.rounds[0].audioSource).toBeUndefined();
    expect(result.rounds[0].previewProvider).toBeUndefined();
    expect(result.rounds[0].previewUrl).toBeUndefined();
    expect(imageFetch).toHaveBeenCalledTimes(1);
    expect(previewFetchMock).not.toHaveBeenCalled();
    expect(youtubeSearch).not.toHaveBeenCalled();
  });

  it('remplace une manche audio par une manche image sans audio et remet les sources à jour', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai remplacé la manche par une image.",
        operations: [
          {
            op: 'replace',
            index: 0,
            round: imageCandidate(),
          },
        ],
      }),
    );
    const imageFetch = vi.fn(async () => imageResponse());
    const { chat, previewFetchMock } = makeChat(llmFetch, imageFetch);

    const result = await chat.chat({
      message: 'Remplace la manche par la Tour Eiffel en image',
      draft: emptyDraft([draftRound()]),
    });

    expect(result.changed).toBe(true);
    expect(result.applied).toMatchObject({ replaced: 1 });
    expect(result.sources).toEqual({ preview: 0, youtube: 0, image: 1 });
    expect(result.rounds[0]).toMatchObject({
      youtube: '',
      image: 'https://images.test/eiffel.png',
      answerLabel: 'Paris — Tour Eiffel',
    });
    expect(result.rounds[0].audioSource).toBeUndefined();
    expect(result.rounds[0].previewProvider).toBeUndefined();
    expect(result.rounds[0].previewProviderId).toBeUndefined();
    expect(result.rounds[0].previewUrl).toBeUndefined();
    expect(result.rounds[0].previewTitle).toBeUndefined();
    expect(previewFetchMock).not.toHaveBeenCalled();
  });

  it('met à jour, remplace par recherche libre puis retire l’image d’une manche visuelle', async () => {
    const responses = [
      {
        reply: "J'ai changé l'image.",
        operations: [
          { op: 'update', index: 0, patch: { imageUrl: 'https://images.test/new.png' } },
        ],
      },
      {
        reply: "J'ai remplacé l'image par une recherche.",
        operations: [{ op: 'update', index: 0, patch: { imageQuery: 'Louvre pyramide' } }],
      },
      {
        reply: "J'ai retiré l'image.",
        operations: [{ op: 'update', index: 0, patch: { image: '' } }],
      },
    ];
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(llmReply(responses[0]))
      .mockResolvedValueOnce(llmReply(responses[1]))
      .mockResolvedValueOnce(llmReply(responses[2]));
    const imageFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === 'https://images.test/new.png') return imageResponse();
      if (url.includes('commons.wikimedia.org')) {
        return jsonResponse({
          query: {
            pages: {
              1: { imageinfo: [{ mime: 'image/jpeg', thumburl: 'https://cdn.test/louvre.jpg' }] },
            },
          },
        });
      }
      if (url === 'https://cdn.test/louvre.jpg') return imageResponse();
      throw new Error(`URL inattendue : ${url}`);
    });
    const { chat, previewFetchMock } = makeChat(llmFetch, imageFetch);

    const updated = await chat.chat({
      message: "Change l'image",
      draft: emptyDraft([visualRound]),
    });
    expect(updated.changed).toBe(true);
    expect(updated.applied).toMatchObject({ updated: 1 });
    expect(updated.rounds[0]).toMatchObject({
      ...visualRound,
      image: 'https://images.test/new.png',
    });
    expect(updated.sources).toEqual({ preview: 0, youtube: 0, image: 1 });

    const searched = await chat.chat({
      message: "Cherche une image du Louvre",
      draft: emptyDraft([{ ...visualRound, image: 'https://images.test/new.png' }]),
    });
    expect(searched.changed).toBe(true);
    expect(searched.rounds[0].image).toBe('https://cdn.test/louvre.jpg');
    expect(searched.rounds[0].audioSource).toBeUndefined();

    const removed = await chat.chat({
      message: "Retire l'image",
      draft: emptyDraft([{ ...visualRound, image: 'https://cdn.test/louvre.jpg' }]),
    });
    expect(removed.changed).toBe(true);
    expect(removed.applied).toMatchObject({ updated: 1 });
    expect(removed.rounds[0].image).toBe('');
    expect(removed.sources).toEqual({ preview: 0, youtube: 0 });
    expect(removed.sources).not.toHaveProperty('image');
    expect(previewFetchMock).not.toHaveBeenCalled();
  });

  it('refuse avec une note honnête l’ajout d’image sur une manche audio, sans modifier la manche', async () => {
    const audioRound = draftRound();
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai ajouté une image.",
        operations: [
          {
            op: 'update',
            index: 0,
            patch: {
              imageUrl: 'https://images.test/eiffel.png',
              question: 'Question qui ne doit pas être appliquée',
            },
          },
        ],
      }),
    );
    const imageFetch = vi.fn(async () => imageResponse());
    const { chat, previewFetchMock } = makeChat(llmFetch, imageFetch);

    const result = await chat.chat({
      message: 'Ajoute une image à la manche 1',
      draft: emptyDraft([audioRound]),
    });

    expect(result.changed).toBe(false);
    expect(result.rounds).toEqual([audioRound]);
    expect(result.applied).toMatchObject({ updated: 0, operations: 1 });
    expect(result.skipped).toEqual([
      expect.objectContaining({
        reason: 'image_unavailable',
        detail: expect.stringMatching(/extrait audio/),
      }),
    ]);
    expect(result.reply).toMatch(/image non appliquée/);
    expect(result.reply).toMatch(/Aucune modification effective n'a été appliquée au brouillon\./);
    expect(imageFetch).not.toHaveBeenCalled();
    expect(previewFetchMock).not.toHaveBeenCalled();
  });

  it('conserve intacte une image existante si son remplacement échoue, mais ajoute une manche image sans image si la résolution échoue', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai changé l'image.",
        operations: [
          { op: 'update', index: 0, patch: { imageUrl: 'https://images.test/missing.png' } },
        ],
      }),
    );
    const imageFetch = vi.fn(async (input: string | URL | Request) => {
      if (String(input) === 'https://images.test/missing.png') {
        return new Response('missing', { status: 404, headers: { 'content-type': 'text/plain' } });
      }
      throw new Error(`URL inattendue : ${String(input)}`);
    });
    const { chat } = makeChat(llmFetch, imageFetch);
    const result = await chat.chat({
      message: "Change l'image",
      draft: emptyDraft([visualRound]),
    });
    expect(result.changed).toBe(false);
    expect(result.rounds).toEqual([visualRound]);
    expect(result.skipped[0]).toMatchObject({
      reason: 'image_unavailable',
      detail: expect.stringMatching(/HTTP 404/),
    });
    expect(result.reply).toMatch(/image non appliquée/);
    expect(result.reply).toMatch(/Aucune modification effective n'a été appliquée au brouillon\./);

    // Ajout d'une manche image dont l'URL est bloquée : la manche est ajoutée
    // sans image avec l'état imageMissing (à compléter dans l'éditeur).
    const llmAdd = vi.fn(async () =>
      llmReply({
        reply: "J'ai ajouté une manche.",
        operations: [
          {
            op: 'add',
            rounds: [
              imageCandidate({
                title: 'Louvre',
                options: ['Louvre', 'Orsay', 'Pompidou', 'Versailles'],
                answerLabel: 'Paris — Louvre',
                imageUrl: 'http://169.254.169.254/latest/meta-data/',
              }),
            ],
          },
        ],
      }),
    );
    const blockedFetch = vi.fn(async () => imageResponse());
    const { chat: addChat } = makeChat(llmAdd, blockedFetch);
    const addResult = await addChat.chat({
      message: 'Ajoute une manche image',
      draft: emptyDraft([visualRound]),
    });
    expect(addResult.changed).toBe(true);
    expect(addResult.count).toBe(2);
    expect(addResult.applied).toMatchObject({ added: 1, operations: 1 });
    expect(addResult.skipped).toEqual([]);
    expect(addResult.rounds[0]).toEqual(visualRound);
    expect(addResult.rounds[1]).toMatchObject({
      youtube: '',
      imageMissing: true,
      question: 'Quel monument est représenté ?',
      options: ['Louvre', 'Orsay', 'Pompidou', 'Versailles'],
      correctIndex: 0,
      answerLabel: 'Paris — Louvre',
    });
    expect(addResult.rounds[1].image).toBeUndefined();
    expect(addResult.missingImages).toEqual([
      expect.objectContaining({
        title: 'Louvre',
        artist: 'Paris',
        detail: expect.stringMatching(/refusée/),
        failureCode: 'blocked_url',
        roundIndex: 1,
      }),
    ]);
    expect(addResult.reply).toContain('Modifications appliquées : 1 manche ajoutée');
    expect(addResult.reply).toContain('image manquante pour la manche 2');
    expect(addResult.reply).toContain("tu peux l'ajouter ou la modifier dans l'éditeur");
    expect(addResult.reply).not.toContain("J'ai ajouté une manche");
    expect(blockedFetch).not.toHaveBeenCalled();
  });

  it('applique le reste d’une mise à jour sur une manche sans image même si la recherche ne trouve rien (no_result)', async () => {
    const imageMissingRound = {
      youtube: '',
      image: '',
      imageMissing: true,
      startSeconds: 0,
      durationSeconds: 20,
      question: 'Ancienne question ?',
      options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
      correctIndex: 0,
      answerLabel: 'Paris — Tour Eiffel',
    };
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai ajouté l'image et reformulé la question.",
        operations: [
          {
            op: 'update',
            index: 0,
            patch: {
              question: 'Quel monument parisien est représenté ?',
              imageQuery: 'monument introuvable xyz',
            },
          },
        ],
      }),
    );
    const imageFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('commons.wikimedia.org')) return jsonResponse({ query: { pages: {} } });
      if (url.includes('api.openverse.org')) return jsonResponse({ results: [] });
      throw new Error(`URL inattendue : ${url}`);
    });
    const { chat } = makeChat(llmFetch, imageFetch, {
      imageResolverOptions: {
        searchIntervalMs: 0,
        sleepFn: async () => {},
        nowFn: () => 1_000_000,
      },
    });
    const result = await chat.chat({
      message: 'Reformule et ajoute une image',
      draft: emptyDraft([imageMissingRound]),
    });
    expect(result.changed).toBe(true);
    expect(result.applied).toMatchObject({ updated: 1 });
    expect(result.rounds[0]).toMatchObject({
      question: 'Quel monument parisien est représenté ?',
      imageMissing: true,
    });
    expect(result.rounds[0].image).toBeUndefined();
    expect(result.skipped).toEqual([]);
    expect(result.missingImages).toEqual([
      expect.objectContaining({
        title: 'Tour Eiffel',
        failureCode: 'no_result',
        roundIndex: 0,
      }),
    ]);
    expect(result.reply).toContain('Modifications appliquées : 1 manche mise à jour');
    expect(result.reply).toContain('image manquante pour la manche 1');
    expect(result.reply).toContain("tu peux l'ajouter ou la modifier dans l'éditeur");
    expect(result.reply).not.toContain("J'ai ajouté l'image");
  });

  it('ne prétend pas avoir modifié une manche déjà imageMissing si la seule recherche d’image échoue', async () => {
    const imageMissingRound = {
      youtube: '',
      imageMissing: true,
      startSeconds: 0,
      durationSeconds: 20,
      question: 'Quel monument est représenté ?',
      options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
      correctIndex: 0,
      answerLabel: 'Paris — Tour Eiffel',
    };
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai ajouté l'image.",
        operations: [
          { op: 'update', index: 0, patch: { imageQuery: 'monument introuvable xyz' } },
        ],
      }),
    );
    const imageFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('commons.wikimedia.org')) return jsonResponse({ query: { pages: {} } });
      if (url.includes('api.openverse.org')) return jsonResponse({ results: [] });
      throw new Error(`URL inattendue : ${url}`);
    });
    const { chat } = makeChat(llmFetch, imageFetch, {
      imageResolverOptions: {
        searchIntervalMs: 0,
        sleepFn: async () => {},
        nowFn: () => 1_000_000,
      },
    });
    const result = await chat.chat({
      message: 'Ajoute une image',
      draft: emptyDraft([imageMissingRound]),
    });
    expect(result.changed).toBe(false);
    expect(result.applied.updated).toBe(0);
    expect(result.rounds).toEqual([imageMissingRound]);
    expect(result.missingImages).toEqual([
      expect.objectContaining({ failureCode: 'no_result', roundIndex: 0 }),
    ]);
    expect(result.reply).toContain('Image manquante pour la manche 1');
    expect(result.reply).toContain("Aucune modification effective n'a été appliquée au brouillon.");
    expect(result.reply).not.toContain("J'ai ajouté l'image");
  });

  it('retire l’état imageMissing quand une image valide est ajoutée à une manche qui en manquait', async () => {
    const imageMissingRound = {
      youtube: '',
      image: '',
      imageMissing: true,
      startSeconds: 0,
      durationSeconds: 20,
      question: 'Quel monument est représenté ?',
      options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
      correctIndex: 0,
      answerLabel: 'Paris — Tour Eiffel',
    };
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai ajouté l'image.",
        operations: [
          { op: 'update', index: 0, patch: { imageUrl: 'https://images.test/eiffel.png' } },
        ],
      }),
    );
    const imageFetch = vi.fn(async (input: string | URL | Request) => {
      if (String(input) === 'https://images.test/eiffel.png') return imageResponse();
      throw new Error(`URL inattendue : ${String(input)}`);
    });
    const { chat } = makeChat(llmFetch, imageFetch);
    const result = await chat.chat({
      message: 'Ajoute une image à la manche 1',
      draft: emptyDraft([imageMissingRound]),
    });
    expect(result.changed).toBe(true);
    expect(result.applied).toMatchObject({ updated: 1 });
    expect(result.rounds[0]).toMatchObject({
      image: 'https://images.test/eiffel.png',
    });
    expect(result.rounds[0].imageMissing).toBeUndefined();
    expect(result.missingImages).toEqual([]);
    expect(result.sources).toEqual({ preview: 0, youtube: 0, image: 1 });
  });

  const burstImageSubjects = [
    { title: 'Terminator', artist: 'James Cameron', query: 'Terminator James Cameron' },
    { title: "Tron : L'héritage", artist: 'Joseph Kosinski', query: "Tron : L'héritage Joseph Kosinski" },
    { title: 'Blade Runner 2049', artist: 'Denis Villeneuve', query: 'Blade Runner 2049 Denis Villeneuve' },
    { title: 'Dune', artist: 'Denis Villeneuve', query: 'Dune Denis Villeneuve' },
    { title: 'Pacific Rim', artist: 'Guillermo del Toro', query: 'Pacific Rim Guillermo del Toro' },
  ];
  const burstImageIndices = [0, 7, 15, 24, 37];

  function longBurstDraft() {
    return Array.from({ length: 38 }, (_, i) =>
      draftRound({
        previewProviderId: `preview-${i + 1}`,
        previewTitle: `Morceau ${i + 1}`,
        previewArtist: `Artiste ${i + 1}`,
        answerLabel: `Artiste ${i + 1} — Morceau ${i + 1}`,
        options: [
          `Morceau ${i + 1}`,
          `Autre A ${i + 1}`,
          `Autre B ${i + 1}`,
          `Autre C ${i + 1}`,
        ],
      }),
    );
  }

  function burstImageReplaceOps() {
    return burstImageSubjects.map((subject, n) => ({
      op: 'replace',
      index: burstImageIndices[n],
      round: imageCandidate({
        title: subject.title,
        artist: subject.artist,
        question: 'Quel est le sujet représenté ?',
        options: [
          subject.title,
          `Autre film ${n + 1} A`,
          `Autre film ${n + 1} B`,
          `Autre film ${n + 1} C`,
        ],
        correctIndex: 0,
        answerLabel: subject.title,
        imageUrl: undefined,
        imageQuery: subject.query,
      }),
    }));
  }

  it('applique 5 remplacements d’images sur 38 manches malgré des 429 transitoires', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai remplacé les 5 manches par des images.",
        operations: burstImageReplaceOps(),
      }),
    );
    let searchCalls = 0;
    let foundCount = 0;
    const imageFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('commons.wikimedia.org')) {
        searchCalls += 1;
        if (searchCalls % 2 === 1) {
          return new Response('limited', {
            status: 429,
            headers: { 'content-type': 'text/plain', 'retry-after': '1' },
          });
        }
        foundCount += 1;
        return jsonResponse({
          query: {
            pages: {
              1: {
                imageinfo: [
                  { mime: 'image/jpeg', thumburl: `https://cdn.test/burst-${foundCount}.jpg` },
                ],
              },
            },
          },
        });
      }
      if (/^https:\/\/cdn\.test\/burst-\d+\.jpg$/.test(url)) return imageResponse();
      throw new Error(`URL inattendue : ${url}`);
    });
    const { chat } = makeChat(llmFetch, imageFetch, {
      imageResolverOptions: {
        searchIntervalMs: 0,
        sleepFn: async () => {},
        nowFn: () => 1_000_000,
      },
    });

    const result = await chat.chat({
      message: 'Remplace 5 manches par des images de films',
      draft: emptyDraft(longBurstDraft()),
    });

    expect(result.changed).toBe(true);
    expect(result.applied.replaced).toBe(5);
    expect(result.skipped).toEqual([]);
    expect(result.rounds).toHaveLength(38);
    burstImageIndices.forEach((roundIndex, n) => {
      expect(result.rounds[roundIndex]).toMatchObject({
        youtube: '',
        image: `https://cdn.test/burst-${n + 1}.jpg`,
      });
    });
    expect(result.sources).toEqual({ preview: 33, youtube: 0, image: 5 });
    // 5 recherches × (1 échec 429 + 1 réussite), sans appel Openverse.
    expect(searchCalls).toBe(10);
  });

  it('signale clairement 5 images non résolues (numéros de manche + cause) après des 429 persistants', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai remplacé les 5 manches par des images.",
        operations: burstImageReplaceOps(),
      }),
    );
    const imageFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('commons.wikimedia.org') || url.includes('api.openverse.org')) {
        return new Response('limited', {
          status: 429,
          headers: { 'content-type': 'text/plain', 'retry-after': '1' },
        });
      }
      throw new Error(`URL inattendue : ${url}`);
    });
    const logs: AiChatLogEntry[] = [];
    const { chat } = makeChat(llmFetch, imageFetch, {
      imageResolverOptions: {
        searchIntervalMs: 0,
        sleepFn: async () => {},
        nowFn: () => 1_000_000,
        maxAttempts: 3,
      },
    });

    const result = await chat.chat(
      {
        message: 'Remplace 5 manches par des images de films',
        draft: emptyDraft(longBurstDraft()),
      },
      { requestId: 'burst-429', logger: (entry) => logs.push(entry) },
    );

    expect(result.changed).toBe(true);
    expect(result.applied.replaced).toBe(5);
    expect(result.rounds).toHaveLength(38);
    expect(result.skipped).toEqual([]);
    expect(result.sources).toEqual({ preview: 33, youtube: 0 });
    expect(result.missingImages).toHaveLength(5);
    burstImageIndices.forEach((roundIndex, n) => {
      expect(result.missingImages[n]).toMatchObject({
        title: burstImageSubjects[n].title,
        artist: burstImageSubjects[n].artist,
        failureCode: 'rate_limited',
        roundIndex,
      });
      expect(result.rounds[roundIndex]).toMatchObject({
        youtube: '',
        imageMissing: true,
        answerLabel: burstImageSubjects[n].title,
      });
      expect(result.rounds[roundIndex].image).toBeUndefined();
    });
    expect(result.reply).toContain('Modifications appliquées : 5 manches remplacées');
    expect(result.reply).toContain(
      `images manquantes pour les manches ${burstImageIndices.map((i) => i + 1).join(', ')}`,
    );
    expect(result.reply).toContain("tu peux les ajouter ou les modifier dans l'éditeur");
    expect(result.reply).not.toContain("J'ai remplacé");
    // La quarantaine des fournisseurs évite de relancer 6 requêtes par opération.
    expect(imageFetch).toHaveBeenCalledTimes(6);
    const missingLogs = logs.filter((entry) => entry.code === 'image_missing_applied');
    expect(missingLogs).toHaveLength(5);
    expect(missingLogs[0]).toMatchObject({
      failureType: 'image_validation',
      level: 'warn',
      details: {
        failureCode: 'rate_limited',
        roundIndex: burstImageIndices[0],
        reason: 'image_unavailable',
        missingImage: true,
        operation: 'replace',
      },
    });
    const rejectedLogs = logs.filter(
      (entry) =>
        entry.event === 'ai_chat_revalidation' &&
        entry.details?.stage === 'image_validate' &&
        entry.details?.status === 'rejected',
    );
    expect(rejectedLogs).toHaveLength(5);
    expect(rejectedLogs[0].details).toMatchObject({
      code: 'rate_limited',
      reason: 'rate_limited',
      roundIndex: burstImageIndices[0],
    });
  });

  it('applique une mise à jour Tardis / Doctor Who avec answerLabel de série et options adaptées, sans rejet', async () => {
    const tardisRound = {
      youtube: '',
      image: 'https://images.test/existing-tardis.png',
      startSeconds: 0,
      durationSeconds: 20,
      question: 'Quel monument est représenté ?',
      options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
      correctIndex: 0,
      answerLabel: 'Paris — Tour Eiffel',
    };
    const patch = {
      question: 'Quel objet emblématique de série est représenté ?',
      options: ['TARDIS', 'DeLorean', 'Millennium Falcon', 'Enterprise'],
      correctIndex: 0,
      answerLabel: 'Doctor Who — Doctor Who Theme (Murray Gold)',
      imageUrl: 'https://images.test/tardis.png',
    };
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai mis à jour la manche TARDIS.",
        operations: [{ op: 'update', index: 0, patch }],
      }),
    );
    const imageFetch = vi.fn(async () => imageResponse());
    const { chat, previewFetchMock } = makeChat(llmFetch, imageFetch);

    const result = await chat.chat({
      message: 'Mets à jour la manche TARDIS façon Doctor Who',
      draft: emptyDraft([tardisRound]),
    });

    expect(result.changed).toBe(true);
    expect(result.applied).toMatchObject({ updated: 1, operations: 1 });
    expect(result.skipped).toEqual([]);
    expect(result.rounds[0]).toMatchObject({
      image: 'https://images.test/tardis.png',
      question: patch.question,
      options: patch.options,
      correctIndex: 0,
      answerLabel: patch.answerLabel,
    });
    expect(result.rounds[0]).not.toHaveProperty('imageUrl');
    expect(result.warnings.map((warning) => warning.code)).toEqual(
      expect.arrayContaining(['answer_title_mismatch']),
    );
    expect(result.reply).toMatch(/Modifications appliquées : 1 manche mise à jour\./);
    expect(result.reply).toMatch(/Points à vérifier/);
    expect(result.reply).not.toMatch(/invalid_updated_qcm/);
    expect(imageFetch).toHaveBeenCalledTimes(1);
    expect(previewFetchMock).not.toHaveBeenCalled();
  });

  it('ignore un update aux options dupliquées (Bloup ×3) si la réparation LLM échoue, sans jamais enregistrer de doublon', async () => {
    const bloupRound = {
      youtube: '',
      image: 'https://images.test/existing.png',
      startSeconds: 0,
      durationSeconds: 20,
      question: 'Quel est cet élément ?',
      options: ['Blip', 'Blop', 'Blup', 'Blep'],
      correctIndex: 0,
      answerLabel: 'Bloup — Bloup',
    };
    const patch = {
      question: 'Quel est cet objet ?',
      options: ['Bloup', 'Bloup', 'Bloup', 'Blip'],
      correctIndex: 1,
      answerLabel: 'Bloup — Bloup',
      imageUrl: 'https://images.test/bloup.png',
    };
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai mis à jour la manche Bloup.",
        operations: [{ op: 'update', index: 0, patch }],
      }),
    );
    const imageFetch = vi.fn(async () => imageResponse());
    const { chat, previewFetchMock } = makeChat(llmFetch, imageFetch);

    const result = await chat.chat({
      message: 'Remplace par Bloup trois fois',
      draft: emptyDraft([bloupRound]),
    });

    expect(result.changed).toBe(false);
    expect(result.applied).toMatchObject({ updated: 0, operations: 1 });
    expect(result.skipped).toEqual([
      expect.objectContaining({
        title: 'Bloup',
        reason: 'invalid_llm_round',
        failureCode: 'duplicate_options',
        roundIndex: 0,
      }),
    ]);
    expect(result.skipped[0].detail).toMatch(/double ou quasi identiques/i);
    expect(result.rounds).toEqual([bloupRound]);
    expect(result.rounds[0].options).toEqual(['Blip', 'Blop', 'Blup', 'Blep']);
    expect(result.warnings).toEqual([
      expect.objectContaining({
        code: 'duplicate_options',
        operation: 'update',
        operationIndex: 0,
        roundIndex: 0,
      }),
    ]);
    expect(result.reply).toMatch(/Aucune modification effective/);
    expect(result.reply).toMatch(/doublons/);
    expect(result.reply).not.toMatch(/Modifications appliquées/);
    // Réponse initiale dupliquée puis 5 tentatives ciblées de réparation (6 appels max).
    expect(llmFetch).toHaveBeenCalledTimes(6);
    const repairBody = JSON.parse(
      String((llmFetch.mock.calls[5] as unknown as [string, RequestInit])[1].body),
    );
    expect(String(repairBody.messages.at(-1).content)).toMatch(/Blue Bird/);
    expect(String(repairBody.messages.at(-1).content)).toMatch(/quasi identiques/);
    // L'update fautif est ignoré avant toute résolution d'image.
    expect(imageFetch).not.toHaveBeenCalled();
    expect(previewFetchMock).not.toHaveBeenCalled();
  });

  it('répare un add qui réutilise une manche existante (même titre variante et même artiste) avant de l’appliquer', async () => {
    const blueBirdRound = {
      youtube: '',
      image: 'https://images.test/existing.png',
      startSeconds: 0,
      durationSeconds: 20,
      question: 'Quel est ce morceau ?',
      options: ['Blue Bird', 'Ride on Time', 'Sparkle', 'Plastic Love'],
      correctIndex: 0,
      answerLabel: 'Toshiki Kadomatsu — Blue Bird',
    };
    const badAdd = imageCandidate({
      title: 'Blue Bird (Live)',
      artist: 'Toshiki Kadomatsu',
      question: 'Quel est ce morceau ?',
      options: ['Blue Bird (Live)', 'Take On Me', 'Stay With Me', 'Merry-Go-Round'],
      correctIndex: 0,
      answerLabel: 'Toshiki Kadomatsu — Blue Bird (Live)',
      imageUrl: 'https://images.test/bluebird-live.png',
    });
    const badAddVariant = imageCandidate({
      title: 'Blue Bird (Remastered)',
      artist: 'Toshiki Kadomatsu',
      question: 'Quel est ce morceau ?',
      options: ['Blue Bird (Remastered)', 'Take On Me', 'Stay With Me', 'Merry-Go-Round'],
      correctIndex: 0,
      answerLabel: 'Toshiki Kadomatsu — Blue Bird (Remastered)',
      imageUrl: 'https://images.test/bluebird-remaster.png',
    });
    const repairedAdd = imageCandidate({
      title: 'Take On Me',
      artist: 'a-ha',
      question: 'Quel est ce morceau ?',
      options: [
        'Take On Me',
        'The Sun Always Shines on T.V.',
        'Hunting High and Low',
        'Stay on These Roads',
      ],
      correctIndex: 0,
      answerLabel: 'a-ha — Take On Me',
      imageUrl: 'https://images.test/takeonme.png',
    });
    const logs: AiChatLogEntry[] = [];
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(
        llmReply({
          reply: "J'ai ajouté Blue Bird (Live).",
          operations: [{ op: 'add', rounds: [badAdd] }],
        }),
      )
      .mockResolvedValueOnce(
        llmReply({
          reply: "J'ai ajouté Blue Bird (Remastered).",
          operations: [{ op: 'add', rounds: [badAddVariant] }],
        }),
      )
      .mockResolvedValueOnce(
        llmReply({
          reply: "J'ai ajouté Take On Me.",
          operations: [{ op: 'add', rounds: [repairedAdd] }],
        }),
      );
    const imageFetch = vi.fn(async () => imageResponse());
    const { chat, previewFetchMock } = makeChat(llmFetch, imageFetch, {
      logger: (entry) => logs.push(entry),
    });

    const result = await chat.chat({
      message: 'Ajoute Take On Me',
      draft: emptyDraft([blueBirdRound]),
    });

    expect(llmFetch).toHaveBeenCalledTimes(3);
    expect(result.changed).toBe(true);
    expect(result.applied).toMatchObject({ added: 1, operations: 1 });
    expect(result.skipped).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.rounds).toHaveLength(2);
    expect(result.rounds[1]).toMatchObject({
      answerLabel: 'a-ha — Take On Me',
      options: [
        'Take On Me',
        'The Sun Always Shines on T.V.',
        'Hunting High and Low',
        'Stay on These Roads',
      ],
    });
    for (const callIndex of [1, 2]) {
      const repairBody = JSON.parse(
        String((llmFetch.mock.calls[callIndex] as unknown as [string, RequestInit])[1].body),
      );
      const repairMessage = String(repairBody.messages.at(-1).content);
      expect(repairMessage).toContain(
        "aucune proposition ne doit apparaître plus de 2 fois sur l'ensemble du quiz, jamais 3 fois ; privilégie des propositions uniques",
      );
      expect(repairMessage).toMatch(/Blue Bird/);
      expect(repairMessage).toMatch(/manche 1 « Blue Bird »/);
      expect(repairMessage).toMatch(/quasi identiques/);
    }
    const attemptLogs = logs.filter((entry) => entry.code === 'duplicate_round_repair_attempt');
    expect(attemptLogs).toHaveLength(2);
    expect(attemptLogs[0]?.details).toMatchObject({
      attempt: 1,
      maxAttempts: 5,
      issues: [
        expect.objectContaining({
          kind: 'duplicate_round',
          conflictText: 'Blue Bird (Live)',
          conflictingText: 'Blue Bird',
          conflictingKind: 'title',
          conflictingRoundIndex: 0,
          conflictingRoundTitle: 'Blue Bird',
        }),
      ],
    });
    expect(attemptLogs[1]?.details).toMatchObject({ attempt: 2, maxAttempts: 5 });
    expect(logs.find((entry) => entry.code === 'duplicate_round_repaired')?.details).toMatchObject({
      attempts: 2,
      maxAttempts: 5,
    });
    const resultLog = logs.find((entry) => entry.code === 'applied');
    expect(resultLog?.details).toMatchObject({
      duplicateRepairAttempts: 2,
      duplicateRepairExhausted: false,
    });
    expect(previewFetchMock).not.toHaveBeenCalled();
  });

  it('ignore un add en doublon inter-manches après 5 réparations, avec warning explicite, tout en appliquant les autres opérations', async () => {
    const blueBirdRound = {
      youtube: '',
      image: 'https://images.test/existing.png',
      startSeconds: 0,
      durationSeconds: 20,
      question: 'Quel est ce morceau ?',
      options: ['Blue Bird', 'Ride on Time', 'Sparkle', 'Plastic Love'],
      correctIndex: 0,
      answerLabel: 'Toshiki Kadomatsu — Blue Bird',
    };
    const badAdd = imageCandidate({
      title: 'Blue Bird (Remastered)',
      artist: 'Toshiki Kadomatsu',
      question: 'Quel est ce morceau ?',
      options: ['Blue Bird (Remastered)', 'Take On Me', 'Stay With Me', 'Merry-Go-Round'],
      correctIndex: 0,
      answerLabel: 'Toshiki Kadomatsu — Blue Bird (Remastered)',
      imageUrl: 'https://images.test/bluebird-remaster.png',
    });
    const validUpdate = {
      op: 'update',
      index: 0,
      patch: { question: 'Quelle est cette chanson ?' },
    };
    const logs: AiChatLogEntry[] = [];
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai ajouté Blue Bird (Remastered) et reformulé la question.",
        operations: [{ op: 'add', rounds: [badAdd] }, validUpdate],
      }),
    );
    const imageFetch = vi.fn(async () => imageResponse());
    const { chat, previewFetchMock } = makeChat(llmFetch, imageFetch, {
      logger: (entry) => logs.push(entry),
    });

    const result = await chat.chat({
      message: 'Ajoute Blue Bird (Remastered)',
      draft: emptyDraft([blueBirdRound]),
    });

    expect(llmFetch).toHaveBeenCalledTimes(6);
    expect(result.changed).toBe(true);
    expect(result.applied).toMatchObject({ added: 0, updated: 1, operations: 2 });
    expect(result.rounds).toHaveLength(1);
    expect(result.rounds[0]).toMatchObject({
      question: 'Quelle est cette chanson ?',
      options: ['Blue Bird', 'Ride on Time', 'Sparkle', 'Plastic Love'],
      answerLabel: 'Toshiki Kadomatsu — Blue Bird',
    });
    expect(result.skipped).toEqual([
      expect.objectContaining({
        title: 'Blue Bird (Remastered)',
        reason: 'duplicate',
        failureCode: 'duplicate_round',
        roundIndex: 1,
        conflictRoundIndex: 0,
        conflictRoundTitle: 'Blue Bird',
        conflictText: 'Blue Bird',
        conflictKind: 'title',
        conflictOccurrences: 2,
      }),
    ]);
    expect(result.skipped[0]!.detail).toMatch(/manche 1 « Blue Bird »/);
    expect(result.warnings).toEqual([
      expect.objectContaining({
        code: 'duplicate_round',
        operation: 'add',
        operationIndex: 0,
        roundIndex: 1,
        conflictRoundIndex: 0,
        conflictRoundTitle: 'Blue Bird',
        conflictText: 'Blue Bird',
        conflictKind: 'title',
        conflictOccurrences: 2,
      }),
    ]);
    expect(result.reply).toMatch(/doublon/i);
    expect(imageFetch).not.toHaveBeenCalled();
    expect(previewFetchMock).not.toHaveBeenCalled();

    const attemptLogs = logs.filter((entry) => entry.code === 'duplicate_round_repair_attempt');
    expect(attemptLogs).toHaveLength(5);
    expect(attemptLogs.map((entry) => entry.details?.attempt)).toEqual([1, 2, 3, 4, 5]);
    for (const attemptLog of attemptLogs) {
      expect(attemptLog.details).toMatchObject({ maxAttempts: 5 });
    }
    const failureLog = logs.find((entry) => entry.code === 'duplicate_round_repair_failed');
    expect(failureLog?.details).toMatchObject({
      attempts: 5,
      maxAttempts: 5,
      initialIssueCount: 1,
    });
    const skippedLog = logs.find((entry) => entry.code === 'skipped_duplicate');
    expect(skippedLog).toMatchObject({
      event: 'ai_chat_failure',
      level: 'warn',
      failureType: 'duplicate',
      details: expect.objectContaining({
        reason: 'duplicate',
        failureCode: 'duplicate_round',
        conflictRoundIndex: 0,
        conflictRoundTitle: 'Blue Bird',
        conflictText: 'Blue Bird',
        conflictKind: 'title',
        conflictOccurrences: 2,
      }),
    });
    const resultLog = logs.find((entry) => entry.code === 'applied');
    expect(resultLog?.details).toMatchObject({
      duplicateRepairAttempts: 5,
      duplicateRepairExhausted: true,
    });
  });

  it('simule séquentiellement remove puis add pour autoriser un titre libéré', async () => {
    const blueBirdRound = {
      youtube: '',
      image: 'https://images.test/existing.png',
      startSeconds: 0,
      durationSeconds: 20,
      question: 'Quel est ce morceau ?',
      options: ['Blue Bird', 'Ride on Time', 'Sparkle', 'Plastic Love'],
      correctIndex: 0,
      answerLabel: 'Toshiki Kadomatsu — Blue Bird',
    };
    const takeOnMeRound = {
      youtube: '',
      image: 'https://images.test/takeonme-existing.png',
      startSeconds: 0,
      durationSeconds: 20,
      question: 'Quel est ce morceau ?',
      options: [
        'Take On Me',
        'The Sun Always Shines on T.V.',
        'Hunting High and Low',
        'Stay on These Roads',
      ],
      correctIndex: 0,
      answerLabel: 'a-ha — Take On Me',
    };
    const reAddedRound = imageCandidate({
      title: 'Blue Bird',
      artist: 'Toshiki Kadomatsu',
      question: 'Quel est ce morceau ?',
      options: ['Blue Bird', 'Ride on Time', 'Sparkle', 'Plastic Love'],
      correctIndex: 0,
      answerLabel: 'Toshiki Kadomatsu — Blue Bird',
      imageUrl: 'https://images.test/new-bluebird.png',
    });
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai retiré Blue Bird puis l'ai rajouté.",
        operations: [
          { op: 'remove', index: 0 },
          { op: 'add', rounds: [reAddedRound] },
        ],
      }),
    );
    const imageFetch = vi.fn(async () => imageResponse());
    const { chat } = makeChat(llmFetch, imageFetch);

    const result = await chat.chat({
      message: 'Retire Blue Bird puis remets-le à la fin',
      draft: emptyDraft([blueBirdRound, takeOnMeRound]),
    });

    expect(llmFetch).toHaveBeenCalledTimes(1);
    expect(result.changed).toBe(true);
    expect(result.applied).toMatchObject({ removed: 1, added: 1, operations: 2 });
    expect(result.skipped).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.rounds).toHaveLength(2);
    expect(result.rounds[0]).toMatchObject({
      answerLabel: 'a-ha — Take On Me',
      image: 'https://images.test/takeonme-existing.png',
    });
    expect(result.rounds[1]).toMatchObject({
      answerLabel: 'Toshiki Kadomatsu — Blue Bird',
      image: 'https://images.test/new-bluebird.png',
    });
  });

  it('simule séquentiellement dedupe puis add pour libérer les options d’une manche retirée', async () => {
    const keptRound = {
      youtube: '',
      image: 'https://images.test/existing.png',
      startSeconds: 0,
      durationSeconds: 20,
      question: 'Quel est ce morceau ?',
      options: ['Blue Bird', 'Ride on Time', 'Sparkle', 'Plastic Love'],
      correctIndex: 0,
      answerLabel: 'Toshiki Kadomatsu — Blue Bird',
    };
    const duplicateRound = {
      ...keptRound,
      image: 'https://images.test/duplicate.png',
      options: ['Blue Bird', 'Windy Summer', "Love Talkin'", 'Dance Dance Dance'],
    };
    const addedRound = imageCandidate({
      title: 'Take On Me',
      artist: 'a-ha',
      question: 'Quel est ce morceau ?',
      options: [
        'Take On Me',
        'Windy Summer',
        'The Sun Always Shines on T.V.',
        'Hunting High and Low',
      ],
      correctIndex: 0,
      answerLabel: 'a-ha — Take On Me',
      imageUrl: 'https://images.test/takeonme.png',
    });
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai dédupliqué puis ajouté Take On Me.",
        operations: [
          { op: 'dedupe' },
          { op: 'add', rounds: [addedRound] },
        ],
      }),
    );
    const imageFetch = vi.fn(async () => imageResponse());
    const { chat } = makeChat(llmFetch, imageFetch);

    const result = await chat.chat({
      message: 'Supprime les doublons puis ajoute Take On Me',
      draft: emptyDraft([keptRound, duplicateRound]),
    });

    expect(llmFetch).toHaveBeenCalledTimes(1);
    expect(result.changed).toBe(true);
    expect(result.applied).toMatchObject({ removed: 1, added: 1, operations: 2 });
    expect(result.skipped).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.rounds).toHaveLength(2);
    expect(result.rounds[0]).toMatchObject({
      answerLabel: 'Toshiki Kadomatsu — Blue Bird',
      options: ['Blue Bird', 'Ride on Time', 'Sparkle', 'Plastic Love'],
    });
    expect(result.rounds[1]).toMatchObject({
      answerLabel: 'a-ha — Take On Me',
      options: [
        'Take On Me',
        'Windy Summer',
        'The Sun Always Shines on T.V.',
        'Hunting High and Low',
      ],
    });
  });

  it('adopte la réponse réparée du LLM quand elle remplace les propositions dupliquées par 4 options distinctes', async () => {
    const round = {
      youtube: '',
      image: 'https://images.test/existing.png',
      startSeconds: 0,
      durationSeconds: 20,
      question: 'Quel est cet élément ?',
      options: ['Blip', 'Blop', 'Blup', 'Blep'],
      correctIndex: 0,
      answerLabel: 'Bloup — Bloup',
    };
    const duplicatePatch = {
      question: 'Quel est ce morceau ?',
      options: ['Blue Bird', 'Blue Bird (Live)', 'Sparkle', 'Plastic Love'],
      correctIndex: 0,
      answerLabel: 'Toshiki Kadomatsu — Blue Bird',
    };
    const repairedPatch = {
      ...duplicatePatch,
      options: ['Blue Bird', 'Ride on Time', 'Sparkle', 'Plastic Love'],
    };
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(
        llmReply({
          reply: "J'ai mis à jour la manche.",
          operations: [{ op: 'update', index: 0, patch: duplicatePatch }],
        }),
      )
      .mockResolvedValueOnce(
        llmReply({
          reply: "J'ai corrigé les propositions et mis à jour la manche.",
          operations: [{ op: 'update', index: 0, patch: repairedPatch }],
        }),
      );
    const imageFetch = vi.fn(async () => imageResponse());
    const { chat, previewFetchMock } = makeChat(llmFetch, imageFetch);

    const result = await chat.chat({
      message: 'Mets Blue Bird comme réponse',
      draft: emptyDraft([round]),
    });

    expect(result.changed).toBe(true);
    expect(result.applied).toMatchObject({ updated: 1, operations: 1 });
    expect(result.skipped).toEqual([]);
    expect(result.rounds[0].options).toEqual([
      'Blue Bird',
      'Ride on Time',
      'Sparkle',
      'Plastic Love',
    ]);
    expect(new Set(result.rounds[0].options).size).toBe(4);
    expect(result.rounds[0].correctIndex).toBe(0);
    expect(result.rounds[0].options[result.rounds[0].correctIndex]).toBe('Blue Bird');
    expect(result.rounds[0].answerLabel).toBe('Toshiki Kadomatsu — Blue Bird');
    expect(result.warnings.map((warning) => warning.code)).not.toContain('duplicate_options');
    expect(llmFetch).toHaveBeenCalledTimes(2);
    expect(previewFetchMock).not.toHaveBeenCalled();
  });

  it('ignore uniquement l’opération add dupliquée tout en appliquant les autres opérations valides', async () => {
    const round = {
      youtube: '',
      image: 'https://images.test/existing.png',
      startSeconds: 0,
      durationSeconds: 20,
      question: 'Quel est cet élément ?',
      options: ['Blip', 'Blop', 'Blup', 'Blep'],
      correctIndex: 0,
      answerLabel: 'Bloup — Bloup',
    };
    const duplicateAdd = imageCandidate({
      title: 'Blue Bird',
      options: ['Blue Bird', 'Blue Bird', 'Ride on Time', 'Sparkle'],
      correctIndex: 0,
      answerLabel: 'Toshiki Kadomatsu — Blue Bird',
    });
    const validUpdate = {
      op: 'update',
      index: 0,
      patch: { question: 'Quel est cet élément précis ?' },
    };
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai ajouté Blue Bird et précisé la question.",
        operations: [{ op: 'add', rounds: [duplicateAdd] }, validUpdate],
      }),
    );
    const imageFetch = vi.fn(async () => imageResponse());
    const { chat, previewFetchMock } = makeChat(llmFetch, imageFetch);

    const result = await chat.chat({
      message: 'Ajoute Blue Bird et précise la première question',
      draft: emptyDraft([round]),
    });

    expect(result.changed).toBe(true);
    expect(result.rounds).toHaveLength(1);
    expect(result.rounds[0].question).toBe('Quel est cet élément précis ?');
    expect(result.applied).toMatchObject({ added: 0, updated: 1, operations: 2 });
    expect(result.skipped).toEqual([
      expect.objectContaining({
        title: 'Blue Bird',
        reason: 'invalid_llm_round',
        failureCode: 'duplicate_options',
        roundIndex: 1,
      }),
    ]);
    expect(result.warnings).toEqual([
      expect.objectContaining({
        code: 'duplicate_options',
        operation: 'add',
        operationIndex: 0,
        roundIndex: 1,
      }),
    ]);
    expect(result.reply).toMatch(/Modifications appliquées : 1 manche mise à jour\./);
    expect(imageFetch).not.toHaveBeenCalled();
    expect(previewFetchMock).not.toHaveBeenCalled();
  });

  it('accepte 2 occurrences d’un leurre entre opérations puis rejette la 3e avec duplicate_option_limit après 5 réparations', async () => {
    const logs: AiChatLogEntry[] = [];
    const existingRound = {
      youtube: '',
      image: 'https://images.test/existing.png',
      startSeconds: 0,
      durationSeconds: 20,
      question: 'Quel est ce morceau ?',
      options: ['Morceau 1', 'Leurre Partagé', 'Leurre 1B', 'Leurre 1C'],
      correctIndex: 0,
      answerLabel: 'Artiste 1 — Morceau 1',
    };
    const secondOccurrence = imageCandidate({
      title: 'Morceau 2',
      artist: 'Artiste 2',
      question: 'Quel est ce morceau ?',
      options: ['Morceau 2', 'Leurre Partagé', 'Leurre 2B', 'Leurre 2C'],
      correctIndex: 0,
      answerLabel: 'Artiste 2 — Morceau 2',
      imageUrl: 'https://images.test/m2.png',
    });
    const thirdOccurrence = imageCandidate({
      title: 'Morceau 3',
      artist: 'Artiste 3',
      question: 'Quel est ce morceau ?',
      options: ['Morceau 3', 'Leurre Partagé (Live)', 'Leurre 3B', 'Leurre 3C'],
      correctIndex: 0,
      answerLabel: 'Artiste 3 — Morceau 3',
      imageUrl: 'https://images.test/m3.png',
    });
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai ajouté deux manches.",
        operations: [{ op: 'add', rounds: [secondOccurrence, thirdOccurrence] }],
      }),
    );
    const imageFetch = vi.fn(async () => imageResponse());
    const { chat, previewFetchMock } = makeChat(llmFetch, imageFetch, {
      logger: (entry) => logs.push(entry),
    });

    const result = await chat.chat({
      message: 'Ajoute Morceau 2 et Morceau 3',
      draft: emptyDraft([existingRound]),
    });

    expect(llmFetch).toHaveBeenCalledTimes(6);
    expect(result.changed).toBe(true);
    expect(result.applied).toMatchObject({ added: 1, operations: 1 });
    expect(result.rounds.map((round) => round.answerLabel)).toEqual([
      'Artiste 1 — Morceau 1',
      'Artiste 2 — Morceau 2',
    ]);
    expect(result.skipped).toEqual([
      expect.objectContaining({
        title: 'Morceau 3',
        reason: 'duplicate_option_limit',
        failureCode: 'duplicate_option_limit',
        conflictRoundIndex: 0,
        conflictRoundTitle: 'Morceau 1',
        conflictText: 'Leurre Partagé',
        conflictKind: 'option',
        conflictOccurrences: 3,
      }),
    ]);
    expect(result.skipped[0]!.detail).toMatch(/duplicate_option_limit/);
    expect(result.warnings).toEqual([
      expect.objectContaining({
        code: 'duplicate_option_limit',
        operation: 'add',
        operationIndex: 0,
        roundIndex: 2,
        conflictOccurrences: 3,
      }),
    ]);
    const sharedKey = optionDuplicateKey('Leurre Partagé');
    expect(
      result.rounds
        .flatMap((round) => round.options)
        .filter((option) => optionDuplicateKey(option) === sharedKey),
    ).toHaveLength(2);
    expect(previewFetchMock).not.toHaveBeenCalled();

    const repairBody = JSON.parse(
      String((llmFetch.mock.calls[5] as unknown as [string, RequestInit])[1].body),
    );
    const repairMessage = String(repairBody.messages.at(-1).content);
    expect(repairMessage).toContain(
      "aucune proposition ne doit apparaître plus de 2 fois sur l'ensemble du quiz, jamais 3 fois ; privilégie des propositions uniques",
    );
    expect(repairMessage).toMatch(/Leurre Partagé \(Live\).*3e fois|3e fois.*Leurre Partagé/);
    const attemptLogs = logs.filter(
      (entry) => entry.code === 'duplicate_option_limit_repair_attempt',
    );
    expect(attemptLogs).toHaveLength(5);
    expect(attemptLogs[0]?.details).toMatchObject({
      attempt: 1,
      maxAttempts: 5,
      issues: [
        expect.objectContaining({
          kind: 'duplicate_option_limit',
          conflictText: 'Leurre Partagé (Live)',
          conflictingText: 'Leurre Partagé',
          occurrenceCount: 3,
          limitExceeded: true,
        }),
      ],
    });
    expect(logs.find((entry) => entry.code === 'duplicate_option_limit_repair_failed')?.details).toMatchObject({
      attempts: 5,
      maxAttempts: 5,
      initialIssueCount: 1,
    });
    expect(logs.find((entry) => entry.code === 'skipped_duplicate_option_limit')?.details).toMatchObject({
      reason: 'duplicate_option_limit',
      failureCode: 'duplicate_option_limit',
      conflictOccurrences: 3,
    });
    expect(logs.find((entry) => entry.code === 'applied')?.details).toMatchObject({
      duplicateRepairAttempts: 5,
      duplicateRepairExhausted: true,
    });
  });

  it('adopte la réponse réparée qui remplace la 3e occurrence d’un leurre', async () => {
    const logs: AiChatLogEntry[] = [];
    const existingRound = {
      youtube: '',
      image: 'https://images.test/existing.png',
      startSeconds: 0,
      durationSeconds: 20,
      question: 'Quel est ce morceau ?',
      options: ['Morceau 1', 'Leurre Partagé', 'Leurre 1B', 'Leurre 1C'],
      correctIndex: 0,
      answerLabel: 'Artiste 1 — Morceau 1',
    };
    const secondRound = {
      youtube: '',
      image: 'https://images.test/m2.png',
      startSeconds: 0,
      durationSeconds: 20,
      question: 'Quel est ce morceau ?',
      options: ['Morceau 2', 'Leurre Partagé', 'Leurre 2B', 'Leurre 2C'],
      correctIndex: 0,
      answerLabel: 'Artiste 2 — Morceau 2',
    };
    const badAdd = imageCandidate({
      title: 'Morceau 3',
      artist: 'Artiste 3',
      question: 'Quel est ce morceau ?',
      options: ['Morceau 3', 'Leurre Partagé (Live)', 'Leurre 3B', 'Leurre 3C'],
      correctIndex: 0,
      answerLabel: 'Artiste 3 — Morceau 3',
      imageUrl: 'https://images.test/m3.png',
    });
    const repairedAdd = imageCandidate({
      ...badAdd,
      options: ['Morceau 3', 'Leurre A 3', 'Leurre 3B', 'Leurre 3C'],
    });
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(
        llmReply({
          reply: "J'ai ajouté Morceau 3.",
          operations: [{ op: 'add', rounds: [badAdd] }],
        }),
      )
      .mockResolvedValueOnce(
        llmReply({
          reply: "J'ai ajouté Morceau 3 avec un leurre distinct.",
          operations: [{ op: 'add', rounds: [repairedAdd] }],
        }),
      );
    const imageFetch = vi.fn(async () => imageResponse());
    const { chat } = makeChat(llmFetch, imageFetch, {
      logger: (entry) => logs.push(entry),
    });

    const result = await chat.chat({
      message: 'Ajoute Morceau 3',
      draft: emptyDraft([existingRound, secondRound]),
    });

    expect(llmFetch).toHaveBeenCalledTimes(2);
    expect(result.changed).toBe(true);
    expect(result.applied).toMatchObject({ added: 1, operations: 1 });
    expect(result.skipped).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.rounds).toHaveLength(3);
    expect(result.rounds[2]?.options).toEqual([
      'Morceau 3',
      'Leurre A 3',
      'Leurre 3B',
      'Leurre 3C',
    ]);
    const repairBody = JSON.parse(
      String((llmFetch.mock.calls[1] as unknown as [string, RequestInit])[1].body),
    );
    expect(String(repairBody.messages.at(-1).content)).toMatch(/Leurre Partagé \(Live\)/);
    expect(logs.find((entry) => entry.code === 'duplicate_option_limit_repaired')?.details).toMatchObject({
      attempts: 1,
      maxAttempts: 5,
    });
    expect(logs.find((entry) => entry.code === 'applied')?.details).toMatchObject({
      duplicateRepairAttempts: 1,
      duplicateRepairExhausted: false,
    });
  });
});


function captureLlmError(fn: () => unknown): LLMGenerationError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(LLMGenerationError);
    return err as LLMGenerationError;
  }
  throw new Error('Une erreur LLMGenerationError était attendue.');
}

async function captureChatError(promise: Promise<unknown>): Promise<LLMGenerationError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(LLMGenerationError);
    return err as LLMGenerationError;
  }
  throw new Error('Une erreur LLMGenerationError était attendue.');
}

describe('parseLlmChatResponse — diagnostics structurés des échecs', () => {
  it('identifie une réponse tronquée (finish_reason=length) avec extraits bornés', () => {
    const content = '{"reply":"ok","operations":[{"op":"title","title":"x"';
    const err = captureLlmError(() =>
      parseLlmChatResponse(content, { finishReason: 'length', contentLength: content.length }),
    );
    expect(err.diagnostic?.failureType).toBe('llm_truncated');
    expect(err.diagnostic?.code).toBe('llm_truncated');
    expect(err.message).toMatch(/illisible/i);
    expect(err.message).toMatch(/tronquée par le modèle/i);
    const details = err.diagnostic?.details as Record<string, unknown>;
    expect(details).toMatchObject({ finishReason: 'length', looksTruncated: true });
    expect(details.contentLength).toBe(content.length);
    expect(String(details.excerpt)).toContain('operations');
    expect(String(details.tailExcerpt)).toBeTruthy();
  });

  it('identifie un JSON invalide sans fuiter de secret dans les extraits', () => {
    const err = captureLlmError(() => parseLlmChatResponse('pas du JSON sk-super-secret-12345'));
    expect(err.diagnostic?.failureType).toBe('json_invalid');
    expect(err.diagnostic?.code).toBe('json_invalid');
    expect(err.message).toMatch(/illisible/i);
    const details = err.diagnostic?.details as Record<string, unknown>;
    expect(String(details.parseError)).toBeTruthy();
    expect(details.contentLength).toBeGreaterThan(0);
    expect(JSON.stringify(details)).not.toContain('sk-super-secret-12345');
  });

  it('signale une opération inconnue avec la liste des opérations supportées et une indication dedupe', () => {
    const err = captureLlmError(() =>
      parseLlmChatResponse(
        JSON.stringify({ reply: 'ok', operations: [{ op: 'remove_duplicates_auto' }] }),
      ),
    );
    expect(err.diagnostic?.failureType).toBe('unknown_operation');
    expect(err.diagnostic?.code).toBe('unknown_operation');
    expect(err.message).toMatch(/opération inconnue/i);
    expect(err.message).toContain('remove_duplicates_auto');
    expect(err.message).toMatch(/dedupe/);
    const details = err.diagnostic?.details as Record<string, unknown>;
    expect(details.operation).toBe('remove_duplicates_auto');
    expect(details.operationIndex).toBe(0);
    expect(details.supportedOperations).toContain('dedupe');
    expect(JSON.stringify(details.opExcerpt)).toContain('remove_duplicates_auto');
  });

  it('compte exactement les opérations et refuse au-delà de la borne généreuse avec une action concrète', () => {
    const operations = Array.from({ length: AI_CHAT_MAX_OPERATIONS + 1 }, (_, i) => ({
      op: 'title',
      title: `Titre ${i}`,
    }));
    const err = captureLlmError(() =>
      parseLlmChatResponse(JSON.stringify({ reply: 'ok', operations })),
    );
    expect(err.diagnostic?.failureType).toBe('too_many_operations');
    expect(err.diagnostic?.code).toBe('too_many_operations');
    expect(err.message).toMatch(/trop d'opérations/i);
    expect(AI_CHAT_MAX_OPERATIONS).toBeGreaterThanOrEqual(200);
    expect(err.message).toContain(String(AI_CHAT_MAX_OPERATIONS + 1));
    expect(err.message).toMatch(/dedupe/);
    const details = err.diagnostic?.details as Record<string, unknown>;
    expect(details).toMatchObject({
      operationCount: AI_CHAT_MAX_OPERATIONS + 1,
      maxOperations: AI_CHAT_MAX_OPERATIONS,
    });
    expect((details.operationTypes as unknown[]).length).toBe(AI_CHAT_MAX_OPERATIONS + 1);
  });

  it('distingue patch vide, champ audio interdit, index hors bornes, schéma et manche candidate invalide', () => {
    const emptyPatch = captureLlmError(() =>
      parseLlmChatResponse(
        JSON.stringify({ reply: 'ok', operations: [{ op: 'update', index: 0, patch: {} }] }),
      ),
    );
    expect(emptyPatch.diagnostic?.failureType).toBe('empty_patch');
    expect(emptyPatch.diagnostic?.details).toMatchObject({
      zodPath: 'operations.0.patch',
      patchKeys: [],
    });
    expect(emptyPatch.message).toMatch(/patch vide/i);

    const forbidden = captureLlmError(() =>
      parseLlmChatResponse(
        JSON.stringify({
          reply: 'ok',
          operations: [
            { op: 'add', rounds: [{ ...candidate(), previewUrl: 'https://evil.test/x.mp3' }] },
          ],
        }),
      ),
    );
    expect(forbidden.diagnostic?.failureType).toBe('forbidden_field');
    expect(forbidden.diagnostic?.details).toMatchObject({
      key: 'previewUrl',
      operation: 'add',
      operationIndex: 0,
      roundIndex: 0,
    });
    expect(forbidden.message).toMatch(/champ audio interdit/i);
    expect(forbidden.message).toContain('previewUrl');

    const outOfBounds = captureLlmError(() =>
      parseLlmChatResponse(
        JSON.stringify({ reply: 'ok', operations: [{ op: 'remove', index: 100 }] }),
      ),
    );
    expect(outOfBounds.diagnostic?.failureType).toBe('index_out_of_bounds');
    expect(outOfBounds.diagnostic?.details).toMatchObject({
      zodPath: 'operations.0.index',
    });
    expect(outOfBounds.message).toMatch(/hors limites/i);

    const schema = captureLlmError(() =>
      parseLlmChatResponse(JSON.stringify({ reply: 'ok', operations: 'pas un tableau' })),
    );
    expect(schema.diagnostic?.failureType).toBe('schema_validation');
    expect(schema.diagnostic?.details).toMatchObject({
      zodPath: 'operations',
      zodCode: 'invalid_type',
    });
    expect(String((schema.diagnostic?.details as Record<string, unknown>).receivedType)).toMatch(
      /string\(/,
    );
    expect(schema.message).toMatch(/incompréhensible ou non prise en charge/i);

    const candidateRound = captureLlmError(() =>
      parseLlmChatResponse(
        JSON.stringify({
          reply: 'ok',
          operations: [
            { op: 'add', rounds: [{ ...candidate(), options: ['A', 'B'] }] },
          ],
        }),
      ),
    );
    expect(candidateRound.diagnostic?.failureType).toBe('invalid_candidate_round');
    expect(candidateRound.diagnostic?.details).toMatchObject({
      zodPath: 'operations.0.rounds.0.options',
      offendingKey: 'options',
    });
    expect(candidateRound.message).toMatch(/manche proposée invalide/i);
  });

  it('accepte les alias de dédoublonnage comme opération dedupe', () => {
    for (const alias of [
      'dedupe',
      'dedup',
      'remove_duplicates',
      'delete_duplicates',
      'supprimer_doublons',
      'dedupe_rounds',
      'DEDUPE',
    ]) {
      const parsed = parseLlmChatResponse(
        JSON.stringify({
          reply: 'Doublons retirés.',
          operations: [{ op: alias, reason: 'doublons de films' }],
        }),
      );
      expect(parsed.operations).toEqual([{ op: 'dedupe' }]);
    }
  });
});

describe('AiQuizChat — dédoublonnage des œuvres et budget', () => {
  it('retire les doublons de films/séries/jeux sur 40 manches avec l’opération dedupe et compte les retraits', async () => {
    const works = Array.from({ length: 20 }, (_, i) => ({
      work: `Œuvre ${i + 1}`,
      artist: `Artiste ${i + 1}`,
      track: `Morceau ${i + 1}`,
    }));
    const rounds = Array.from({ length: 40 }, (_, i) => {
      const w = works[i % works.length];
      return draftRound({
        previewProviderId: String(1000 + i),
        previewTitle: w.track,
        previewArtist: w.artist,
        answerLabel: `${w.artist} — ${w.track}`,
        question: 'De quel film provient cette musique ?',
        options: [w.work, `${w.work} B`, `${w.work} C`, `${w.work} D`],
        correctIndex: 0,
      });
    });
    const previewFetchMock = previewFetch({});
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai retiré les doublons de films.",
        operations: [{ op: 'remove_duplicates' }],
      }),
    );
    const chat = new AiQuizChat({
      rng: () => 0.999999,
      youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test-secret',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService: new PreviewService({
        fetchFn: previewFetchMock as unknown as typeof fetch,
        cacheTtlMs: 0,
      }),
      maxRetries: 0,
    });
    const logs: AiChatLogEntry[] = [];
    const result = await chat.chat(
      {
        message: 'Repasse sur l’ensemble du quizz et évite les doublons de séries/films/jeux vidéos',
        draft: emptyDraft(rounds),
      },
      {
        requestId: 'ai-dedupe-40',
        accountId: 'u_dedupe',
        scope: 'quiz:q40',
        logger: (entry) => logs.push(entry),
      },
    );
    expect(result.count).toBe(20);
    expect(result.changed).toBe(true);
    expect(result.applied).toMatchObject({ removed: 20, operations: 1 });
    expect(result.rounds.map((r) => r.options[0])).toEqual(works.map((w) => w.work));
    expect(previewFetchMock).not.toHaveBeenCalled();
    const dedupeLog = logs.find((entry) => entry.code === 'dedupe_applied');
    expect(dedupeLog).toMatchObject({
      requestId: 'ai-dedupe-40',
      accountId: 'u_dedupe',
      scope: 'quiz:q40',
      failureType: 'duplicate',
    });
    expect(dedupeLog?.details).toMatchObject({
      operation: 'dedupe',
      removed: 20,
      roundCountBefore: 40,
      roundCountAfter: 20,
    });
    expect(logs.some((entry) => entry.event === 'ai_chat_result' && entry.code === 'applied')).toBe(
      true,
    );
  });

  it('compte aussi les doublons retirés par la déduplication finale', async () => {
    const workRound = (i: number) =>
      draftRound({
        previewProviderId: String(200 + i),
        previewTitle: `Morceau ${i}`,
        previewArtist: `Artiste ${i}`,
        answerLabel: `Artiste ${i} — Morceau ${i}`,
        question: 'De quel jeu vidéo provient ce thème ?',
        options: ['Halo', `Leurre ${i}`, `Autre ${i}`, `Encore ${i}`],
        correctIndex: 0,
      });
    const llmFetch = vi.fn(async () => llmReply({ reply: 'Rien à modifier.', operations: [] }));
    const chat = new AiQuizChat({
      rng: () => 0.999999,
      youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService: new PreviewService({
        fetchFn: previewFetch({}) as unknown as typeof fetch,
        cacheTtlMs: 0,
      }),
      maxRetries: 0,
    });
    const logs: AiChatLogEntry[] = [];
    const result = await chat.chat(
      { message: 'Nettoie les doublons', draft: emptyDraft([workRound(1), workRound(2)]) },
      { requestId: 'ai-final-dedupe', logger: (entry) => logs.push(entry) },
    );
    expect(result.count).toBe(1);
    expect(result.changed).toBe(true);
    expect(result.applied.removed).toBe(1);
    const finalLog = logs.find((entry) => entry.code === 'final_dedupe');
    expect(finalLog).toMatchObject({ event: 'ai_chat_result', failureType: 'duplicate' });
    expect(finalLog?.details).toMatchObject({ removed: 1, roundCount: 1 });
  });

  it('documente dedupe et le budget généreux d’opérations dans le prompt', async () => {
    const llmFetch = vi.fn(async () => llmReply({ reply: 'Rien à modifier.', operations: [] }));
    const chat = new AiQuizChat({
      rng: () => 0.999999,
      youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService: new PreviewService({
        fetchFn: previewFetch({}) as unknown as typeof fetch,
        cacheTtlMs: 0,
      }),
      maxRetries: 0,
    });
    await chat.chat({
      message: 'Évite les doublons de séries, films et jeux vidéos',
      draft: emptyDraft([draftRound()]),
    });
    const body = JSON.parse(String((llmFetch.mock.calls[0] as any)[1].body));
    const systemPrompt = String(body.messages[0].content);
    expect(systemPrompt).toContain('"op":"dedupe"');
    expect(systemPrompt).toMatch(/DOUBLONS DE SÉRIES \/ FILMS \/ JEUX VIDÉOS/);
    expect(systemPrompt).toMatch(/200 opérations/);
    expect(systemPrompt).toMatch(/100 manches/);
    expect(systemPrompt).not.toMatch(/50 opérations/);
  });
});

describe('AiQuizChat — logs structurés, corrélation et revalidations', () => {
  const makeChat = (opts: {
    llmFetch: unknown;
    previewFetch?: unknown;
    youtubeSearch?: ((query: string) => Promise<Array<{ videoId: string; title: string }>>) | null;
    youtubeValidator?: { validate: (videoId: string) => Promise<any> };
    imageResolver?: ImageResolver;
    maxRetries?: number;
    timeoutMs?: number;
    apiKey?: string;
  }) =>
    new AiQuizChat({
      rng: () => 0.999999,
      youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: opts.apiKey ?? 'sk-test-secret-logs',
      baseUrl: 'https://llm.test/v1',
      fetchFn: opts.llmFetch as typeof fetch,
      previewService: new PreviewService({
        fetchFn: (opts.previewFetch ?? previewFetch({})) as typeof fetch,
        cacheTtlMs: 0,
      }),
      ...(opts.youtubeSearch !== undefined ? { youtubeSearch: opts.youtubeSearch } : {}),
      ...(opts.youtubeValidator ? { youtubeValidator: opts.youtubeValidator } : {}),
      ...(opts.imageResolver ? { imageResolver: opts.imageResolver } : {}),
      maxRetries: opts.maxRetries ?? 0,
      ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    });

  it('trace le succès avec requestId, compte, portée et tentatives preview', async () => {
    const logs: AiChatLogEntry[] = [];
    const llmFetch = vi.fn(async () =>
      rawLlmReply(JSON.stringify({ reply: 'Ajouté.', operations: [{ op: 'add', rounds: [candidate()] }] })),
    );
    const chat = makeChat({
      llmFetch,
      previewFetch: previewFetch({ itunes: [{ match: 'bohemian', track: itunesTrack() }] }),
    });
    const result = await chat.chat(
      { message: 'Ajoute Bohemian Rhapsody', draft: emptyDraft() },
      {
        requestId: 'ai-success-1',
        accountId: 'u_logs',
        scope: 'quiz:q-logs',
        logger: (entry) => logs.push(entry),
      },
    );
    expect(result.changed).toBe(true);
    const resultLog = logs.find((entry) => entry.event === 'ai_chat_result' && entry.code === 'applied');
    expect(resultLog).toMatchObject({
      requestId: 'ai-success-1',
      accountId: 'u_logs',
      scope: 'quiz:q-logs',
      level: 'info',
    });
    expect(resultLog?.details).toMatchObject({ changed: true, operationCount: 1 });
    expect(
      logs.some(
        (entry) =>
          entry.event === 'ai_chat_revalidation' &&
          entry.details?.stage === 'preview_search' &&
          entry.details?.status === 'matched' &&
          entry.details?.attempt === 1,
      ),
    ).toBe(true);
    expect(
      logs.some(
        (entry) =>
          entry.event === 'ai_chat_revalidation' &&
          entry.details?.stage === 'preview_select' &&
          entry.details?.status === 'accepted',
      ),
    ).toBe(true);
    expect(JSON.stringify(logs)).not.toContain('sk-test-secret-logs');
  });

  it('trace un échec de schéma avec chemin zod, type reçu et extrait borné, sans contenu utilisateur complet', async () => {
    const logs: AiChatLogEntry[] = [];
    const llmFetch = vi.fn(async () =>
      rawLlmReply('{"reply":"ok","operations":"pas un tableau"}'),
    );
    const chat = makeChat({ llmFetch, apiKey: 'sk-secret-schema-123456' });
    const err = await captureChatError(
      chat.chat(
        {
          message:
            'Demande privée très longue qui ne doit pas être recopiée intégralement dans les logs sk-user-message-secret',
          draft: emptyDraft(),
        },
        {
          requestId: 'ai-schema-1',
          accountId: 'u_schema',
          scope: 'quiz:q-schema',
          logger: (entry) => logs.push(entry),
        },
      ),
    );
    expect(err.diagnostic?.failureType).toBe('schema_validation');
    expect(err.message).toMatch(/incompréhensible ou non prise en charge/i);
    const failure = logs.find((entry) => entry.event === 'ai_chat_failure');
    expect(failure).toMatchObject({
      requestId: 'ai-schema-1',
      accountId: 'u_schema',
      scope: 'quiz:q-schema',
      failureType: 'schema_validation',
      code: 'schema_validation',
      level: 'error',
    });
    expect(failure?.details).toMatchObject({
      zodPath: 'operations',
      zodCode: 'invalid_type',
    });
    expect(String(failure?.details?.receivedType)).toMatch(/string\(/);
    expect(String(failure?.details?.normalizedExcerpt).length).toBeLessThan(400);
    const serialized = JSON.stringify(logs);
    expect(serialized).not.toContain('sk-secret-schema-123456');
    expect(serialized).not.toContain('sk-user-message-secret');
    expect(serialized).not.toContain('Demande privée très longue');
  });

  it('trace les erreurs HTTP LLM en expurgeant la clé, les cookies et les en-têtes sensibles', async () => {
    const logs: AiChatLogEntry[] = [];
    const apiKey = 'sk-live-ne-doit-jamais-fuiter-987654';
    const llmFetch = vi.fn(async () =>
      jsonResponse(
        {
          error: `invalid key ${apiKey}`,
          detail: 'Cookie: bt_session=cookie-secret-value',
          authorization: 'Bearer bearer-secret-value',
        },
        401,
      ),
    );
    const chat = makeChat({ llmFetch, apiKey });
    const err = await captureChatError(
      chat.chat(
        { message: 'Ajoute un morceau', draft: emptyDraft() },
        {
          requestId: 'ai-http-401',
          accountId: 'u_http',
          scope: 'draft:d-http',
          logger: (entry) => logs.push(entry),
        },
      ),
    );
    expect(err.diagnostic?.failureType).toBe('llm_http');
    expect(err.diagnostic?.code).toBe('http_401');
    const failure = logs.find((entry) => entry.event === 'ai_chat_failure');
    expect(failure).toMatchObject({
      requestId: 'ai-http-401',
      failureType: 'llm_http',
      code: 'http_401',
    });
    expect(failure?.details).toMatchObject({ status: 401, attempt: 1, maxAttempts: 1 });
    const serialized = JSON.stringify(logs);
    expect(serialized).not.toContain(apiKey);
    expect(serialized).not.toContain('cookie-secret-value');
    expect(serialized).not.toContain('bearer-secret-value');
    expect(serialized).toContain('[redacted]');
  });

  it('trace timeout, erreur réseau et réponse vide', async () => {
    const timeoutFetch = vi.fn((_url: unknown, init: any) => {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal as AbortSignal | undefined;
        const fail = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        if (signal?.aborted) fail();
        else signal?.addEventListener('abort', fail, { once: true });
      });
    });
    const timeoutLogs: AiChatLogEntry[] = [];
    const timeoutChat = makeChat({ llmFetch: timeoutFetch, timeoutMs: 15 });
    const timeoutErr = await captureChatError(
      timeoutChat.chat(
        { message: 'Ajoute un morceau', draft: emptyDraft() },
        { requestId: 'ai-timeout-1', accountId: 'u_t', logger: (e) => timeoutLogs.push(e) },
      ),
    );
    expect(timeoutErr.diagnostic?.failureType).toBe('llm_timeout');
    expect(timeoutLogs.find((entry) => entry.event === 'ai_chat_failure')).toMatchObject({
      failureType: 'llm_timeout',
      code: 'timeout',
      details: { timeoutMs: 15 },
    });

    const networkLogs: AiChatLogEntry[] = [];
    const networkFetch = vi.fn(async () => {
      throw new Error('ECONNREFUSED 10.0.0.1:443');
    });
    const networkChat = makeChat({ llmFetch: networkFetch });
    const networkErr = await captureChatError(
      networkChat.chat(
        { message: 'Ajoute un morceau', draft: emptyDraft() },
        { requestId: 'ai-network-1', logger: (e) => networkLogs.push(e) },
      ),
    );
    expect(networkErr.diagnostic?.failureType).toBe('llm_network');
    expect(networkLogs.find((entry) => entry.event === 'ai_chat_failure')).toMatchObject({
      failureType: 'llm_network',
      code: 'network_error',
      details: { errorName: 'Error' },
    });

    const emptyLogs: AiChatLogEntry[] = [];
    const emptyFetch = vi.fn(async () =>
      jsonResponse({ choices: [{ message: { content: '' }, finish_reason: 'stop' }] }),
    );
    const emptyChat = makeChat({ llmFetch: emptyFetch });
    const emptyErr = await captureChatError(
      emptyChat.chat(
        { message: 'Ajoute un morceau', draft: emptyDraft() },
        { requestId: 'ai-empty-1', logger: (e) => emptyLogs.push(e) },
      ),
    );
    expect(emptyErr.diagnostic?.failureType).toBe('llm_empty_response');
    expect(emptyLogs.find((entry) => entry.event === 'ai_chat_failure')).toMatchObject({
      failureType: 'llm_empty_response',
      code: 'llm_empty_response',
      details: { finishReason: 'stop', contentLength: 0 },
    });
  });

  it('trace une réponse JSON tronquée avec finishReason et longueur', async () => {
    const logs: AiChatLogEntry[] = [];
    const content = '{"reply":"ok","operations":[{"op":"title","title":"x"';
    const llmFetch = vi.fn(async () =>
      jsonResponse({
        choices: [{ message: { content }, finish_reason: 'length' }],
      }),
    );
    const chat = makeChat({ llmFetch });
    const err = await captureChatError(
      chat.chat(
        { message: 'Modifie tout', draft: emptyDraft() },
        { requestId: 'ai-truncated-1', accountId: 'u_t', logger: (e) => logs.push(e) },
      ),
    );
    expect(err.diagnostic?.failureType).toBe('llm_truncated');
    expect(err.message).toMatch(/tronquée/i);
    const failure = logs.find((entry) => entry.event === 'ai_chat_failure');
    expect(failure).toMatchObject({ failureType: 'llm_truncated', code: 'llm_truncated' });
    expect(failure?.details).toMatchObject({
      finishReason: 'length',
      contentLength: content.length,
    });
  });

  it('trace un index hors limites à l’exécution et un patch vide', async () => {
    const outLogs: AiChatLogEntry[] = [];
    const outFetch = vi.fn(async () =>
      llmReply({
        reply: 'Modification.',
        operations: [{ op: 'update', index: 5, patch: { question: 'Nouvelle question ?' } }],
      }),
    );
    const outChat = makeChat({ llmFetch: outFetch });
    const outErr = await captureChatError(
      outChat.chat(
        { message: 'Modifie la manche', draft: emptyDraft([draftRound()]) },
        { requestId: 'ai-oob-1', logger: (e) => outLogs.push(e) },
      ),
    );
    expect(outErr.diagnostic?.failureType).toBe('index_out_of_bounds');
    expect(outErr.diagnostic?.details).toMatchObject({
      operation: 'update',
      operationIndex: 0,
      index: 5,
      roundCount: 1,
    });
    expect(outLogs.find((entry) => entry.event === 'ai_chat_failure')).toMatchObject({
      failureType: 'index_out_of_bounds',
      code: 'index_out_of_bounds',
    });

    const patchLogs: AiChatLogEntry[] = [];
    const patchFetch = vi.fn(async () =>
      llmReply({ reply: 'Modification.', operations: [{ op: 'update', index: 0, patch: {} }] }),
    );
    const patchChat = makeChat({ llmFetch: patchFetch });
    const patchErr = await captureChatError(
      patchChat.chat(
        { message: 'Modifie la manche', draft: emptyDraft([draftRound()]) },
        { requestId: 'ai-patch-1', logger: (e) => patchLogs.push(e) },
      ),
    );
    expect(patchErr.diagnostic?.failureType).toBe('empty_patch');
    expect(patchLogs.find((entry) => entry.event === 'ai_chat_failure')).toMatchObject({
      failureType: 'empty_patch',
      code: 'empty_patch',
    });
  });

  it('trace les tentatives YouTube et image rejetées puis les skips', async () => {
    const youtubeLogs: AiChatLogEntry[] = [];
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: 'Ajout demandé.',
        operations: [
          {
            op: 'add',
            rounds: [
              candidate({
                title: 'Take On Me',
                artist: 'a-ha',
                options: ['Take On Me', 'A', 'B', 'C'],
                answerLabel: 'a-ha — Take On Me',
              }),
            ],
          },
        ],
      }),
    );
    const youtubeChat = makeChat({
      llmFetch,
      previewFetch: previewFetch({ itunes: [], deezer: [] }),
      youtubeSearch: async () => [{ videoId: 'djV11Xbc914', title: 'a-ha - Take On Me (Official Video)' }],
      youtubeValidator: {
        async validate(videoId: string) {
          return { videoId, ok: false, verified: true, code: 'no_audio', message: 'Aucune piste audio lisible.' };
        },
      },
    });
    const ytResult = await youtubeChat.chat(
      { message: 'Ajoute Take On Me', draft: emptyDraft([draftRound()]) },
      { requestId: 'ai-yt-1', logger: (e) => youtubeLogs.push(e) },
    );
    expect(ytResult.changed).toBe(false);
    expect(
      youtubeLogs.some(
        (entry) =>
          entry.event === 'ai_chat_revalidation' &&
          entry.details?.stage === 'preview_search' &&
          entry.details?.status === 'no_match',
      ),
    ).toBe(true);
    expect(
      youtubeLogs.some(
        (entry) =>
          entry.event === 'ai_chat_revalidation' &&
          entry.details?.stage === 'youtube_search' &&
          entry.details?.status === 'found',
      ),
    ).toBe(true);
    const rejected = youtubeLogs.find(
      (entry) =>
        entry.event === 'ai_chat_revalidation' &&
        entry.details?.stage === 'youtube_validate' &&
        entry.details?.status === 'rejected',
    );
    expect(rejected?.details).toMatchObject({
      stage: 'youtube_validate',
      attempt: 1,
      maxAttempts: 1,
      status: 'rejected',
      code: 'no_audio',
      videoId: 'djV11Xbc914',
    });
    expect(youtubeLogs.find((entry) => entry.code === 'skipped_youtube_unavailable')).toMatchObject({
      failureType: 'youtube_validation',
      requestId: 'ai-yt-1',
    });

    const imageLogs: AiChatLogEntry[] = [];
    const imageFetch = vi.fn(async () => {
      throw new Error("L'image locale doit être bloquée avant tout fetch.");
    });
    const imageChat = makeChat({
      llmFetch: vi.fn(async () =>
        llmReply({
          reply: 'Ajout demandé.',
          operations: [
            {
              op: 'add',
              rounds: [
                {
                  title: 'Tour Eiffel',
                  artist: 'Paris',
                  question: 'Quel monument est représenté ?',
                  options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
                  correctIndex: 0,
                  answerLabel: 'Paris — Tour Eiffel',
                  imageUrl: 'http://127.0.0.1/image.png',
                },
              ],
            },
          ],
        }),
      ),
      imageResolver: new ImageResolver({
        fetchFn: imageFetch as unknown as typeof fetch,
        lookupFn: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]),
      }),
    });
    await imageChat.chat(
      { message: 'Ajoute une image', draft: emptyDraft([draftRound()]) },
      { requestId: 'ai-img-1', logger: (e) => imageLogs.push(e) },
    );
    const imageRejected = imageLogs.find(
      (entry) =>
        entry.event === 'ai_chat_revalidation' &&
        entry.details?.stage === 'image_validate' &&
        entry.details?.status === 'rejected',
    );
    expect(imageRejected?.details).toMatchObject({
      stage: 'image_validate',
      attempt: 1,
      maxAttempts: 1,
      status: 'rejected',
      method: 'url',
      code: 'blocked_url',
    });
    expect(imageLogs.find((entry) => entry.code === 'image_missing_applied')).toMatchObject({
      failureType: 'image_validation',
      details: {
        failureCode: 'blocked_url',
        roundIndex: 1,
        missingImage: true,
        reason: 'image_unavailable',
      },
    });
    expect(imageFetch).not.toHaveBeenCalled();
  });

  it('trace les avertissements sémantiques comme succès (sans échec) et le no_op', async () => {
    const logs: AiChatLogEntry[] = [];
    const draft = draftRound({
      previewTitle: 'Megalovania',
      previewArtist: 'Toby Fox',
      answerLabel: 'Toby Fox — Megalovania',
      options: ['Halo Theme', 'Mass Effect Theme', 'Minecraft Theme', 'Zelda Theme'],
      correctIndex: 0,
    });
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: 'J’ai reformulé la question.',
        operations: [
          {
            op: 'update',
            index: 0,
            patch: { question: 'De quel jeu vidéo provient ce thème ?' },
          },
        ],
      }),
    );
    const chat = makeChat({ llmFetch });
    const result = await chat.chat(
      { message: 'Demande le jeu vidéo', draft: emptyDraft([draft]) },
      { requestId: 'ai-incoherent-1', accountId: 'u_i', logger: (e) => logs.push(e) },
    );
    expect(result.changed).toBe(true);
    expect(result.warnings).toEqual([
      expect.objectContaining({ code: 'question_options_incoherence' }),
    ]);
    expect(logs.find((entry) => entry.code === 'skipped_incoherent_round')).toBeUndefined();
    const resultLog = logs.find((entry) => entry.code === 'applied');
    expect(resultLog).toMatchObject({
      event: 'ai_chat_result',
      requestId: 'ai-incoherent-1',
      accountId: 'u_i',
      level: 'info',
      code: 'applied',
    });
    expect(resultLog?.failureType).toBeUndefined();
    expect(resultLog?.details).toMatchObject({
      changed: true,
      warningCount: 1,
      skippedCount: 0,
      warnings: [expect.objectContaining({ code: 'question_options_incoherence' })],
    });

    const noopLogs: AiChatLogEntry[] = [];
    const noopFetch = vi.fn(async () =>
      llmReply({
        reply: 'J’ai modifié la question.',
        operations: [
          { op: 'update', index: 0, patch: { question: draft.question } },
        ],
      }),
    );
    const noopChat = makeChat({ llmFetch: noopFetch });
    const noopResult = await noopChat.chat(
      { message: 'Ne change rien', draft: emptyDraft([draft]) },
      { requestId: 'ai-noop-1', accountId: 'u_i', logger: (e) => noopLogs.push(e) },
    );
    expect(noopResult.changed).toBe(false);
    expect(noopLogs.find((entry) => entry.code === 'no_op')).toMatchObject({
      event: 'ai_chat_result',
      failureType: 'no_op',
      requestId: 'ai-noop-1',
      accountId: 'u_i',
      level: 'warn',
    });
  });
});

describe('AiQuizChat — demandes de masse et plafond d’opérations', () => {
  const makeChat = (llmFetch: unknown) =>
    new AiQuizChat({
      rng: () => 0.999999,
      youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test-mass',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as typeof fetch,
      previewService: new PreviewService({
        fetchFn: previewFetch({}) as unknown as typeof fetch,
        cacheTtlMs: 0,
      }),
      maxRetries: 0,
    });

  it('accepte exactement la borne de 200 opérations et rejette proprement au-delà, avec détails bornés', () => {
    const atLimit = parseLlmChatResponse(
      JSON.stringify({
        reply: 'Beaucoup de titres.',
        operations: Array.from({ length: AI_CHAT_MAX_OPERATIONS }, (_, i) => ({
          op: 'title',
          title: `Titre ${i}`,
        })),
      }),
    );
    expect(atLimit.operations).toHaveLength(AI_CHAT_MAX_OPERATIONS);

    const hugeErr = captureLlmError(() =>
      parseLlmChatResponse(
        JSON.stringify({
          reply: 'Beaucoup trop de titres.',
          operations: Array.from({ length: 1000 }, (_, i) => ({ op: 'title', title: `Titre ${i}` })),
        }),
      ),
    );
    expect(hugeErr.diagnostic?.failureType).toBe('too_many_operations');
    expect(hugeErr.message).toMatch(/trop d'opérations/i);
    expect(hugeErr.message).toContain(String(AI_CHAT_MAX_OPERATIONS));
    const details = hugeErr.diagnostic?.details as Record<string, unknown>;
    expect(details.operationCount).toBe(1000);
    expect(details.maxOperations).toBe(AI_CHAT_MAX_OPERATIONS);
    expect((details.operationTypes as unknown[]).length).toBe(AI_CHAT_MAX_OPERATIONS + 1);
    expect(String(details.normalizedExcerpt).length).toBeLessThan(400);
  });

  it('applique une harmonisation complète de 40 manches puis de 100 manches (une opération par manche)', async () => {
    const makeRounds = (count: number) =>
      Array.from({ length: count }, (_, i) =>
        draftRound({
          previewProviderId: `mass-${count}-${i}`,
          previewTitle: `Titre ${i}`,
          previewArtist: `Artiste ${i}`,
          answerLabel: `Artiste ${i} — Titre ${i}`,
          question: 'Quel est ce morceau ?',
          options: [`Titre ${i}`, `Leurre A ${i}`, `Leurre B ${i}`, `Leurre C ${i}`],
          correctIndex: 0,
        }),
      );

    const run = async (count: number) => {
      const rounds = makeRounds(count);
      const llmFetch = vi.fn(async () =>
        llmReply({
          reply: `J'ai harmonisé les ${count} questions.`,
          operations: rounds.map((_, i) => ({
            op: 'update',
            index: i,
            patch: { question: `Question harmonisée ${i + 1} ?` },
          })),
        }),
      );
      const result = await makeChat(llmFetch).chat({
        message: 'Repasse sur toutes les questions pour les harmoniser',
        draft: emptyDraft(rounds),
      });
      return { result, llmFetch };
    };

    const { result: result40 } = await run(40);
    expect(result40.changed).toBe(true);
    expect(result40.skipped).toEqual([]);
    expect(result40.count).toBe(40);
    expect(result40.applied).toMatchObject({ updated: 40, operations: 40 });
    expect(result40.rounds.every((r, i) => r.question === `Question harmonisée ${i + 1} ?`)).toBe(
      true,
    );
    expect(result40.rounds[39]).toMatchObject({
      answerLabel: 'Artiste 39 — Titre 39',
      previewProviderId: 'mass-40-39',
      options: ['Titre 39', 'Leurre A 39', 'Leurre B 39', 'Leurre C 39'],
    });

    const { result: result100 } = await run(100);
    expect(result100.changed).toBe(true);
    expect(result100.skipped).toEqual([]);
    expect(result100.count).toBe(100);
    expect(result100.applied).toMatchObject({ updated: 100, operations: 100 });
    expect(result100.rounds.every((r, i) => r.question === `Question harmonisée ${i + 1} ?`)).toBe(
      true,
    );
  });

  it('combine une repasse de 40 manches et dedupe dans la même réponse (41 opérations) sans rejet', async () => {
    const rounds = Array.from({ length: 40 }, (_, i) => {
      const work = `Film ${(i % 20) + 1}`;
      return draftRound({
        previewProviderId: `combo-${i}`,
        previewTitle: `Morceau ${i}`,
        previewArtist: `Artiste ${i}`,
        answerLabel: `Artiste ${i} — Morceau ${i}`,
        question: 'De quel film provient cette musique ?',
        options: [work, `${work} B`, `${work} C`, `${work} D`],
        correctIndex: 0,
      });
    });
    const logs: AiChatLogEntry[] = [];
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: "J'ai harmonisé les questions et retiré les films en double.",
        operations: [
          ...rounds.map((_, i) => ({
            op: 'update',
            index: i,
            patch: { question: 'De quel film provient ce thème ?' },
          })),
          { op: 'dedupe' },
        ],
      }),
    );
    const result = await makeChat(llmFetch).chat(
      {
        message:
          'Repasse sur l’ensemble du quizz, harmonise les questions et évite les doublons de films',
        draft: emptyDraft(rounds),
      },
      {
        requestId: 'ai-mass-combo',
        accountId: 'u_mass',
        scope: 'quiz:q40',
        logger: (entry) => logs.push(entry),
      },
    );
    expect(result.changed).toBe(true);
    expect(result.skipped).toEqual([]);
    expect(result.count).toBe(20);
    expect(result.applied).toMatchObject({ updated: 40, removed: 20, operations: 41 });
    expect(result.rounds.map((r) => r.options[0])).toEqual(
      Array.from({ length: 20 }, (_, i) => `Film ${i + 1}`),
    );
    expect(result.rounds.every((r) => r.question === 'De quel film provient ce thème ?')).toBe(
      true,
    );
    expect(llmFetch).toHaveBeenCalledTimes(1);
    expect(logs.find((entry) => entry.code === 'dedupe_applied')).toMatchObject({
      requestId: 'ai-mass-combo',
      failureType: 'duplicate',
      details: { removed: 20, roundCountBefore: 40, roundCountAfter: 20 },
    });
    expect(logs.some((entry) => entry.event === 'ai_chat_failure')).toBe(false);
    expect(logs.find((entry) => entry.event === 'ai_chat_result' && entry.code === 'applied'))
      .toMatchObject({ details: { operationCount: 41, changed: true } });
  });
});

describe('AiQuizChat — fiabilité des réponses LLM (200 vides, reasoning, repli)', () => {
  function makeReliableChat(
    llmFetch: ReturnType<typeof vi.fn>,
    opts: {
      maxRetries?: number;
      retryDelayMs?: number;
      fallbackModels?: string[];
      model?: string;
      timeoutMs?: number;
    } = {},
  ) {
    return new AiQuizChat({
      rng: () => 0.999999,
      youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test-secret',
      model: opts.model ?? 'modele-principal',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService: new PreviewService({
        fetchFn: previewFetch({}) as unknown as typeof fetch,
        cacheTtlMs: 0,
      }),
      maxRetries: opts.maxRetries ?? 0,
      retryDelayMs: opts.retryDelayMs ?? 0,
      ...(opts.fallbackModels ? { fallbackModels: opts.fallbackModels } : {}),
      ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    });
  }

  const validTitleReply = (title: string) =>
    llmReply({
      reply: `Titre changé en « ${title} ».`,
      operations: [{ op: 'title', title }],
    });

  const retryCases: Array<{ label: string; firstBody: unknown }> = [
    { label: 'choices vide', firstBody: { choices: [] } },
    {
      label: 'content vide',
      firstBody: { choices: [{ message: { content: '' }, finish_reason: 'stop' }] },
    },
    {
      label: 'content null',
      firstBody: { choices: [{ message: { content: null }, finish_reason: 'stop' }] },
    },
    {
      label: 'finish_reason length',
      firstBody: { choices: [{ message: { content: '' }, finish_reason: 'length' }] },
    },
    {
      label: 'erreur fournisseur dans un corps 200',
      firstBody: {
        error: { code: 'upstream_error', message: 'provider failed' },
        provider: 'DeepSeek',
        usage: { prompt_tokens: 12, completion_tokens: 0, total_tokens: 12 },
      },
    },
    { label: 'absence de choices', firstBody: { model: 'modele-reel', provider: 'OpenRouter' } },
  ];

  it.each(retryCases)(
    'réessaie après $label puis applique les opérations',
    async ({ firstBody }) => {
      const llmFetch = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(firstBody))
        .mockResolvedValueOnce(validTitleReply('Titre après retry'));
      const chat = makeReliableChat(llmFetch, { maxRetries: 1 });
      const logs: AiChatLogEntry[] = [];

      const result = await chat.chat(
        { message: 'Change le titre', draft: emptyDraft([draftRound()]) },
        { requestId: 'ai-retry-ok', accountId: 'u_retry', logger: (entry) => logs.push(entry) },
      );

      expect(result.changed).toBe(true);
      expect(result.title).toBe('Titre après retry');
      expect(result.applied).toMatchObject({ titleChanged: true, operations: 1 });
      expect(result.count).toBe(1);
      expect(llmFetch).toHaveBeenCalledTimes(2);
      const firstBodySent = JSON.parse(
        String((llmFetch.mock.calls[0] as unknown as [string, RequestInit])[1].body),
      );
      const secondBodySent = JSON.parse(
        String((llmFetch.mock.calls[1] as unknown as [string, RequestInit])[1].body),
      );
      expect(firstBodySent.response_format).toEqual({ type: 'json_object' });
      // La requête de retry diffère : JSON mode désactivé + rappel système.
      expect(secondBodySent.response_format).toBeUndefined();
      expect(String(secondBodySent.messages[0].content)).toMatch(/Rappel tentative 1/);
      expect(secondBodySent.messages[0].content).not.toBe(
        firstBodySent.messages[0].content,
      );
      expect(logs.some((entry) => entry.event === 'ai_chat_result' && entry.code === 'applied')).toBe(
        true,
      );
    },
  );

  it('exploite reasoning_content lorsqu’il contient le JSON final et content est vide', async () => {
    const payload = {
      reply: 'Titre changé via raisonnement.',
      operations: [{ op: 'title', title: 'Titre raisonné' }],
    };
    const reasoning = `Analyse interne…\n${JSON.stringify(payload)}`;
    const llmFetch = vi.fn(async () =>
      jsonResponse({
        choices: [
          {
            message: { content: '', reasoning_content: reasoning },
            finish_reason: 'stop',
          },
        ],
        provider: 'DeepSeek',
      }),
    );
    const chat = makeReliableChat(llmFetch, { maxRetries: 2 });
    const logs: AiChatLogEntry[] = [];

    const result = await chat.chat(
      { message: 'Change le titre', draft: emptyDraft([draftRound()]) },
      { requestId: 'ai-reasoning', logger: (entry) => logs.push(entry) },
    );

    expect(result.changed).toBe(true);
    expect(result.title).toBe('Titre raisonné');
    expect(result.applied.titleChanged).toBe(true);
    expect(llmFetch).toHaveBeenCalledTimes(1);
    expect(
      logs.find((entry) => entry.event === 'ai_chat_result' && entry.code === 'applied')?.details,
    ).toMatchObject({ usedReasoningFallback: true, provider: 'DeepSeek' });
  });

  it('échoue proprement quand reasoning_content ne contient aucun JSON exploitable', async () => {
    const llmFetch = vi.fn(async () =>
      jsonResponse({
        choices: [
          {
            message: { content: '', reasoning_content: 'Je réfléchis encore à la réponse…' },
            finish_reason: 'stop',
          },
        ],
      }),
    );
    const chat = makeReliableChat(llmFetch, { maxRetries: 0 });
    const logs: AiChatLogEntry[] = [];

    const err = await captureChatError(
      chat.chat(
        { message: 'Change le titre', draft: emptyDraft([draftRound()]) },
        { requestId: 'ai-reasoning-only', logger: (entry) => logs.push(entry) },
      ),
    );

    expect(err.diagnostic?.failureType).toBe('llm_empty_response');
    expect(err.message).toBe(
      "Le service d'IA n'a pas répondu (réponse vide), réessaie dans un instant.",
    );
    const failure = logs.find((entry) => entry.event === 'ai_chat_failure');
    expect(failure?.details).toMatchObject({
      finishReason: 'stop',
      hasReasoningContent: true,
      emptyReason: 'empty_content',
    });
    expect(Number(failure?.details?.reasoningLength)).toBeGreaterThan(0);
  });

  it('retries épuisés : erreur contrôlée, logs détaillés (finish_reason/provider/usage) et aucun faux succès', async () => {
    const llmFetch = vi.fn(async () =>
      jsonResponse({
        choices: [{ message: { content: '' }, finish_reason: 'length' }],
        model: 'modele-reel',
        provider: 'DeepSeek',
        usage: { prompt_tokens: 50, completion_tokens: 0, total_tokens: 50 },
      }),
    );
    const chat = makeReliableChat(llmFetch, { maxRetries: 2 });
    const logs: AiChatLogEntry[] = [];

    const err = await captureChatError(
      chat.chat(
        { message: 'Change le titre', draft: emptyDraft([draftRound()]) },
        {
          requestId: 'ai-empty-exhausted',
          accountId: 'u_empty',
          scope: 'quiz:q-empty',
          logger: (entry) => logs.push(entry),
        },
      ),
    );

    expect(llmFetch).toHaveBeenCalledTimes(3);
    expect(err.message).toBe(
      "Le service d'IA n'a pas répondu (réponse vide), réessaie dans un instant.",
    );
    expect(err.diagnostic).toMatchObject({
      failureType: 'llm_empty_response',
      code: 'llm_empty_response',
      userReason: "Réponse vide du service d'IA.",
    });
    const failure = logs.find((entry) => entry.event === 'ai_chat_failure');
    expect(failure).toMatchObject({
      requestId: 'ai-empty-exhausted',
      accountId: 'u_empty',
      scope: 'quiz:q-empty',
      level: 'error',
      failureType: 'llm_empty_response',
      code: 'llm_empty_response',
    });
    expect(failure?.details).toMatchObject({
      status: 200,
      attempt: 3,
      maxAttempts: 3,
      model: 'modele-principal',
      responseModel: 'modele-reel',
      provider: 'DeepSeek',
      finishReason: 'length',
      contentLength: 0,
      choicesCount: 1,
      emptyReason: 'empty_content',
      hasReasoningContent: false,
      reasoningLength: 0,
      usage: { prompt_tokens: 50, completion_tokens: 0, total_tokens: 50 },
    });
    expect(Number(failure?.details?.responseLength)).toBeGreaterThan(0);
    expect(String(failure?.details?.responseExcerpt)).toContain('choices');
    expect(Number(failure?.details?.requestLength)).toBeGreaterThan(0);
    expect(logs.some((entry) => entry.event === 'ai_chat_result' && entry.code === 'applied')).toBe(
      false,
    );
    const sentBodies = llmFetch.mock.calls.map((call) =>
      JSON.parse(String((call as unknown as [string, RequestInit])[1].body)),
    );
    expect(sentBodies[0].response_format).toEqual({ type: 'json_object' });
    expect(sentBodies[1].response_format).toBeUndefined();
    expect(sentBodies[2].response_format).toBeUndefined();
    expect(String(sentBodies[2].messages[0].content)).toMatch(/Rappel tentative 2/);
  });

  it('trace une réponse HTTP 200 totalement vide comme le fournisseur OpenRouter (corps 0 octet)', async () => {
    const llmFetch = vi.fn(async () =>
      new Response('', { status: 200, headers: { 'x-provider': 'OpenRouter' } }),
    );
    const chat = makeReliableChat(llmFetch, { maxRetries: 1 });
    const logs: AiChatLogEntry[] = [];

    const err = await captureChatError(
      chat.chat(
        { message: 'Change le titre', draft: emptyDraft([draftRound()]) },
        { requestId: 'ai-empty-body', logger: (entry) => logs.push(entry) },
      ),
    );

    expect(llmFetch).toHaveBeenCalledTimes(2);
    expect(err.message).toBe(
      "Le service d'IA n'a pas répondu (réponse vide), réessaie dans un instant.",
    );
    const failure = logs.find((entry) => entry.event === 'ai_chat_failure');
    expect(failure?.details).toMatchObject({
      status: 200,
      attempt: 2,
      maxAttempts: 2,
      model: 'modele-principal',
      provider: 'OpenRouter',
      finishReason: null,
      contentLength: 0,
      choicesCount: 0,
      emptyReason: 'empty_http_body',
      responseLength: 0,
      responseExcerpt: '',
      hasReasoningContent: false,
      reasoningLength: 0,
    });
  });

  it('bascule vers un modèle de repli configuré quand le modèle principal échoue', async () => {
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 200 }))
      .mockResolvedValueOnce(
        jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  reply: 'Titre changé par le modèle de repli.',
                  operations: [{ op: 'title', title: 'Titre de secours' }],
                }),
              },
              finish_reason: 'stop',
            },
          ],
          provider: 'FallbackProvider',
        }),
      );
    const chat = makeReliableChat(llmFetch, {
      maxRetries: 0,
      fallbackModels: ['modele-secours'],
    });
    const logs: AiChatLogEntry[] = [];

    const result = await chat.chat(
      { message: 'Change le titre', draft: emptyDraft([draftRound()]) },
      { requestId: 'ai-fallback', logger: (entry) => logs.push(entry) },
    );

    expect(result.changed).toBe(true);
    expect(result.title).toBe('Titre de secours');
    expect(llmFetch).toHaveBeenCalledTimes(2);
    const firstBody = JSON.parse(
      String((llmFetch.mock.calls[0] as unknown as [string, RequestInit])[1].body),
    );
    const secondBody = JSON.parse(
      String((llmFetch.mock.calls[1] as unknown as [string, RequestInit])[1].body),
    );
    expect(firstBody.model).toBe('modele-principal');
    expect(secondBody.model).toBe('modele-secours');
    expect(
      logs.find((entry) => entry.event === 'ai_chat_result' && entry.code === 'applied')?.details,
    ).toMatchObject({ provider: 'FallbackProvider' });
  });
});


describe('Prompt chat IA — compatibilité QCM et mode écrit', () => {
  it('exige des manches cohérentes pour les deux modes de réponse', () => {
    expect(CHAT_SYSTEM_PROMPT).toMatch(/COMPATIBILITÉ QCM ET MODE ÉCRIT/);
    expect(CHAT_SYSTEM_PROMPT).toMatch(/exactement 4 options distinctes/i);
    expect(CHAT_SYSTEM_PROMPT).toMatch(/homogènes/i);
    expect(CHAT_SYSTEM_PROMPT).toMatch(/answerLabel/);
    expect(CHAT_SYSTEM_PROMPT).toMatch(/Une seule réponse doit être possible/i);
    expect(CHAT_SYSTEM_PROMPT).toMatch(/previewTitle\/previewArtist/);
    expect(CHAT_SYSTEM_PROMPT).toMatch(/position variée/i);
    expect(CHAT_SYSTEM_PROMPT).toMatch(/jamais systématiquement la première/i);
    expect(CHAT_SYSTEM_PROMPT).toMatch(/mélange ensuite uniformément/i);
    expect(CHAT_SYSTEM_PROMPT).toMatch(/remappe correctIndex/i);
    expect(CHAT_SYSTEM_PROMPT).toMatch(/AUCUN DOUBLON NI QUASI-DOUBLON/i);
    expect(CHAT_SYSTEM_PROMPT).toMatch(/Blue Bird/);
    expect(CHAT_SYSTEM_PROMPT).toMatch(/une seule fois/i);
    expect(CHAT_SYSTEM_PROMPT).toContain(
      "aucune proposition ne doit apparaître plus de 2 fois sur l'ensemble du quiz, jamais 3 fois ; privilégie des propositions uniques",
    );
  });
});

describe('AiQuizChat — mélange serveur des propositions QCM', () => {
  function makeShuffleChat(
    llmFetch: ReturnType<typeof vi.fn>,
    opts: {
      rng?: () => number;
      previewFetchMock?: ReturnType<typeof vi.fn>;
      imageResolver?: ImageResolver;
    } = {},
  ) {
    const previewService = new PreviewService({
      fetchFn: (opts.previewFetchMock ?? previewFetch({})) as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    return new AiQuizChat({
      rng: opts.rng ?? (() => 0),
      youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test-secret',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      imageResolver: opts.imageResolver,
      maxRetries: 0,
    });
  }

  it('mélange un ajout et un remplacement LLM en conservant answerLabel et les métadonnées preview', async () => {
    const previewFetchMock = previewFetch({
      itunes: [{ match: 'bohemian', track: itunesTrack() }],
    });
    const addFetch = vi.fn(async () =>
      llmReply({ reply: 'Ajouté.', operations: [{ op: 'add', rounds: [candidate()] }] }),
    );
    const added = await makeShuffleChat(addFetch, { previewFetchMock }).chat({
      message: 'Ajoute Bohemian Rhapsody',
      draft: emptyDraft(),
    });
    expect(added.rounds[0]).toMatchObject({
      options: ['We Will Rock You', "Don't Stop Me Now", 'Under Pressure', 'Bohemian Rhapsody'],
      correctIndex: 3,
      answerLabel: 'Queen — Bohemian Rhapsody',
      previewTitle: 'Bohemian Rhapsody',
      previewArtist: 'Queen',
    });
    expect(added.rounds[0]!.options[added.rounds[0]!.correctIndex]).toBe('Bohemian Rhapsody');
    expect(added.warnings).toEqual([]);

    const replaceFetch = vi.fn(async () =>
      llmReply({
        reply: 'Remplacée.',
        operations: [{ op: 'replace', index: 0, round: candidate() }],
      }),
    );
    const replaced = await makeShuffleChat(replaceFetch, { previewFetchMock }).chat({
      message: 'Remplace la manche',
      draft: emptyDraft([draftRound()]),
    });
    expect(replaced.rounds[0]).toMatchObject({
      options: ['We Will Rock You', "Don't Stop Me Now", 'Under Pressure', 'Bohemian Rhapsody'],
      correctIndex: 3,
      answerLabel: 'Queen — Bohemian Rhapsody',
      previewTitle: 'Bohemian Rhapsody',
      previewArtist: 'Queen',
    });
    expect(replaced.rounds[0]!.options[replaced.rounds[0]!.correctIndex]).toBe('Bohemian Rhapsody');
    expect(replaced.warnings).toEqual([]);
  });

  it('mélange un update avec options, remappe correctIndex et ne fausse pas les avertissements', async () => {
    const round = draftRound({
      previewTitle: 'La vie en rose',
      previewArtist: 'Édith Piaf',
      answerLabel: 'Édith Piaf — La vie en rose',
      options: ['La vie en rose', 'Non, je ne regrette rien', 'La Bohème', 'Sous le ciel de Paris'],
      correctIndex: 0,
    });
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: 'Options réordonnées.',
        operations: [
          {
            op: 'update',
            index: 0,
            patch: {
              options: ['Non, je ne regrette rien', 'La vie en rose', 'La Bohème', 'Sous le ciel de Paris'],
              correctIndex: 1,
            },
          },
        ],
      }),
    );
    const result = await makeShuffleChat(llmFetch).chat({
      message: 'Réordonne les options',
      draft: emptyDraft([round]),
    });
    expect(result.rounds[0]).toMatchObject({
      options: ['La vie en rose', 'La Bohème', 'Sous le ciel de Paris', 'Non, je ne regrette rien'],
      correctIndex: 0,
      answerLabel: 'Édith Piaf — La vie en rose',
    });
    expect(result.rounds[0]!.options[result.rounds[0]!.correctIndex]).toBe('La vie en rose');
    expect(result.warnings).toEqual([]);

    const mixedFetch = vi.fn(async () =>
      llmReply({
        reply: 'Format mélangé.',
        operations: [
          {
            op: 'update',
            index: 0,
            patch: {
              options: [
                'Queen — Bohemian Rhapsody',
                'We Will Rock You',
                "Don't Stop Me Now",
                'Under Pressure',
              ],
              correctIndex: 0,
            },
          },
        ],
      }),
    );
    const mixed = await makeShuffleChat(mixedFetch).chat({
      message: 'Remets le format avec artiste',
      draft: emptyDraft([draftRound()]),
    });
    expect(mixed.rounds[0]).toMatchObject({
      options: [
        'We Will Rock You',
        "Don't Stop Me Now",
        'Under Pressure',
        'Queen — Bohemian Rhapsody',
      ],
      correctIndex: 3,
      answerLabel: 'Queen — Bohemian Rhapsody',
    });
    expect(mixed.rounds[0]!.options[mixed.rounds[0]!.correctIndex]).toBe(
      'Queen — Bohemian Rhapsody',
    );
    expect(mixed.warnings).toEqual([
      expect.objectContaining({ code: 'option_format', operation: 'update' }),
    ]);
    expect(mixed.reply).toMatch(/Points à vérifier/);
  });

  it('ne mélange pas les options lors d’un update qui ne fournit pas options', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: 'Question reformulée.',
        operations: [{ op: 'update', index: 0, patch: { question: 'Quel est ce titre ?' } }],
      }),
    );
    const round = draftRound();
    const result = await makeShuffleChat(llmFetch, { rng: () => 0 }).chat({
      message: 'Reformule la question',
      draft: emptyDraft([round]),
    });
    expect(result.rounds[0]!.options).toEqual(round.options);
    expect(result.rounds[0]!.correctIndex).toBe(round.correctIndex);
    expect(result.rounds[0]!.question).toBe('Quel est ce titre ?');
  });

  it('mélange une manche image ajoutée par le chat', async () => {
    const imageFetch = vi.fn(async () =>
      new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      }),
    );
    const imageResolver = new ImageResolver({
      fetchFn: imageFetch as unknown as typeof fetch,
      lookupFn: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]),
    });
    const llmFetch = vi.fn(async () =>
      llmReply({
        reply: 'Ajoutée.',
        operations: [
          {
            op: 'add',
            rounds: [
              {
                title: 'Tour Eiffel',
                artist: 'Paris',
                question: 'Quel monument est représenté ?',
                options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
                correctIndex: 0,
                answerLabel: 'Paris — Tour Eiffel',
                imageUrl: 'https://images.test/eiffel.png',
              },
            ],
          },
        ],
      }),
    );
    const result = await makeShuffleChat(llmFetch, { imageResolver }).chat({
      message: 'Ajoute la Tour Eiffel en image',
      draft: emptyDraft(),
    });
    expect(result.rounds[0]).toMatchObject({
      options: ['Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur', 'Tour Eiffel'],
      correctIndex: 3,
      answerLabel: 'Paris — Tour Eiffel',
      image: 'https://images.test/eiffel.png',
    });
    expect(result.rounds[0]!.options[result.rounds[0]!.correctIndex]).toBe('Tour Eiffel');
  });
});
