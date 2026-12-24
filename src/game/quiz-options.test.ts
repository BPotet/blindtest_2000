import { describe, it, expect } from 'vitest';
import {
  QuizOptionRegistry,
  describeQuizOptionConflict,
  findDuplicateOptions,
  hasDuplicateOptions,
  optionDuplicateKey,
  shuffleOptionsWithAnswer,
} from './quiz-options';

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

describe('shuffleOptionsWithAnswer', () => {
  it('mélange uniformément les options et remappe correctIndex pour toutes les positions', () => {
    const options = ['A', 'B', 'C', 'D'];
    for (let correctIndex = 0; correctIndex < options.length; correctIndex += 1) {
      for (const rng of [() => 0, () => 0.999999, seededRng(42 + correctIndex)]) {
        const result = shuffleOptionsWithAnswer(options, correctIndex, rng);
        expect(result.options).toHaveLength(4);
        expect([...result.options].sort()).toEqual([...options].sort());
        expect(result.options[result.correctIndex]).toBe(options[correctIndex]);
      }
    }
  });

  it('avec un aléa à 0, décale la bonne réponse de l’index 0 vers l’index 3', () => {
    const result = shuffleOptionsWithAnswer(
      ['Bohemian Rhapsody', 'We Will Rock You', "Don't Stop Me Now", 'Under Pressure'],
      0,
      () => 0,
    );
    expect(result.options).toEqual([
      'We Will Rock You',
      "Don't Stop Me Now",
      'Under Pressure',
      'Bohemian Rhapsody',
    ]);
    expect(result.correctIndex).toBe(3);
  });

  it('ne mute jamais le tableau d’origine et retourne une nouvelle référence', () => {
    const options = ['A', 'B', 'C', 'D'];
    const snapshot = [...options];
    const result = shuffleOptionsWithAnswer(options, 1, () => 0);
    expect(options).toEqual(snapshot);
    expect(result.options).not.toBe(options);
    expect(result.options[result.correctIndex]).toBe('B');
  });

  it('reste exact même avec des options dupliquées (permutation d’indices)', () => {
    const options = ['A', 'A', 'B', 'C'];
    const result = shuffleOptionsWithAnswer(options, 1, () => 0);
    // Permutation d'indices avec rng=0 : ordre [1, 2, 3, 0].
    expect(result.options).toEqual(['A', 'B', 'C', 'A']);
    expect(result.correctIndex).toBe(0);
  });

  it('borne un aléa hors [0, 1) ou non fini sans produire d’index invalide', () => {
    const options = ['A', 'B', 'C', 'D'];
    const expectedZero = shuffleOptionsWithAnswer(options, 0, () => 0);
    for (const rng of [() => -1, () => Number.NaN, () => Number.POSITIVE_INFINITY]) {
      const result = shuffleOptionsWithAnswer(options, 0, rng);
      expect(result).toEqual(expectedZero);
    }
    const expectedOne = shuffleOptionsWithAnswer(options, 0, () => 0.999999);
    expect(shuffleOptionsWithAnswer(options, 0, () => 2)).toEqual(expectedOne);
    expect(shuffleOptionsWithAnswer(options, 0, () => 1)).toEqual(expectedOne);
  });

  it('laisse un correctIndex hors bornes inchangé sans inventer de réponse', () => {
    const options = ['A', 'B', 'C', 'D'];
    expect(shuffleOptionsWithAnswer(options, -1, () => 0).correctIndex).toBe(-1);
    expect(shuffleOptionsWithAnswer(options, 4, () => 0).correctIndex).toBe(4);
    expect(shuffleOptionsWithAnswer([], 0, () => 0)).toEqual({ options: [], correctIndex: 0 });
    expect(shuffleOptionsWithAnswer(['A'], 0, () => 0)).toEqual({
      options: ['A'],
      correctIndex: 0,
    });
  });

  it('répartit chaque option uniformément sur les 4 positions', () => {
    const rng = seededRng(2000);
    const counts = [0, 0, 0, 0];
    const iterations = 12_000;
    for (let i = 0; i < iterations; i += 1) {
      const result = shuffleOptionsWithAnswer(['A', 'B', 'C', 'D'], 0, rng);
      counts[result.correctIndex]! += 1;
    }
    // Espérance = 3000 par position ; tolérance large et déterministe (> 10σ).
    for (const count of counts) {
      expect(count).toBeGreaterThan(2500);
      expect(count).toBeLessThan(3500);
    }
  });
});

describe('détection des doublons et quasi-doublons d’options QCM', () => {
  it('normalise casse, accents, ponctuation et espaces', () => {
    expect(optionDuplicateKey('Blue Bird')).toBe('blue bird');
    expect(optionDuplicateKey('  BLUE-bird ! ')).toBe('blue bird');
    expect(optionDuplicateKey('Été')).toBe(optionDuplicateKey('ete'));
    expect(hasDuplicateOptions(['Blue Bird', 'blue-bird', 'Autre', 'Encore'])).toBe(true);
    expect(hasDuplicateOptions(['Été', 'ete', 'Hiver', 'Automne'])).toBe(true);
  });

  it('considère les variantes d’édition comme un même titre', () => {
    const variants = [
      'Blue Bird',
      'Blue Bird (Remastered 2011)',
      'Blue Bird - Live',
      'Blue Bird [Deluxe]',
      'Blue Bird (Taylor’s Version)',
      'Blue Bird feat. Someone',
    ];
    for (const variant of variants) {
      expect(optionDuplicateKey(variant)).toBe('blue bird');
    }
    expect(
      hasDuplicateOptions([
        'Blue Bird',
        'Blue Bird (Remastered 2011)',
        'Ride on Time',
        'Sparkle',
      ]),
    ).toBe(true);
  });

  it('signale les occurrences suivantes avec leur première occurrence', () => {
    expect(findDuplicateOptions(['Blue Bird', 'Ride on Time', 'Blue Bird', 'blue bird'])).toEqual([
      { index: 2, duplicateOf: 0, key: 'blue bird' },
      { index: 3, duplicateOf: 0, key: 'blue bird' },
    ]);
  });

  it('laisse passer des propositions réellement distinctes', () => {
    const options = [
      'Blue Bird',
      'Ride on Time',
      'Sparkle',
      'Plastic Love',
      'Blue Bird (Part 1)',
    ];
    for (const option of options) expect(optionDuplicateKey(option)).not.toBe('');
    expect(hasDuplicateOptions(['Blue Bird', 'Ride on Time', 'Sparkle', 'Plastic Love'])).toBe(
      false,
    );
    // Une partie numérotée reste un morceau distinct, pas un suffixe d'édition.
    expect(hasDuplicateOptions(['Blue Bird', 'Blue Bird (Part 1)', 'Ride on Time', 'Sparkle'])).toBe(
      false,
    );
  });
});


describe('QuizOptionRegistry — garde-fou anti-doublon inter-manches', () => {
  it('détecte un titre ou une proposition déjà présent dans une autre manche, variantes comprises', () => {
    const registry = new QuizOptionRegistry([
      {
        roundIndex: 0,
        title: 'Blue Bird',
        options: ['Blue Bird', 'Ride on Time', 'Sparkle', 'Plastic Love'],
      },
      {
        roundIndex: 1,
        title: 'Take On Me',
        options: ['Take On Me', 'Hunting High and Low', 'The Sun Always Shines on T.V.', 'Stay on These Roads'],
      },
    ]);

    const decoyConflict = registry.findRoundConflict({
      title: 'Plastic Love',
      options: ['Plastic Love', 'Dance Dance Dance', 'Windy Summer', "Love Talkin'"],
    });
    expect(decoyConflict).toMatchObject({
      text: 'Plastic Love',
      kind: 'option',
      existing: {
        roundIndex: 0,
        roundTitle: 'Blue Bird',
        text: 'Plastic Love',
        kind: 'option',
      },
    });
    expect(describeQuizOptionConflict(decoyConflict!)).toContain('manche 1 « Blue Bird »');

    const variantConflict = registry.findRoundConflict({
      title: 'Autre morceau',
      options: ['Autre morceau', 'Blue Bird (Live)', 'Autre encore', 'Encore un'],
    });
    expect(variantConflict).toMatchObject({
      text: 'Blue Bird (Live)',
      kind: 'option',
      existing: { text: 'Blue Bird', kind: 'title', roundTitle: 'Blue Bird' },
    });

    const titleConflict = registry.findRoundConflict({
      title: 'Sparkle (Remastered)',
      options: ['Morceau X', 'Morceau Y', 'Morceau Z', 'Morceau W'],
    });
    expect(titleConflict).toMatchObject({
      text: 'Sparkle (Remastered)',
      kind: 'title',
      existing: { text: 'Sparkle', kind: 'option', roundTitle: 'Blue Bird' },
    });
  });

  it('ignore la manche elle-même via excludeRoundIndex et reste insensible au clone', () => {
    const registry = new QuizOptionRegistry([
      { roundIndex: 0, title: 'Blue Bird', options: ['Blue Bird', 'Ride on Time', 'Sparkle', 'Plastic Love'] },
      { roundIndex: 1, title: 'Take On Me', options: ['Take On Me', 'Hunting High and Low', 'The Sun Always Shines on T.V.', 'Stay on These Roads'] },
    ]);
    expect(
      registry.findRoundConflict(
        { title: 'Blue Bird', options: ['Blue Bird', 'Ride on Time', 'Sparkle', 'Plastic Love'] },
        { excludeRoundIndex: 0 },
      ),
    ).toBeNull();

    const clone = registry.clone();
    clone.addRound({ roundIndex: 2, title: 'Nouveau', options: ['Nouveau', 'Inédit', 'Autre', 'Encore'] });
    expect(registry.findConflict('Nouveau', 'title')).toBeNull();
    expect(clone.findConflict('Nouveau', 'title')).toMatchObject({
      existing: { roundIndex: 2, text: 'Nouveau', kind: 'title' },
    });
    expect(
      clone.findRoundConflict({ title: 'Take On Me', options: ['Take On Me', 'Hunting High and Low', 'The Sun Always Shines on T.V.', 'Stay on These Roads'] }),
    ).toMatchObject({ existing: { roundIndex: 1, text: 'Take On Me', kind: 'title' } });
  });
});
