import { describe, it, expect, vi } from 'vitest';
import {
  QuizGenerator,
  LLMGenerationError,
  NoRoundsGeneratedError,
  resolveAiGenerationConfig,
  previewMatchesCandidate,
  resolveGeneratedCandidate,
  parseReferenceSongInput,
  resolveReferenceSong,
  isReferenceSongCandidate,
  createAiQuizConsoleLogger,
  normalizeOptionsTitlesOnly,
  parseCandidateRound,
  parseLlmResponse,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_OPENAI_BASE_URL,
  AI_QUIZ_MAX_ROUNDS,
  AI_MAX_CANDIDATES,
  AI_GENERATION_TIMEOUT_MS,
  AI_GENERATION_TOTAL_BUDGET_MS,
  AI_LLM_MAX_PARALLEL_BATCHES,
  AI_CANDIDATE_RESOLUTION_CONCURRENCY,
  SYSTEM_PROMPT,
  IMAGE_SYSTEM_PROMPT,
  SONG_MODE_PROMPT,
  type QuizGenerationLogEntry,
} from './ai-quiz';
import { PreviewService } from './previews';
import { optionDuplicateKey } from './quiz-options';
import { ImageResolver } from './images';
import lornaItunesFixture from './fixtures/lorna-itunes-search.json';
import lornaDeezerFixture from './fixtures/lorna-deezer-search.json';
import deezerQuotaErrorFixture from './fixtures/deezer-quota-error.json';
import type { YouTubeValidator } from './youtube-availability';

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

function envelope(rounds: unknown[], title = 'Spécial Queen') {
  return { title, rounds };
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

function deezerTrack(overrides: Record<string, unknown> = {}) {
  return {
    id: 4091937401,
    title: 'Bohemian Rhapsody',
    artist: { name: 'Queen' },
    album: { title: 'A Night At The Opera', cover_medium: 'https://cdn-images.dzcdn.net/cover.jpg' },
    duration: 354,
    preview: 'https://cdnt-preview.dzcdn.net/api/1/track/abc.mp3?hdnea=exp=9999999999',
    ...overrides,
  };
}

function previewFetch(opts: {
  itunes?: unknown[];
  deezer?: unknown[];
  itunesStatus?: number;
  deezerStatus?: number;
} = {}) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('itunes.apple.com/search')) {
      if (opts.itunesStatus && opts.itunesStatus !== 200) return jsonResponse({}, opts.itunesStatus);
      return jsonResponse({ results: opts.itunes ?? [] });
    }
    if (url.includes('api.deezer.com/search')) {
      if (opts.deezerStatus && opts.deezerStatus !== 200) return jsonResponse({}, opts.deezerStatus);
      return jsonResponse({ data: opts.deezer ?? [] });
    }
    throw new Error(`URL inattendue : ${url}`);
  });
}

function makeGenerator(
  llmFetch: ReturnType<typeof vi.fn>,
  opts: {
    previews?: Parameters<typeof previewFetch>[0];
    youtubeSearch?: ((query: string) => Promise<Array<{ videoId: string; title: string }>>) | null;
    maxLlmCalls?: number;
    maxRetries?: number;
    timeoutMs?: number;
    generationBudgetMs?: number;
    imageResolver?: ImageResolver;
    youtubeValidator?: YouTubeValidator;
    logger?: (entry: QuizGenerationLogEntry) => void;
    rng?: () => number;
  } = {},
) {
  const previewService = new PreviewService({
    fetchFn: previewFetch(opts.previews) as unknown as typeof fetch,
    cacheTtlMs: 60_000,
    retryDelaysMs: [0],
    quotaRetryDelaysMs: [0, 0],
    deezerMinIntervalMs: 0,
  });
  return new QuizGenerator({
    rng: opts.rng ?? (() => 0.999999),
    youtubeValidator: opts.youtubeValidator ?? ACCEPT_YOUTUBE,
    apiKey: 'sk-test-secret',
    model: 'modele-test',
    baseUrl: 'https://llm.test/v1',
    fetchFn: llmFetch as unknown as typeof fetch,
    previewService,
    youtubeSearch: opts.youtubeSearch ?? null,
    maxLlmCalls: opts.maxLlmCalls,
    maxRetries: opts.maxRetries ?? 0,
    retryDelayMs: 0,
    timeoutMs: opts.timeoutMs ?? 5000,
    generationBudgetMs: opts.generationBudgetMs,
    imageResolver: opts.imageResolver,
    logger: opts.logger,
  });
}

function batchCandidate(i: number) {
  return candidate({
    title: `Titre ${i}`,
    artist: `Artiste ${i}`,
    options: [`Titre ${i}`, `Leurre A ${i}`, `Leurre B ${i}`, `Leurre C ${i}`],
    answerLabel: `Artiste ${i} — Titre ${i}`,
  });
}

function batchTrack(i: number) {
  return itunesTrack({
    trackId: 5000 + i,
    trackName: `Titre ${i}`,
    artistName: `Artiste ${i}`,
    previewUrl: `https://audio.test/${i}.m4a`,
  });
}

function cataloguePreviewFetch(indices: number[]) {
  const tracks = indices.map((i) => batchTrack(i));
  return vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('itunes.apple.com/search')) return jsonResponse({ results: tracks });
    if (url.includes('api.deezer.com/search')) return jsonResponse({ data: [] });
    throw new Error(`URL inattendue : ${url}`);
  });
}

function makeCatalogueGenerator(
  llmFetch: ReturnType<typeof vi.fn>,
  indices: number[],
  opts: {
    maxLlmCalls?: number;
    timeoutMs?: number;
    generationBudgetMs?: number;
    rng?: () => number;
    logger?: (entry: QuizGenerationLogEntry) => void;
  } = {},
) {
  const previewService = new PreviewService({
    fetchFn: cataloguePreviewFetch(indices) as unknown as typeof fetch,
    cacheTtlMs: 0,
    retryDelaysMs: [0, 0],
    quotaRetryDelaysMs: [0, 0],
    deezerMinIntervalMs: 0,
  });
  return new QuizGenerator({
    rng: opts.rng ?? (() => 0.999999),
    youtubeValidator: ACCEPT_YOUTUBE,
    apiKey: 'sk-test-secret',
    model: 'modele-test',
    baseUrl: 'https://llm.test/v1',
    fetchFn: llmFetch as unknown as typeof fetch,
    previewService,
    maxLlmCalls: opts.maxLlmCalls,
    maxRetries: 0,
    retryDelayMs: 0,
    timeoutMs: opts.timeoutMs ?? 5000,
    generationBudgetMs: opts.generationBudgetMs,
    logger: opts.logger,
  });
}

describe('resolveAiGenerationConfig', () => {
  it('est désactivée sans clé et applique les valeurs par défaut', () => {
    const config = resolveAiGenerationConfig({});
    expect(config).toEqual({
      enabled: false,
      apiKey: undefined,
      model: DEFAULT_OPENAI_MODEL,
      baseUrl: DEFAULT_OPENAI_BASE_URL,
      fallbackModels: [],
    });
  });

  it('lit clé/modèle/URL et normalise les espaces et slash final', () => {
    const config = resolveAiGenerationConfig({
      OPENAI_API_KEY: '  sk-abc  ',
      OPENAI_MODEL: '  gpt-4.1-mini ',
      OPENAI_BASE_URL: 'https://proxy.test/v1/',
    });
    expect(config).toEqual({
      enabled: true,
      apiKey: 'sk-abc',
      model: 'gpt-4.1-mini',
      baseUrl: 'https://proxy.test/v1',
      fallbackModels: [],
    });
  });

  it('lit les modèles de repli (liste ou singulier), déduplique et exclut le modèle principal', () => {
    const fromList = resolveAiGenerationConfig({
      OPENAI_API_KEY: 'sk-abc',
      OPENAI_MODEL: 'modele-principal',
      OPENAI_FALLBACK_MODELS: ' modele-secours , modele-principal, modele-tertiaire, modele-secours ',
    });
    expect(fromList.model).toBe('modele-principal');
    expect(fromList.fallbackModels).toEqual(['modele-secours', 'modele-tertiaire']);

    const fromSingular = resolveAiGenerationConfig({
      OPENAI_API_KEY: 'sk-abc',
      OPENAI_FALLBACK_MODEL: ' modele-secours ',
    });
    expect(fromSingular.fallbackModels).toEqual(['modele-secours']);
  });

  it('considère une clé vide comme absente', () => {
    expect(resolveAiGenerationConfig({ OPENAI_API_KEY: '   ' }).enabled).toBe(false);
  });
});

describe('previewMatchesCandidate', () => {
  it('accepte un titre dont tous les mots sont présents et un artiste compatible', () => {
    expect(
      previewMatchesCandidate(
        { title: 'Bohemian Rhapsody', artist: 'Queen' },
        { title: 'Bohemian Rhapsody (Remastered 2011)', artist: 'Queen' },
      ),
    ).toBe(true);
    expect(
      previewMatchesCandidate(
        { title: 'Bohemian Rhapsody', artist: 'The Beatles' },
        { title: 'Bohemian Rhapsody', artist: 'Beatles' },
      ),
    ).toBe(true);
  });

  it('rejette un titre ou un artiste différents', () => {
    expect(
      previewMatchesCandidate(
        { title: 'Bohemian Rhapsody', artist: 'Queen' },
        { title: 'We Are The Champions', artist: 'Queen' },
      ),
    ).toBe(false);
    expect(
      previewMatchesCandidate(
        { title: 'Bohemian Rhapsody', artist: 'Queen' },
        { title: 'Bohemian Rhapsody', artist: 'Karaoke Band' },
      ),
    ).toBe(false);
  });
});

describe('parseCandidateRound — cohérence des questions de catégorie (film, série, jeu…)', () => {
  const tenet = (overrides: Record<string, unknown> = {}) =>
    candidate({
      title: 'The Plan (Ludwig Göransson)',
      artist: 'Tenet',
      question: 'De quel film provient ce thème ?',
      options: ['Tenet', 'Dunkerque', 'Memento', 'Insomnia'],
      correctIndex: 0,
      answerLabel: 'Tenet — The Plan (Ludwig Göransson)',
      ...overrides,
    });

  it('accepte la candidature Tenet exacte et normalise title/artist inversés', () => {
    const result = parseCandidateRound(tenet());
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.candidate).toMatchObject({
      title: 'The Plan',
      artist: 'Ludwig Göransson',
      question: 'De quel film provient ce thème ?',
      options: ['Tenet', 'Dunkerque', 'Memento', 'Insomnia'],
      correctIndex: 0,
      answerLabel: 'Tenet — The Plan (Ludwig Göransson)',
    });
  });

  it('accepte les variantes cohérentes (sans compositeur, séparateur -, correctIndex différent, série, jeu)', () => {
    const withoutPerformer = parseCandidateRound(
      candidate({
        title: 'The Plan',
        artist: 'Ludwig Göransson',
        question: 'De quel film provient ce thème ?',
        options: ['Tenet', 'Dunkerque', 'Memento', 'Insomnia'],
        correctIndex: 0,
        answerLabel: 'Tenet — The Plan',
      }),
    );
    expect(withoutPerformer.success).toBe(true);

    const otherIndex = parseCandidateRound(
      tenet({
        options: ['Dunkerque', 'Memento', 'Tenet', 'Insomnia'],
        correctIndex: 2,
        answerLabel: 'Tenet - The Plan (Ludwig Göransson)',
      }),
    );
    expect(otherIndex.success).toBe(true);
    if (otherIndex.success) {
      expect(otherIndex.candidate).toMatchObject({
        title: 'The Plan',
        artist: 'Ludwig Göransson',
        correctIndex: 2,
      });
    }

    const series = parseCandidateRound(
      candidate({
        title: 'Succession Main Title (Nicholas Britell)',
        artist: 'Succession',
        question: 'De quelle série provient ce thème ?',
        options: ['Succession', 'The Crown', 'Mad Men', 'Breaking Bad'],
        correctIndex: 0,
        answerLabel: 'Succession — Succession Main Title (Nicholas Britell)',
      }),
    );
    expect(series.success).toBe(true);

    const game = parseCandidateRound(
      candidate({
        title: 'Megalovania (Toby Fox)',
        artist: 'Undertale',
        question: 'De quel jeu vidéo provient ce thème ?',
        options: ['Undertale', 'Minecraft', 'Halo', 'The Legend of Zelda'],
        correctIndex: 0,
        answerLabel: 'Undertale — Megalovania (Toby Fox)',
      }),
    );
    expect(game.success).toBe(true);
  });

  it('rejette toujours les candidatures réellement incohérentes', () => {
    const rejected = (payload: Record<string, unknown>) => {
      const result = parseCandidateRound(payload);
      expect(result.success).toBe(false);
    };

    // Question film avec des options qui restent des titres de morceaux.
    rejected(
      candidate({
        title: 'Halo Theme',
        artist: 'Halo',
        question: 'De quel jeu vidéo provient ce thème ?',
        options: ['Halo Theme', 'Mass Effect Theme', 'Elder Scrolls Theme', 'Uncharted Theme'],
        correctIndex: 0,
        answerLabel: 'Halo — Halo Theme',
      }),
    );
    // Bonne proposition incohérente avec answerLabel (Dunkerque vs Tenet).
    rejected(
      tenet({
        options: ['Autre Film', 'Dunkerque', 'Memento', 'Insomnia'],
        correctIndex: 1,
      }),
    );
    // AnswerLabel ne contient pas le titre du morceau.
    rejected(tenet({ answerLabel: 'Tenet — Autre Morceau' }));
    // Format « Œuvre — Morceau » interdit dans les options.
    rejected(
      tenet({
        options: ['Tenet — The Plan', 'Dunkerque', 'Memento', 'Insomnia'],
      }),
    );
    // La bonne proposition égale le titre du morceau au lieu du film.
    rejected(
      tenet({
        title: 'The Plan',
        artist: 'Ludwig Göransson',
        options: ['The Plan', 'Dunkerque', 'Memento', 'Insomnia'],
        answerLabel: 'Tenet — The Plan',
      }),
    );
  });
});

describe('parseLlmResponse', () => {
  it('extrait le JSON même entouré de balises de code', () => {
    const content = '```json\n' + JSON.stringify(envelope([candidate()])) + '\n```';
    const parsed = parseLlmResponse(content);
    expect(parsed.title).toBe('Spécial Queen');
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0].kind).toBe('candidate');
  });

  it('rejette un JSON invalide ou un schéma hors contrat', () => {
    expect(() => parseLlmResponse('pas du json')).toThrow(LLMGenerationError);
    expect(() => parseLlmResponse(JSON.stringify({ title: 'x' }))).toThrow(LLMGenerationError);
    expect(() =>
      parseLlmResponse(JSON.stringify({ ...envelope([candidate()]), extra: true })),
    ).toThrow(LLMGenerationError);
  });

  it('écarte les manches invalides sans faire échouer toute la réponse', () => {
    const parsed = parseLlmResponse(
      JSON.stringify(
        envelope([
          candidate({ options: ['A', 'A', 'B', 'C'] }),
          candidate({ correctIndex: 7 }),
          candidate({ title: 'Bohemian Rhapsody', answerLabel: 'Autre chose' }),
          candidate({ title: 'Under Pressure', options: ['Under Pressure', 'A', 'B', 'C'], answerLabel: 'Queen — Under Pressure' }),
          candidate({ extra: 'champ interdit' }),
        ]),
      ),
    );
    expect(parsed.entries.map((e) => e.kind)).toEqual(['invalid', 'invalid', 'invalid', 'candidate', 'invalid']);
  });
});

describe('QuizGenerator — résolution des extraits', () => {
  it('privilégie les extraits officiels et n appelle jamais la recherche YouTube', async () => {
    const llmFetch = vi.fn(async () => llmReply(envelope([candidate()])));
    const youtubeSearch = vi.fn(async () => []);
    const generator = makeGenerator(llmFetch, {
      previews: { itunes: [itunesTrack()] },
      youtubeSearch,
    });

    const result = await generator.generate({ theme: 'Années 70', count: 1, durationSeconds: 25 });

    expect(result.title).toBe('Spécial Queen');
    expect(result.count).toBe(1);
    expect(result.sources).toEqual({ preview: 1, youtube: 0 });
    expect(result.skipped).toEqual([]);
    expect(youtubeSearch).not.toHaveBeenCalled();
    const round = result.rounds[0];
    expect(round).toMatchObject({
      youtube: '',
      audioSource: 'preview',
      previewProvider: 'itunes',
      previewProviderId: '111',
      previewUrl: 'https://audio-ssl.itunes.apple.com/preview.m4a',
      artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/abc/300x300bb.jpg',
      previewTitle: 'Bohemian Rhapsody',
      previewArtist: 'Queen',
      durationSeconds: 25,
      correctIndex: 0,
      answerLabel: 'Queen — Bohemian Rhapsody',
    });
    expect(round.options).toEqual([
      'Bohemian Rhapsody',
      'We Will Rock You',
      "Don't Stop Me Now",
      'Under Pressure',
    ]);
    expect(new Set(round.options).size).toBe(4);

    // Requête LLM : endpoint, modèle, clé en en-tête, thème fourni comme donnée.
    expect(llmFetch).toHaveBeenCalledTimes(1);
    const [url, init] = llmFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://llm.test/v1/chat/completions');
    expect(init.headers).toMatchObject({ authorization: 'Bearer sk-test-secret' });
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('modele-test');
    expect(body.messages[0].role).toBe('system');
    expect(body.messages[0].content).toMatch(/UNIQUEMENT un sujet de quiz/i);
    expect(body.messages[0].content).toMatch(/titres de morceaux seuls/i);
    expect(body.messages[0].content).toMatch(/SANS nom d'artiste/i);
    expect(body.messages[0].content).toMatch(/intitulé complet/i);
    expect(body.messages[0].content).toContain("Tron : L'héritage");
    expect(body.messages[0].content).toMatch(/L'héritage.*seul/i);
    expect(body.messages[0].content).toContain('X-Files : Aux frontières du réel');
    expect(body.messages[0].content).toMatch(/Aux frontières du réel.*seul/i);
    expect(body.messages[0].content).toMatch(/jamais la partie située après/i);
    expect(body.messages[0].content).toMatch(/PROPOSITIONS DISTINCTES SANS AMBIGUÏTÉ DE FRANCHISE/);
    expect(body.messages[0].content).toMatch(/« Tron » et « Tron : L'héritage »/);
    expect(body.messages[0].content).toMatch(/« Star Wars » et « Star Wars, épisode V : L'Empire contre-attaque »/);
    expect(body.messages[0].content).toMatch(/une seule proposition de cette franchise/i);
    expect(body.messages[1].content).toContain('Années 70');
    expect(body.messages[1].content).toContain('"mode":"theme"');
  });

  it('résout un thème de film dont les métadonnées LLM sont inversées (Tenet / The Plan) et conserve le QCM film', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply(
        envelope([
          candidate({
            title: 'The Plan (Ludwig Göransson)',
            artist: 'Tenet',
            question: 'De quel film provient ce thème ?',
            options: ['Tenet', 'Dunkerque', 'Memento', 'Insomnia'],
            correctIndex: 0,
            answerLabel: 'Tenet — The Plan (Ludwig Göransson)',
          }),
        ]),
      ),
    );
    const generator = makeGenerator(llmFetch, {
      previews: {
        itunes: [
          itunesTrack({
            trackId: 777,
            trackName: 'The Plan',
            artistName: 'Ludwig Göransson',
            previewUrl: 'https://audio.test/tenet.m4a',
          }),
        ],
      },
    });

    const result = await generator.generate({ theme: 'Films', count: 1 });
    expect(result.rounds[0]).toMatchObject({
      audioSource: 'preview',
      previewProvider: 'itunes',
      previewProviderId: '777',
      previewTitle: 'The Plan',
      previewArtist: 'Ludwig Göransson',
      previewUrl: 'https://audio.test/tenet.m4a',
      question: 'De quel film provient ce thème ?',
      options: ['Tenet', 'Dunkerque', 'Memento', 'Insomnia'],
      correctIndex: 0,
      answerLabel: 'Tenet — The Plan (Ludwig Göransson)',
    });
    const body = JSON.parse(String((llmFetch.mock.calls[0] as any)[1].body));
    expect(String(body.messages[0].content)).toContain('Tenet — The Plan (Ludwig Göransson)');
  });

  it('normalise en titres seuls homogènes une bonne proposition préfixée par l’artiste', async () => {
    for (const prefixedCorrect of [
      'Queen — Bohemian Rhapsody',
      'Queen - Bohemian Rhapsody',
    ]) {
      const llmFetch = vi.fn(async () =>
        llmReply(
          envelope([
            candidate({
              options: [prefixedCorrect, 'We Will Rock You', "Don't Stop Me Now", 'Under Pressure'],
            }),
          ]),
        ),
      );
      const generator = makeGenerator(llmFetch, { previews: { itunes: [itunesTrack()] } });

      const result = await generator.generate({ theme: 'Queen', count: 1 });
      const round = result.rounds[0];
      expect(round.options).toEqual([
        'Bohemian Rhapsody',
        'We Will Rock You',
        "Don't Stop Me Now",
        'Under Pressure',
      ]);
      expect(round.options.some((option) => option.includes('Queen'))).toBe(false);
      expect(round.correctIndex).toBe(0);
      expect(round.answerLabel).toBe('Queen — Bohemian Rhapsody');
      // Les métadonnées de l'extrait officiel restent intactes.
      expect(round.previewTitle).toBe('Bohemian Rhapsody');
      expect(round.previewArtist).toBe('Queen');
      expect(round.previewUrl).toBe('https://audio-ssl.itunes.apple.com/preview.m4a');
    }
  });

  it('ne réduit jamais un titre d’œuvre complet à son sous-titre quand l’artiste vaut ce titre complet', () => {
    const options = [
      "Star Wars, épisode V : L'Empire contre-attaque",
      'Star Wars, épisode IV : Un nouvel espoir',
      'Star Wars, épisode VI : Le Retour du Jedi',
      'Rogue One: A Star Wars Story',
    ];
    expect(
      normalizeOptionsTitlesOnly(options, ["Star Wars, épisode V : L'Empire contre-attaque"]),
    ).toEqual(options);
    // Le retrait légitime d'un vrai préfixe « Artiste — Titre » reste actif.
    expect(normalizeOptionsTitlesOnly(['Édith Piaf — La vie en rose'], ['Édith Piaf'])).toEqual([
      'La vie en rose',
    ]);
  });

  it('bascule sur Deezer quand iTunes ne renvoie rien', async () => {
    const llmFetch = vi.fn(async () => llmReply(envelope([candidate()])));
    const previews = previewFetch({ itunes: [], deezer: [deezerTrack()] });
    const previewService = new PreviewService({ fetchFn: previews as unknown as typeof fetch });
    const generator = new QuizGenerator({
      rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test',
      previewService,
      fetchFn: llmFetch as unknown as typeof fetch,
      maxRetries: 0,
    });

    const result = await generator.generate({ theme: 'Queen', count: 1 });
    expect(result.rounds[0]).toMatchObject({
      audioSource: 'preview',
      previewProvider: 'deezer',
      previewProviderId: '4091937401',
      previewUrl: 'https://cdnt-preview.dzcdn.net/api/1/track/abc.mp3?hdnea=exp=9999999999',
      artworkUrl: 'https://cdn-images.dzcdn.net/cover.jpg',
    });
    expect(previews.mock.calls.some(([u]) => String(u).includes('api.deezer.com/search'))).toBe(true);
  });

  it('ne retient pas un extrait officiel dont le titre/artiste ne correspond pas', async () => {
    const llmFetch = vi.fn(async () => llmReply(envelope([candidate()])));
    const youtubeSearch = vi.fn(async () => [{ videoId: 'fJ9rUzIMcZQ', title: 'Queen - Bohemian Rhapsody (Official Video)' }]);
    const generator = makeGenerator(llmFetch, {
      previews: { itunes: [itunesTrack({ trackName: 'Autre chanson', artistName: 'Queen' })] },
      youtubeSearch,
    });

    const result = await generator.generate({ theme: 'Queen', count: 1 });
    expect(youtubeSearch).toHaveBeenCalledTimes(1);
    expect(result.rounds[0]).toMatchObject({
      audioSource: 'youtube',
      youtube: 'fJ9rUzIMcZQ',
      answerLabel: 'Queen — Bohemian Rhapsody',
    });
    expect(result.sources).toEqual({ preview: 0, youtube: 1 });
  });

  it('replie sur YouTube seulement sans extrait officiel et choisit une vidéo correspondante non dérivée', async () => {
    const llmFetch = vi.fn(async () => llmReply(envelope([candidate()])));
    const youtubeSearch = vi.fn(async () => [
      { videoId: 'aaaaaaaaaaa', title: 'Queen - Bohemian Rhapsody (Karaoke Version)' },
      { videoId: 'bad', title: 'Queen - Bohemian Rhapsody' },
      { videoId: 'bbbbbbbbbbb', title: 'Autre titre totalement différent' },
      { videoId: 'fJ9rUzIMcZQ', title: 'Queen - Bohemian Rhapsody (Official Video)' },
    ]);
    const generator = makeGenerator(llmFetch, { previews: {}, youtubeSearch });

    const result = await generator.generate({ theme: 'Queen', count: 1, mode: 'song' });
    expect(youtubeSearch).toHaveBeenCalledWith('Queen Bohemian Rhapsody');
    const round = result.rounds[0];
    expect(round).toMatchObject({
      youtube: 'fJ9rUzIMcZQ',
      audioSource: 'youtube',
      durationSeconds: 20,
      correctIndex: 0,
    });
    expect(round.previewProvider).toBeUndefined();
    expect(round.previewUrl).toBeUndefined();
  });

  it('essaie les vidéos YouTube suivantes quand la première est refusée (sans audio)', async () => {
    const llmFetch = vi.fn(async () => llmReply(envelope([candidate()])));
    const youtubeSearch = vi.fn(async () => [
      { videoId: 'fJ9rUzIMcZQ', title: 'Queen - Bohemian Rhapsody (Official Video)' },
      { videoId: 'djV11Xbc914', title: 'Queen - Bohemian Rhapsody (Live)' },
    ]);
    const validate = vi.fn(async (videoId: string) => (
      videoId === 'fJ9rUzIMcZQ'
        ? { videoId, ok: false, verified: true, code: 'no_audio' as const, message: 'Aucune piste audio.' }
        : { videoId, ok: true, verified: true, code: 'ok' as const, message: 'OK' }
    ));
    const generator = makeGenerator(llmFetch, {
      previews: {},
      youtubeSearch,
      youtubeValidator: { validate },
    });
    const result = await generator.generate({ theme: 'Queen', count: 1 });
    expect(result.rounds[0]).toMatchObject({ youtube: 'djV11Xbc914', audioSource: 'youtube' });
    expect(validate).toHaveBeenCalledTimes(2);
  });

  it('écarte une vidéo YouTube refusée ou non vérifiable avec la raison youtube_unavailable', async () => {
    const llmFetch = vi.fn(async () => llmReply(envelope([candidate()])));
    const youtubeSearch = vi.fn(async () => [
      { videoId: 'fJ9rUzIMcZQ', title: 'Queen - Bohemian Rhapsody (Official Video)' },
    ]);
    const validate = vi.fn(async (videoId: string) => ({
      videoId,
      ok: false,
      verified: false,
      code: 'unverifiable' as const,
      message: 'Impossible de confirmer la piste audio.',
    }));
    const generator = makeGenerator(llmFetch, {
      previews: {},
      youtubeSearch,
      youtubeValidator: { validate },
    });
    try {
      await generator.generate({ theme: 'Queen', count: 1 });
      expect.unreachable('aurait dû échouer sans manche vérifiée');
    } catch (err) {
      expect(err).toBeInstanceOf(NoRoundsGeneratedError);
      expect((err as NoRoundsGeneratedError).skipped[0]).toMatchObject({
        reason: 'youtube_unavailable',
        detail: 'Impossible de confirmer la piste audio.',
      });
    }
  });

  it('écarte un morceau sans source audio fiable et ne produit jamais de manche vide', async () => {
    const llmFetch = vi.fn(async () => llmReply(envelope([candidate()])));
    const youtubeSearch = vi.fn(async () => [{ videoId: 'bbbbbbbbbbb', title: 'Autre titre' }]);
    const generator = makeGenerator(llmFetch, { previews: {}, youtubeSearch });
    await expect(generator.generate({ theme: 'Inconnu', count: 1 })).rejects.toMatchObject({
      name: 'NoRoundsGeneratedError',
      skipped: expect.arrayContaining([
        expect.objectContaining({
          title: 'Bohemian Rhapsody',
          reason: 'no_audio_source',
        }),
      ]),
    });
  });

  it('marque youtube_failed quand la recherche YouTube échoue puis écarte le morceau', async () => {
    const llmFetch = vi.fn(async () => llmReply(envelope([candidate()])));
    const youtubeSearch = vi.fn(async () => {
      throw new Error('quota');
    });
    const generator = makeGenerator(llmFetch, { previews: {}, youtubeSearch });
    await expect(generator.generate({ theme: 'Queen', count: 1 })).rejects.toBeInstanceOf(
      NoRoundsGeneratedError,
    );
    try {
      await generator.generate({ theme: 'Queen', count: 1 });
    } catch (err) {
      expect((err as NoRoundsGeneratedError).skipped[0].reason).toBe('youtube_failed');
    }
  });

  it('écarte les doublons de titre/artiste et les identifiants fournisseur déjà retenus', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply(
        envelope([
          candidate(),
          // Même morceau avec une casse/accents différents.
          candidate({ title: 'BOHEMIAN RHAPSODY', artist: 'queen' }),
          // Même identifiant iTunes résolu sous un autre intitulé côté LLM.
          candidate({
            title: 'Bohemian Rhapsody',
            artist: 'Queen Tribute',
            options: ['Bohemian Rhapsody', 'A', 'B', 'C'],
            answerLabel: 'Queen Tribute — Bohemian Rhapsody',
          }),
        ]),
      ),
    );
    const generator = makeGenerator(llmFetch, {
      previews: { itunes: [itunesTrack()] },
      maxLlmCalls: 1,
    });
    const result = await generator.generate({ theme: 'Queen', count: 3 });
    expect(result.rounds).toHaveLength(1);
    expect(result.skipped.map((s) => s.reason)).toEqual(['duplicate', 'duplicate']);
  });

  it('écarte les QCM dont la bonne réponse ne correspond pas au titre ou devient dupliquée après résolution', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply(
        envelope([
          candidate({ options: ['Autre titre', 'A', 'B', 'C'], correctIndex: 0 }),
          // Le libellé canonique résolu « Queen — Bohemian Rhapsody » duplique un leurre.
          candidate({ options: ['Bohemian Rhapsody', 'Queen — Bohemian Rhapsody', 'C', 'D'], correctIndex: 0 }),
        ]),
      ),
    );
    const generator = makeGenerator(llmFetch, {
      previews: { itunes: [itunesTrack()] },
      maxLlmCalls: 1,
    });
    await expect(generator.generate({ theme: 'Queen', count: 1 })).rejects.toMatchObject({
      name: 'NoRoundsGeneratedError',
      skipped: expect.arrayContaining([
        expect.objectContaining({ reason: 'invalid_llm_round' }),
      ]),
    });
  });
});

describe('QuizGenerator — dédoublonnage et remplacement borné', () => {
  it('remplit avec les candidats de réserve puis effectue au plus un appel de remplacement', async () => {
    const first = envelope([
      candidate({ title: 'Inconnu Un', artist: 'Nobody', options: ['Inconnu Un', 'A', 'B', 'C'], answerLabel: 'Nobody — Inconnu Un' }),
      candidate({ title: 'Inconnu Deux', artist: 'Nobody', options: ['Inconnu Deux', 'A', 'B', 'C'], answerLabel: 'Nobody — Inconnu Deux' }),
    ]);
    const second = envelope([candidate()]);
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(llmReply(first))
      .mockResolvedValueOnce(llmReply(second))
      .mockResolvedValue(llmReply(envelope([candidate({ title: 'Jamais utilisé', artist: 'X', options: ['Jamais utilisé', 'A', 'B', 'C'], answerLabel: 'X — Jamais utilisé' })])));

    const generator = makeGenerator(llmFetch, {
      previews: { itunes: [itunesTrack()] },
      maxLlmCalls: 2,
    });
    const result = await generator.generate({ theme: 'Mix', count: 1 });
    expect(llmFetch).toHaveBeenCalledTimes(2);
    expect(result.rounds).toHaveLength(1);
    // Le second appel évite les morceaux déjà proposés et demande moins de candidats.
    const secondBody = JSON.parse(String((llmFetch.mock.calls[1] as unknown as [string, RequestInit])[1].body));
    expect(secondBody.messages[1].content).toContain('Inconnu Un');
    expect(secondBody.messages[1].content).toContain('Inconnu Deux');
    expect(secondBody.messages[1].content).toContain('Propose 3 candidats');
  });

  it('ne dépasse pas maxLlmCalls même si le nombre demandé n est pas atteint', async () => {
    const failed = envelope([
      candidate({ title: 'Inconnu', artist: 'Nobody', options: ['Inconnu', 'A', 'B', 'C'], answerLabel: 'Nobody — Inconnu' }),
    ]);
    const llmFetch = vi.fn(async () => llmReply(failed));
    const generator = makeGenerator(llmFetch, { previews: {}, maxLlmCalls: 2 });
    await expect(generator.generate({ theme: 'Mix', count: 5 })).rejects.toBeInstanceOf(
      NoRoundsGeneratedError,
    );
    expect(llmFetch).toHaveBeenCalledTimes(2);
  });

  it('conserve les manches déjà résolues si le remplacement LLM échoue', async () => {
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(
        llmReply(
          envelope([
            candidate(),
            candidate({
              title: 'Inconnu',
              artist: 'Nobody',
              options: ['Inconnu', 'A', 'B', 'C'],
              answerLabel: 'Nobody — Inconnu',
            }),
          ]),
        ),
      )
      .mockResolvedValueOnce(jsonResponse({ error: 'boom' }, 500));
    const generator = makeGenerator(llmFetch, {
      previews: { itunes: [itunesTrack()] },
      maxLlmCalls: 2,
    });
    const result = await generator.generate({ theme: 'Queen', count: 2 });
    expect(result.rounds).toHaveLength(1);
    expect(result.requestedCount).toBe(2);
    expect(llmFetch).toHaveBeenCalledTimes(2);
  });
});

describe('QuizGenerator — génération de 20 à 100 manches par lots', () => {
  it('expose une limite de 100 manches et des lots LLM bornés', () => {
    expect(AI_QUIZ_MAX_ROUNDS).toBe(100);
    expect(AI_MAX_CANDIDATES).toBe(15);
    expect(AI_GENERATION_TIMEOUT_MS).toBe(60_000);
    expect(AI_GENERATION_TOTAL_BUDGET_MS).toBe(180_000);
    expect(AI_LLM_MAX_PARALLEL_BATCHES).toBe(3);
  });

  it('génère 30 manches en vagues parallèles avec avoid complet et déduplication', async () => {
    const allIndices = Array.from({ length: 34 }, (_, idx) => idx + 1);
    const firstBatch = [
      ...Array.from({ length: 13 }, (_, idx) => batchCandidate(idx + 1)),
      candidate({
        title: 'Inconnu 14',
        artist: 'Artiste 14',
        options: ['Inconnu 14', 'Leurre 14 A', 'Leurre 14 B', 'Leurre 14 C'],
        answerLabel: 'Artiste 14 — Inconnu 14',
      }),
      candidate({
        title: 'Inconnu 15',
        artist: 'Artiste 15',
        options: ['Inconnu 15', 'Leurre 15 A', 'Leurre 15 B', 'Leurre 15 C'],
        answerLabel: 'Artiste 15 — Inconnu 15',
      }),
    ];
    const secondBatch = Array.from({ length: 15 }, (_, idx) => batchCandidate(idx + 16));
    const thirdBatch = Array.from({ length: 4 }, (_, idx) => batchCandidate(idx + 31));
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(llmReply(envelope(firstBatch, 'Grand quiz')))
      .mockResolvedValueOnce(llmReply(envelope(secondBatch, 'Grand quiz')))
      .mockResolvedValueOnce(llmReply(envelope(thirdBatch, 'Grand quiz')));
    const generator = makeCatalogueGenerator(llmFetch, allIndices);

    const result = await generator.generate({ theme: 'Mix', count: 30 });

    expect(llmFetch).toHaveBeenCalledTimes(3);
    expect(result.requestedCount).toBe(30);
    expect(result.count).toBe(30);
    expect(result.rounds).toHaveLength(30);
    expect(result.sources).toEqual({ preview: 30, youtube: 0 });
    expect(result.skipped.map((s) => s.reason)).toEqual(['no_audio_source', 'no_audio_source']);
    expect(new Set(result.rounds.map((r) => r.answerLabel)).size).toBe(30);

    const prompts = llmFetch.mock.calls.map((call) =>
      String(JSON.parse(String((call as unknown as [string, RequestInit])[1].body)).messages[1].content),
    );
    expect(prompts[0]).toContain('Il reste 30 manches');
    expect(prompts[0]).toContain('Propose 15 candidats');
    expect(prompts[1]).toContain('Il reste 30 manches');
    expect(prompts[1]).toContain('Propose 15 candidats');
    expect(prompts[2]).toContain('Il reste 2 manches');
    expect(prompts[2]).toContain('Propose 4 candidats');
    // Tous les morceaux déjà tentés (lots parallèles fusionnés) figurent dans avoid.
    expect(prompts[2]).toContain('Artiste 30 — Titre 30');
    expect(prompts[2]).toContain('Artiste 1 — Titre 1');
    expect(prompts[2]).toContain('Artiste 14 — Inconnu 14');
  });

  it('génère 100 manches en lots successifs avec avoid complet, déduplication et marge', async () => {
    const allIndices = Array.from({ length: 115 }, (_, idx) => idx + 1);
    const batches = [1, 16, 31, 46, 61, 76].map((from) =>
      Array.from({ length: 15 }, (_, idx) => batchCandidate(from + idx)),
    );
    const lastBatch = [
      batchCandidate(1),
      ...Array.from({ length: 11 }, (_, idx) => batchCandidate(idx + 91)),
    ];
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(llmReply(envelope(batches[0], 'Quiz 100')))
      .mockResolvedValueOnce(llmReply(envelope(batches[1], 'Quiz 100')))
      .mockResolvedValueOnce(llmReply(envelope(batches[2], 'Quiz 100')))
      .mockResolvedValueOnce(llmReply(envelope(batches[3], 'Quiz 100')))
      .mockResolvedValueOnce(llmReply(envelope(batches[4], 'Quiz 100')))
      .mockResolvedValueOnce(llmReply(envelope(batches[5], 'Quiz 100')))
      .mockResolvedValueOnce(llmReply(envelope(lastBatch, 'Quiz 100')));
    const generator = makeCatalogueGenerator(llmFetch, allIndices);

    const result = await generator.generate({ theme: 'Mix', count: 100 });

    expect(llmFetch).toHaveBeenCalledTimes(7);
    expect(result.requestedCount).toBe(100);
    expect(result.count).toBe(100);
    expect(result.rounds).toHaveLength(100);
    expect(result.sources).toEqual({ preview: 100, youtube: 0 });
    expect(result.skipped.map((s) => s.reason)).toEqual(['duplicate']);
    expect(new Set(result.rounds.map((r) => r.answerLabel)).size).toBe(100);

    const prompts = llmFetch.mock.calls.map((call) =>
      String(JSON.parse(String((call as unknown as [string, RequestInit])[1].body)).messages[1].content),
    );
    expect(prompts[0]).toContain('Il reste 100 manches');
    expect(prompts[0]).toContain('Propose 15 candidats');
    expect(prompts[1]).toContain('Il reste 100 manches');
    expect(prompts[1]).toContain('Propose 15 candidats');
    expect(prompts[2]).toContain('Il reste 100 manches');
    expect(prompts[2]).toContain('Propose 15 candidats');
    expect(prompts[3]).toContain('Il reste 55 manches');
    expect(prompts[3]).toContain('Propose 15 candidats');
    expect(prompts[3]).toContain('Artiste 45 — Titre 45');
    expect(prompts[3]).toContain('Artiste 1 — Titre 1');
    expect(prompts[4]).toContain('Il reste 55 manches');
    expect(prompts[5]).toContain('Il reste 55 manches');
    expect(prompts[5]).toContain('Propose 15 candidats');
    // Dernier lot : 10 manches manquantes + marge de 2 candidats.
    expect(prompts[6]).toContain('Il reste 10 manches');
    expect(prompts[6]).toContain('Propose 12 candidats');
    expect(prompts[6]).toContain('Artiste 90 — Titre 90');
    expect(prompts[6]).toContain('Artiste 1 — Titre 1');
    for (const prompt of prompts) {
      const match = prompt.match(/Propose (\d+) candidats/);
      expect(match).not.toBeNull();
      expect(Number(match![1])).toBeLessThanOrEqual(AI_MAX_CANDIDATES);
    }
  });

  it('conserve les manches déjà résolues si un lot ultérieur dépasse le timeout à 100 manches', async () => {
    const allIndices = Array.from({ length: 115 }, (_, idx) => idx + 1);
    const batch = (from: number) =>
      Array.from({ length: 15 }, (_, idx) => batchCandidate(from + idx));
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(llmReply(envelope(batch(1), 'Quiz 100')))
      .mockResolvedValueOnce(llmReply(envelope(batch(16), 'Quiz 100')))
      .mockResolvedValueOnce(llmReply(envelope(batch(31), 'Quiz 100')))
      .mockResolvedValueOnce(llmReply(envelope(batch(46), 'Quiz 100')))
      .mockResolvedValueOnce(llmReply(envelope(batch(61), 'Quiz 100')))
      .mockResolvedValueOnce(llmReply(envelope(batch(76), 'Quiz 100')))
      .mockImplementationOnce(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          }),
      );
    const generator = makeCatalogueGenerator(llmFetch, allIndices, { timeoutMs: 20 });

    const result = await generator.generate({ theme: 'Mix', count: 100 });

    expect(llmFetch).toHaveBeenCalledTimes(7);
    expect(result.requestedCount).toBe(100);
    expect(result.count).toBe(90);
    expect(result.rounds).toHaveLength(90);
  });

  it('génère 20 manches en deux lots et s arrête dès que le compte est atteint', async () => {
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(
        llmReply(envelope(Array.from({ length: 15 }, (_, idx) => batchCandidate(idx + 1)))),
      )
      .mockResolvedValueOnce(
        llmReply(envelope(Array.from({ length: 5 }, (_, idx) => batchCandidate(idx + 16)))),
      )
      .mockResolvedValue(llmReply(envelope([batchCandidate(99)])));
    const generator = makeCatalogueGenerator(
      llmFetch,
      Array.from({ length: 20 }, (_, idx) => idx + 1),
    );

    const result = await generator.generate({ theme: 'Mix', count: 20 });
    expect(llmFetch).toHaveBeenCalledTimes(2);
    expect(result.requestedCount).toBe(20);
    expect(result.count).toBe(20);
    expect(result.rounds).toHaveLength(20);
  });

  it('dédoublonne un morceau réapparu dans un lot ultérieur', async () => {
    const a = batchCandidate(1);
    const b = batchCandidate(2);
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(llmReply(envelope([a])))
      .mockResolvedValueOnce(llmReply(envelope([a, b])));
    const generator = makeCatalogueGenerator(llmFetch, [1, 2], { maxLlmCalls: 2 });

    const result = await generator.generate({ theme: 'Mix', count: 2 });
    expect(result.rounds.map((r) => r.answerLabel)).toEqual([
      'Artiste 1 — Titre 1',
      'Artiste 2 — Titre 2',
    ]);
    expect(result.skipped).toEqual([
      expect.objectContaining({ title: 'Titre 1', reason: 'duplicate' }),
    ]);
    const secondPrompt = String(
      JSON.parse(String((llmFetch.mock.calls[1] as unknown as [string, RequestInit])[1].body))
        .messages[1].content,
    );
    expect(secondPrompt).toContain('Artiste 1 — Titre 1');
  });

  it('borne le nombre d appels par défaut selon le nombre demandé', async () => {
    const unknown = candidate({
      title: 'Inconnu',
      artist: 'Nobody',
      options: ['Inconnu', 'A', 'B', 'C'],
      answerLabel: 'Nobody — Inconnu',
    });
    for (const [count, expectedCalls] of [
      [10, 6],
      [15, 6],
      [20, 7],
      [30, 7],
      [40, 8],
      [45, 8],
      [50, 9],
      [60, 9],
      [75, 10],
      [90, 11],
      [100, 12],
    ] as const) {
      const llmFetch = vi.fn(async () => llmReply(envelope([unknown])));
      const generator = makeGenerator(llmFetch, { previews: {}, maxLlmCalls: undefined });
      await expect(generator.generate({ theme: 'Mix', count })).rejects.toBeInstanceOf(
        NoRoundsGeneratedError,
      );
      expect(llmFetch).toHaveBeenCalledTimes(expectedCalls);
    }
  });

  it('respecte une borne explicite d appels LLM même pour 100 manches', async () => {
    const unknown = candidate({
      title: 'Inconnu',
      artist: 'Nobody',
      options: ['Inconnu', 'A', 'B', 'C'],
      answerLabel: 'Nobody — Inconnu',
    });
    const llmFetch = vi.fn(async () => llmReply(envelope([unknown])));
    const generator = makeGenerator(llmFetch, { previews: {}, maxLlmCalls: 2 });
    await expect(generator.generate({ theme: 'Mix', count: 100 })).rejects.toBeInstanceOf(
      NoRoundsGeneratedError,
    );
    expect(llmFetch).toHaveBeenCalledTimes(2);
  });
});

describe('QuizGenerator — appels LLM bornés et erreurs contrôlées', () => {
  it('rejette un JSON invalide par LLMGenerationError', async () => {
    const llmFetch = vi.fn(async () => rawLlmReply('oups pas du json'));
    const generator = makeGenerator(llmFetch, { previews: {} });
    await expect(generator.generate({ theme: 'Test', count: 1 })).rejects.toBeInstanceOf(
      LLMGenerationError,
    );
  });

  it('réessaie une erreur 429 puis réussit', async () => {
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: 'rate limit' }, 429))
      .mockResolvedValueOnce(llmReply(envelope([candidate()])));
    const generator = makeGenerator(llmFetch, {
      previews: { itunes: [itunesTrack()] },
      maxRetries: 1,
      maxLlmCalls: 1,
    });
    const result = await generator.generate({ theme: 'Queen', count: 1 });
    expect(result.rounds).toHaveLength(1);
    expect(llmFetch).toHaveBeenCalledTimes(2);
  });

  it('ne réessaie pas une erreur 401 et ne divulgue jamais la clé', async () => {
    const llmFetch = vi.fn(async () => jsonResponse({ error: 'unauthorized' }, 401));
    const generator = makeGenerator(llmFetch, { previews: {}, maxRetries: 2 });
    await expect(generator.generate({ theme: 'Queen', count: 1 })).rejects.toMatchObject({
      name: 'LLMGenerationError',
      status: 401,
      message: "Clé API du service d'IA refusée.",
    });
    expect(llmFetch).toHaveBeenCalledTimes(1);
  });

  it('retombe sans response_format si un endpoint compatible le refuse', async () => {
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('response_format is not supported', { status: 400 }))
      .mockResolvedValueOnce(llmReply(envelope([candidate()])));
    const generator = makeGenerator(llmFetch, {
      previews: { itunes: [itunesTrack()] },
      maxRetries: 0,
      maxLlmCalls: 1,
    });
    const result = await generator.generate({ theme: 'Queen', count: 1 });
    expect(result.rounds).toHaveLength(1);
    const secondBody = JSON.parse(String((llmFetch.mock.calls[1] as unknown as [string, RequestInit])[1].body));
    expect(secondBody.response_format).toBeUndefined();
  });

  it('borne le timeout et renvoie un message clair', async () => {
    const llmFetch = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }),
    );
    const generator = makeGenerator(llmFetch as unknown as ReturnType<typeof vi.fn>, {
      previews: {},
      maxRetries: 0,
      timeoutMs: 10,
    });
    await expect(generator.generate({ theme: 'Queen', count: 1 })).rejects.toMatchObject({
      name: 'LLMGenerationError',
      message: "Le service d'IA n'a pas répondu à temps.",
    });
  });

  it('nettoie le thème (longueur bornée) et remonte le titre demandé', async () => {
    const llmFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      const user = String(body.messages[1].content);
      expect(user.length).toBeLessThan(1000);
      return llmReply(envelope([candidate()], 'Titre du LLM'));
    });
    const generator = makeGenerator(llmFetch as unknown as ReturnType<typeof vi.fn>, {
      previews: { itunes: [itunesTrack()] },
      maxLlmCalls: 1,
    });
    const result = await generator.generate({
      theme: 'x'.repeat(500),
      title: 'Mon titre',
      count: 1,
    });
    expect(result.title).toBe('Mon titre');
    expect(result.theme).toHaveLength(300);
  });
});


describe('QuizGenerator — génération audio sans vérification des extraits', () => {
  function makeSkipGenerator(
    llmFetch: ReturnType<typeof vi.fn>,
    opts: {
      previewSearch?: ReturnType<typeof vi.fn>;
      imageResolver?: ImageResolver;
      logger?: (entry: QuizGenerationLogEntry) => void;
      rng?: () => number;
    } = {},
  ) {
    const previewSearch = opts.previewSearch ?? vi.fn(async () => {
      throw new Error('La recherche preview ne doit pas être appelée sans vérification.');
    });
    const youtubeSearch = vi.fn(async () => {
      throw new Error('La recherche YouTube ne doit pas être appelée sans vérification.');
    });
    const generator = new QuizGenerator({
      rng: opts.rng ?? (() => 0.999999),
      youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test-secret',
      model: 'modele-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService: { search: previewSearch } as unknown as PreviewService,
      youtubeSearch,
      maxLlmCalls: 1,
      maxRetries: 0,
      retryDelayMs: 0,
      timeoutMs: 5000,
      imageResolver: opts.imageResolver,
      logger: opts.logger,
    });
    return { generator, previewSearch, youtubeSearch };
  }

  it('conserve les manches audio valides sans appel preview/YouTube et signale les extraits à compléter', async () => {
    const logs: QuizGenerationLogEntry[] = [];
    const llmFetch = vi.fn(async () =>
      llmReply(envelope([batchCandidate(1), batchCandidate(1), batchCandidate(2)])),
    );
    const { generator, previewSearch, youtubeSearch } = makeSkipGenerator(llmFetch, {
      logger: (entry) => logs.push(entry),
    });

    const result = await generator.generate({
      theme: 'Tubes rock',
      count: 2,
      durationSeconds: 12,
      skipVerification: true,
    });

    expect(result.count).toBe(2);
    expect(result.rounds).toHaveLength(2);
    expect(result.rounds[0]).toMatchObject({
      youtube: '',
      audioMissing: true,
      startSeconds: 0,
      durationSeconds: 12,
      question: 'Quel est ce morceau ?',
      options: ['Titre 1', 'Leurre A 1', 'Leurre B 1', 'Leurre C 1'],
      correctIndex: 0,
      answerLabel: 'Artiste 1 — Titre 1',
    });
    expect(result.rounds[1]).toMatchObject({
      youtube: '',
      audioMissing: true,
      answerLabel: 'Artiste 2 — Titre 2',
    });
    expect(result.rounds[0].audioSource).toBeUndefined();
    expect(result.rounds[0].previewUrl).toBeUndefined();
    expect(result.rounds[0].previewProvider).toBeUndefined();
    expect(result.rounds[0].previewProviderId).toBeUndefined();
    expect(result.missingAudio).toEqual([
      expect.objectContaining({
        title: 'Titre 1',
        artist: 'Artiste 1',
        failureCode: 'verification_skipped',
        roundIndex: 0,
      }),
      expect.objectContaining({
        title: 'Titre 2',
        artist: 'Artiste 2',
        failureCode: 'verification_skipped',
        roundIndex: 1,
      }),
    ]);
    expect(result.sources).toEqual({ preview: 0, youtube: 0, unverified: 2 });
    expect(result.skipped).toEqual([
      expect.objectContaining({ title: 'Titre 1', reason: 'duplicate' }),
    ]);
    expect(previewSearch).not.toHaveBeenCalled();
    expect(youtubeSearch).not.toHaveBeenCalled();
    expect(llmFetch).toHaveBeenCalledTimes(1);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      event: 'ai_quiz_generation',
      level: 'warn',
      skipVerification: true,
      missingAudioCount: 2,
      sources: { preview: 0, youtube: 0, unverified: 2 },
    });
    expect(JSON.stringify(logs)).not.toContain('sk-test-secret');
  });

  it('en mode chanson sans vérification, lit la saisie sans catalogue, envoie resolved:false et exclut la référence', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply(
        envelope([
          songCandidate('Bohemian Rhapsody', 'Queen'),
          songCandidate('Somebody To Love', 'Queen'),
        ]),
      ),
    );
    const { generator, previewSearch, youtubeSearch } = makeSkipGenerator(llmFetch);

    const result = await generator.generate({
      theme: 'Bohemian Rhapsody — Queen',
      mode: 'song',
      count: 1,
      skipVerification: true,
    });

    expect(result.rounds).toHaveLength(1);
    expect(result.rounds[0]).toMatchObject({
      youtube: '',
      audioMissing: true,
      answerLabel: 'Queen — Somebody To Love',
    });
    expect(result.missingAudio).toEqual([
      expect.objectContaining({
        title: 'Somebody To Love',
        artist: 'Queen',
        failureCode: 'verification_skipped',
        roundIndex: 0,
      }),
    ]);
    expect(result.skipped).toEqual([
      expect.objectContaining({ title: 'Bohemian Rhapsody', reason: 'reference_excluded' }),
    ]);
    expect(result.sources).toEqual({ preview: 0, youtube: 0, unverified: 1 });
    expect(previewSearch).not.toHaveBeenCalled();
    expect(youtubeSearch).not.toHaveBeenCalled();
    const body = JSON.parse(
      String((llmFetch.mock.calls[0] as unknown as [string, RequestInit])[1].body),
    );
    const userPrompt = String(body.messages[1].content);
    expect(userPrompt).toContain('"mode":"song"');
    expect(userPrompt).toContain('"resolved":false');
    expect(userPrompt).toContain('"title":"Bohemian Rhapsody"');
    expect(userPrompt).toContain('"artist":"Queen"');
  });

  it('ignore skipVerification en mode image : la vérification des images reste stricte', async () => {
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
      llmReply(
        envelope([
          {
            title: 'Tour Eiffel',
            artist: 'Paris',
            question: 'Quel monument est représenté ?',
            options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
            correctIndex: 0,
            answerLabel: 'Paris — Tour Eiffel',
            imageUrl: 'https://images.test/eiffel.png',
          },
        ]),
      ),
    );
    const { generator, previewSearch } = makeSkipGenerator(llmFetch, { imageResolver });

    const result = await generator.generate({
      theme: 'Monuments de Paris',
      mediaMode: 'image',
      count: 1,
      skipVerification: true,
    });

    expect(imageFetch).toHaveBeenCalledTimes(1);
    expect(previewSearch).not.toHaveBeenCalled();
    expect(result.rounds).toHaveLength(1);
    expect(result.rounds[0]).toMatchObject({
      youtube: '',
      image: 'https://images.test/eiffel.png',
      answerLabel: 'Paris — Tour Eiffel',
    });
    expect(result.rounds[0].audioMissing).toBeUndefined();
    expect(result.missingAudio).toEqual([]);
    expect(result.sources).toEqual({ preview: 0, youtube: 0, image: 1 });
  });
});

describe('QuizGenerator — latence bornée (référence, candidats, timeout)', () => {
  it('borne la résolution de la chanson de référence avec un timeout et retombe sur la saisie parsée', async () => {
    const search = vi.fn(() => new Promise<never>(() => {}));
    const ref = await resolveReferenceSong(
      'Take On Me — a-ha',
      { search } as unknown as PreviewService,
      { timeoutMs: 15 },
    );
    expect(ref).toMatchObject({ resolved: false, title: 'Take On Me', artist: 'a-ha' });
    expect(ref.resolutionError).toContain('Délai');
  });

  it('lance en parallèle les variantes catalogue après la requête de référence principale', async () => {
    let active = 0;
    let maxActive = 0;
    const search = vi.fn(async (query: string) => {
      if (query === 'Take On Me — a-ha') return [];
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active -= 1;
      if (query === 'Take On Me') {
        return [
          {
            provider: 'deezer' as const,
            providerId: '42',
            title: 'Take On Me',
            artist: 'a-ha',
            previewUrl: 'https://cdn.test/take.mp3',
          },
        ];
      }
      return [];
    });
    const ref = await resolveReferenceSong(
      'Take On Me — a-ha',
      { search } as unknown as PreviewService,
      { timeoutMs: 1000 },
    );
    expect(ref).toMatchObject({
      resolved: true,
      title: 'Take On Me',
      artist: 'a-ha',
      provider: 'deezer',
      providerId: '42',
    });
    expect(maxActive).toBeGreaterThan(1);
  });

  it('résout jusqu’à 4 candidats audio en parallèle et conserve l’ordre déterministe', async () => {
    let active = 0;
    let maxActive = 0;
    const search = vi.fn(async (query: string) => {
      const match = /^Titre (\d+) Artiste (\d+)$/.exec(query);
      if (!match) return [];
      const i = Number(match[1]);
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active -= 1;
      return [
        {
          provider: 'itunes' as const,
          providerId: String(100 + i),
          title: `Titre ${i}`,
          artist: `Artiste ${i}`,
          previewUrl: `https://audio.test/${i}.m4a`,
        },
      ];
    });
    const llmFetch = vi.fn(async () =>
      llmReply(envelope([1, 2, 3, 4, 5, 6].map((i) => batchCandidate(i)))),
    );
    const generator = new QuizGenerator({
      rng: () => 0.999999,
      youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test-secret',
      model: 'modele-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService: { search } as unknown as PreviewService,
      youtubeSearch: null,
      maxLlmCalls: 1,
      maxRetries: 0,
      retryDelayMs: 0,
      timeoutMs: 5000,
    });

    const result = await generator.generate({ theme: 'Tubes pop', count: 4 });

    expect(result.rounds.map((r) => r.answerLabel)).toEqual([
      'Artiste 1 — Titre 1',
      'Artiste 2 — Titre 2',
      'Artiste 3 — Titre 3',
      'Artiste 4 — Titre 4',
    ]);
    expect(result.rounds.every((r) => r.audioSource === 'preview')).toBe(true);
    expect(maxActive).toBeGreaterThan(1);
    expect(maxActive).toBeLessThanOrEqual(AI_CANDIDATE_RESOLUTION_CONCURRENCY);
    expect(search).toHaveBeenCalledTimes(4);
  });
});

describe('QuizGenerator — manches image sans audio', () => {
  function imageResponse(bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47])): Response {
    return new Response(bytes, { status: 200, headers: { 'content-type': 'image/png' } });
  }

  function publicLookup() {
    return vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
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

  function makeImageResolver(fetchFn: ReturnType<typeof vi.fn>) {
    return new ImageResolver({
      fetchFn: fetchFn as unknown as typeof fetch,
      lookupFn: publicLookup(),
    });
  }

  it('génère une manche image vérifiée, sans audio, sans preview ni recherche YouTube', async () => {
    const llmFetch = vi.fn(async () => llmReply(envelope([imageCandidate()], 'Monuments de Paris')));
    const previewFetchMock = vi.fn(async () => {
      throw new Error('La preview audio ne doit pas être appelée en mode image.');
    });
    const youtubeSearch = vi.fn(async () => {
      throw new Error('YouTube ne doit pas être appelé en mode image.');
    });
    const imageFetch = vi.fn(async () => imageResponse());
    const previewService = new PreviewService({
      fetchFn: previewFetchMock as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const generator = new QuizGenerator({
      rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test-secret',
      model: 'modele-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      youtubeSearch,
      imageResolver: makeImageResolver(imageFetch),
      maxLlmCalls: 1,
      maxRetries: 0,
    });

    const result = await generator.generate({
      theme: 'Monuments de Paris',
      count: 1,
      mediaMode: 'image',
      durationSeconds: 15,
    });

    expect(result.mediaMode).toBe('image');
    expect(result.count).toBe(1);
    expect(result.sources).toEqual({ preview: 0, youtube: 0, image: 1 });
    expect(result.skipped).toEqual([]);
    expect(result.rounds).toHaveLength(1);
    const round = result.rounds[0];
    expect(round).toMatchObject({
      youtube: '',
      image: 'https://images.test/eiffel.png',
      durationSeconds: 15,
      question: 'Quel monument est représenté ?',
      options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
      correctIndex: 0,
      answerLabel: 'Paris — Tour Eiffel',
    });
    expect(round.audioSource).toBeUndefined();
    expect(round.previewProvider).toBeUndefined();
    expect(round.previewUrl).toBeUndefined();
    expect(round.previewProviderId).toBeUndefined();
    expect(previewFetchMock).not.toHaveBeenCalled();
    expect(youtubeSearch).not.toHaveBeenCalled();
    expect(imageFetch).toHaveBeenCalledTimes(1);
    expect(String((imageFetch.mock.calls[0] as unknown as [string])[0])).toBe(
      'https://images.test/eiffel.png',
    );

    const body = JSON.parse(String((llmFetch.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.messages[0].content).toMatch(/SANS AUDIO/);
    expect(body.messages[0].content).toMatch(/intitulé complet/i);
    expect(body.messages[0].content).toContain("Tron : L'héritage");
    expect(body.messages[0].content).toContain('X-Files : Aux frontières du réel');
    expect(body.messages[0].content).toMatch(/PROPOSITIONS DISTINCTES SANS AMBIGUÏTÉ DE FRANCHISE/);
    expect(body.messages[0].content).toMatch(/« Tron » et « Tron : L'héritage »/);
    expect(body.messages[0].content).toMatch(/une seule proposition de cette franchise/i);
    expect(body.messages[1].content).toContain('"mediaMode":"image"');
  });

  it('accepte une manche image sans artiste et répond à une recherche libre imageQuery', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply(
        envelope(
          [
            {
              title: 'Tour Eiffel',
              question: 'Quel monument est représenté ?',
              options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
              correctIndex: 0,
              answerLabel: 'Tour Eiffel',
              imageUrl: undefined,
              imageQuery: 'Tour Eiffel Paris',
            },
          ],
          'Monuments',
        ),
      ),
    );
    const imageFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('commons.wikimedia.org')) {
        expect(url).toContain('Tour+Eiffel');
        return jsonResponse({
          query: {
            pages: {
              1: { imageinfo: [{ mime: 'image/jpeg', thumburl: 'https://cdn.test/eiffel.jpg' }] },
            },
          },
        });
      }
      if (url === 'https://cdn.test/eiffel.jpg') return imageResponse();
      throw new Error(`URL d'image inattendue : ${url}`);
    });
    const generator = makeGenerator(llmFetch, {
      previews: {},
      maxLlmCalls: 1,
      imageResolver: makeImageResolver(imageFetch),
    });

    const result = await generator.generate({
      theme: 'Monuments',
      count: 1,
      mediaMode: 'image',
    });
    expect(result.rounds[0]).toMatchObject({
      youtube: '',
      image: 'https://cdn.test/eiffel.jpg',
      answerLabel: 'Tour Eiffel',
    });
    expect(result.rounds[0].audioSource).toBeUndefined();
    expect(result.sources).toEqual({ preview: 0, youtube: 0, image: 1 });
  });

  it('conserve les manches image introuvables sans image (imageMissing) et écarte les manches invalides', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply(
        envelope([
          // Aucun champ image alors que le mode image l'exige.
          imageCandidate({ imageUrl: undefined }),
          // URL directe inaccessible (404) : QCM valide conservé sans image.
          imageCandidate({
            title: 'Louvre',
            imageUrl: 'https://images.test/missing.png',
            options: ['Louvre', 'Orsay', 'Pompidou', 'Grande Arche'],
            answerLabel: 'Paris — Louvre',
          }),
          // URL bloquée par l'anti-SSRF : QCM valide conservé sans image.
          imageCandidate({
            title: 'Versailles',
            imageUrl: 'http://127.0.0.1/secret.png',
            options: ['Versailles', 'Trianon', 'Petit Trianon', 'Hameau'],
            answerLabel: 'Versailles — Versailles',
          }),
          // QCM incohérent (options dupliquées) : écarté avant toute résolution réseau.
          imageCandidate({
            title: 'Notre-Dame',
            options: ['Notre-Dame', 'Notre-Dame', 'Louvre', 'Orsay'],
            answerLabel: 'Paris — Notre-Dame',
          }),
          // answerLabel incohérent avec le titre : écarté avant toute résolution réseau.
          imageCandidate({
            title: 'Arc de Triomphe',
            options: ['Arc de Triomphe', 'Louvre', 'Orsay', 'Pompidou'],
            answerLabel: 'Paris — Tour Eiffel',
          }),
        ]),
      ),
    );
    const imageFetch = vi.fn(async (input: string | URL | Request) => {
      if (String(input) === 'https://images.test/missing.png') {
        return new Response('missing', { status: 404, headers: { 'content-type': 'text/plain' } });
      }
      throw new Error(`URL d'image inattendue : ${String(input)}`);
    });
    const previewFetchMock = vi.fn(async () => {
      throw new Error('La preview audio ne doit pas être appelée en mode image.');
    });
    const previewService = new PreviewService({
      fetchFn: previewFetchMock as unknown as typeof fetch,
      cacheTtlMs: 0,
    });
    const generator = new QuizGenerator({
      rng: () => 0.999999,
    youtubeValidator: ACCEPT_YOUTUBE,
      apiKey: 'sk-test',
      baseUrl: 'https://llm.test/v1',
      fetchFn: llmFetch as unknown as typeof fetch,
      previewService,
      youtubeSearch: null,
      imageResolver: makeImageResolver(imageFetch),
      maxLlmCalls: 1,
      maxRetries: 0,
    });

    const result = await generator.generate({ theme: 'Monuments', count: 5, mediaMode: 'image' });
    expect(result.count).toBe(2);
    expect(result.rounds).toHaveLength(2);
    expect(result.rounds[0]).toMatchObject({
      youtube: '',
      imageMissing: true,
      question: 'Quel monument est représenté ?',
      options: ['Louvre', 'Orsay', 'Pompidou', 'Grande Arche'],
      correctIndex: 0,
      answerLabel: 'Paris — Louvre',
    });
    expect(result.rounds[0].image).toBeUndefined();
    expect(result.rounds[1]).toMatchObject({
      youtube: '',
      imageMissing: true,
      options: ['Versailles', 'Trianon', 'Petit Trianon', 'Hameau'],
      answerLabel: 'Versailles — Versailles',
    });
    expect(result.rounds[1].image).toBeUndefined();
    expect(result.sources).toEqual({ preview: 0, youtube: 0, image: 0 });
    expect(result.missingImages).toEqual([
      {
        title: 'Louvre',
        artist: 'Paris',
        detail: expect.stringMatching(/HTTP 404/),
        failureCode: 'unreachable',
        roundIndex: 0,
      },
      {
        title: 'Versailles',
        artist: 'Paris',
        detail: expect.stringMatching(/refusée/),
        failureCode: 'blocked_url',
        roundIndex: 1,
      },
    ]);
    expect(result.skipped.map((entry) => entry.reason)).toEqual([
      'invalid_llm_round',
      'invalid_llm_round',
      'invalid_llm_round',
    ]);
    // Une seule requête image (l'URL publique) : la manche sans image et l'URL bloquée ne déclenchent rien.
    expect(imageFetch).toHaveBeenCalledTimes(1);
    expect(previewFetchMock).not.toHaveBeenCalled();
  });

  it('conserve le mode audio par défaut et écarte une manche image fournie en mode audio', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply(envelope([imageCandidate(), candidate()], 'Spécial Queen')),
    );
    const imageFetch = vi.fn(async () => imageResponse());
    const generator = makeGenerator(llmFetch, {
      previews: { itunes: [itunesTrack()] },
      maxLlmCalls: 1,
      imageResolver: makeImageResolver(imageFetch),
    });

    const result = await generator.generate({ theme: 'Queen', count: 1 });
    expect(result.mediaMode).toBe('audio');
    expect(result.rounds).toHaveLength(1);
    expect(result.rounds[0]).toMatchObject({
      audioSource: 'preview',
      answerLabel: 'Queen — Bohemian Rhapsody',
    });
    expect(result.sources).toEqual({ preview: 1, youtube: 0 });
    expect(result.sources).not.toHaveProperty('image');
    expect(result.skipped).toEqual([
      expect.objectContaining({
        title: 'Tour Eiffel',
        reason: 'invalid_llm_round',
        detail: 'Image non autorisée dans ce mode de génération.',
      }),
    ]);
    expect(imageFetch).not.toHaveBeenCalled();
  });
});


describe('QuizGenerator — garde-fou anti-doublons et quasi-doublons des propositions QCM', () => {
  it('écarte un QCM aux options dupliquées (Blue Bird ×2) puis réussit au rappel ciblé avec 4 options distinctes', async () => {
    const duplicateCandidate = songCandidate('Blue Bird', 'Toshiki Kadomatsu', {
      options: ['Blue Bird', 'Blue Bird (Live)', 'Ride on Time', 'Sparkle'],
      answerLabel: 'Toshiki Kadomatsu — Blue Bird',
    });
    const validCandidate = songCandidate('Blue Bird', 'Toshiki Kadomatsu', {
      options: ['Blue Bird', 'Ride on Time', 'Sparkle', 'Plastic Love'],
      answerLabel: 'Toshiki Kadomatsu — Blue Bird',
    });
    const previewFetchFn = customPreviewFetch((provider, query) => {
      if (provider !== 'itunes') return [];
      return query.toLowerCase().includes('blue bird')
        ? [
            itunesTrack({
              trackId: 777,
              trackName: 'Blue Bird',
              artistName: 'Toshiki Kadomatsu',
              previewUrl: 'https://audio.test/bluebird.m4a',
            }),
          ]
        : [];
    });
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(llmReply(envelope([duplicateCandidate])))
      .mockResolvedValueOnce(llmReply(envelope([validCandidate])));
    const generator = makeCustomPreviewGenerator(llmFetch, previewFetchFn, { maxLlmCalls: 2 });

    const result = await generator.generate({ theme: 'City Pop', count: 1 });

    expect(llmFetch).toHaveBeenCalledTimes(2);
    expect(result.rounds).toHaveLength(1);
    const round = result.rounds[0]!;
    expect(round.options).toHaveLength(4);
    expect(new Set(round.options).size).toBe(4);
    expect(round.options[round.correctIndex]).toBe('Blue Bird');
    expect(round.answerLabel).toBe('Toshiki Kadomatsu — Blue Bird');
    expect(result.skipped).toEqual([
      expect.objectContaining({
        title: 'Blue Bird',
        reason: 'invalid_llm_round',
        detail: expect.stringMatching(/sans doublon ni quasi-doublon/i),
      }),
    ]);
    const secondBody = JSON.parse(
      String((llmFetch.mock.calls[1] as unknown as [string, RequestInit])[1].body),
    );
    const secondUserPrompt = String(secondBody.messages[1].content);
    expect(secondUserPrompt).toContain('Rappel de la tentative précédente');
    expect(secondUserPrompt).toMatch(/propositions QCM en double ou quasi identiques/i);
    expect(secondUserPrompt).toContain('Blue Bird');
  });

  it('ne produit jamais de manche si toutes les tentatives LLM contiennent des options dupliquées', async () => {
    const duplicateCandidate = songCandidate('Blue Bird', 'Toshiki Kadomatsu', {
      options: ['Blue Bird', 'Blue Bird', 'Blue Bird (Live)', 'Sparkle'],
      answerLabel: 'Toshiki Kadomatsu — Blue Bird',
    });
    const previewFetchFn = customPreviewFetch((provider, query) => {
      if (provider !== 'itunes') return [];
      return query.toLowerCase().includes('blue bird')
        ? [itunesTrack({ trackId: 777, trackName: 'Blue Bird', artistName: 'Toshiki Kadomatsu' })]
        : [];
    });
    const llmFetch = vi.fn(async () => llmReply(envelope([duplicateCandidate])));
    const generator = makeCustomPreviewGenerator(llmFetch, previewFetchFn, { maxLlmCalls: 2 });

    await expect(generator.generate({ theme: 'City Pop', count: 1 })).rejects.toMatchObject({
      name: 'NoRoundsGeneratedError',
      skipped: expect.arrayContaining([
        expect.objectContaining({
          reason: 'invalid_llm_round',
          detail: expect.stringMatching(/sans doublon ni quasi-doublon/i),
        }),
      ]),
    });
    expect(llmFetch).toHaveBeenCalledTimes(2);
    // Aucune résolution audio n'est tentée pour une manche rejetée.
    expect(previewFetchFn).not.toHaveBeenCalled();
  });
});

describe('Prompts IA — compatibilité QCM, mode écrit et déroulement auto', () => {
  it('le prompt audio impose 4 choix homogènes et une réponse écrite non ambiguë', () => {
    expect(SYSTEM_PROMPT).toMatch(/COMPATIBILITÉ QCM ET MODE ÉCRIT/);
    expect(SYSTEM_PROMPT).toMatch(/exactement 4 propositions distinctes/i);
    expect(SYSTEM_PROMPT).toMatch(/homogènes/i);
    expect(SYSTEM_PROMPT).toMatch(/answerLabel/);
    expect(SYSTEM_PROMPT).toMatch(/Une seule réponse doit être possible/i);
    expect(SYSTEM_PROMPT).toMatch(/DÉROULEMENT AUTOMATIQUE/);
    expect(SYSTEM_PROMPT).toMatch(/5 à 30 secondes/);
    expect(SYSTEM_PROMPT).toMatch(/position variée/i);
    expect(SYSTEM_PROMPT).toMatch(/jamais systématiquement la première/i);
    expect(SYSTEM_PROMPT).toMatch(/mélange ensuite uniformément/i);
    expect(SYSTEM_PROMPT).toMatch(/remappe correctIndex/i);
    expect(SYSTEM_PROMPT).toMatch(/AUCUN DOUBLON NI QUASI-DOUBLON/i);
    expect(SYSTEM_PROMPT).toMatch(/Blue Bird/);
    expect(SYSTEM_PROMPT).toMatch(/une seule fois/i);
  });

  it('le prompt image impose 4 choix homogènes et une réponse écrite non ambiguë', () => {
    expect(IMAGE_SYSTEM_PROMPT).toMatch(/COMPATIBILITÉ QCM ET MODE ÉCRIT/);
    expect(IMAGE_SYSTEM_PROMPT).toMatch(/exactement 4 propositions distinctes/i);
    expect(IMAGE_SYSTEM_PROMPT).toMatch(/homogènes/i);
    expect(IMAGE_SYSTEM_PROMPT).toMatch(/answerLabel/);
    expect(IMAGE_SYSTEM_PROMPT).toMatch(/Une seule réponse doit être possible/i);
    expect(IMAGE_SYSTEM_PROMPT).toMatch(/position variée/i);
    expect(IMAGE_SYSTEM_PROMPT).toMatch(/jamais systématiquement la première/i);
    expect(IMAGE_SYSTEM_PROMPT).toMatch(/mélange ensuite uniformément/i);
    expect(IMAGE_SYSTEM_PROMPT).toMatch(/remappe correctIndex/i);
    expect(IMAGE_SYSTEM_PROMPT).toMatch(/AUCUN DOUBLON NI QUASI-DOUBLON/i);
    expect(IMAGE_SYSTEM_PROMPT).toMatch(/Blue Bird/);
    expect(IMAGE_SYSTEM_PROMPT).toMatch(/une seule fois/i);
  });

  it('le prompt système du mode chanson ajoute une guidance dédiée sans modifier le prompt thème', () => {
    expect(SONG_MODE_PROMPT).toMatch(/MODE CHANSON DE RÉFÉRENCE/);
    expect(SONG_MODE_PROMPT).toMatch(/Ne propose jamais la chanson de référence/);
    expect(SONG_MODE_PROMPT).toMatch(/titres et noms d'artistes exacts/i);
    expect(SYSTEM_PROMPT).not.toMatch(/MODE CHANSON DE RÉFÉRENCE/);
  });
});

function customPreviewFetch(
  handler: (provider: 'itunes' | 'deezer', query: string) => unknown[],
) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.hostname.includes('itunes.apple.com')) {
      return jsonResponse({ results: handler('itunes', url.searchParams.get('term') ?? '') });
    }
    if (url.hostname.includes('api.deezer.com')) {
      return jsonResponse({ data: handler('deezer', url.searchParams.get('q') ?? '') });
    }
    throw new Error(`URL inattendue : ${url}`);
  });
}

function makeCustomPreviewGenerator(
  llmFetch: ReturnType<typeof vi.fn>,
  previewFetchFn: ReturnType<typeof vi.fn>,
  opts: {
    maxLlmCalls?: number;
    logger?: (entry: QuizGenerationLogEntry) => void;
    rng?: () => number;
  } = {},
) {
  const previewService = new PreviewService({
    fetchFn: previewFetchFn as unknown as typeof fetch,
    cacheTtlMs: 0,
    retryDelaysMs: [0, 0],
    quotaRetryDelaysMs: [0, 0],
    deezerMinIntervalMs: 0,
  });
  return new QuizGenerator({
    rng: opts.rng ?? (() => 0.999999),
    youtubeValidator: ACCEPT_YOUTUBE,
    apiKey: 'sk-test-secret',
    model: 'modele-test',
    baseUrl: 'https://llm.test/v1',
    fetchFn: llmFetch as unknown as typeof fetch,
    previewService,
    youtubeSearch: null,
    maxLlmCalls: opts.maxLlmCalls,
    maxRetries: 0,
    retryDelayMs: 0,
    timeoutMs: 5000,
    logger: opts.logger,
  });
}

function songCandidate(title: string, artist: string, overrides: Record<string, unknown> = {}) {
  return candidate({
    title,
    artist,
    options: [title, 'Leurre A', 'Leurre B', 'Leurre C'],
    correctIndex: 0,
    answerLabel: `${artist} — ${title}`,
    ...overrides,
  });
}

describe('Mode chanson de référence — parsing et résolution catalogue', () => {
  it('parse le format « Titre — Artiste » dans les deux ordres et « par/by »', () => {
    expect(parseReferenceSongInput('Take On Me — a-ha')).toEqual([
      { title: 'Take On Me', artist: 'a-ha' },
      { title: 'a-ha', artist: 'Take On Me' },
    ]);
    expect(parseReferenceSongInput('Queen - Bohemian Rhapsody')).toEqual([
      { title: 'Queen', artist: 'Bohemian Rhapsody' },
      { title: 'Bohemian Rhapsody', artist: 'Queen' },
    ]);
    expect(parseReferenceSongInput('Bohemian Rhapsody par Queen')).toEqual([
      { title: 'Bohemian Rhapsody', artist: 'Queen' },
      { title: 'Queen', artist: 'Bohemian Rhapsody' },
    ]);
    expect(parseReferenceSongInput('Bohemian Rhapsody by Queen')[0]).toEqual({
      title: 'Bohemian Rhapsody',
      artist: 'Queen',
    });
    expect(parseReferenceSongInput('Tubes pop des années 80')).toEqual([]);
    expect(parseReferenceSongInput('   ')).toEqual([]);
  });

  it('résout la chanson de référence avec ses métadonnées catalogue', async () => {
    const previewFetchFn = customPreviewFetch((provider) => {
      if (provider !== 'itunes') return [];
      return [
        itunesTrack({
          primaryGenreName: 'Rock',
          releaseDate: '1975-10-31T07:00:00Z',
        }),
      ];
    });
    const service = new PreviewService({ fetchFn: previewFetchFn as unknown as typeof fetch });
    const ref = await resolveReferenceSong('Bohemian Rhapsody — Queen', service);
    expect(ref).toMatchObject({
      resolved: true,
      title: 'Bohemian Rhapsody',
      artist: 'Queen',
      album: 'A Night At The Opera',
      genre: 'Rock',
      year: 1975,
      provider: 'itunes',
      providerId: '111',
    });
  });

  it('retente le titre seul puis Deezer quand la saisie complète ne correspond à rien', async () => {
    const search = vi.fn(
      async (
        query: string,
        _limit?: number,
        opts?: { provider?: 'itunes' | 'deezer' },
      ) => {
        if (opts?.provider === 'deezer' && query === 'Bohemian Rhapsody') {
          return [
            {
              provider: 'deezer',
              providerId: '4091937401',
              title: 'Bohemian Rhapsody',
              artist: 'Queen',
              previewUrl: 'https://cdn.test/preview.mp3',
            },
          ];
        }
        return [];
      },
    );
    const ref = await resolveReferenceSong(
      'Bohemian Rhapsody — Queen',
      { search } as unknown as PreviewService,
    );
    expect(ref).toMatchObject({
      resolved: true,
      title: 'Bohemian Rhapsody',
      artist: 'Queen',
      provider: 'deezer',
    });
    expect(search).toHaveBeenCalledWith('Bohemian Rhapsody — Queen', 5, {});
    expect(search).toHaveBeenCalledWith('Bohemian Rhapsody — Queen', 5, { provider: 'deezer' });
    expect(search).toHaveBeenCalledWith('Bohemian Rhapsody', 5, { provider: 'deezer' });
  });

  it('ne lève jamais et renvoie la saisie parsée si le catalogue échoue ou ne trouve rien', async () => {
    const empty = new PreviewService({
      fetchFn: customPreviewFetch(() => []) as unknown as typeof fetch,
    });
    const unresolved = await resolveReferenceSong('Take On Me — a-ha', empty);
    expect(unresolved).toMatchObject({
      resolved: false,
      input: 'Take On Me — a-ha',
      title: 'Take On Me',
      artist: 'a-ha',
    });

    const failing = {
      search: vi.fn(async () => {
        throw new Error('catalogue indisponible');
      }),
    } as unknown as PreviewService;
    const failed = await resolveReferenceSong('Take On Me — a-ha', failing);
    expect(failed.resolved).toBe(false);
    expect(failed.resolutionError).toContain('catalogue indisponible');
  });

  it('rapproche artistes/titres avec variantes (The Beatles, AC/DC, parenthèses)', () => {
    expect(
      previewMatchesCandidate(
        { title: 'Let It Be', artist: 'The Beatles' },
        { title: 'Let It Be', artist: 'Beatles' },
      ),
    ).toBe(true);
    expect(
      previewMatchesCandidate(
        { title: 'Highway to Hell', artist: 'AC/DC' },
        { title: 'Highway to Hell', artist: 'ACDC' },
      ),
    ).toBe(true);
    expect(
      previewMatchesCandidate(
        { title: 'The Plan (Ludwig Göransson)', artist: 'Ludwig Göransson' },
        { title: 'The Plan', artist: 'Ludwig Göransson' },
      ),
    ).toBe(true);
    expect(
      previewMatchesCandidate(
        { title: 'Bohemian Rhapsody', artist: 'Queen' },
        { title: 'Bohemian Rhapsody', artist: 'Other Band' },
      ),
    ).toBe(false);
  });

  it('détecte le candidat qui reprend la chanson de référence', () => {
    const ref = {
      input: 'Bohemian Rhapsody — Queen',
      title: 'Bohemian Rhapsody',
      artist: 'Queen',
      resolved: true,
    };
    expect(
      isReferenceSongCandidate({ title: 'Bohemian Rhapsody', artist: 'Queen' }, ref),
    ).toBe(true);
    expect(
      isReferenceSongCandidate(
        { title: 'Bohemian Rhapsody (Remastered)', artist: 'Queen' },
        ref,
      ),
    ).toBe(true);
    expect(
      isReferenceSongCandidate({ title: 'Somebody To Love', artist: 'Queen' }, ref),
    ).toBe(false);
  });
});

describe('Mode chanson de référence — génération', () => {
  it('envoie la référence résolue au LLM et ajoute la guidance système', async () => {
    const previewFetchFn = customPreviewFetch((provider, query) => {
      if (provider !== 'itunes') return [];
      const q = query.toLowerCase();
      if (q.includes('bohemian')) {
        return [
          itunesTrack({
            primaryGenreName: 'Rock',
            releaseDate: '1975-10-31T07:00:00Z',
          }),
        ];
      }
      if (q.includes('somebody to love')) {
        return [
          itunesTrack({
            trackId: 222,
            trackName: 'Somebody To Love',
            artistName: 'Queen',
            previewUrl: 'https://audio.test/somebody.m4a',
          }),
        ];
      }
      return [];
    });
    const llmFetch = vi.fn(async () =>
      llmReply(envelope([songCandidate('Somebody To Love', 'Queen')], 'Spécial Queen')),
    );
    const generator = makeCustomPreviewGenerator(llmFetch, previewFetchFn);

    const result = await generator.generate({
      theme: 'Bohemian Rhapsody — Queen',
      mode: 'song',
      count: 1,
    });
    expect(result.rounds).toHaveLength(1);
    expect(result.rounds[0]).toMatchObject({
      answerLabel: 'Queen — Somebody To Love',
      audioSource: 'preview',
    });
    const body = JSON.parse(String((llmFetch.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(String(body.messages[0].content)).toContain(SONG_MODE_PROMPT);
    const userPrompt = String(body.messages[1].content);
    expect(userPrompt).toContain('"mode":"song"');
    expect(userPrompt).toContain('"resolved":true');
    expect(userPrompt).toContain('"title":"Bohemian Rhapsody"');
    expect(userPrompt).toContain('"artist":"Queen"');
    expect(userPrompt).toContain('"genre":"Rock"');
    expect(userPrompt).toContain('"year":1975');
    expect(userPrompt).toContain('"album":"A Night At The Opera"');
  });

  it('écarte la chanson de référence des manches avec la raison reference_excluded', async () => {
    const previewFetchFn = customPreviewFetch((provider, query) => {
      if (provider !== 'itunes') return [];
      const q = query.toLowerCase();
      if (q.includes('bohemian')) return [itunesTrack()];
      if (q.includes('somebody to love')) {
        return [
          itunesTrack({
            trackId: 222,
            trackName: 'Somebody To Love',
            artistName: 'Queen',
            previewUrl: 'https://audio.test/somebody.m4a',
          }),
        ];
      }
      return [];
    });
    const llmFetch = vi.fn(async () =>
      llmReply(
        envelope([
          songCandidate('Bohemian Rhapsody', 'Queen'),
          songCandidate('Somebody To Love', 'Queen'),
        ]),
      ),
    );
    const generator = makeCustomPreviewGenerator(llmFetch, previewFetchFn);
    const result = await generator.generate({
      theme: 'Bohemian Rhapsody — Queen',
      mode: 'song',
      count: 1,
    });
    expect(result.rounds).toHaveLength(1);
    expect(result.rounds[0].answerLabel).toBe('Queen — Somebody To Love');
    expect(result.skipped).toEqual([
      expect.objectContaining({
        title: 'Bohemian Rhapsody',
        reason: 'reference_excluded',
      }),
    ]);
  });

  it('retente le titre seul quand iTunes renvoie un résultat non pertinent', async () => {
    const previewFetchFn = customPreviewFetch((provider, query) => {
      if (provider !== 'itunes') return [];
      const q = query.toLowerCase();
      if (q.includes('titre seul') && q.includes('artiste seul')) {
        return [itunesTrack({ trackId: 7, trackName: 'Résultat Hors Sujet', artistName: 'Autre Artiste' })];
      }
      if (q.includes('titre seul')) {
        return [
          itunesTrack({
            trackId: 8,
            trackName: 'Titre Seul',
            artistName: 'Artiste Seul',
            previewUrl: 'https://audio.test/titre-seul.m4a',
          }),
        ];
      }
      return [];
    });
    const llmFetch = vi.fn(async () =>
      llmReply(envelope([songCandidate('Titre Seul', 'Artiste Seul')])),
    );
    const generator = makeCustomPreviewGenerator(llmFetch, previewFetchFn);
    const result = await generator.generate({ theme: 'Thème', count: 1 });
    expect(result.rounds).toHaveLength(1);
    expect(result.rounds[0]).toMatchObject({
      answerLabel: 'Artiste Seul — Titre Seul',
      previewProvider: 'itunes',
      previewProviderId: '8',
    });
    const terms = previewFetchFn.mock.calls
      .map(([input]) => new URL(String(input)))
      .filter((url) => url.hostname.includes('itunes.apple.com'))
      .map((url) => (url.searchParams.get('term') ?? '').toLowerCase());
    expect(terms).toContain('titre seul');
  });

  it('force Deezer quand iTunes renvoie des résultats non pertinents pour toutes les variantes', async () => {
    const previewFetchFn = customPreviewFetch((provider, query) => {
      if (provider === 'itunes') {
        return [itunesTrack({ trackId: 9, trackName: 'Résultat Hors Sujet', artistName: 'Autre' })];
      }
      if (query.toLowerCase().includes('titre deezer')) {
        return [
          deezerTrack({
            id: 12,
            title: 'Titre Deezer',
            artist: { name: 'Artiste Deezer' },
            preview: 'https://cdnt-preview.dzcdn.net/preview.mp3',
          }),
        ];
      }
      return [];
    });
    const llmFetch = vi.fn(async () =>
      llmReply(envelope([songCandidate('Titre Deezer', 'Artiste Deezer')])),
    );
    const generator = makeCustomPreviewGenerator(llmFetch, previewFetchFn);
    const result = await generator.generate({ theme: 'Thème', count: 1 });
    expect(result.rounds).toHaveLength(1);
    expect(result.rounds[0]).toMatchObject({
      answerLabel: 'Artiste Deezer — Titre Deezer',
      previewProvider: 'deezer',
      previewProviderId: '12',
    });
    const deezerQueries = previewFetchFn.mock.calls
      .map(([input]) => new URL(String(input)))
      .filter((url) => url.hostname.includes('api.deezer.com'))
      .map((url) => url.searchParams.get('q'));
    expect(deezerQueries.length).toBeGreaterThan(0);
  });

  it('accorde à la chanson un budget LLM supérieur au mode thème', async () => {
    const unknown = unknownCandidate();
    const themeFetch = vi.fn(async () => llmReply(envelope([unknown])));
    const themeGenerator = makeGenerator(themeFetch, { previews: {}, maxLlmCalls: undefined });
    await expect(themeGenerator.generate({ theme: 'Mix', count: 1 })).rejects.toBeInstanceOf(
      NoRoundsGeneratedError,
    );
    const themeCalls = themeFetch.mock.calls.length;

    const songFetch = vi.fn(async () => llmReply(envelope([unknown])));
    const songGenerator = makeGenerator(songFetch, { previews: {}, maxLlmCalls: undefined });
    await expect(
      songGenerator.generate({ theme: 'Bohemian Rhapsody — Queen', mode: 'song', count: 1 }),
    ).rejects.toBeInstanceOf(NoRoundsGeneratedError);
    expect(themeCalls).toBe(6);
    expect(songFetch).toHaveBeenCalledTimes(themeCalls + 1);
  });

  it('retente un lot au JSON invalide ou au schéma hors contrat puis réussit', async () => {
    const previewFetchFn = customPreviewFetch((provider, query) => {
      if (provider !== 'itunes') return [];
      const q = query.toLowerCase();
      if (q.includes('bohemian')) return [itunesTrack()];
      if (q.includes('somebody to love')) {
        return [
          itunesTrack({
            trackId: 222,
            trackName: 'Somebody To Love',
            artistName: 'Queen',
            previewUrl: 'https://audio.test/somebody.m4a',
          }),
        ];
      }
      return [];
    });
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(rawLlmReply('{"title":"tronque'))
      .mockResolvedValueOnce(rawLlmReply(JSON.stringify({ title: 'sans rounds' })))
      .mockResolvedValueOnce(llmReply(envelope([songCandidate('Somebody To Love', 'Queen')])));
    const logs: QuizGenerationLogEntry[] = [];
    const generator = makeCustomPreviewGenerator(llmFetch, previewFetchFn, {
      maxLlmCalls: 3,
      logger: (entry) => logs.push(entry),
    });
    const result = await generator.generate({
      theme: 'Bohemian Rhapsody — Queen',
      mode: 'song',
      count: 1,
    });
    expect(result.rounds).toHaveLength(1);
    expect(llmFetch).toHaveBeenCalledTimes(3);
    const second = JSON.parse(String((llmFetch.mock.calls[1] as unknown as [string, RequestInit])[1].body));
    expect(String(second.messages[1].content)).toContain('Rappel de la tentative précédente');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      event: 'ai_quiz_generation',
      level: 'info',
      mode: 'song',
      mediaMode: 'audio',
      count: 1,
      llmCalls: 3,
    });
  });

  it('renvoie une erreur 422 enrichie avec le bilan des raisons et l indice de format', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply(
        envelope([
          songCandidate('Inconnu', 'Personne'),
        ]),
      ),
    );
    const generator = makeGenerator(llmFetch, {
      previews: {},
      maxLlmCalls: 1,
    });
    let caught: Error | undefined;
    try {
      await generator.generate({ theme: 'Bohemian Rhapsody — Queen', mode: 'song', count: 1 });
    } catch (err) {
      caught = err as Error;
    }
    expect(caught).toBeInstanceOf(NoRoundsGeneratedError);
    expect(caught?.message).toContain("Aucun morceau n'a pu être associé à un extrait audio vérifié.");
    expect(caught?.message).toContain('Bilan des candidats écartés');
    expect(caught?.message).toContain('format « Titre — Artiste »');
    expect(
      (caught as NoRoundsGeneratedError).skipped.map((s) => s.reason),
    ).toContain('no_audio_source');
  });

  it('journalise les métadonnées bornées en mode chanson et les échecs sans secret', async () => {
    const previewFetchFn = customPreviewFetch((provider, query) => {
      if (provider !== 'itunes') return [];
      const q = query.toLowerCase();
      if (q.includes('bohemian')) return [itunesTrack({ primaryGenreName: 'Rock', releaseDate: '1975-10-31T07:00:00Z' })];
      if (q.includes('somebody to love')) {
        return [
          itunesTrack({
            trackId: 222,
            trackName: 'Somebody To Love',
            artistName: 'Queen',
            previewUrl: 'https://audio.test/somebody.m4a',
          }),
        ];
      }
      return [];
    });
    const logs: QuizGenerationLogEntry[] = [];
    const okFetch = vi.fn(async () => llmReply(envelope([songCandidate('Somebody To Love', 'Queen')])));
    const generator = makeCustomPreviewGenerator(okFetch, previewFetchFn, {
      logger: (entry) => logs.push(entry),
    });
    await generator.generate({ theme: 'Bohemian Rhapsody — Queen', mode: 'song', count: 1 });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      event: 'ai_quiz_generation',
      mode: 'song',
      reference: {
        resolved: true,
        title: 'Bohemian Rhapsody',
        artist: 'Queen',
        genre: 'Rock',
        year: 1975,
        provider: 'itunes',
      },
      sources: { preview: 1, youtube: 0 },
    });
    expect(JSON.stringify(logs)).not.toContain('sk-test-secret');

    const errorLogs: QuizGenerationLogEntry[] = [];
    const failFetch = vi.fn(async () => jsonResponse({ error: 'unauthorized' }, 401));
    const failing = makeCustomPreviewGenerator(failFetch, previewFetchFn, {
      logger: (entry) => errorLogs.push(entry),
    });
    await expect(
      failing.generate({ theme: 'Bohemian Rhapsody — Queen', mode: 'song', count: 1 }),
    ).rejects.toBeInstanceOf(LLMGenerationError);
    expect(errorLogs).toHaveLength(1);
    expect(errorLogs[0]).toMatchObject({
      level: 'error',
      code: 'http_401',
      llmCalls: 1,
    });
    expect(JSON.stringify(errorLogs)).not.toContain('sk-test-secret');
  });

  it('le logger console préfixe [ai-quiz] et masque les secrets', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const logger = createAiQuizConsoleLogger();
    logger({
      event: 'ai_quiz_generation',
      level: 'info',
      message: 'Bearer sk-super-secret-token',
    });
    expect(spy).toHaveBeenCalledTimes(1);
    const line = String(spy.mock.calls[0][0]);
    expect(line).toContain('[ai-quiz]');
    expect(line).not.toContain('sk-super-secret-token');
    spy.mockRestore();
  });
});

describe('QuizGenerator — résolution tolérante (variantes, contributeurs, diagnostics)', () => {
  it('résout un titre suffixé « Remastered » et un featuring multi-artiste', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply(
        envelope([
          songCandidate('Bohemian Rhapsody - Remastered 2011', 'Queen', {
            options: ['Bohemian Rhapsody', 'Leurre A', 'Leurre B', 'Leurre C'],
            answerLabel: 'Queen — Bohemian Rhapsody - Remastered 2011',
          }),
          songCandidate('Get Lucky', 'Daft Punk feat. Pharrell Williams', {
            options: ['Get Lucky', 'Leurre D', 'Leurre E', 'Leurre F'],
            answerLabel: 'Daft Punk feat. Pharrell Williams — Get Lucky',
          }),
        ]),
      ),
    );
    const generator = makeGenerator(llmFetch, {
      previews: {
        itunes: [
          itunesTrack({
            trackId: 501,
            trackName: 'Bohemian Rhapsody',
            artistName: 'Queen',
            previewUrl: 'https://audio.test/bohemian.m4a',
          }),
          itunesTrack({
            trackId: 502,
            trackName: 'Get Lucky (feat. Pharrell Williams)',
            artistName: 'Daft Punk, Pharrell Williams & Nile Rodgers',
            previewUrl: 'https://audio.test/get-lucky.m4a',
          }),
        ],
      },
      maxLlmCalls: 1,
    });

    const result = await generator.generate({ theme: 'Tubes', count: 2 });
    expect(result.rounds).toHaveLength(2);
    expect(result.rounds[0]).toMatchObject({
      audioSource: 'preview',
      previewProvider: 'itunes',
      previewProviderId: '501',
      previewTitle: 'Bohemian Rhapsody',
      previewArtist: 'Queen',
    });
    expect(result.rounds[1]).toMatchObject({
      audioSource: 'preview',
      previewProvider: 'itunes',
      previewProviderId: '502',
      previewTitle: 'Get Lucky (feat. Pharrell Williams)',
      previewArtist: 'Daft Punk, Pharrell Williams & Nile Rodgers',
    });
  });

  it('rapproche les accents et la ponctuation entre le candidat et le catalogue', async () => {
    const llmFetch = vi.fn(async () => llmReply(envelope([songCandidate('Déjà Vu', 'Beyoncé')])));
    const previewFetchFn = customPreviewFetch((provider) =>
      provider === 'itunes'
        ? [
            itunesTrack({
              trackId: 601,
              trackName: 'Deja Vu',
              artistName: 'Beyonce',
              previewUrl: 'https://audio.test/deja-vu.m4a',
            }),
          ]
        : [],
    );
    const generator = makeCustomPreviewGenerator(llmFetch, previewFetchFn);
    const result = await generator.generate({ theme: 'R&B', count: 1 });
    expect(result.rounds[0]).toMatchObject({
      audioSource: 'preview',
      previewProvider: 'itunes',
      previewProviderId: '601',
      previewTitle: 'Deja Vu',
      previewArtist: 'Beyonce',
    });
  });

  it('ignore des résultats non pertinents en tête et retient un résultat pertinent plus loin', async () => {
    const search = vi.fn(async () => [
      {
        provider: 'itunes' as const,
        providerId: '1',
        title: 'Bohemian Rhapsody',
        artist: 'Karaoke Band',
        previewUrl: 'https://audio.test/karaoke.m4a',
      },
      {
        provider: 'itunes' as const,
        providerId: '2',
        title: 'Autre chanson',
        artist: 'Queen',
        previewUrl: 'https://audio.test/autre.m4a',
      },
      {
        provider: 'itunes' as const,
        providerId: '3',
        title: 'Bohemian Rhapsody (Remastered 2011)',
        artist: 'Queen',
        previewUrl: 'https://audio.test/bohemian.m4a',
      },
    ]);
    const resolved = await resolveGeneratedCandidate({
      candidate: candidate(),
      durationSeconds: 20,
      previewService: { search } as unknown as PreviewService,
      youtubeSearch: null,
      youtubeValidator: ACCEPT_YOUTUBE,
      used: {
        selectedPreviewIds: new Set<string>(),
        selectedTrackKeys: new Set<string>(),
        selectedYoutubeIds: new Set<string>(),
      },
    });
    expect(resolved.skip).toBeUndefined();
    expect(resolved.round).toMatchObject({
      audioSource: 'preview',
      previewProvider: 'itunes',
      previewProviderId: '3',
      previewTitle: 'Bohemian Rhapsody (Remastered 2011)',
      previewArtist: 'Queen',
    });
    expect(search).toHaveBeenCalledWith('Bohemian Rhapsody Queen', 12, {});
  });

  it('confirme un featuring via les contributeurs Deezer (/track/{id}) quand l’artiste principal diffère', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply(
        envelope([
          songCandidate('Bande organisée', 'Jul', {
            options: ['Bande organisée', 'Leurre A', 'Leurre B', 'Leurre C'],
            answerLabel: 'Jul — Bande organisée',
          }),
        ]),
      ),
    );
    const bandeTrack = deezerTrack({
      id: 777,
      title: 'Bande organisée',
      artist: { name: 'Kofs' },
      album: { title: '13 Organisé', cover_medium: 'https://cdn.test/13.jpg' },
      preview: 'https://cdnt-preview.dzcdn.net/bande.mp3',
    });
    const previewFetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.hostname.includes('itunes.apple.com')) {
        // iTunes renvoie des résultats non pertinents non vides : le repli
        // automatique Deezer ne suffit pas, les miroirs Deezer explicites priment.
        return jsonResponse({
          results: [itunesTrack({ trackId: 99, trackName: 'Autre chanson', artistName: 'Autre' })],
        });
      }
      if (url.hostname.includes('api.deezer.com')) {
        if (url.pathname.startsWith('/track/')) {
          expect(url.pathname).toBe('/track/777');
          return jsonResponse({
            ...bandeTrack,
            contributors: [{ name: 'Kofs' }, { name: 'Jul' }, { name: 'Naps' }],
          });
        }
        if (url.pathname.includes('/search')) {
          const q = url.searchParams.get('q') ?? '';
          if (q.toLowerCase().includes('bande')) {
            return jsonResponse({ data: [bandeTrack] });
          }
          return jsonResponse({ data: [] });
        }
      }
      throw new Error(`URL inattendue : ${url}`);
    });
    const generator = makeCustomPreviewGenerator(llmFetch, previewFetchFn);
    const result = await generator.generate({ theme: 'Rap français', count: 1 });
    expect(result.rounds).toHaveLength(1);
    expect(result.rounds[0]).toMatchObject({
      audioSource: 'preview',
      previewProvider: 'deezer',
      previewProviderId: '777',
      previewTitle: 'Bande organisée',
      previewArtist: 'Kofs',
    });
    expect(
      previewFetchFn.mock.calls.some(([input]) =>
        String(input).includes('api.deezer.com/track/777'),
      ),
    ).toBe(true);
  });

  it('poursuit les variantes Deezer même quand la première requête fournisseur échoue', async () => {
    const llmFetch = vi.fn(async () => llmReply(envelope([candidate()])));
    const logs: QuizGenerationLogEntry[] = [];
    const previewFetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.hostname.includes('itunes.apple.com')) {
        return jsonResponse({ error: 'blocked' }, 503);
      }
      if (url.hostname.includes('api.deezer.com')) {
        const q = url.searchParams.get('q') ?? '';
        if (q === 'Bohemian Rhapsody') {
          return jsonResponse({ data: [deezerTrack()] });
        }
        return jsonResponse({ data: [] });
      }
      throw new Error(`URL inattendue : ${url}`);
    });
    const generator = makeCustomPreviewGenerator(llmFetch, previewFetchFn, {
      logger: (entry) => logs.push(entry),
    });
    const result = await generator.generate({ theme: 'Queen', count: 1 });
    expect(result.rounds[0]).toMatchObject({
      audioSource: 'preview',
      previewProvider: 'deezer',
      previewProviderId: '4091937401',
    });
    const resolution = logs[0]?.details?.resolution as Array<Record<string, unknown>>;
    expect(resolution.some((entry) => entry.status === 'error' && entry.code === 'provider_error')).toBe(
      true,
    );
    expect(
      resolution.some(
        (entry) =>
          entry.status === 'matched' &&
          entry.query === 'Bohemian Rhapsody' &&
          entry.provider === 'deezer',
      ),
    ).toBe(true);
  });

  it('résout To the Hellfire / Lorna Shore via Deezer quand iTunes ne renvoie que des covers', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply(envelope([songCandidate('To the Hellfire', 'Lorna Shore')])),
    );
    const logs: QuizGenerationLogEntry[] = [];
    const previewFetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.hostname.includes('itunes.apple.com')) return jsonResponse(lornaItunesFixture);
      if (url.hostname.includes('api.deezer.com')) return jsonResponse(lornaDeezerFixture);
      throw new Error(`URL inattendue : ${url}`);
    });
    const generator = makeCustomPreviewGenerator(llmFetch, previewFetchFn, {
      logger: (entry) => logs.push(entry),
    });
    const result = await generator.generate({ theme: 'Metal', count: 1 });
    expect(result.rounds[0]).toMatchObject({
      audioSource: 'preview',
      previewProvider: 'deezer',
      previewProviderId: '1378703412',
      previewTitle: 'To the Hellfire',
      previewArtist: 'Lorna Shore',
    });
    expect(result.rounds[0].previewUrl).toContain('cdnt-preview.dzcdn.net');
    const resolution = logs[0]?.details?.resolution as Array<Record<string, unknown>>;
    expect(
      resolution.some(
        (entry) =>
          entry.status === 'matched' &&
          entry.provider === 'deezer' &&
          entry.query === 'To the Hellfire Lorna Shore',
      ),
    ).toBe(true);
  });

  it('trace httpStatus, providerCode et providerErrors quand Deezer renvoie un quota en HTTP 200', async () => {
    const llmFetch = vi.fn(async () => llmReply(envelope([candidate()])));
    const logs: QuizGenerationLogEntry[] = [];
    const previewFetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.hostname.includes('itunes.apple.com')) {
        return jsonResponse({ error: 'forbidden' }, 403);
      }
      if (url.hostname.includes('api.deezer.com')) {
        return jsonResponse(deezerQuotaErrorFixture, 200);
      }
      throw new Error(`URL inattendue : ${url}`);
    });
    const generator = makeCustomPreviewGenerator(llmFetch, previewFetchFn, {
      logger: (entry) => logs.push(entry),
      maxLlmCalls: 1,
    });
    let caught: NoRoundsGeneratedError | undefined;
    try {
      await generator.generate({ theme: 'Queen', count: 1 });
    } catch (err) {
      caught = err as NoRoundsGeneratedError;
    }
    expect(caught?.skipped[0]).toMatchObject({
      reason: 'no_audio_source',
      failureCode: 'provider_error',
    });
    const resolution = logs[0]?.details?.resolution as Array<Record<string, unknown>>;
    expect(
      resolution.some(
        (entry) =>
          entry.status === 'error' &&
          entry.httpStatus === 200 &&
          entry.providerCode === 4 &&
          typeof entry.detail === 'string' &&
          entry.detail.includes('Quota limit exceeded'),
      ),
    ).toBe(true);
    expect(
      resolution.some(
        (entry) =>
          typeof entry.providerErrors === 'string' &&
          entry.providerErrors.includes('deezer HTTP 200') &&
          entry.providerErrors.includes('Quota limit exceeded') &&
          entry.providerErrors.includes('code 4') &&
          entry.providerErrors.includes('itunes HTTP 403'),
      ),
    ).toBe(true);
  });

  it('signale failureCode no_result et trace chaque tentative (requête, compteurs, code)', async () => {
    const llmFetch = vi.fn(async () => llmReply(envelope([candidate()])));
    const logs: QuizGenerationLogEntry[] = [];
    const generator = makeGenerator(llmFetch, {
      previews: {},
      maxLlmCalls: 1,
      logger: (entry) => logs.push(entry),
    });
    let caught: NoRoundsGeneratedError | undefined;
    try {
      await generator.generate({ theme: 'Queen', count: 1 });
    } catch (err) {
      caught = err as NoRoundsGeneratedError;
    }
    expect(caught).toBeInstanceOf(NoRoundsGeneratedError);
    expect(caught?.skipped[0]).toMatchObject({
      title: 'Bohemian Rhapsody',
      reason: 'no_audio_source',
      failureCode: 'no_result',
    });
    const resolution = logs[0]?.details?.resolution as Array<Record<string, unknown>>;
    expect(Array.isArray(resolution)).toBe(true);
    expect(resolution).toHaveLength(4);
    for (const entry of resolution) {
      expect(entry).toMatchObject({
        title: 'Bohemian Rhapsody',
        artist: 'Queen',
        outcome: 'skipped',
        skipReason: 'no_audio_source',
        failureCode: 'no_result',
        status: 'no_match',
        code: 'no_result',
        resultsCount: 0,
        matchingCount: 0,
      });
      expect(typeof entry.query).toBe('string');
    }
    expect(resolution.map((entry) => entry.query)).toContain('Bohemian Rhapsody');
  });

  it('distingue no_match (résultats hors sujet) et ignore une erreur de détail contributeurs', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply(
        envelope([
          songCandidate('Bande organisée', 'Jul', {
            options: ['Bande organisée', 'Leurre A', 'Leurre B', 'Leurre C'],
            answerLabel: 'Jul — Bande organisée',
          }),
        ]),
      ),
    );
    const bandeTrack = deezerTrack({
      id: 778,
      title: 'Bande organisée',
      artist: { name: 'Kofs' },
      preview: 'https://cdnt-preview.dzcdn.net/bande.mp3',
    });
    const previewFetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.hostname.includes('itunes.apple.com')) {
        return jsonResponse({
          results: [itunesTrack({ trackId: 98, trackName: 'Autre chanson', artistName: 'Autre' })],
        });
      }
      if (url.hostname.includes('api.deezer.com')) {
        if (url.pathname.startsWith('/track/')) {
          return jsonResponse({ error: 'detail down' }, 503);
        }
        return jsonResponse({ data: [bandeTrack] });
      }
      throw new Error(`URL inattendue : ${url}`);
    });
    const logs: QuizGenerationLogEntry[] = [];
    const generator = makeCustomPreviewGenerator(llmFetch, previewFetchFn, {
      logger: (entry) => logs.push(entry),
    });
    const skipped = await generator
      .generate({ theme: 'Rap français', count: 1 })
      .then(() => undefined)
      .catch((err) => (err as NoRoundsGeneratedError).skipped);
    expect(skipped?.[0]).toMatchObject({
      title: 'Bande organisée',
      reason: 'no_audio_source',
      failureCode: 'no_match',
    });
    const resolution = logs[0]?.details?.resolution as Array<Record<string, unknown>>;
    expect(
      resolution.some(
        (entry) => entry.code === 'no_match' && (entry.resultsCount as number) > 0,
      ),
    ).toBe(true);
    expect(
      previewFetchFn.mock.calls.some(([input]) => String(input).includes('api.deezer.com/track/778')),
    ).toBe(true);
  });

  it('distingue provider_error quand iTunes et Deezer échouent sur toutes les variantes', async () => {
    const llmFetch = vi.fn(async () => llmReply(envelope([candidate()])));
    const logs: QuizGenerationLogEntry[] = [];
    const generator = makeGenerator(llmFetch, {
      previews: { itunesStatus: 500, deezerStatus: 500 },
      maxLlmCalls: 1,
      logger: (entry) => logs.push(entry),
    });
    let caught: NoRoundsGeneratedError | undefined;
    try {
      await generator.generate({ theme: 'Queen', count: 1 });
    } catch (err) {
      caught = err as NoRoundsGeneratedError;
    }
    expect(caught?.skipped[0]).toMatchObject({
      reason: 'no_audio_source',
      failureCode: 'provider_error',
    });
    const resolution = logs[0]?.details?.resolution as Array<Record<string, unknown>>;
    expect(resolution).toHaveLength(4);
    expect(
      resolution.every((entry) => entry.status === 'error' && entry.code === 'provider_error'),
    ).toBe(true);
  });
});

function unknownCandidate() {
  return candidate({
    title: 'Inconnu',
    artist: 'Nobody',
    options: ['Inconnu', 'A', 'B', 'C'],
    answerLabel: 'Nobody — Inconnu',
  });
}

function seededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('QuizGenerator — mélange serveur des propositions QCM', () => {
  const defaultOptions = [
    'Bohemian Rhapsody',
    'We Will Rock You',
    "Don't Stop Me Now",
    'Under Pressure',
  ];

  it('mélange les options d’une manche preview et remappe correctIndex sans altérer answerLabel', async () => {
    const llmFetch = vi.fn(async () => llmReply(envelope([candidate()])));
    const generator = makeGenerator(llmFetch, {
      previews: { itunes: [itunesTrack()] },
      rng: () => 0,
    });

    const result = await generator.generate({ theme: 'Queen', count: 1 });
    const round = result.rounds[0]!;
    expect(round.options).toEqual([
      'We Will Rock You',
      "Don't Stop Me Now",
      'Under Pressure',
      'Bohemian Rhapsody',
    ]);
    expect(round.correctIndex).toBe(3);
    expect(round.options[round.correctIndex]).toBe('Bohemian Rhapsody');
    expect(round.answerLabel).toBe('Queen — Bohemian Rhapsody');
    expect(round).toMatchObject({
      audioSource: 'preview',
      previewProvider: 'itunes',
      previewProviderId: '111',
      previewTitle: 'Bohemian Rhapsody',
      previewArtist: 'Queen',
    });
    expect([...round.options].sort()).toEqual([...defaultOptions].sort());
  });

  it('mélange aussi après normalisation d’un préfixe artiste et en repli YouTube', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply(
        envelope([
          candidate({
            options: ['Queen — Bohemian Rhapsody', 'We Will Rock You', "Don't Stop Me Now", 'Under Pressure'],
          }),
        ]),
      ),
    );
    const youtubeSearch = vi.fn(async () => [
      { videoId: 'fJ9rUzIMcZQ', title: 'Queen - Bohemian Rhapsody (Official Video)' },
    ]);
    const generator = makeGenerator(llmFetch, {
      previews: {},
      youtubeSearch,
      rng: () => 0,
    });

    const result = await generator.generate({ theme: 'Queen', count: 1 });
    const round = result.rounds[0]!;
    expect(round).toMatchObject({
      audioSource: 'youtube',
      youtube: 'fJ9rUzIMcZQ',
      answerLabel: 'Queen — Bohemian Rhapsody',
    });
    expect(round.options).toEqual([
      'We Will Rock You',
      "Don't Stop Me Now",
      'Under Pressure',
      'Bohemian Rhapsody',
    ]);
    expect(round.options[round.correctIndex]).toBe('Bohemian Rhapsody');
    expect(round.correctIndex).toBe(3);
  });

  it('mélange les manches image vérifiées comme les manches imageMissing', async () => {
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
      llmReply(
        envelope(
          [
            {
              title: 'Tour Eiffel',
              artist: 'Paris',
              question: 'Quel monument est représenté ?',
              options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
              correctIndex: 0,
              answerLabel: 'Paris — Tour Eiffel',
              imageUrl: 'https://images.test/eiffel.png',
            },
            {
              title: 'Louvre',
              artist: 'Paris',
              question: 'Quel monument est représenté ?',
              options: ['Louvre', 'Orsay', 'Pompidou', 'Versailles'],
              correctIndex: 0,
              answerLabel: 'Paris — Louvre',
              imageUrl: 'http://127.0.0.1/secret.png',
            },
          ],
          'Monuments',
        ),
      ),
    );
    const generator = makeGenerator(llmFetch, {
      previews: {},
      maxLlmCalls: 1,
      imageResolver,
      rng: () => 0,
    });

    const result = await generator.generate({
      theme: 'Monuments',
      count: 2,
      mediaMode: 'image',
    });
    expect(result.rounds).toHaveLength(2);
    expect(result.rounds[0]).toMatchObject({
      image: 'https://images.test/eiffel.png',
      options: ['Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur', 'Tour Eiffel'],
      correctIndex: 3,
      answerLabel: 'Paris — Tour Eiffel',
    });
    expect(result.rounds[0]!.options[result.rounds[0]!.correctIndex]).toBe('Tour Eiffel');
    expect(result.rounds[1]).toMatchObject({
      imageMissing: true,
      options: ['Orsay', 'Pompidou', 'Versailles', 'Louvre'],
      correctIndex: 3,
      answerLabel: 'Paris — Louvre',
    });
    expect(result.rounds[1]!.options[result.rounds[1]!.correctIndex]).toBe('Louvre');
    expect(result.rounds[1]!.image).toBeUndefined();
  });

  it('mélange sans vérification (skipVerification) et en mode chanson', async () => {
    const llmFetch = vi.fn(async () =>
      llmReply(
        envelope([
          songCandidate('Somebody To Love', 'Queen', {
            options: ['Somebody To Love', 'Leurre A', 'Leurre B', 'Leurre C'],
          }),
        ]),
      ),
    );
    const generator = makeGenerator(llmFetch, {
      previews: {},
      maxLlmCalls: 1,
      rng: () => 0,
    });

    const result = await generator.generate({
      theme: 'Bohemian Rhapsody — Queen',
      mode: 'song',
      count: 1,
      skipVerification: true,
    });
    expect(result.rounds[0]).toMatchObject({
      audioMissing: true,
      options: ['Leurre A', 'Leurre B', 'Leurre C', 'Somebody To Love'],
      correctIndex: 3,
      answerLabel: 'Queen — Somebody To Love',
    });
    expect(result.rounds[0]!.options[result.rounds[0]!.correctIndex]).toBe('Somebody To Love');
    expect(result.sources).toEqual({ preview: 0, youtube: 0, unverified: 1 });
  });

  it('produit des positions variées sur N générations et conserve la bonne réponse', async () => {
    const llmFetch = vi.fn(async () => llmReply(envelope([candidate()])));
    const generator = makeGenerator(llmFetch, {
      previews: { itunes: [itunesTrack()] },
      rng: seededRng(2026),
    });
    const positions: number[] = [];
    for (let i = 0; i < 24; i += 1) {
      const result = await generator.generate({ theme: 'Queen', count: 1 });
      const round = result.rounds[0]!;
      expect(round.options).toHaveLength(4);
      expect([...round.options].sort()).toEqual([...defaultOptions].sort());
      expect(round.options[round.correctIndex]).toBe('Bohemian Rhapsody');
      expect(round.answerLabel).toBe('Queen — Bohemian Rhapsody');
      positions.push(round.correctIndex);
    }
    expect(new Set(positions)).toEqual(new Set([0, 1, 2, 3]));
  });
});


describe('QuizGenerator — garde-fou global anti-doublon inter-manches', () => {
  const blueBird = candidate({
    title: 'Blue Bird',
    artist: 'Toshiki Kadomatsu',
    options: ['Blue Bird', 'Ride on Time', 'Sparkle', 'Plastic Love'],
    correctIndex: 0,
    answerLabel: 'Toshiki Kadomatsu — Blue Bird',
  });
  const takeOnMeWithBlueBirdDecoy = candidate({
    title: 'Take On Me',
    artist: 'a-ha',
    options: ['Take On Me', 'Blue Bird', 'The Sun Always Shines on T.V.', 'Hunting High and Low'],
    correctIndex: 0,
    answerLabel: 'a-ha — Take On Me',
  });
  const takeOnMeClean = candidate({
    title: 'Take On Me',
    artist: 'a-ha',
    options: ['Take On Me', 'The Sun Always Shines on T.V.', 'Hunting High and Low', 'Stay on These Roads'],
    correctIndex: 0,
    answerLabel: 'a-ha — Take On Me',
  });

  it('accepte un leurre Blue Bird réutilisé comme bonne réponse (2 occurrences, aucun retry)', async () => {
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(llmReply(envelope([blueBird, takeOnMeWithBlueBirdDecoy], 'Tubes 80')));
    const generator = makeGenerator(llmFetch, {
      previews: {
        itunes: [
          itunesTrack({
            trackId: 701,
            trackName: 'Blue Bird',
            artistName: 'Toshiki Kadomatsu',
            previewUrl: 'https://audio.test/blue-bird.m4a',
          }),
          itunesTrack({
            trackId: 702,
            trackName: 'Take On Me',
            artistName: 'a-ha',
            previewUrl: 'https://audio.test/take-on-me.m4a',
          }),
        ],
      },
    });

    const result = await generator.generate({ theme: 'Tubes 80', count: 2 });

    expect(llmFetch).toHaveBeenCalledTimes(1);
    expect(result.count).toBe(2);
    expect(result.rounds.map((round) => round.answerLabel)).toEqual([
      'Toshiki Kadomatsu — Blue Bird',
      'a-ha — Take On Me',
    ]);
    expect(result.skipped).toEqual([]);
    const blueBirdOccurrences = result.rounds
      .flatMap((round) => round.options)
      .filter((option) => optionDuplicateKey(option) === optionDuplicateKey('Blue Bird'));
    expect(blueBirdOccurrences).toHaveLength(2);
  });

  it('rejette une manche au même titre canonique et artiste avec duplicate_round et retente', async () => {
    const logs: QuizGenerationLogEntry[] = [];
    const duplicateRoundCandidate = candidate({
      title: 'Blue Bird (Remastered)',
      artist: 'Toshiki Kadomatsu',
      options: ['Blue Bird (Remastered)', 'Morceau A', 'Morceau B', 'Morceau C'],
      correctIndex: 0,
      answerLabel: 'Toshiki Kadomatsu — Blue Bird (Remastered)',
    });
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(llmReply(envelope([blueBird, duplicateRoundCandidate], 'Tubes 80')))
      .mockResolvedValueOnce(llmReply(envelope([takeOnMeClean], 'Tubes 80')));
    const generator = makeGenerator(llmFetch, {
      previews: {
        itunes: [
          itunesTrack({
            trackId: 701,
            trackName: 'Blue Bird',
            artistName: 'Toshiki Kadomatsu',
            previewUrl: 'https://audio.test/blue-bird.m4a',
          }),
          itunesTrack({
            trackId: 702,
            trackName: 'Take On Me',
            artistName: 'a-ha',
            previewUrl: 'https://audio.test/take-on-me.m4a',
          }),
        ],
      },
      logger: (entry) => logs.push(entry),
    });

    const result = await generator.generate({ theme: 'Tubes 80', count: 2 });

    expect(llmFetch).toHaveBeenCalledTimes(2);
    expect(result.count).toBe(2);
    expect(result.rounds.map((round) => round.answerLabel)).toEqual([
      'Toshiki Kadomatsu — Blue Bird',
      'a-ha — Take On Me',
    ]);
    expect(result.skipped).toEqual([
      expect.objectContaining({
        title: 'Blue Bird (Remastered)',
        reason: 'duplicate',
        failureCode: 'duplicate_round',
        conflictRoundIndex: 0,
        conflictRoundTitle: 'Blue Bird',
        conflictText: 'Blue Bird',
        conflictKind: 'title',
        conflictOccurrences: 2,
      }),
    ]);
    expect(result.skipped[0]!.detail).toMatch(/duplicate_round/);
    expect(result.skipped[0]!.detail).toMatch(/même titre canonique et le même artiste/);

    const secondPrompt = String(
      JSON.parse(String((llmFetch.mock.calls[1] as unknown as [string, RequestInit])[1].body))
        .messages[1].content,
    );
    expect(secondPrompt).toContain(
      "aucune proposition ne doit apparaître plus de 2 fois sur l'ensemble du quiz, jamais 3 fois ; privilégie des propositions uniques",
    );
    expect(secondPrompt).toMatch(/« Blue Bird \(Remastered\) » \(manche\) est déjà présente dans manche 1 « Blue Bird »/);

    const finalLog = logs.at(-1)!;
    expect(finalLog).toMatchObject({ requestedCount: 2, count: 2, llmCalls: 2, maxLlmCalls: 6 });
    expect(finalLog.details?.duplicateGuard).toMatchObject({
      llmCalls: 2,
      maxLlmCalls: 6,
      maxValidationRetries: 5,
      maxHttpRetries: 5,
      intraRoundRejected: 0,
      acrossQuizRejected: 1,
      duplicateRoundRejected: 1,
    });
    expect((finalLog.details?.duplicateGuard as { conflicts: unknown[] }).conflicts).toEqual([
      expect.objectContaining({
        text: 'Blue Bird (Remastered)',
        kind: 'title',
        conflictingText: 'Blue Bird',
        conflictingKind: 'title',
        conflictingRoundIndex: 0,
        conflictingRoundTitle: 'Blue Bird',
        occurrenceCount: 2,
        limitExceeded: false,
        conflictReason: 'duplicate_round',
      }),
    ]);
  });

  it('détecte un doublon entre lots successifs et transmet les conflits dans avoid et le retryNote', async () => {
    const first = batchCandidate(1);
    const badSecond = candidate({
      title: 'Titre 1',
      artist: 'Artiste 1',
      options: ['Titre 1', 'Leurre B 2', 'Leurre C 2', 'Leurre D 2'],
      correctIndex: 0,
      answerLabel: 'Artiste 1 — Titre 1',
    });
    const cleanSecond = batchCandidate(2);
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(llmReply(envelope([first], 'Mix')))
      .mockResolvedValueOnce(llmReply(envelope([badSecond], 'Mix')))
      .mockResolvedValueOnce(llmReply(envelope([cleanSecond], 'Mix')));
    const generator = makeCatalogueGenerator(llmFetch, [1, 2], { maxLlmCalls: 3 });

    const result = await generator.generate({ theme: 'Mix', count: 2 });

    expect(llmFetch).toHaveBeenCalledTimes(3);
    expect(result.rounds.map((round) => round.answerLabel)).toEqual([
      'Artiste 1 — Titre 1',
      'Artiste 2 — Titre 2',
    ]);
    expect(result.skipped).toEqual([
      expect.objectContaining({
        title: 'Titre 1',
        reason: 'duplicate',
        failureCode: 'duplicate_round',
        conflictRoundIndex: 0,
        conflictRoundTitle: 'Titre 1',
        conflictText: 'Titre 1',
        conflictKind: 'title',
        conflictOccurrences: 2,
      }),
    ]);
    const thirdPrompt = String(
      JSON.parse(String((llmFetch.mock.calls[2] as unknown as [string, RequestInit])[1].body))
        .messages[1].content,
    );
    expect(thirdPrompt).toMatch(/« Titre 1 ».+manche 1 « Titre 1 »/);
    expect(thirdPrompt).toContain(
      "aucune proposition ne doit apparaître plus de 2 fois sur l'ensemble du quiz, jamais 3 fois ; privilégie des propositions uniques",
    );
  });

  it('retente jusqu’à 5 réponses rejetées puis réussit au 6e appel LLM', async () => {
    const logs: QuizGenerationLogEntry[] = [];
    const duplicatedRound = candidate({
      title: 'Blue Bird',
      artist: 'Toshiki Kadomatsu',
      options: ['Blue Bird', 'Blue Bird (Live)', 'Sparkle', 'Plastic Love'],
      correctIndex: 0,
      answerLabel: 'Toshiki Kadomatsu — Blue Bird',
    });
    const llmFetch = vi.fn();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      llmFetch.mockResolvedValueOnce(llmReply(envelope([duplicatedRound], 'Tubes 80')));
    }
    llmFetch.mockResolvedValueOnce(llmReply(envelope([blueBird], 'Tubes 80')));
    const generator = makeGenerator(llmFetch, {
      previews: {
        itunes: [
          itunesTrack({
            trackId: 701,
            trackName: 'Blue Bird',
            artistName: 'Toshiki Kadomatsu',
            previewUrl: 'https://audio.test/blue-bird.m4a',
          }),
        ],
      },
      logger: (entry) => logs.push(entry),
    });

    const result = await generator.generate({ theme: 'Tubes 80', count: 1 });

    expect(llmFetch).toHaveBeenCalledTimes(6);
    expect(result.count).toBe(1);
    expect(result.rounds[0]).toMatchObject({
      answerLabel: 'Toshiki Kadomatsu — Blue Bird',
      options: ['Blue Bird', 'Ride on Time', 'Sparkle', 'Plastic Love'],
    });
    const finalLog = logs.at(-1)!;
    expect(finalLog).toMatchObject({ llmCalls: 6, maxLlmCalls: 6, count: 1 });
    expect(finalLog.details?.duplicateGuard).toMatchObject({
      llmCalls: 6,
      maxLlmCalls: 6,
      maxValidationRetries: 5,
      intraRoundRejected: 5,
    });
    const retryPrompt = String(
      JSON.parse(String((llmFetch.mock.calls[5] as unknown as [string, RequestInit])[1].body))
        .messages[1].content,
    );
    expect(retryPrompt).toMatch(/Blue Bird/);
    expect(retryPrompt).toMatch(/quasi identiques/i);
  });

  it('génère 40 manches uniques sans dépasser le budget LLM adapté', async () => {
    const logs: QuizGenerationLogEntry[] = [];
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(
        llmReply(envelope(Array.from({ length: 15 }, (_, idx) => batchCandidate(idx + 1)), 'Mix 40')),
      )
      .mockResolvedValueOnce(
        llmReply(envelope(Array.from({ length: 15 }, (_, idx) => batchCandidate(idx + 16)), 'Mix 40')),
      )
      .mockResolvedValueOnce(
        llmReply(envelope(Array.from({ length: 12 }, (_, idx) => batchCandidate(idx + 31)), 'Mix 40')),
      );
    const generator = makeCatalogueGenerator(
      llmFetch,
      Array.from({ length: 42 }, (_, idx) => idx + 1),
      { logger: (entry) => logs.push(entry) },
    );

    const result = await generator.generate({ theme: 'Mix 40', count: 40 });

    expect(llmFetch).toHaveBeenCalledTimes(3);
    expect(result.count).toBe(40);
    expect(result.rounds).toHaveLength(40);
    expect(result.skipped).toEqual([]);
    const allOptions = result.rounds.flatMap((round) => round.options);
    expect(allOptions).toHaveLength(160);
    expect(new Set(allOptions.map(optionDuplicateKey)).size).toBe(160);
    expect(new Set(result.rounds.map((round) => round.answerLabel)).size).toBe(40);
    const finalLog = logs.at(-1)!;
    expect(finalLog).toMatchObject({ requestedCount: 40, count: 40, llmCalls: 3, maxLlmCalls: 8 });
    expect(finalLog.details?.duplicateGuard).toMatchObject({
      llmCalls: 3,
      maxLlmCalls: 8,
      acrossQuizRejected: 0,
      intraRoundRejected: 0,
    });
  });

  it('accepte 2 occurrences du même leurre puis rejette la 3e avec duplicate_option_limit et retente', async () => {
    const logs: QuizGenerationLogEntry[] = [];
    const sharedDecoyRound = (i: number, decoy: string) =>
      candidate({
        title: `Titre ${i}`,
        artist: `Artiste ${i}`,
        options: [`Titre ${i}`, decoy, `Leurre B ${i}`, `Leurre C ${i}`],
        correctIndex: 0,
        answerLabel: `Artiste ${i} — Titre ${i}`,
      });
    const round1 = sharedDecoyRound(1, 'Leurre Partagé');
    const round2 = sharedDecoyRound(2, 'Leurre Partagé (Live)');
    const round3 = sharedDecoyRound(3, 'Leurre Partagé - Remastered 2011');
    const cleanRound4 = sharedDecoyRound(4, 'Leurre A 4');
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(llmReply(envelope([round1, round2, round3], 'Mix')))
      .mockResolvedValueOnce(llmReply(envelope([cleanRound4], 'Mix')));
    const generator = makeCatalogueGenerator(llmFetch, [1, 2, 3, 4], {
      logger: (entry) => logs.push(entry),
    });

    const result = await generator.generate({ theme: 'Mix', count: 3 });

    expect(llmFetch).toHaveBeenCalledTimes(2);
    expect(result.rounds.map((round) => round.answerLabel)).toEqual([
      'Artiste 1 — Titre 1',
      'Artiste 2 — Titre 2',
      'Artiste 4 — Titre 4',
    ]);
    const sharedKey = optionDuplicateKey('Leurre Partagé');
    const occurrences = result.rounds
      .flatMap((round) => round.options)
      .filter((option) => optionDuplicateKey(option) === sharedKey);
    expect(occurrences).toHaveLength(2);
    expect(result.skipped).toEqual([
      expect.objectContaining({
        title: 'Titre 3',
        reason: 'duplicate_option_limit',
        failureCode: 'duplicate_option_limit',
        conflictRoundIndex: 0,
        conflictRoundTitle: 'Titre 1',
        conflictText: 'Leurre Partagé',
        conflictKind: 'option',
        conflictOccurrences: 3,
      }),
    ]);
    expect(result.skipped[0]!.detail).toMatch(/duplicate_option_limit/);
    expect(result.skipped[0]!.detail).toMatch(/3e fois/);
    expect(result.skipped[0]!.detail).toMatch(/2 occurrences/);
    expect(result.skipped[0]!.detail).toMatch(/jamais 3 fois/);

    const secondPrompt = String(
      JSON.parse(String((llmFetch.mock.calls[1] as unknown as [string, RequestInit])[1].body))
        .messages[1].content,
    );
    expect(secondPrompt).toContain(
      "aucune proposition ne doit apparaître plus de 2 fois sur l'ensemble du quiz, jamais 3 fois ; privilégie des propositions uniques",
    );
    expect(secondPrompt).toMatch(/Leurre Partagé - Remastered 2011/);
    expect(secondPrompt).toMatch(/3e fois/);

    const finalLog = logs.at(-1)!;
    expect(finalLog.details?.duplicateGuard).toMatchObject({
      acrossQuizRejected: 1,
      duplicateOptionLimitRejected: 1,
      maxOptionOccurrences: 2,
      conflicts: [
        expect.objectContaining({
          text: 'Leurre Partagé - Remastered 2011',
          kind: 'option',
          conflictingText: 'Leurre Partagé',
          occurrenceCount: 3,
          limitExceeded: true,
          conflictReason: 'option_limit',
        }),
      ],
    });
  });

  it('met à jour le compteur global du leurre entre deux lots successifs (2e acceptée, 3e rejetée)', async () => {
    const sharedDecoyRound = (i: number, decoy: string) =>
      candidate({
        title: `Titre ${i}`,
        artist: `Artiste ${i}`,
        options: [`Titre ${i}`, decoy, `Leurre B ${i}`, `Leurre C ${i}`],
        correctIndex: 0,
        answerLabel: `Artiste ${i} — Titre ${i}`,
      });
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(llmReply(envelope([sharedDecoyRound(1, 'Leurre Partagé')], 'Mix 3')))
      .mockResolvedValueOnce(
        llmReply(
          envelope(
            [
              sharedDecoyRound(2, 'Leurre Partagé'),
              sharedDecoyRound(3, 'Leurre Partagé (Remastered)'),
              sharedDecoyRound(4, 'Leurre A 4'),
            ],
            'Mix 3',
          ),
        ),
      );
    const generator = makeCatalogueGenerator(llmFetch, [1, 2, 3, 4], { maxLlmCalls: 2 });

    const result = await generator.generate({ theme: 'Mix 3', count: 3 });

    expect(llmFetch).toHaveBeenCalledTimes(2);
    expect(result.rounds.map((round) => round.answerLabel)).toEqual([
      'Artiste 1 — Titre 1',
      'Artiste 2 — Titre 2',
      'Artiste 4 — Titre 4',
    ]);
    expect(result.skipped).toEqual([
      expect.objectContaining({
        title: 'Titre 3',
        reason: 'duplicate_option_limit',
        failureCode: 'duplicate_option_limit',
        conflictOccurrences: 3,
      }),
    ]);
    const sharedKey = optionDuplicateKey('Leurre Partagé');
    expect(
      result.rounds
        .flatMap((round) => round.options)
        .filter((option) => optionDuplicateKey(option) === sharedKey),
    ).toHaveLength(2);
  });

  it('accepte les cas de log Emmenez-moi et Je te donne réutilisés en bonne réponse après un leurre', async () => {
    const laBoheme = candidate({
      title: 'La Bohème',
      artist: 'Charles Aznavour',
      options: ['La Bohème', 'Emmenez-moi', 'Hier encore', 'For me formidable'],
      correctIndex: 0,
      answerLabel: 'Charles Aznavour — La Bohème',
    });
    const emmenezMoi = candidate({
      title: 'Emmenez-moi',
      artist: 'Charles Aznavour',
      options: ['Emmenez-moi', 'La Bohème', 'Sur ma vie', 'À ma fille'],
      correctIndex: 0,
      answerLabel: 'Charles Aznavour — Emmenez-moi',
    });
    const quandOnArrive = candidate({
      title: 'Quand on arrive en ville',
      artist: 'Jean-Jacques Goldman',
      options: ['Quand on arrive en ville', 'Je te donne', 'Envole-moi', 'Comme toi'],
      correctIndex: 0,
      answerLabel: 'Jean-Jacques Goldman — Quand on arrive en ville',
    });
    const jeTeDonne = candidate({
      title: 'Je te donne',
      artist: 'Jean-Jacques Goldman',
      options: ['Je te donne', 'Quand on arrive en ville', 'Là-bas', 'Tournent les violons'],
      correctIndex: 0,
      answerLabel: 'Jean-Jacques Goldman — Je te donne',
    });
    const itunes = [
      itunesTrack({ trackId: 801, trackName: 'La Bohème', artistName: 'Charles Aznavour', previewUrl: 'https://audio.test/boheme.m4a' }),
      itunesTrack({ trackId: 802, trackName: 'Emmenez-moi', artistName: 'Charles Aznavour', previewUrl: 'https://audio.test/emmenez.m4a' }),
      itunesTrack({ trackId: 803, trackName: 'Quand on arrive en ville', artistName: 'Jean-Jacques Goldman', previewUrl: 'https://audio.test/ville.m4a' }),
      itunesTrack({ trackId: 804, trackName: 'Je te donne', artistName: 'Jean-Jacques Goldman', previewUrl: 'https://audio.test/jete.m4a' }),
    ];
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(
        llmReply(envelope([laBoheme, emmenezMoi, quandOnArrive, jeTeDonne], 'Variétés françaises')),
      );
    const generator = makeGenerator(llmFetch, { previews: { itunes } });

    const result = await generator.generate({ theme: 'Variétés françaises', count: 4 });

    expect(llmFetch).toHaveBeenCalledTimes(1);
    expect(result.rounds.map((round) => round.answerLabel)).toEqual([
      'Charles Aznavour — La Bohème',
      'Charles Aznavour — Emmenez-moi',
      'Jean-Jacques Goldman — Quand on arrive en ville',
      'Jean-Jacques Goldman — Je te donne',
    ]);
    expect(result.skipped).toEqual([]);
    const options = result.rounds.flatMap((round) => round.options);
    expect(options.filter((option) => optionDuplicateKey(option) === optionDuplicateKey('Emmenez-moi'))).toHaveLength(2);
    expect(options.filter((option) => optionDuplicateKey(option) === optionDuplicateKey('Je te donne'))).toHaveLength(2);
  });

  it('expose la règle de 2 occurrences maximum dans les prompts audio et image', () => {
    const rule =
      "aucune proposition ne doit apparaître plus de 2 fois sur l'ensemble du quiz, jamais 3 fois ; privilégie des propositions uniques";
    expect(SYSTEM_PROMPT).toContain(rule);
    expect(IMAGE_SYSTEM_PROMPT).toContain(rule);
    expect(SYSTEM_PROMPT).toContain('deux manches ne doivent jamais porter le même morceau/œuvre');
    expect(IMAGE_SYSTEM_PROMPT).toContain('deux manches ne doivent jamais porter le même morceau/œuvre');
  });

  it('génère 25 manches en deux lots parallèles et journalise les temps par phase', async () => {
    const logs: QuizGenerationLogEntry[] = [];
    const firstBatch = Array.from({ length: 15 }, (_, idx) => batchCandidate(idx + 1));
    const secondBatch = Array.from({ length: 10 }, (_, idx) => batchCandidate(idx + 16));
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(llmReply(envelope(firstBatch, 'Quiz 25')))
      .mockResolvedValueOnce(llmReply(envelope(secondBatch, 'Quiz 25')));
    const generator = makeCatalogueGenerator(
      llmFetch,
      Array.from({ length: 25 }, (_, idx) => idx + 1),
      { logger: (entry) => logs.push(entry) },
    );

    const result = await generator.generate({ theme: 'Quiz 25', count: 25 });

    expect(llmFetch).toHaveBeenCalledTimes(2);
    expect(result.count).toBe(25);
    expect(result.rounds).toHaveLength(25);
    expect(result.skipped).toEqual([]);
    expect(new Set(result.rounds.map((round) => round.answerLabel)).size).toBe(25);
    const allOptions = result.rounds.flatMap((round) => round.options);
    expect(new Set(allOptions.map(optionDuplicateKey)).size).toBe(allOptions.length);
    const prompts = llmFetch.mock.calls.map((call) =>
      String(JSON.parse(String((call as unknown as [string, RequestInit])[1].body)).messages[1].content),
    );
    expect(prompts[0]).toContain('Il reste 25 manches');
    expect(prompts[0]).toContain('Propose 15 candidats');
    expect(prompts[1]).toContain('Il reste 25 manches');
    expect(prompts[1]).toContain('Propose 15 candidats');

    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      event: 'ai_quiz_generation',
      level: 'info',
      requestedCount: 25,
      count: 25,
      llmCalls: 2,
      maxLlmCalls: 7,
    });
    const timings = logs[0]!.timings!;
    expect(timings.referenceMs).toBeGreaterThanOrEqual(0);
    expect(timings.llmMs).toBeGreaterThanOrEqual(0);
    expect(timings.resolutionMs).toBeGreaterThanOrEqual(0);
    expect(timings.totalMs).toBeGreaterThanOrEqual(0);
    expect(timings.batches).toHaveLength(2);
    expect(timings.batches[0]).toMatchObject({
      index: 0,
      candidateCount: 15,
      missing: 25,
      produced: 15,
      status: 'ok',
    });
    expect(timings.batches[1]).toMatchObject({
      index: 1,
      candidateCount: 15,
      missing: 25,
      produced: 10,
      status: 'ok',
    });
    expect(timings.batches[0]!.llmMs).toBeGreaterThanOrEqual(0);
    expect(timings.batches[0]!.resolutionMs).toBeGreaterThanOrEqual(0);
    expect(timings.totalMs).toBeGreaterThanOrEqual(
      timings.referenceMs + timings.llmMs + timings.resolutionMs - 5,
    );
  });
});

describe('QuizGenerator — vagues parallèles, timeouts et préservation partielle', () => {
  function abortableHangingFetch() {
    return vi.fn(
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          const fail = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          if (signal?.aborted) fail();
          else signal?.addEventListener('abort', fail, { once: true });
        }),
    );
  }

  it('ne réessaie jamais un timeout dans le client même avec maxRetries 5 et loggue les diagnostics', async () => {
    const logs: QuizGenerationLogEntry[] = [];
    const llmFetch = abortableHangingFetch();
    const generator = makeGenerator(llmFetch, {
      previews: {},
      maxRetries: 5,
      timeoutMs: 15,
      logger: (entry) => logs.push(entry),
    });

    let caught: LLMGenerationError | undefined;
    try {
      await generator.generate({ theme: 'Queen', count: 1 });
    } catch (err) {
      caught = err as LLMGenerationError;
    }
    expect(caught).toBeInstanceOf(LLMGenerationError);
    expect(caught).toMatchObject({
      name: 'LLMGenerationError',
      message: "Le service d'IA n'a pas répondu à temps.",
      diagnostic: {
        failureType: 'llm_timeout',
        code: 'timeout',
        details: { attempt: 1, maxAttempts: 6, reason: 'attempt_timeout', timeoutMs: 15 },
      },
    });
    // Un seul appel HTTP a été tenté : pas de seconde tentative aveugle de 60 s.
    expect(llmFetch).toHaveBeenCalledTimes(1);
    expect(logs).toHaveLength(1);
    const errorLog = logs[0]!;
    expect(errorLog).toMatchObject({
      event: 'ai_quiz_generation',
      level: 'error',
      code: 'timeout',
      error: 'LLMGenerationError',
      llmCalls: 1,
      count: 0,
      details: {
        llm: {
          failureType: 'llm_timeout',
          code: 'timeout',
          details: { attempt: 1, reason: 'attempt_timeout' },
        },
      },
    });
    expect(errorLog.timings?.batches).toEqual([
      expect.objectContaining({
        index: 0,
        candidateCount: 5,
        missing: 1,
        produced: 0,
        status: 'failed',
        errorCode: 'timeout',
        attempts: 1,
      }),
    ]);
    expect(errorLog.timings!.llmMs).toBeGreaterThanOrEqual(0);
  });

  it('génère 30 manches en une vague de 2 appels parallèles sans doubler llmMs', async () => {
    const logs: QuizGenerationLogEntry[] = [];
    let nextCall = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const llmFetch = vi.fn(async () => {
      const callIndex = nextCall;
      nextCall += 1;
      const start = callIndex === 0 ? 1 : 16;
      await new Promise((resolve) => setTimeout(resolve, 60));
      await gate;
      return llmReply(
        envelope(
          Array.from({ length: 15 }, (_, idx) => batchCandidate(start + idx)),
          'Quiz 30',
        ),
      );
    });
    const generator = makeCatalogueGenerator(
      llmFetch,
      Array.from({ length: 30 }, (_, idx) => idx + 1),
      { logger: (entry) => logs.push(entry), timeoutMs: 5000 },
    );

    const pending = generator.generate({ theme: 'Quiz 30', count: 30 });
    // Les deux lots de la vague doivent être en vol simultanément.
    await vi.waitFor(() => expect(llmFetch).toHaveBeenCalledTimes(2), { timeout: 1000 });
    release();
    const result = await pending;

    expect(llmFetch).toHaveBeenCalledTimes(2);
    expect(result.count).toBe(30);
    expect(result.rounds).toHaveLength(30);
    expect(result.skipped).toEqual([]);
    const prompts = llmFetch.mock.calls.map((call) =>
      String(JSON.parse(String((call as unknown as [string, RequestInit])[1].body)).messages[1].content),
    );
    expect(prompts[0]).toContain('Il reste 30 manches');
    expect(prompts[0]).toContain('Propose 15 candidats');
    expect(prompts[1]).toContain('Il reste 30 manches');
    expect(prompts[1]).toContain('Propose 15 candidats');

    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      level: 'info',
      count: 30,
      llmCalls: 2,
      maxLlmCalls: 7,
    });
    const timings = logs[0]!.timings!;
    expect(timings.batches).toHaveLength(2);
    expect(timings.batches.map((batch) => batch.status)).toEqual(['ok', 'ok']);
    expect(timings.batches.map((batch) => batch.produced)).toEqual([15, 15]);
    const batchLlmTotal = timings.batches.reduce((sum, batch) => sum + batch.llmMs, 0);
    const maxBatchLlm = Math.max(...timings.batches.map((batch) => batch.llmMs));
    expect(batchLlmTotal).toBeGreaterThanOrEqual(60);
    // llmMs mesure le temps mural de la vague (proche du lot le plus long),
    // pas la somme des deux appels parallèles.
    expect(timings.llmMs).toBeLessThanOrEqual(maxBatchLlm + 30);
    expect(timings.llmMs).toBeLessThan(batchLlmTotal);
  });

  it('conserve le lot réussi puis relance les manches manquantes après le timeout d un autre lot', async () => {
    const logs: QuizGenerationLogEntry[] = [];
    let callIndex = 0;
    const llmFetch = vi.fn((_url: unknown, init?: RequestInit) => {
      const index = callIndex;
      callIndex += 1;
      if (index === 0) {
        return Promise.resolve(
          llmReply(
            envelope(
              Array.from({ length: 15 }, (_, i) => batchCandidate(i + 1)),
              'Quiz 30',
            ),
          ),
        );
      }
      if (index === 1) return abortableHangingFetch()(_url, init);
      if (index === 2) {
        return Promise.resolve(
          llmReply(
            envelope(
              Array.from({ length: 15 }, (_, i) => batchCandidate(i + 16)),
              'Quiz 30',
            ),
          ),
        );
      }
      throw new Error('appel LLM inattendu');
    });
    const generator = makeCatalogueGenerator(
      llmFetch,
      Array.from({ length: 30 }, (_, idx) => idx + 1),
      { timeoutMs: 30, logger: (entry) => logs.push(entry) },
    );

    const result = await generator.generate({ theme: 'Quiz 30', count: 30 });

    expect(llmFetch).toHaveBeenCalledTimes(3);
    expect(result.count).toBe(30);
    expect(result.rounds).toHaveLength(30);
    expect(result.skipped).toEqual([]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      level: 'info',
      count: 30,
      llmCalls: 3,
      maxLlmCalls: 7,
    });
    const batches = logs[0]!.timings!.batches;
    expect(batches).toHaveLength(3);
    expect(batches[0]).toMatchObject({ index: 0, status: 'ok', produced: 15, candidateCount: 15 });
    expect(batches[1]).toMatchObject({
      index: 1,
      status: 'failed',
      produced: 0,
      errorCode: 'timeout',
      attempts: 1,
    });
    expect(batches[2]).toMatchObject({
      index: 2,
      status: 'ok',
      produced: 15,
      candidateCount: 15,
      missing: 15,
    });
  });

  it('conserve les manches partielles quand le nouvel essai des manquantes expire aussi', async () => {
    const logs: QuizGenerationLogEntry[] = [];
    let callIndex = 0;
    const hanging = abortableHangingFetch();
    const llmFetch = vi.fn((_url: unknown, init?: RequestInit) => {
      const index = callIndex;
      callIndex += 1;
      if (index === 0) {
        return Promise.resolve(
          llmReply(
            envelope(
              Array.from({ length: 15 }, (_, i) => batchCandidate(i + 1)),
              'Quiz 30',
            ),
          ),
        );
      }
      if (index === 1 || index === 2) return hanging(_url, init);
      throw new Error('appel LLM inattendu');
    });
    const generator = makeCatalogueGenerator(
      llmFetch,
      Array.from({ length: 30 }, (_, idx) => idx + 1),
      { timeoutMs: 25, logger: (entry) => logs.push(entry) },
    );

    const result = await generator.generate({ theme: 'Quiz 30', count: 30 });

    expect(llmFetch).toHaveBeenCalledTimes(3);
    expect(result.requestedCount).toBe(30);
    expect(result.count).toBe(15);
    expect(result.rounds).toHaveLength(15);
    expect(result.skipped).toEqual([]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      level: 'warn',
      count: 15,
      requestedCount: 30,
      llmCalls: 3,
    });
    const batches = logs[0]!.timings!.batches;
    expect(batches.map((batch) => batch.status)).toEqual(['ok', 'failed', 'failed']);
    expect(batches[1]).toMatchObject({ errorCode: 'timeout', attempts: 1, produced: 0 });
    expect(batches[2]).toMatchObject({ errorCode: 'timeout', attempts: 1, produced: 0 });
  });

  it('plafonne une tentative par le budget global de génération et préserve les manches partielles', async () => {
    const logs: QuizGenerationLogEntry[] = [];
    let callIndex = 0;
    const hanging = abortableHangingFetch();
    const llmFetch = vi.fn((_url: unknown, init?: RequestInit) => {
      const index = callIndex;
      callIndex += 1;
      if (index === 0) {
        return Promise.resolve(
          llmReply(
            envelope(
              Array.from({ length: 15 }, (_, i) => batchCandidate(i + 1)),
              'Quiz 30',
            ),
          ),
        );
      }
      if (index >= 1) return hanging(_url, init);
      throw new Error('appel LLM inattendu');
    });
    const generator = makeCatalogueGenerator(
      llmFetch,
      Array.from({ length: 30 }, (_, idx) => idx + 1),
      { timeoutMs: 500, generationBudgetMs: 50, logger: (entry) => logs.push(entry) },
    );

    const startedAt = Date.now();
    const result = await generator.generate({ theme: 'Quiz 30', count: 30 });
    const elapsed = Date.now() - startedAt;

    // Le budget global (50 ms) prime sur le timeout par tentative (500 ms).
    expect(elapsed).toBeLessThan(300);
    expect(llmFetch.mock.calls.length).toBeLessThanOrEqual(3);
    expect(result.requestedCount).toBe(30);
    expect(result.count).toBe(15);
    expect(result.rounds).toHaveLength(15);
    expect(logs).toHaveLength(1);
    const batches = logs[0]!.timings!.batches;
    expect(batches[0]).toMatchObject({ status: 'ok', produced: 15 });
    expect(batches[1]).toMatchObject({
      status: 'failed',
      produced: 0,
      errorCode: 'timeout',
      attempts: 1,
    });
  });

  it('fusionne et déduplique les lots parallèles (doublon de manche et 3e occurrence d option)', async () => {
    const logs: QuizGenerationLogEntry[] = [];
    const sharedDecoyRound = (i: number, decoy: string) =>
      candidate({
        title: `Titre ${i}`,
        artist: `Artiste ${i}`,
        options: [`Titre ${i}`, decoy, `Leurre B ${i}`, `Leurre C ${i}`],
        correctIndex: 0,
        answerLabel: `Artiste ${i} — Titre ${i}`,
      });
    const firstLot = [
      sharedDecoyRound(1, 'Leurre Partagé'),
      sharedDecoyRound(2, 'Leurre Partagé (Live)'),
      batchCandidate(3),
      batchCandidate(4),
      batchCandidate(5),
      batchCandidate(6),
    ];
    const duplicateRound = candidate({
      title: 'Titre 1',
      artist: 'Artiste 1',
      options: ['Titre 1', 'Autre Leurre A', 'Autre Leurre B', 'Autre Leurre C'],
      correctIndex: 0,
      answerLabel: 'Artiste 1 — Titre 1',
    });
    const secondLot = [
      duplicateRound,
      sharedDecoyRound(7, 'Leurre Partagé - Remastered 2011'),
      ...Array.from({ length: 10 }, (_, idx) => batchCandidate(idx + 8)),
    ];
    const llmFetch = vi
      .fn()
      .mockResolvedValueOnce(llmReply(envelope(firstLot, 'Mix 16')))
      .mockResolvedValueOnce(llmReply(envelope(secondLot, 'Mix 16')));
    const generator = makeGenerator(llmFetch, {
      previews: {},
      logger: (entry) => logs.push(entry),
      maxLlmCalls: 4,
    });

    const result = await generator.generate({
      theme: 'Mix 16',
      count: 16,
      skipVerification: true,
    });

    expect(llmFetch).toHaveBeenCalledTimes(2);
    expect(result.count).toBe(16);
    expect(result.rounds).toHaveLength(16);
    expect(new Set(result.rounds.map((round) => round.answerLabel)).size).toBe(16);
    expect(result.skipped).toEqual([
      expect.objectContaining({
        title: 'Titre 1',
        reason: 'duplicate',
        failureCode: 'duplicate_round',
        conflictOccurrences: 2,
      }),
      expect.objectContaining({
        title: 'Titre 7',
        reason: 'duplicate_option_limit',
        failureCode: 'duplicate_option_limit',
        conflictOccurrences: 3,
      }),
    ]);
    const sharedKey = optionDuplicateKey('Leurre Partagé');
    expect(
      result.rounds
        .flatMap((round) => round.options)
        .filter((option) => optionDuplicateKey(option) === sharedKey),
    ).toHaveLength(2);
    const prompts = llmFetch.mock.calls.map((call) =>
      String(JSON.parse(String((call as unknown as [string, RequestInit])[1].body)).messages[1].content),
    );
    expect(prompts[0]).toContain('Il reste 16 manches');
    expect(prompts[0]).toContain('Propose 12 candidats');
    expect(prompts[1]).toContain('Il reste 16 manches');
    expect(prompts[1]).toContain('Propose 12 candidats');
    const finalLog = logs.at(-1)!;
    expect(finalLog.timings?.batches.map((batch) => batch.produced)).toEqual([6, 10]);
    expect(finalLog.details?.duplicateGuard).toMatchObject({
      acrossQuizRejected: 2,
      duplicateOptionLimitRejected: 1,
      duplicateRoundRejected: 1,
    });
  });

  it('borne à 3 lots parallèles et 15 candidats par appel pour 100 manches', async () => {
    const logs: QuizGenerationLogEntry[] = [];
    let callIndex = 0;
    let active = 0;
    let maxActive = 0;
    const prompts: string[] = [];
    const llmFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const index = callIndex;
      callIndex += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      prompts.push(
        String(JSON.parse(String(init?.body)).messages[1].content),
      );
      await new Promise((resolve) => setTimeout(resolve, 15));
      active -= 1;
      const start = index * 15 + 1;
      return llmReply(
        envelope(
          Array.from({ length: 15 }, (_, idx) => batchCandidate(start + idx)),
          'Quiz 100',
        ),
      );
    });
    const generator = makeGenerator(llmFetch, {
      previews: {},
      maxLlmCalls: undefined,
      logger: (entry) => logs.push(entry),
    });

    const result = await generator.generate({
      theme: 'Mix 100',
      count: 100,
      skipVerification: true,
    });

    expect(llmFetch).toHaveBeenCalledTimes(7);
    expect(maxActive).toBe(AI_LLM_MAX_PARALLEL_BATCHES);
    expect(result.count).toBe(100);
    expect(result.rounds).toHaveLength(100);
    expect(result.skipped).toEqual([]);
    expect(prompts).toHaveLength(7);
    for (const prompt of prompts) {
      const match = prompt.match(/Propose (\d+) candidats/);
      expect(match).not.toBeNull();
      expect(Number(match![1])).toBeLessThanOrEqual(AI_MAX_CANDIDATES);
    }
    expect(prompts[0]).toContain('Il reste 100 manches');
    expect(prompts[0]).toContain('Propose 15 candidats');
    expect(prompts[1]).toContain('Il reste 100 manches');
    expect(prompts[2]).toContain('Il reste 100 manches');
    expect(prompts[3]).toContain('Il reste 55 manches');
    expect(prompts[4]).toContain('Il reste 55 manches');
    expect(prompts[5]).toContain('Il reste 55 manches');
    expect(prompts[6]).toContain('Il reste 10 manches');
    expect(prompts[6]).toContain('Propose 12 candidats');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      level: 'warn',
      count: 100,
      requestedCount: 100,
      llmCalls: 7,
      maxLlmCalls: 12,
    });
    expect(logs[0]!.timings!.batches).toHaveLength(7);
    expect(
      logs[0]!.timings!.batches.every(
        (batch) => batch.status === 'ok' && batch.candidateCount <= AI_MAX_CANDIDATES,
      ),
    ).toBe(true);
  });
});
