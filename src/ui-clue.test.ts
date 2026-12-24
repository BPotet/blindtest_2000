import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { beforeEach, describe, expect, it } from 'vitest';

// La logique de l'indice visuel progressif vit dans public/js/common.js. On
// évalue le fichier réellement livré au navigateur dans un bac à sable minimal
// (comme quiz-form.test.js) pour tester bornes, ratio, image masquée et
// mouvement réduit sans dépendre d'un DOM complet.

const here = dirname(fileURLToPath(import.meta.url));
const COMMON_PATH = resolve(here, '..', 'public', 'js', 'common.js');
const CSS_PATH = resolve(here, '..', 'public', 'css', 'styles.css');
const commonCode = readFileSync(COMMON_PATH, 'utf8');
const css = readFileSync(CSS_PATH, 'utf8');

interface ClueProgress {
  ratio: number;
  blurPx: number;
  reveal: number;
}

interface ClueStyle {
  filter: string;
  opacity: string;
  transitionDuration: string;
}

interface FakeImg {
  hidden: boolean;
  src: string;
  onerror: (() => void) | null;
  style: ClueStyle;
  closest(sel: string): unknown;
  removeAttribute(name: string): void;
}

interface FakeLayer {
  src: string;
  onerror: (() => void) | null;
  style: Record<string, string>;
  hidden: boolean;
  removeAttribute(name: string): void;
}

interface AppClue {
  clueProgress(remaining: unknown, total: unknown): ClueProgress;
  applyClueBlur(img: FakeImg | null, remaining: unknown, total: unknown): void;
  showClueImage(img: FakeImg | null, url: string, onError?: () => void): void;
  clearClueImage(img: FakeImg | null): void;
}

let app: AppClue;
let sandbox: Record<string, unknown> & { matchMedia?: (q: string) => { matches: boolean } };
let reducedMotion = false;

function makeImg(opts: { hidden?: boolean; layered?: boolean } = {}) {
  const blur: FakeLayer = {
    src: '',
    onerror: null,
    style: {},
    hidden: false,
    removeAttribute(name: string) { if (name === 'src') this.src = ''; },
  };
  const frame = {
    hidden: false,
    querySelector(sel: string) { return sel === '.clue-layer--blur' ? blur : null; },
  };
  const img: FakeImg = {
    hidden: opts.hidden ?? false,
    src: '',
    onerror: null,
    style: { filter: '', opacity: '', transitionDuration: '' },
    closest(sel: string) {
      return sel === '.clue-frame' && opts.layered !== false ? frame : null;
    },
    removeAttribute(name: string) { if (name === 'src') this.src = ''; },
  };
  return { img, frame, blur };
}

beforeEach(() => {
  reducedMotion = false;
  sandbox = {
    document: {
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      documentElement: { dataset: {} },
    },
    localStorage: { getItem: () => null, setItem: () => {} },
    addEventListener: () => {},
    matchMedia: (q: string) => ({ matches: reducedMotion && q.includes('prefers-reduced-motion') }),
    setTimeout,
    clearTimeout,
    console,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(commonCode, sandbox);
  const win = sandbox.window as { App?: AppClue };
  if (!win.App || typeof win.App.applyClueBlur !== 'function') {
    throw new Error('common.js n\'a pas exposé applyClueBlur');
  }
  app = win.App;
});

describe('clueProgress — progression du dé-floutage', () => {
  it('démarre au flou maximal (remaining = total)', () => {
    expect(app.clueProgress(10, 10)).toEqual({ ratio: 1, blurPx: 20, reveal: 0 });
  });

  it('progresse linéairement au milieu de la manche', () => {
    expect(app.clueProgress(5, 10)).toEqual({ ratio: 0.5, blurPx: 10, reveal: 0.5 });
  });

  it('finit net à 0 restant', () => {
    expect(app.clueProgress(0, 10)).toEqual({ ratio: 0, blurPx: 0, reveal: 1 });
  });

  it('borne les valeurs hors [0, total] et les durées invalides', () => {
    expect(app.clueProgress(-3, 10).ratio).toBe(0);
    expect(app.clueProgress(15, 10).ratio).toBe(1);
    expect(app.clueProgress(5, 0)).toEqual({ ratio: 0, blurPx: 0, reveal: 1 });
    expect(app.clueProgress(5, -10).ratio).toBe(0);
    expect(app.clueProgress(Number.NaN, 10).ratio).toBe(0);
    expect(app.clueProgress(5, Number.NaN).ratio).toBe(0);
  });
});

describe('applyClueBlur — deux couches et cas limites', () => {
  it('ignore une image absente ou masquée', () => {
    const { img } = makeImg({ hidden: true });
    app.applyClueBlur(img, 5, 10);
    expect(img.style.opacity).toBe('');
    expect(img.style.transitionDuration).toBe('');
    expect(img.style.filter).toBe('');
    app.applyClueBlur(null, 5, 10);
  });

  it('pilote l\'opacité de la couche nette avec transition entre les ticks', () => {
    const { img, blur } = makeImg();
    app.applyClueBlur(img, 5, 10);
    expect(img.style.opacity).toBe('0.500');
    expect(img.style.transitionDuration).toBe('');
    // Le flou est statique sur sa propre couche, jamais ré-animé en filter.
    expect(img.style.filter).toBe('');
    expect(blur.style.filter).toBeUndefined();
  });

  it('saute la transition au début et à la fin (net pile à 0 restant)', () => {
    const { img } = makeImg();
    app.applyClueBlur(img, 10, 10);
    expect(img.style.opacity).toBe('0.000');
    expect(img.style.transitionDuration).toBe('0s');
    app.applyClueBlur(img, 0, 10);
    expect(img.style.opacity).toBe('1.000');
    expect(img.style.transitionDuration).toBe('0s');
  });

  it('respecte prefers-reduced-motion en désactivant la transition', () => {
    reducedMotion = true;
    const { img } = makeImg();
    app.applyClueBlur(img, 5, 10);
    expect(img.style.opacity).toBe('0.500');
    expect(img.style.transitionDuration).toBe('0s');
  });

  it('conserve un repli filter si les deux couches sont absentes', () => {
    const { img } = makeImg({ layered: false });
    app.applyClueBlur(img, 5, 10);
    expect(img.style.filter).toBe('blur(10.0px)');
    app.applyClueBlur(img, 0, 10);
    expect(img.style.filter).toBe('none');
  });
});

describe('showClueImage / clearClueImage — préparation et erreur', () => {
  it('affiche les deux couches au flou initial et masque tout si l\'image casse', () => {
    const { img, frame, blur } = makeImg();
    let failed = 0;
    app.showClueImage(img, 'https://example.test/clue.png', () => { failed += 1; });
    expect(frame.hidden).toBe(false);
    expect(img.hidden).toBe(false);
    expect(img.style.opacity).toBe('0');
    expect(img.style.transitionDuration).toBe('0s');
    expect(img.src).toBe('https://example.test/clue.png');
    expect(blur.src).toBe('https://example.test/clue.png');
    expect(typeof img.onerror).toBe('function');
    img.onerror?.();
    expect(frame.hidden).toBe(true);
    expect(img.hidden).toBe(true);
    expect(img.src).toBe('');
    expect(blur.src).toBe('');
    expect(failed).toBe(1);
  });

  it('repli sans les deux couches : flou direct et pas de couche nette masquée', () => {
    const { img } = makeImg({ layered: false });
    app.showClueImage(img, 'https://example.test/clue.png');
    expect(img.style.opacity).toBe('');
    expect(img.style.transitionDuration).toBe('');
    expect(img.style.filter).toBe('blur(20px)');
    expect(img.src).toBe('https://example.test/clue.png');
  });

  it('nettoie les deux couches entre deux manches', () => {
    const { img, frame, blur } = makeImg();
    app.showClueImage(img, 'https://example.test/clue.png');
    app.clearClueImage(img);
    expect(frame.hidden).toBe(true);
    expect(img.hidden).toBe(true);
    expect(img.src).toBe('');
    expect(blur.src).toBe('');
    expect(img.style.opacity).toBe('');
    expect(img.style.transitionDuration).toBe('');
  });
});

describe('Contrat DOM/CSS de l\'indice progressif', () => {
  it('utilise les deux couches sur les trois vues (hôte, joueur, public)', () => {
    for (const file of ['index.html', 'join.html', 'present.html']) {
      const html = readFileSync(resolve(here, '..', 'public', file), 'utf8');
      expect(html, file).toMatch(/class="[^"]*\bclue-frame\b/);
      expect(html, file).toMatch(/class="[^"]*\bclue-layer--blur\b/);
      expect(html, file).toMatch(/class="[^"]*\bclue-layer--sharp\b/);
      expect(html, file).toMatch(/aria-hidden="true"/);
    }
  });

  it('anime l\'opacité (compositeur) et plus le filtre flou', () => {
    expect(css).not.toMatch(/transition:\s*filter\b/);
    expect(css.match(/\.round-media-img\s*\{([^}]*)\}/)?.[1]).toMatch(/position:\s*relative/);
    const sharp = css.match(/\.clue-layer--sharp\s*\{([^}]*)\}/);
    const blur = css.match(/\.clue-layer--blur\s*\{([^}]*)\}/);
    expect(sharp?.[1]).toMatch(/transition:\s*opacity\s+1s\s+linear/);
    expect(sharp?.[1]).toMatch(/will-change:\s*opacity/);
    expect(blur?.[1]).toMatch(/filter:\s*blur\(20px\)/);
    expect(blur?.[1]).toMatch(/position:\s*absolute/);
  });

  it('neutralise les transitions en prefers-reduced-motion', () => {
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*transition-duration:\s*0\.01ms\s*!important/);
  });
});
