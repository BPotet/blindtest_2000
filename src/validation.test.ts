import { describe, it, expect } from 'vitest';
import { answerSchema, createQuizSchema, createRoomSchema } from './validation';

const baseRound = {
  startSeconds: 0,
  durationSeconds: 20,
  question: 'Quelle est la capitale ?',
  options: ['Paris', 'Lyon'],
  correctIndex: 0,
};

describe('createQuizSchema — lien YouTube facultatif', () => {
  it('accepte une manche AVEC lien YouTube (extrait ID)', () => {
    const parsed = createQuizSchema.parse({
      title: 'T',
      rounds: [{ ...baseRound, youtube: 'https://youtu.be/dQw4w9WgXcQ' }],
    });
    expect(parsed.rounds[0].youtube).toBe('dQw4w9WgXcQ');
  });

  it('accepte une manche SANS lien (quiz pur) -> youtube vide', () => {
    expect(createQuizSchema.parse({ title: 'T', rounds: [{ ...baseRound }] }).rounds[0].youtube).toBe('');
    expect(
      createQuizSchema.parse({ title: 'T', rounds: [{ ...baseRound, youtube: '   ' }] }).rounds[0].youtube,
    ).toBe('');
  });

  it('refuse un lien fourni mais invalide', () => {
    // « coucou » : ni un ID de 11 caractères, ni une URL YouTube analysable.
    expect(() =>
      createQuizSchema.parse({ title: 'T', rounds: [{ ...baseRound, youtube: 'coucou' }] }),
    ).toThrow();
  });
});

describe('createQuizSchema — image facultative', () => {
  it('accepte une URL d\'image http(s)', () => {
    const p = createQuizSchema.parse({
      title: 'T',
      rounds: [{ ...baseRound, image: 'https://exemple.com/photo.jpg' }],
    });
    expect(p.rounds[0].image).toBe('https://exemple.com/photo.jpg');
  });

  it('sans image -> chaîne vide', () => {
    expect(createQuizSchema.parse({ title: 'T', rounds: [{ ...baseRound }] }).rounds[0].image).toBe('');
  });

  it('refuse une URL d\'image non http(s)', () => {
    expect(() =>
      createQuizSchema.parse({ title: 'T', rounds: [{ ...baseRound, image: 'javascript:alert(1)' }] }),
    ).toThrow();
  });
});


describe('createRoomSchema — mode de réponse', () => {
  it('accepte qcm, write et l’absence (défaut qcm)', () => {
    expect(createRoomSchema.parse({ quizId: 'q1' }).answerMode).toBeUndefined();
    expect(createRoomSchema.parse({ quizId: 'q1', answerMode: 'qcm' }).answerMode).toBe('qcm');
    expect(createRoomSchema.parse({ quizId: 'q1', answerMode: 'write' }).answerMode).toBe('write');
  });

  it('refuse un mode de réponse inconnu', () => {
    expect(() => createRoomSchema.parse({ quizId: 'q1', answerMode: 'oral' })).toThrow();
  });
});

describe('answerSchema — QCM ou réponse écrite', () => {
  it('accepte un index QCM valide', () => {
    expect(answerSchema.parse({ optionIndex: 0 })).toEqual({ optionIndex: 0 });
    expect(answerSchema.parse({ optionIndex: 5 })).toEqual({ optionIndex: 5 });
  });

  it('accepte une réponse écrite artiste + titre (au moins un non vide)', () => {
    expect(answerSchema.parse({ artist: 'Queen', title: 'Bohemian Rhapsody' })).toEqual({
      artist: 'Queen',
      title: 'Bohemian Rhapsody',
    });
    expect(answerSchema.parse({ title: 'Tenet' })).toEqual({ artist: '', title: 'Tenet' });
    expect(answerSchema.parse({ artist: 'Queen' })).toEqual({ artist: 'Queen', title: '' });
  });

  it('refuse un index hors bornes, une réponse vide ou un mélange de champs', () => {
    expect(() => answerSchema.parse({ optionIndex: -1 })).toThrow();
    expect(() => answerSchema.parse({ optionIndex: 6 })).toThrow();
    expect(() => answerSchema.parse({ artist: '  ', title: '   ' })).toThrow();
    expect(() => answerSchema.parse({})).toThrow();
    expect(() => answerSchema.parse({ optionIndex: 0, title: 'X' })).toThrow();
  });
});

describe('createQuizSchema — métadonnées exactes previewTitle/previewArtist', () => {
  it('conserve previewTitle et previewArtist nettoyés', () => {
    const parsed = createQuizSchema.parse({
      title: 'T',
      rounds: [{ ...baseRound, previewTitle: '  La vie en rose ', previewArtist: ' Édith Piaf  ' }],
    });
    expect(parsed.rounds[0].previewTitle).toBe('La vie en rose');
    expect(parsed.rounds[0].previewArtist).toBe('Édith Piaf');
  });

  it('omet les métadonnées absentes ou vides', () => {
    const parsed = createQuizSchema.parse({
      title: 'T',
      rounds: [{ ...baseRound, previewTitle: '   ', previewArtist: '' }],
    });
    expect(parsed.rounds[0].previewTitle).toBeUndefined();
    expect(parsed.rounds[0].previewArtist).toBeUndefined();
  });
});
