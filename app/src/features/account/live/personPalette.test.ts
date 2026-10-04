import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AVATAR_TONES } from './PersonCard';

/*
 * The colours of the person card come from tokens in index.css, so the contrast is checked on the real stylesheet (both themes):
 * the avatar letter on its tint, and the text of the card (name, "6 min ago", the value by range) on every background the card
 * can have: idle, hover and chosen. WCAG 2.x relative luminance; text needs 4.5:1, the freshness dot (not text) 3:1.
 */

const css = readFileSync(join(process.cwd(), 'src/index.css'), 'utf8');

function tokens(block: RegExp): Record<string, string> {
  const m = css.match(block);
  if (!m) throw new Error(`no token block for ${block}`);
  const out: Record<string, string> = {};
  for (const t of m[1]!.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) out[t[1]!] = t[2]!.toLowerCase();
  return out;
}
const THEMES = {
  light: tokens(/:root\s*\{([^}]*)\}/),
  dark: tokens(/\[data-theme='dark'\]\s*\{([^}]*)\}/),
} as const;

type Rgb = [number, number, number];
const rgb = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
const lin = (c: number) => { const x = c / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
const lum = (c: Rgb) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
function ratio(a: Rgb, b: Rgb): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
/** `fg` at opacity `a` over `bg` – what Tailwind's `bg-primary-soft/40` paints */
const over = (fg: Rgb, a: number, bg: Rgb): Rgb => fg.map((c, i) => Math.round(c * a + bg[i]! * (1 - a))) as Rgb;

describe.each(['light', 'dark'] as const)('person card colours, %s theme', (theme) => {
  const t = THEMES[theme];
  const tok = (k: string): Rgb => {
    const v = t[k];
    if (!v) throw new Error(`token --${k} missing in ${theme}`);
    return rgb(v);
  };

  it('has every avatar token and each letter stays readable on its tint (≥ 5:1, above the 4.5:1 AA minimum)', () => {
    for (let i = 0; i < AVATAR_TONES; i++) {
      expect(ratio(tok(`avatar-${i}-bg`), tok(`avatar-${i}-fg`)), `avatar ${i}`).toBeGreaterThanOrEqual(5);
    }
  });

  it('gives every hue a different tint, so two people next to each other are told apart', () => {
    const tints = new Set(Array.from({ length: AVATAR_TONES }, (_, i) => t[`avatar-${i}-bg`]));
    expect(tints.size).toBe(AVATAR_TONES);
  });

  it('keeps the card text ≥ 4.5:1 on the idle, hover and chosen backgrounds', () => {
    const surface = tok('surface');
    const backgrounds: Record<string, Rgb> = {
      idle: surface,
      hover: over(tok('surface2'), 0.4, surface), // hover:bg-surface2/40
      chosen: over(tok('primary-soft'), 0.4, surface), // bg-primary-soft/40
    };
    const texts = ['text', 'muted', 'g-ok', 'g-high', 'g-low', 'g-stale'];
    for (const [state, bg] of Object.entries(backgrounds)) {
      for (const k of texts) expect(ratio(tok(k), bg), `${k} on ${state}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps the freshness dot visible against the card (non-text, ≥ 3:1)', () => {
    const surface = tok('surface');
    const chosen = over(tok('primary-soft'), 0.4, surface);
    for (const k of ['g-ok', 'g-high', 'g-stale']) {
      expect(ratio(tok(k), surface), `${k} on card`).toBeGreaterThanOrEqual(3);
      expect(ratio(tok(k), chosen), `${k} on chosen card`).toBeGreaterThanOrEqual(3);
    }
  });
});
