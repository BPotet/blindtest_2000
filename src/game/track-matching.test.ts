import { describe, it, expect } from 'vitest';
import {
  artistMatches,
  buildDeezerStructuredQuery,
  buildTrackQueryPlan,
  canonicalTrackTitle,
  coversMatchTokens,
  previewMatchesCandidate,
  simplifyArtistName,
  trackTitleMatches,
  trackTitleVariants,
} from './track-matching';

describe('track-matching — variantes de titre', () => {
  it('retire les suffixes d’édition entre parenthèses, crochets, feat et après tiret', () => {
    expect(trackTitleVariants('Bohemian Rhapsody - Remastered 2011')).toContain(
      'Bohemian Rhapsody',
    );
    expect(trackTitleVariants('Bohemian Rhapsody - 2011 Remaster')).toContain(
      'Bohemian Rhapsody',
    );
    expect(trackTitleVariants('Bohemian Rhapsody (Remastered 2011)')).toContain(
      'Bohemian Rhapsody',
    );
    expect(trackTitleVariants('Bohemian Rhapsody [Live at Wembley]')).toContain(
      'Bohemian Rhapsody',
    );
    expect(trackTitleVariants('Get Lucky (feat. Pharrell Williams)')).toContain('Get Lucky');
    expect(trackTitleVariants('Get Lucky feat. Pharrell Williams')).toContain('Get Lucky');
    expect(trackTitleVariants('Get Lucky ft. Pharrell Williams')).toContain('Get Lucky');
  });

  it('cumule plusieurs suffixes (édition + feat) récursivement', () => {
    const variants = trackTitleVariants(
      'Get Lucky (Album Version) feat. Pharrell Williams [Radio Edit]',
    );
    expect(variants[0]).toBe('Get Lucky (Album Version) feat. Pharrell Williams [Radio Edit]');
    expect(variants).toContain('Get Lucky');
    expect(variants.some((variant) => !variant.includes('feat.') && variant !== 'Get Lucky')).toBe(
      true,
    );
  });

  it('ne retire pas une partie numérotée significative du titre', () => {
    const variants = trackTitleVariants('Symphony (Part 1)');
    expect(variants).toEqual(['Symphony (Part 1)']);
    expect(trackTitleVariants('Symphony (Pt. 2)')).toEqual(['Symphony (Pt. 2)']);
    expect(trackTitleMatches('Symphony (Part 1)', 'Symphony (Part 2)')).toBe(false);
    expect(trackTitleMatches('Symphony (Pt. 1)', 'Symphony Part 1')).toBe(true);
  });

  it('dérive le titre canonique le plus court', () => {
    expect(canonicalTrackTitle('Bohemian Rhapsody - Remastered 2011')).toBe('Bohemian Rhapsody');
    expect(canonicalTrackTitle('Get Lucky (feat. Pharrell Williams)')).toBe('Get Lucky');
    expect(canonicalTrackTitle('Formidable')).toBe('Formidable');
  });
});

describe('track-matching — titres et alias', () => {
  it('accepte un titre catalogue qui contient des suffixes d’édition ou un featuring', () => {
    expect(
      trackTitleMatches('Bohemian Rhapsody - Remastered 2011', 'Bohemian Rhapsody'),
    ).toBe(true);
    expect(trackTitleMatches('Bohemian Rhapsody', 'Bohemian Rhapsody (Remastered 2011)')).toBe(
      true,
    );
    expect(trackTitleMatches('Get Lucky', 'Get Lucky (feat. Pharrell Williams)')).toBe(true);
  });

  it('rejette un titre réellement différent', () => {
    expect(trackTitleMatches('Bohemian Rhapsody', 'We Are The Champions')).toBe(false);
    expect(trackTitleMatches('Formidable', 'Papaoutai')).toBe(false);
  });

  it('normalise accents et ponctuation, avec alias pt/part et vol/volume', () => {
    expect(trackTitleMatches('Déjà Vu', 'Deja Vu')).toBe(true);
    expect(trackTitleMatches('Été 90', 'Ete 90')).toBe(true);
    expect(coversMatchTokens('Chanson pt 1', 'Chanson Part 1')).toBe(true);
    expect(coversMatchTokens('Chanson vol 2', 'Chanson Volume 2')).toBe(true);
  });
});

describe('track-matching — artistes', () => {
  it('rapproche accents, casse, The initial et ponctuation compacte', () => {
    expect(artistMatches('Beyoncé', 'Beyonce')).toBe(true);
    expect(artistMatches('The Beatles', 'Beatles')).toBe(true);
    expect(artistMatches('AC/DC', 'ACDC')).toBe(true);
    expect(artistMatches('R.E.M.', 'REM')).toBe(true);
  });

  it('gère les collaborations, featurings et artistes multiples', () => {
    expect(artistMatches('Daft Punk feat. Pharrell Williams', 'Daft Punk')).toBe(true);
    expect(
      artistMatches(
        'Daft Punk feat. Pharrell Williams',
        'Daft Punk, Pharrell Williams & Nile Rodgers',
      ),
    ).toBe(true);
    expect(artistMatches('Simon & Garfunkel', 'Simon and Garfunkel')).toBe(true);
    expect(artistMatches('Kofs, Jul', 'Kofs')).toBe(true);
    expect(simplifyArtistName('Daft Punk feat. Pharrell Williams')).toBe('Daft Punk');
    expect(simplifyArtistName('Jul (feat. Naps)')).toBe('Jul');
  });

  it('rejette un artiste réellement différent', () => {
    expect(artistMatches('Queen', 'Karaoke Band')).toBe(false);
    expect(artistMatches('Jul', 'Kofs')).toBe(false);
    expect(artistMatches('Stromae', 'Angèle')).toBe(false);
  });
});

describe('track-matching — correspondance d’un résultat catalogue', () => {
  it('accepte un extrait avec suffixe d’édition et le même artiste', () => {
    expect(
      previewMatchesCandidate(
        { title: 'Bohemian Rhapsody - Remastered 2011', artist: 'Queen' },
        { title: 'Bohemian Rhapsody', artist: 'Queen' },
      ),
    ).toBe(true);
  });

  it('accepte un featuring mentionné dans le titre du résultat', () => {
    expect(
      previewMatchesCandidate(
        { title: 'Get Lucky', artist: 'Daft Punk feat. Pharrell Williams' },
        { title: 'Get Lucky (feat. Pharrell Williams)', artist: 'Daft Punk' },
      ),
    ).toBe(true);
    expect(
      previewMatchesCandidate(
        { title: 'Get Lucky', artist: 'Pharrell Williams' },
        { title: 'Get Lucky (feat. Pharrell Williams)', artist: 'Daft Punk' },
      ),
    ).toBe(true);
  });

  it('accepte un contributeur confirmé par le catalogue (Deezer)', () => {
    expect(
      previewMatchesCandidate(
        { title: 'Bande organisée', artist: 'Jul' },
        {
          title: 'Bande organisée',
          artist: 'Kofs',
          contributors: ['Kofs', 'Jul', 'Naps', 'Soprano'],
        },
      ),
    ).toBe(true);
    expect(
      previewMatchesCandidate(
        { title: 'Bande organisée', artist: 'Jul' },
        { title: 'Bande organisée', artist: 'Kofs' },
      ),
    ).toBe(false);
  });

  it('rejette toujours un mauvais artiste malgré un titre exact', () => {
    expect(
      previewMatchesCandidate(
        { title: 'Bohemian Rhapsody', artist: 'Queen' },
        { title: 'Bohemian Rhapsody', artist: 'Karaoke Band' },
      ),
    ).toBe(false);
  });
});

describe('track-matching — plan de requêtes catalogue', () => {
  it('met la requête complète en premier puis titre nettoyé et artiste simplifié', () => {
    const plan = buildTrackQueryPlan(
      'Bohemian Rhapsody - Remastered 2011',
      'Daft Punk feat. Pharrell Williams',
    );
    expect(plan[0]).toEqual({
      query: 'Bohemian Rhapsody - Remastered 2011 Daft Punk feat. Pharrell Williams',
    });
    const queries = plan.map((step) => step.query);
    expect(queries).toContain('Bohemian Rhapsody Daft Punk feat. Pharrell Williams');
    expect(queries).toContain('Bohemian Rhapsody Daft Punk');
    expect(queries).toContain('Bohemian Rhapsody');
  });

  it('ajoute des miroirs Deezer explicites et reste borné à 8 étapes', () => {
    const plan = buildTrackQueryPlan(
      'Bohemian Rhapsody - Remastered 2011',
      'Daft Punk feat. Pharrell Williams',
    );
    expect(plan.length).toBeLessThanOrEqual(8);
    expect(plan.filter((step) => step.provider === 'deezer')).toEqual([
      expect.objectContaining({
        query: 'Bohemian Rhapsody - Remastered 2011 Daft Punk feat. Pharrell Williams',
        provider: 'deezer',
      }),
      expect.objectContaining({
        query: 'Bohemian Rhapsody Daft Punk feat. Pharrell Williams',
        provider: 'deezer',
      }),
      expect.objectContaining({ query: 'Bohemian Rhapsody Daft Punk', provider: 'deezer' }),
      expect.objectContaining({ query: 'Bohemian Rhapsody', provider: 'deezer' }),
    ]);
  });

  it('déduplique les variantes identiques et garde un plan minimal pour un titre simple', () => {
    const plan = buildTrackQueryPlan('Formidable', 'Stromae');
    expect(plan).toEqual([
      { query: 'Formidable Stromae' },
      { query: 'Formidable' },
      { query: 'Formidable Stromae', provider: 'deezer' },
      { query: 'Formidable', provider: 'deezer' },
    ]);
    expect(buildTrackQueryPlan('', '')).toEqual([]);
  });

  it('construit une requête Deezer structurée de secours à partir du titre canonique et de l’artiste simplifié', () => {
    expect(
      buildDeezerStructuredQuery(
        'To the Hellfire (Radio Edit)',
        'Lorna Shore feat. Someone',
      ),
    ).toBe('track:"To the Hellfire" artist:"Lorna Shore"');
    expect(buildDeezerStructuredQuery('Titre "guillemets"', 'Artiste')).toBe(
      'track:"Titre guillemets" artist:"Artiste"',
    );
    expect(buildDeezerStructuredQuery('', 'Artiste')).toBeUndefined();
    expect(buildDeezerStructuredQuery('Titre', '')).toBeUndefined();
  });
});
