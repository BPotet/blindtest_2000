import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Contrat de contraste du design system (thèmes sombre et clair) : on lit les
// jetons CSS réels et on vérifie les couples texte/fond utilisés par l'UI.
// Référence WCAG 2.x : AA = 4.5:1 pour le texte normal, AAA = 7:1.

const CSS_PATH = fileURLToPath(new URL('../public/css/styles.css', import.meta.url));
const css = readFileSync(CSS_PATH, 'utf8');

function extractBlock(selectorRegex: RegExp): Record<string, string> {
  const match = css.match(selectorRegex);
  if (!match) throw new Error(`Bloc CSS introuvable : ${selectorRegex}`);
  const tokens: Record<string, string> = {};
  for (const decl of match[1].split(';')) {
    const m = decl.match(/(--[a-z0-9-]+)\s*:\s*([^;]+)/i);
    if (m) tokens[m[1]] = m[2].trim().toLowerCase();
  }
  return tokens;
}

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((ch) => ch + ch).join('') : clean;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(fg: string, bg: string): number {
  const a = luminance(fg);
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const dark = extractBlock(/:root\s*\{([^}]*)\}/);
// Le thème clair hérite des jetons non redéfinis (options colorées, accent…).
const light = { ...dark, ...extractBlock(/:root\[data-theme="light"\]\s*\{([^}]*)\}/) };

const themes = [
  { name: 'sombre', tokens: dark },
  { name: 'clair', tokens: light },
];

describe('Thème — jetons de contraste (WCAG AA/AAA)', () => {
  it('définit les jetons de base et d\'encre dans les deux thèmes', () => {
    for (const { tokens } of themes) {
      for (const key of [
        '--bg', '--bg-2', '--surface', '--surface-2', '--text', '--text-muted',
        '--accent', '--accent-2', '--accent-ink', '--success-solid', '--danger-solid',
        '--ok-text', '--warn-ink', '--warning-text', '--danger', '--focus-ring',
        '--rank-1', '--rank-2', '--rank-3', '--opt-0', '--opt-1', '--opt-2',
        '--opt-3', '--opt-4', '--opt-5',
      ]) {
        expect(tokens[key], `${key} manquant`).toMatch(/^#[0-9a-f]{6}$/);
      }
    }
  });

  for (const { name, tokens } of themes) {
    it(`[${name}] texte principal et secondaire lisibles sur les surfaces (AA)`, () => {
      for (const surface of ['--bg', '--surface', '--surface-2']) {
        expect(contrast(tokens['--text'], tokens[surface]), `texte sur ${surface}`)
          .toBeGreaterThanOrEqual(4.5);
        expect(contrast(tokens['--text-muted'], tokens[surface]), `texte secondaire sur ${surface}`)
          .toBeGreaterThanOrEqual(4.5);
      }
      // Texte principal sur les surfaces : AAA.
      expect(contrast(tokens['--text'], tokens['--surface'])).toBeGreaterThanOrEqual(7);
      expect(contrast(tokens['--text'], tokens['--bg'])).toBeGreaterThanOrEqual(7);
    });

    it(`[${name}] textes colorés lisibles sur fond et cartes (AA)`, () => {
      const inks = [
        '--accent-ink', '--ok-text', '--warn-ink', '--warning-text',
        '--danger', '--focus-ring', '--rank-1', '--rank-2', '--rank-3',
      ];
      for (const ink of inks) {
        for (const surface of ['--bg', '--surface', '--surface-2']) {
          expect(contrast(tokens[ink], tokens[surface]), `${ink} sur ${surface}`)
            .toBeGreaterThanOrEqual(4.5);
        }
      }
      // Accent principal sur surface claire/sombre : AAA pour les liens/statuts.
      expect(contrast(tokens['--accent-ink'], tokens['--surface'])).toBeGreaterThanOrEqual(7);
    });

    it(`[${name}] texte blanc sur boutons pleins et options colorées (AA)`, () => {
      for (const solid of [
        '--accent', '--success-solid', '--danger-solid',
        '--opt-0', '--opt-1', '--opt-2', '--opt-3', '--opt-4', '--opt-5',
      ]) {
        expect(contrast('#ffffff', tokens[solid]), `blanc sur ${solid}`)
          .toBeGreaterThanOrEqual(4.5);
      }
    });
  }

  it('le thème clair ne réintroduit pas de blanc translucide codé en dur', () => {
    // Les surfaces/lignes claires doivent passer par les jetons --line/--surface.
    expect(css).not.toMatch(/:root\[data-theme="light"\][^{]*\{[^}]*rgba\(255,\s*255,\s*255/);
    expect(css).toMatch(/\.card\s*\{[^}]*border:\s*1px solid var\(--line\)/);
    expect(css).toMatch(/\.lb-row:nth-child\(1\)\s+\.lb-rank\s*\{[^}]*var\(--rank-1\)/);
    expect(css).toMatch(/\.spinner\s*\{[^}]*border-top-color:\s*var\(--accent-ink\)/);
  });

  it('les boutons fantômes/actifs gardent un texte lisible dans les deux thèmes', () => {
    // .btn force color:#fff ; un bouton transparent doit reprendre --text.
    expect(css).toMatch(/\.btn--ghost\s*\{[^}]*color:\s*var\(--text\)/);
    expect(css).toMatch(/\.chip-btn\.active\s*\{[^}]*color:\s*#fff/);
    expect(css).toMatch(/\.team-chip\.selected\s*\{[^}]*color:\s*#fff/);
  });
});
