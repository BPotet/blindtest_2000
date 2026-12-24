import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { beforeEach, describe, expect, it } from 'vitest';

// La logique de l'indice visuel progressif et des barres de progression vit
// dans public/js/common.js. On évalue le fichier réellement livré au navigateur
// dans un bac à sable minimal (comme quiz-form.test.js) pour tester bornes,
// ratio, image masquée, pré-flou canvas et mouvement réduit sans dépendre d'un
// DOM complet.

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
  onload: (() => void) | null;
  naturalWidth: number;
  naturalHeight: number;
  complete: boolean;
  style: ClueStyle;
  dataset: Record<string, string>;
  closest(sel: string): unknown;
  removeAttribute(name: string): void;
  getBoundingClientRect(): { width: number; height: number };
}

interface FakeDrawCall {
  filter: string;
  args: number[];
}

interface FakeCtx {
  filter?: string;
  draws: FakeDrawCall[];
  clearRect(x: number, y: number, w: number, h: number): void;
  drawImage(...args: number[]): void;
}

interface FakeCanvas {
  hidden: boolean;
  width: number;
  height: number;
  style: Record<string, string>;
  dataset: Record<string, string>;
  ctx: FakeCtx | null;
  removeAttribute(name: string): void;
  getContext(type: string): FakeCtx | null;
}

interface FakeFrame {
  hidden: boolean;
  dataset: Record<string, string>;
  querySelector(sel: string): unknown;
}

interface AppClue {
  clueProgress(remaining: unknown, total: unknown): ClueProgress;
  applyClueBlur(img: FakeImg | null, remaining: unknown, total: unknown): void;
  showClueImage(img: FakeImg | null, url: string, onError?: () => void): void;
  clearClueImage(img: FakeImg | null): void;
  progressScale(remaining: unknown, total: unknown): number;
  setProgressBar(bar: { style: Record<string, string> } | null, remaining: unknown, total: unknown): void;
}

let app: AppClue;
let sandbox: Record<string, unknown> & { matchMedia?: (q: string) => { matches: boolean } };
let reducedMotion = false;

interface MakeImgOpts {
  hidden?: boolean;
  layered?: boolean;
  canvas?: boolean;
  canvasFilter?: boolean;
  failDraw?: boolean;
  rectWidth?: number;
  rectHeight?: number;
}

function makeImg(opts: MakeImgOpts = {}) {
  const usesCanvas = opts.canvas !== false;
  const draws: FakeDrawCall[] = [];
  let ctx: FakeCtx | null = null;
  if (usesCanvas) {
    const base: FakeCtx = {
      draws,
      clearRect() {},
      drawImage(...args: number[]) {
        draws.push({ filter: String(base.filter ?? ''), args });
        if (opts.failDraw) throw new Error('draw failed');
      },
    };
    if (opts.canvasFilter !== false) base.filter = 'none';
    ctx = base;
  }
  const blur: FakeCanvas = {
    hidden: false,
    width: 1,
    height: 1,
    style: {},
    dataset: {},
    ctx,
    removeAttribute() {},
    getContext(type: string) { return type === '2d' ? ctx : null; },
  };
  const frame: FakeFrame = {
    hidden: false,
    dataset: {},
    querySelector(sel: string) { return sel === '.clue-layer--blur' ? blur : null; },
  };
  const rectWidth = opts.rectWidth ?? 320;
  const rectHeight = opts.rectHeight ?? 180;
  const img: FakeImg = {
    hidden: opts.hidden ?? false,
    src: '',
    onerror: null,
    onload: null,
    naturalWidth: 320,
    naturalHeight: 180,
    complete: false,
    style: { filter: '', opacity: '', transitionDuration: '' },
    dataset: {},
    closest(sel: string) {
      return sel === '.clue-frame' && opts.layered !== false ? frame : null;
    },
    removeAttribute(name: string) { if (name === 'src') this.src = ''; },
    getBoundingClientRect() { return { width: rectWidth, height: rectHeight }; },
  };
  return { img, frame, blur, draws };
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

describe('showClueImage / clearClueImage — préparation, pré-flou canvas et erreur', () => {
  it('affiche les deux couches au flou initial et masque tout si l\'image casse', () => {
    const { img, frame, blur } = makeImg();
    let failed = 0;
    app.showClueImage(img, 'https://example.test/clue.png', () => { failed += 1; });
    expect(frame.hidden).toBe(false);
    expect(img.hidden).toBe(false);
    expect(img.style.opacity).toBe('0');
    expect(img.style.transitionDuration).toBe('0s');
    expect(img.src).toBe('https://example.test/clue.png');
    expect(blur.width).toBe(1);
    expect(blur.height).toBe(1);
    expect(typeof img.onerror).toBe('function');
    expect(typeof img.onload).toBe('function');
    img.onerror?.();
    expect(frame.hidden).toBe(true);
    expect(img.hidden).toBe(true);
    expect(img.src).toBe('');
    expect(blur.width).toBe(1);
    expect(blur.height).toBe(1);
    expect(failed).toBe(1);
  });

  it('pré-floute une seule fois dans un canvas basse résolution sans filter CSS', () => {
    // Grand écran PC : image affichée 800×450, canvas plafonné à 512 px de large
    // et rayon de flou mis à l\'échelle (20 × 512/800 = 12,80 px) pour rendre
    // le même blur(20px) CSS une fois étiré.
    const { img, blur, draws } = makeImg({ rectWidth: 800, rectHeight: 450 });
    app.showClueImage(img, 'https://example.test/clue.png');
    expect(blur.width).toBe(1);
    img.onload?.();
    expect(draws).toHaveLength(1);
    expect(blur.width).toBe(512);
    expect(blur.height).toBe(288);
    expect(draws[0].filter).toBe('blur(12.80px)');
    expect(blur.style.filter).toBe('');
    expect(img.style.filter).toBe('');
    expect(img.style.opacity).toBe('0');
  });

  it('conserve blur(20px) à l\'échelle sur mobile (canvas non plafonné)', () => {
    const { img, blur, draws } = makeImg({ rectWidth: 300, rectHeight: 168 });
    app.showClueImage(img, 'https://example.test/clue.png');
    img.onload?.();
    expect(blur.width).toBe(300);
    expect(blur.height).toBe(168);
    expect(draws[0].filter).toBe('blur(20.00px)');
  });

  it('replie sur un filter CSS statique du canvas si ctx.filter est indisponible', () => {
    const { img, blur, draws } = makeImg({ rectWidth: 300, rectHeight: 168, canvasFilter: false });
    app.showClueImage(img, 'https://example.test/clue.png');
    img.onload?.();
    expect(draws).toHaveLength(1);
    expect(draws[0].filter).toBe('');
    expect(blur.style.filter).toBe('blur(20px)');
    expect(img.style.opacity).toBe('0');
  });

  it('replie sur un flou direct de l\'image si le canvas 2D est indisponible', () => {
    const { img, frame, blur } = makeImg({ canvas: false });
    app.showClueImage(img, 'https://example.test/clue.png');
    expect(frame.dataset.clueFallback).toBe('1');
    expect(blur.hidden).toBe(true);
    expect(img.style.opacity).toBe('');
    expect(img.style.transitionDuration).toBe('');
    expect(img.style.filter).toBe('blur(20px)');
    app.applyClueBlur(img, 5, 10);
    expect(img.style.filter).toBe('blur(10.0px)');
  });

  it('replie sur un flou direct de l\'image si le dessin canvas échoue', () => {
    const { img, frame, blur } = makeImg({ failDraw: true });
    app.showClueImage(img, 'https://example.test/clue.png');
    img.onload?.();
    expect(frame.dataset.clueFallback).toBe('1');
    expect(blur.hidden).toBe(true);
    expect(img.style.opacity).toBe('');
    expect(img.style.filter).toBe('blur(20px)');
    app.applyClueBlur(img, 5, 10);
    expect(img.style.filter).toBe('blur(10.0px)');
    expect(img.style.opacity).toBe('');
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
    img.onload?.();
    expect(blur.width).toBeGreaterThan(1);
    app.clearClueImage(img);
    expect(frame.hidden).toBe(true);
    expect(img.hidden).toBe(true);
    expect(img.src).toBe('');
    expect(blur.width).toBe(1);
    expect(blur.height).toBe(1);
    expect(img.style.opacity).toBe('');
    expect(img.style.transitionDuration).toBe('');
    expect(img.style.filter).toBe('');
    expect(blur.style.filter).toBe('');
  });
});

describe('Barres de progression — transform composited', () => {
  it('calcule une échelle bornée à partir du temps restant', () => {
    expect(app.progressScale(8, 10)).toBe(0.8);
    expect(app.progressScale(0, 10)).toBe(0);
    expect(app.progressScale(12, 10)).toBe(1);
    expect(app.progressScale(-1, 10)).toBe(0);
    expect(app.progressScale(5, 0)).toBe(0);
    expect(app.progressScale(Number.NaN, 10)).toBe(0);
  });

  it('écrit scaleX(...) dans le style de la barre', () => {
    const bar = { style: {} as Record<string, string> };
    app.setProgressBar(bar, 5, 10);
    expect(bar.style.transform).toBe('scaleX(0.5000)');
    expect(bar.style.width).toBeUndefined();
    app.setProgressBar(bar, 0, 10);
    expect(bar.style.transform).toBe('scaleX(0.0000)');
    app.setProgressBar(null, 5, 10);
  });
});

describe('Contrat DOM/CSS de l\'indice progressif', () => {
  it('utilise les deux couches sur les trois vues (hôte, joueur, public)', () => {
    for (const file of ['index.html', 'join.html', 'present.html']) {
      const html = readFileSync(resolve(here, '..', 'public', file), 'utf8');
      expect(html, file).toMatch(/class="[^"]*\bclue-frame\b/);
      expect(html, file).toMatch(/<canvas[^>]*class="[^"]*\bclue-layer--blur\b/);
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
    expect(blur?.[1]).not.toMatch(/filter:\s*blur/);
    expect(blur?.[1]).toMatch(/position:\s*absolute/);
  });

  it('anime les barres de progression par transform (pas width) et neutralise la transition en mouvement réduit', () => {
    const cssBar = css.match(/\.progress__bar\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(cssBar).toMatch(/transition:\s*transform\s+0\.25s\s+linear/);
    expect(cssBar).toMatch(/transform-origin:\s*left/);
    expect(cssBar).toMatch(/will-change:\s*transform/);
    expect(cssBar).not.toMatch(/transition:\s*width/);
    for (const file of ['host.js', 'player.js', 'present.js']) {
      const js = readFileSync(resolve(here, '..', 'public', 'js', file), 'utf8');
      expect(js, file).not.toMatch(/style\.width/);
    }
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*transition-duration:\s*0\.01ms\s*!important/);
  });
});
