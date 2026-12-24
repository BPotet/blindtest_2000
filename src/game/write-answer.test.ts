import { describe, it, expect } from 'vitest';
import {
  answerFieldMatches,
  answerTokens,
  checkWrittenAnswer,
  describeWriteExpectation,
  expectedWriteAnswer,
  normalizeAnswer,
  type WriteRoundMeta,
} from './write-answer';

const songRound: WriteRoundMeta = {
  question: 'Quel est ce morceau ?',
  options: ['La vie en rose', 'Non, je ne regrette rien', 'La Bohème', 'Sous le ciel de Paris'],
  correctIndex: 0,
  answerLabel: 'Édith Piaf — La vie en rose',
  previewTitle: 'La vie en rose',
  previewArtist: 'Édith Piaf',
};

describe('write-answer — normalisation', () => {
  it('ignore accents, casse, ponctuation et articles de tête', () => {
    expect(normalizeAnswer('Édith Piaf')).toBe('edith piaf');
    expect(normalizeAnswer('  La Vie En Rose ! ')).toBe('vie en rose');
    expect(normalizeAnswer('L’Empire contre-attaque')).toBe('empire contre attaque');
  });

  it('ignore les mentions feat./ft. et les suffixes de variante', () => {
    expect(normalizeAnswer('Daft Punk feat. Pharrell Williams')).toBe('daft punk');
    expect(normalizeAnswer('La vie en rose (Remastered 2011)')).toBe('vie en rose');
    expect(normalizeAnswer('La vie en rose - Live')).toBe('vie en rose');
    expect(normalizeAnswer('La vie en rose Remastered 2011')).toBe('vie en rose');
    expect(normalizeAnswer('La vie en rose (Radio Edit)')).toBe('vie en rose');
    expect(normalizeAnswer('La vie en rose — Extended Mix')).toBe('vie en rose');
  });

  it('compare les champs avec une tolérance bornée aux petites fautes', () => {
    expect(answerFieldMatches('La vie en rose', 'la vie en rose')).toBe(true);
    expect(answerFieldMatches('Bohemian Rhapsody', 'bohemian rapsody')).toBe(true);
    expect(answerFieldMatches('Queen', 'Queen')).toBe(true);
    expect(answerFieldMatches('Queen', 'Queens')).toBe(true);
    expect(answerFieldMatches('Queen', 'King')).toBe(false);
    expect(answerFieldMatches('La vie en rose', 'La vie en noir')).toBe(false);
  });

  it('expose des tokens utiles pour les diagnostics', () => {
    expect(answerTokens('Édith Piaf — La vie en rose (Remastered)')).toEqual([
      'edith', 'piaf', 'la', 'vie', 'en', 'rose',
    ]);
  });
});

describe('write-answer — réponse attendue selon la manche', () => {
  it('utilise previewTitle/previewArtist pour un morceau', () => {
    expect(expectedWriteAnswer(songRound)).toMatchObject({
      title: 'La vie en rose',
      artist: 'Édith Piaf',
      category: null,
    });
  });

  it('déduit artiste et titre du libellé IA « Artiste — Titre » sans métadonnées', () => {
    const round: WriteRoundMeta = {
      question: 'Quel est ce morceau ?',
      options: ['La vie en rose', 'Autre'],
      correctIndex: 0,
      answerLabel: 'Édith Piaf — La vie en rose',
    };
    expect(expectedWriteAnswer(round)).toMatchObject({
      title: 'La vie en rose',
      artist: 'Édith Piaf',
    });
  });

  it('déduit artiste et titre du libellé hôte « Titre — Artiste »', () => {
    const round: WriteRoundMeta = {
      question: 'Quel est ce morceau ?',
      options: ['La vie en rose', 'Autre'],
      correctIndex: 0,
      answerLabel: 'La vie en rose — Édith Piaf',
    };
    expect(expectedWriteAnswer(round)).toMatchObject({
      title: 'La vie en rose',
      artist: 'Édith Piaf',
    });
  });

  it('question film : seule l’œuvre (bonne option) est attendue', () => {
    const round: WriteRoundMeta = {
      question: 'De quel film provient ce thème ?',
      options: ['Tenet', 'Dunkerque', 'Memento', 'Insomnia'],
      correctIndex: 0,
      answerLabel: 'Tenet — The Plan (Ludwig Göransson)',
    };
    const exp = expectedWriteAnswer(round);
    expect(exp).toMatchObject({ title: 'Tenet', category: 'film' });
    expect(exp.artist).toBeUndefined();
  });

  it('question année : l’année correcte est attendue', () => {
    const round: WriteRoundMeta = {
      question: 'En quelle année ce morceau est-il sorti ?',
      options: ['1987', '1990', '1982', '1995'],
      correctIndex: 0,
      answerLabel: '1987 — Never Gonna Give You Up (Rick Astley)',
    };
    expect(expectedWriteAnswer(round)).toMatchObject({ title: '1987', category: 'year' });
    expect(expectedWriteAnswer(round).artist).toBeUndefined();
  });

  it('question artiste : l’artiste correct est attendu', () => {
    const round: WriteRoundMeta = {
      question: 'Quel artiste interprète ce morceau ?',
      options: ['Rick Astley', 'George Michael', 'Prince', 'Phil Collins'],
      correctIndex: 0,
      answerLabel: 'Rick Astley — Never Gonna Give You Up',
    };
    expect(expectedWriteAnswer(round)).toMatchObject({ title: 'Rick Astley', category: 'artist' });
    expect(expectedWriteAnswer(round).artist).toBeUndefined();
  });

  it('repli sans métadonnées : libellé simple et bonne option', () => {
    const round: WriteRoundMeta = {
      question: 'Quel monument est représenté ?',
      options: ['Tour Eiffel', 'Arc de Triomphe', 'Notre-Dame', 'Sacré-Cœur'],
      correctIndex: 0,
      answerLabel: 'Paris — Tour Eiffel',
      previewTitle: 'Tour Eiffel',
      previewArtist: 'Paris',
    };
    expect(expectedWriteAnswer(round).title).toBe('Tour Eiffel');

    const bare: WriteRoundMeta = {
      question: 'Quel est ce morceau ?',
      options: ['Morceau X', 'Autre'],
      correctIndex: 0,
      answerLabel: 'Morceau X',
    };
    expect(expectedWriteAnswer(bare)).toMatchObject({ title: 'Morceau X' });
    expect(expectedWriteAnswer(bare).artist).toBeUndefined();
  });
});

describe('write-answer — validation tolérante et stricte', () => {
  it('accepte accents/casse/ponctuation/variantes', () => {
    expect(checkWrittenAnswer(songRound, { artist: 'edith piaf', title: 'La Vie En Rose (Remastered)' })).toBe(true);
    expect(checkWrittenAnswer(songRound, { artist: 'ÉDITH PIAF', title: 'la vie en rose - Live' })).toBe(true);
    expect(checkWrittenAnswer(songRound, { artist: 'Edith Piaf feat. X', title: 'La vie en rose' })).toBe(true);
  });

  it('accepte une petite faute de frappe bornée', () => {
    expect(checkWrittenAnswer(songRound, { artist: 'Edit Piaf', title: 'La vie en rose' })).toBe(true);
    expect(checkWrittenAnswer(songRound, { artist: 'Édith Piaf', title: 'La vie en rose' })).toBe(true);
  });

  it('accepte les champs inversés', () => {
    expect(checkWrittenAnswer(songRound, { artist: 'La vie en rose', title: 'Édith Piaf' })).toBe(true);
    expect(checkWrittenAnswer(songRound, { artist: 'La Vie En Rose (Remastered)', title: 'edith piaf' })).toBe(true);
  });

  it('accepte une saisie combinée artiste — titre dans un seul champ', () => {
    expect(checkWrittenAnswer(songRound, { artist: '', title: 'Édith Piaf - La vie en rose' })).toBe(true);
    expect(checkWrittenAnswer(songRound, { artist: 'La vie en rose — Édith Piaf', title: '' })).toBe(true);
  });

  it('refuse une mauvaise réponse ou une réponse incomplète pour un morceau', () => {
    expect(checkWrittenAnswer(songRound, { artist: 'Édith Piaf', title: 'Non, je ne regrette rien' })).toBe(false);
    expect(checkWrittenAnswer(songRound, { artist: 'Charles Trenet', title: 'La vie en rose' })).toBe(false);
    expect(checkWrittenAnswer(songRound, { artist: 'Édith Piaf', title: '' })).toBe(false);
    expect(checkWrittenAnswer(songRound, { artist: '', title: 'La vie en rose' })).toBe(false);
    expect(checkWrittenAnswer(songRound, { artist: '', title: '' })).toBe(false);
  });

  it('valide les manches d’œuvre, d’année et d’artiste sans artiste requis', () => {
    const film: WriteRoundMeta = {
      question: 'De quel film provient ce thème ?',
      options: ['Tenet', 'Dunkerque', 'Memento', 'Insomnia'],
      correctIndex: 0,
      answerLabel: 'Tenet — The Plan (Ludwig Göransson)',
    };
    expect(checkWrittenAnswer(film, { artist: '', title: 'tenet' })).toBe(true);
    expect(checkWrittenAnswer(film, { artist: 'Tenet', title: '' })).toBe(true);
    expect(checkWrittenAnswer(film, { artist: '', title: 'Inception' })).toBe(false);

    const year: WriteRoundMeta = {
      question: 'En quelle année ce morceau est-il sorti ?',
      options: ['1987', '1990', '1982', '1995'],
      correctIndex: 0,
      answerLabel: '1987 — Never Gonna Give You Up (Rick Astley)',
    };
    expect(checkWrittenAnswer(year, { artist: '', title: '1987' })).toBe(true);
    expect(checkWrittenAnswer(year, { artist: '', title: '1990' })).toBe(false);

    const artist: WriteRoundMeta = {
      question: 'Quel artiste interprète ce morceau ?',
      options: ['Rick Astley', 'George Michael', 'Prince', 'Phil Collins'],
      correctIndex: 0,
      answerLabel: 'Rick Astley — Never Gonna Give You Up',
    };
    expect(checkWrittenAnswer(artist, { artist: '', title: 'Rick Astley' })).toBe(true);
    expect(checkWrittenAnswer(artist, { artist: '', title: 'Prince' })).toBe(false);
  });

  it('tolère les variantes de titre dans le libellé de la manche', () => {
    const round: WriteRoundMeta = {
      question: 'Quel est ce morceau ?',
      options: ['Bohemian Rhapsody', 'We Will Rock You'],
      correctIndex: 0,
      answerLabel: 'Queen — Bohemian Rhapsody (2011 Remaster)',
      previewTitle: 'Bohemian Rhapsody',
      previewArtist: 'Queen',
    };
    expect(checkWrittenAnswer(round, { artist: 'Queen', title: 'Bohemian Rhapsody' })).toBe(true);
  });
});

describe('write-answer — libellés d’attente', () => {
  it('adapte les champs et la consigne à la catégorie de question', () => {
    expect(describeWriteExpectation('Quel est ce morceau ?')).toMatchObject({
      titleLabel: 'Titre',
      artistLabel: 'Artiste',
    });
    expect(describeWriteExpectation('En quelle année ce morceau est-il sorti ?')).toMatchObject({
      titleLabel: 'Année',
      artistLabel: null,
    });
    expect(describeWriteExpectation('Quel artiste interprète ce morceau ?')).toMatchObject({
      titleLabel: 'Artiste',
      artistLabel: null,
    });
    expect(describeWriteExpectation('De quel film provient ce thème ?')).toMatchObject({
      titleLabel: "Titre de l'œuvre",
      artistLabel: null,
    });
    expect(describeWriteExpectation('Quel est ce morceau ?').hint).toMatch(/artiste et le titre/i);
  });
});
