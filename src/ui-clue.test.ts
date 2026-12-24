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

interface FakeAnimation {
  keyframes: Array<{ opacity: number }>;
  options: { duration: number; easing: string; fill: string };
  currentTime: number;
  paused: boolean;
  canceled: boolean;
  playCalls: number;
  pauseCalls: number;
  play(): void;
  pause(): void;
  cancel(): void;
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
  animate?: (keyframes: Array<{ opacity: number }>, options: { duration: number; easing: string; fill: string }) => FakeAnimation;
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
  clueBlurRadius(dispW: unknown, dispH: unknown): number;
  applyClueBlur(img: FakeImg | null, remaining: unknown, total: unknown): void;
  syncClueReveal(img: FakeImg | null, remaining: unknown, total: unknown): void;
  pauseClueReveal(img: FakeImg | null): void;
  stopClueReveal(img: FakeImg | null): void;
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
  animate?: boolean;
}

function makeImg(opts: MakeImgOpts = {}) {
  const usesCanvas = opts.canvas !== false;
  const draws: FakeDrawCall[] = [];
  const animations: FakeAnimation[] = [];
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
  if (opts.animate) {
    img.animate = (keyframes, options) => {
      const anim: FakeAnimation = {
        keyframes: keyframes.map((k) => ({ opacity: k.opacity })),
        options: { ...options },
        currentTime: 0,
        paused: false,
        canceled: false,
        playCalls: 0,
        pauseCalls: 0,
        play() { anim.paused = false; anim.playCalls += 1; },
        pause() { anim.paused = true; anim.pauseCalls += 1; },
        cancel() { anim.canceled = true; },
      };
      animations.push(anim);
      return anim;
    };
  }
  return { img, frame, blur, draws, animations };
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

  it('pilote directement l\'opacité de la couche nette (sans transition CSS)', () => {
    const { img, blur } = makeImg();
    app.applyClueBlur(img, 5, 10);
    expect(img.style.opacity).toBe('0.500');
    // Le flou est statique sur sa propre couche, jamais ré-animé en filter.
    expect(img.style.filter).toBe('');
    expect(blur.style.filter).toBeUndefined();
  });

  it('borne l\'opacité au début et à la fin (net pile à 0 restant)', () => {
    const { img } = makeImg();
    app.applyClueBlur(img, 10, 10);
    expect(img.style.opacity).toBe('0.000');
    app.applyClueBlur(img, 0, 10);
    expect(img.style.opacity).toBe('1.000');
  });

  it('garde la même animation en mouvement réduit (la transition CSS a été supprimée)', () => {
    reducedMotion = true;
    const { img, animations } = makeImg({ animate: true });
    app.syncClueReveal(img, 10, 10);
    expect(animations).toHaveLength(1);
    expect(animations[0].options).toEqual({ duration: 10000, easing: 'linear', fill: 'forwards' });
    app.syncClueReveal(img, 0, 10);
    expect(img.style.opacity).toBe('1.000');
  });

  it('conserve un repli filter proportionnel si les deux couches sont absentes', () => {
    const { img } = makeImg({ layered: false });
    app.applyClueBlur(img, 5, 10);
    expect(img.style.filter).toBe('blur(10.1px)');
    app.applyClueBlur(img, 0, 10);
    expect(img.style.filter).toBe('none');
  });
});

describe('clueBlurRadius — flou initial proportionnel à l\'image affichée', () => {
  it('rend le même flou relatif sur mobile 375 et PC 1920', () => {
    const mobile = app.clueBlurRadius(313, 176);
    const desktop = app.clueBlurRadius(845, 475);
    const ratioMobile = mobile / Math.hypot(313, 176);
    const ratioDesktop = desktop / Math.hypot(845, 475);
    expect(ratioMobile).toBeCloseTo(0.055, 4);
    expect(ratioDesktop).toBeCloseTo(ratioMobile, 4);
    expect(desktop / mobile).toBeGreaterThan(2.5);
    expect(app.clueBlurRadius(0, 0)).toBe(20);
    expect(app.clueBlurRadius(10, 10)).toBe(6); // borne basse
    expect(app.clueBlurRadius(4000, 3000)).toBe(96); // borne haute
  });
});

describe('syncClueReveal — animation pilotée par le temps réel', () => {
  it('démarre une animation linéaire de toute la durée au premier tick', () => {
    const { img, animations } = makeImg({ animate: true });
    app.syncClueReveal(img, 10, 10);
    expect(animations).toHaveLength(1);
    expect(animations[0].keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    expect(animations[0].options).toEqual({ duration: 10000, easing: 'linear', fill: 'forwards' });
    expect(img.style.opacity).toBe('0.000');
    expect(img.style.transitionDuration).toBe('0s');
  });

  it('ne redémarre pas l\'animation aux ticks suivants (elle suit l\'horloge réelle)', () => {
    const { img, animations } = makeImg({ animate: true });
    app.syncClueReveal(img, 10, 10);
    animations[0].currentTime = 1200;
    app.syncClueReveal(img, 9, 10);
    app.syncClueReveal(img, 8, 10);
    expect(animations).toHaveLength(1);
    expect(animations[0].canceled).toBe(false);
    expect(animations[0].currentTime).toBe(1200);
  });

  it('rejoint la manche en cours depuis le temps déjà écoulé (snapshot/refresh)', () => {
    const { img, animations } = makeImg({ animate: true });
    app.syncClueReveal(img, 6.5, 10);
    expect(animations).toHaveLength(1);
    expect(animations[0].keyframes[0].opacity).toBeCloseTo(0.35, 3);
    expect(animations[0].options.duration).toBeCloseTo(6500, 0);
    expect(img.style.opacity).toBe('0.350');
  });

  it('met en pause puis reprend exactement au temps restant', () => {
    const { img, animations } = makeImg({ animate: true });
    app.syncClueReveal(img, 10, 10);
    animations[0].currentTime = 2300;
    app.pauseClueReveal(img);
    expect(animations[0].paused).toBe(true);
    expect(animations[0].pauseCalls).toBe(1);
    app.syncClueReveal(img, 7, 10);
    expect(animations[0].currentTime).toBeCloseTo(3000, 0);
    expect(animations[0].playCalls).toBe(1);
    expect(animations[0].paused).toBe(false);
  });

  it('fige l\'image nette à 0 restant et annule l\'animation', () => {
    const { img, animations } = makeImg({ animate: true });
    app.syncClueReveal(img, 10, 10);
    app.syncClueReveal(img, 0, 10);
    expect(animations[0].canceled).toBe(true);
    expect(img.style.opacity).toBe('1.000');
  });

  it('replie sur un pilotage direct sans Web Animations', () => {
    const { img } = makeImg({ animate: false });
    app.syncClueReveal(img, 10, 10);
    expect(img.style.opacity).toBe('0.000');
    app.syncClueReveal(img, 5, 10);
    expect(img.style.opacity).toBe('0.500');
    app.syncClueReveal(img, 0, 10);
    expect(img.style.opacity).toBe('1.000');
  });

  it('annule l\'animation au changement ou nettoyage d\'image', () => {
    const { img, animations } = makeImg({ animate: true });
    app.syncClueReveal(img, 10, 10);
    app.showClueImage(img, 'https://example.test/clue.png');
    expect(animations[0].canceled).toBe(true);
    app.syncClueReveal(img, 10, 10);
    expect(animations).toHaveLength(2);
    app.clearClueImage(img);
    expect(animations[1].canceled).toBe(true);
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

  it('pré-floute une seule fois dans un canvas basse résolution avec un rayon proportionnel à l\'écran', () => {
    // Grand écran PC : image affichée 800×450, canvas plafonné à 512 px de
    // large ; le rayon (5,5 % de la diagonale affichée) est mis à l'échelle du
    // canvas pour rendre le même flou relatif une fois étiré.
    const { img, blur, draws } = makeImg({ rectWidth: 800, rectHeight: 450 });
    const radius = app.clueBlurRadius(800, 450);
    const scale = 512 / 800;
    app.showClueImage(img, 'https://example.test/clue.png');
    expect(blur.width).toBe(1);
    img.onload?.();
    expect(draws).toHaveLength(1);
    expect(blur.width).toBe(512);
    expect(blur.height).toBe(288);
    expect(draws[0].filter).toBe(`blur(${(radius * scale).toFixed(2)}px)`);
    expect(blur.style.filter).toBe('');
    expect(img.style.filter).toBe('');
    expect(img.style.opacity).toBe('0');
  });

  it('conserve le même flou relatif sur mobile (canvas non plafonné)', () => {
    const { img, blur, draws } = makeImg({ rectWidth: 300, rectHeight: 168 });
    const radius = app.clueBlurRadius(300, 168);
    app.showClueImage(img, 'https://example.test/clue.png');
    img.onload?.();
    expect(blur.width).toBe(300);
    expect(blur.height).toBe(168);
    expect(draws[0].filter).toBe(`blur(${radius.toFixed(2)}px)`);
    expect(radius / Math.hypot(300, 168)).toBeCloseTo(0.055, 4);
  });

  it('replie sur un filter CSS statique du canvas si ctx.filter est indisponible', () => {
    const { img, blur, draws } = makeImg({ rectWidth: 300, rectHeight: 168, canvasFilter: false });
    const radius = app.clueBlurRadius(300, 168);
    app.showClueImage(img, 'https://example.test/clue.png');
    img.onload?.();
    expect(draws).toHaveLength(1);
    expect(draws[0].filter).toBe('');
    expect(blur.style.filter).toBe(`blur(${radius.toFixed(2)}px)`);
    expect(img.style.opacity).toBe('0');
  });

  it('replie sur un flou direct de l\'image si le canvas 2D est indisponible', () => {
    const { img, frame, blur } = makeImg({ canvas: false });
    const maxBlur = app.clueBlurRadius(320, 180).toFixed(1);
    app.showClueImage(img, 'https://example.test/clue.png');
    expect(frame.dataset.clueFallback).toBe('1');
    expect(blur.hidden).toBe(true);
    expect(img.style.opacity).toBe('');
    expect(img.style.transitionDuration).toBe('');
    expect(img.style.filter).toBe(`blur(${maxBlur}px)`);
    app.applyClueBlur(img, 5, 10);
    expect(img.style.filter).toBe('blur(10.1px)');
  });

  it('replie sur un flou direct de l\'image si le dessin canvas échoue', () => {
    const { img, frame, blur } = makeImg({ failDraw: true });
    const maxBlur = app.clueBlurRadius(320, 180).toFixed(1);
    app.showClueImage(img, 'https://example.test/clue.png');
    img.onload?.();
    expect(frame.dataset.clueFallback).toBe('1');
    expect(blur.hidden).toBe(true);
    expect(img.style.opacity).toBe('');
    expect(img.style.filter).toBe(`blur(${maxBlur}px)`);
    app.applyClueBlur(img, 5, 10);
    expect(img.style.filter).toBe('blur(10.1px)');
    expect(img.style.opacity).toBe('');
  });

  it('repli sans les deux couches : flou direct et pas de couche nette masquée', () => {
    const { img } = makeImg({ layered: false });
    const maxBlur = app.clueBlurRadius(320, 180).toFixed(1);
    app.showClueImage(img, 'https://example.test/clue.png');
    expect(img.style.opacity).toBe('');
    expect(img.style.transitionDuration).toBe('');
    expect(img.style.filter).toBe(`blur(${maxBlur}px)`);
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

  it('pilote l\'opacité par animation temporelle et plus par transition/filter CSS', () => {
    expect(css).not.toMatch(/transition:\s*filter\b/);
    expect(css.match(/\.round-media-img\s*\{([^}]*)\}/)?.[1]).toMatch(/position:\s*relative/);
    const sharp = css.match(/\.clue-layer--sharp\s*\{([^}]*)\}/);
    const blur = css.match(/\.clue-layer--blur\s*\{([^}]*)\}/);
    // Plus de transition d'opacité CSS : le rythme est le même partout, y
    // compris quand la règle globale prefers-reduced-motion neutralise les
    // transitions décoratives.
    expect(sharp?.[1]).not.toMatch(/transition:/);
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
