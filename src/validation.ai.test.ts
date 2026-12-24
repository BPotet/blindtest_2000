import { describe, it, expect } from 'vitest';
import { aiChatSchema, generateQuizSchema } from './validation';

describe('generateQuizSchema', () => {
  it('accepte un thème seul et applique les défauts côté générateur', () => {
    const parsed = generateQuizSchema.parse({ theme: '  Années 80  ' });
    expect(parsed.theme).toBe('Années 80');
    expect(parsed.count).toBeUndefined();
    expect(parsed.mode).toBeUndefined();
    expect(parsed.durationSeconds).toBeUndefined();
  });

  it('accepte les bornes valides (mode, compteur, durée, titre)', () => {
    const parsed = generateQuizSchema.parse({
      theme: 'Tubes pop',
      count: 20,
      mode: 'song',
      durationSeconds: 30,
      title: 'Mon quiz',
    });
    expect(parsed).toEqual({
      theme: 'Tubes pop',
      count: 20,
      mode: 'song',
      durationSeconds: 30,
      title: 'Mon quiz',
    });
    expect(generateQuizSchema.parse({ theme: 'ok', count: 1, durationSeconds: 5 }).count).toBe(1);
    expect(generateQuizSchema.parse({ theme: 'ok', count: 30 }).count).toBe(30);
    expect(generateQuizSchema.parse({ theme: 'ok', count: 50 }).count).toBe(50);
    expect(generateQuizSchema.parse({ theme: 'ok', count: 100 }).count).toBe(100);
    expect(generateQuizSchema.parse({ theme: 'ok', mediaMode: 'audio' }).mediaMode).toBe('audio');
    expect(generateQuizSchema.parse({ theme: 'ok', mediaMode: 'image' }).mediaMode).toBe('image');
    expect(generateQuizSchema.parse({ theme: 'ok' }).mediaMode).toBeUndefined();
    expect(generateQuizSchema.parse({ theme: 'ok', skipVerification: true }).skipVerification).toBe(true);
    expect(generateQuizSchema.parse({ theme: 'ok' }).skipVerification).toBeUndefined();
  });

  it('refuse un thème vide, trop court ou trop long', () => {
    expect(generateQuizSchema.safeParse({ theme: '' }).success).toBe(false);
    expect(generateQuizSchema.safeParse({ theme: ' a ' }).success).toBe(false);
    expect(generateQuizSchema.safeParse({ theme: 'x'.repeat(301) }).success).toBe(false);
    expect(generateQuizSchema.safeParse({ theme: 'x'.repeat(300) }).success).toBe(true);
  });

  it('refuse des bornes hors limites ou des types inattendus', () => {
    expect(generateQuizSchema.safeParse({ theme: 'ok', count: 0 }).success).toBe(false);
    const tooMany = generateQuizSchema.safeParse({ theme: 'ok', count: 101 });
    expect(tooMany.success).toBe(false);
    if (!tooMany.success) {
      expect(tooMany.error.issues[0]?.message).toContain('entre 1 et 100');
    }
    expect(generateQuizSchema.safeParse({ theme: 'ok', count: 2.5 }).success).toBe(false);
    expect(generateQuizSchema.safeParse({ theme: 'ok', durationSeconds: 4 }).success).toBe(false);
    expect(generateQuizSchema.safeParse({ theme: 'ok', durationSeconds: 31 }).success).toBe(false);
    expect(generateQuizSchema.safeParse({ theme: 'ok', mode: 'artist' }).success).toBe(false);
    expect(generateQuizSchema.safeParse({ theme: 'ok', mediaMode: 'video' }).success).toBe(false);
    expect(generateQuizSchema.safeParse({ theme: 'ok', skipVerification: 'oui' }).success).toBe(false);
    expect(generateQuizSchema.safeParse({ theme: 'ok', title: 'x'.repeat(121) }).success).toBe(false);
    expect(generateQuizSchema.safeParse({}).success).toBe(false);
  });
});

describe('aiChatSchema', () => {
  const draftRound = (i: number) => ({
    previewProvider: 'itunes',
    previewProviderId: String(i),
    previewTitle: `Titre ${i}`,
    previewArtist: `Artiste ${i}`,
    answerLabel: `Artiste ${i} — Titre ${i}`,
    options: [`Titre ${i}`, 'A', 'B', 'C'],
    correctIndex: 0,
  });

  it('accepte un brouillon jusqu à 100 manches et refuse 101', () => {
    const hundred = Array.from({ length: 100 }, (_, i) => draftRound(i));
    expect(
      aiChatSchema.safeParse({ message: 'Ajoute une manche', draft: { title: 'Quiz', rounds: hundred } })
        .success,
    ).toBe(true);
    expect(
      aiChatSchema.safeParse({
        message: 'Ajoute une manche',
        draft: { title: 'Quiz', rounds: [...hundred, draftRound(101)] },
      }).success,
    ).toBe(false);
  });
});
