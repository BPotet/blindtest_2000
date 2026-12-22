import { describe, it, expect } from 'vitest';
import { createQuizSchema, previewSearchSchema } from './validation';

const baseRound = {
  startSeconds: 0,
  durationSeconds: 20,
  question: 'Quel est ce morceau ?',
  options: ['A', 'B'],
  correctIndex: 0,
};

const baseQuiz = { title: 'Quiz preview', rounds: [baseRound] };

describe('createQuizSchema — manches preview', () => {
  it('accepte une manche preview Deezer sans lien YouTube', () => {
    const parsed = createQuizSchema.parse({
      ...baseQuiz,
      rounds: [
        {
          ...baseRound,
          audioSource: 'preview',
          previewProvider: 'deezer',
          previewProviderId: '4091937401',
          artworkUrl: 'https://cdn-images.dzcdn.net/cover.jpg',
          durationSeconds: 30,
        },
      ],
    });
    const round = parsed.rounds[0];
    expect(round.youtube).toBe('');
    expect(round.audioSource).toBe('preview');
    expect(round.previewProvider).toBe('deezer');
    expect(round.previewProviderId).toBe('4091937401');
    expect(round.durationSeconds).toBe(30);
  });

  it('accepte une manche preview iTunes avec URL d\'extrait et de pochette', () => {
    const parsed = createQuizSchema.parse({
      ...baseQuiz,
      rounds: [
        {
          ...baseRound,
          previewProvider: 'itunes',
          previewProviderId: '123',
          previewUrl: 'https://audio-ssl.itunes.apple.com/preview.m4a',
          artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/x/300x300bb.jpg',
        },
      ],
    });
    expect(parsed.rounds[0].previewUrl).toBe('https://audio-ssl.itunes.apple.com/preview.m4a');
  });

  it('refuse une manche preview sans fournisseur ou sans identifiant', () => {
    expect(() =>
      createQuizSchema.parse({
        ...baseQuiz,
        rounds: [{ ...baseRound, audioSource: 'preview', previewProviderId: '123' }],
      }),
    ).toThrow();
    expect(() =>
      createQuizSchema.parse({
        ...baseQuiz,
        rounds: [{ ...baseRound, audioSource: 'preview', previewProvider: 'itunes' }],
      }),
    ).toThrow();
    expect(() =>
      createQuizSchema.parse({
        ...baseQuiz,
        rounds: [{ ...baseRound, previewProvider: 'deezer' }],
      }),
    ).toThrow();
  });

  it('refuse un extrait preview de plus de 30 secondes mais autorise YouTube jusqu\'à 60 s', () => {
    expect(() =>
      createQuizSchema.parse({
        ...baseQuiz,
        rounds: [
          {
            ...baseRound,
            audioSource: 'preview',
            previewProvider: 'itunes',
            previewProviderId: '123',
            durationSeconds: 31,
          },
        ],
      }),
    ).toThrow(/30 secondes/);
    const youtube = createQuizSchema.parse({
      ...baseQuiz,
      rounds: [{ ...baseRound, youtube: 'dQw4w9WgXcQ', durationSeconds: 60 }],
    });
    expect(youtube.rounds[0].durationSeconds).toBe(60);
  });

  it('refuse des URLs de preview/pochette invalides', () => {
    expect(() =>
      createQuizSchema.parse({
        ...baseQuiz,
        rounds: [
          {
            ...baseRound,
            audioSource: 'preview',
            previewProvider: 'itunes',
            previewProviderId: '123',
            previewUrl: 'javascript:alert(1)',
          },
        ],
      }),
    ).toThrow();
    expect(() =>
      createQuizSchema.parse({
        ...baseQuiz,
        rounds: [{ ...baseRound, artworkUrl: 'pas-une-url' }],
      }),
    ).toThrow();
  });
});

describe('previewSearchSchema', () => {
  it('exige une requête de 2 à 120 caractères', () => {
    expect(previewSearchSchema.parse({ q: ' Queen ' }).q).toBe('Queen');
    expect(() => previewSearchSchema.parse({ q: 'a' })).toThrow();
    expect(() => previewSearchSchema.parse({})).toThrow();
    expect(() => previewSearchSchema.parse({ q: 'x'.repeat(121) })).toThrow();
  });
});
