import { describe, it, expect } from 'vitest';
import { generateQuizSchema } from './validation';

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
  });

  it('refuse un thème vide, trop court ou trop long', () => {
    expect(generateQuizSchema.safeParse({ theme: '' }).success).toBe(false);
    expect(generateQuizSchema.safeParse({ theme: ' a ' }).success).toBe(false);
    expect(generateQuizSchema.safeParse({ theme: 'x'.repeat(301) }).success).toBe(false);
    expect(generateQuizSchema.safeParse({ theme: 'x'.repeat(300) }).success).toBe(true);
  });

  it('refuse des bornes hors limites ou des types inattendus', () => {
    expect(generateQuizSchema.safeParse({ theme: 'ok', count: 0 }).success).toBe(false);
    expect(generateQuizSchema.safeParse({ theme: 'ok', count: 21 }).success).toBe(false);
    expect(generateQuizSchema.safeParse({ theme: 'ok', count: 2.5 }).success).toBe(false);
    expect(generateQuizSchema.safeParse({ theme: 'ok', durationSeconds: 4 }).success).toBe(false);
    expect(generateQuizSchema.safeParse({ theme: 'ok', durationSeconds: 31 }).success).toBe(false);
    expect(generateQuizSchema.safeParse({ theme: 'ok', mode: 'artist' }).success).toBe(false);
    expect(generateQuizSchema.safeParse({ theme: 'ok', title: 'x'.repeat(121) }).success).toBe(false);
    expect(generateQuizSchema.safeParse({}).success).toBe(false);
  });
});
