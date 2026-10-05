import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_BRAND } from '../../src/config.js';
import { ENTERED_BY, LEGACY_ENTERED_BY } from '../../src/services/glucose.js';

const BACKEND = new URL('../..', import.meta.url).pathname;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/**
 * Dawna nazwa produktu zostaje tylko tam, gdzie jest nazwana wprost jako dawna (wpisy już zapisane w Nightscoutach klientów):
 * linia musi mówić o „dawnej”/„wcześniej jako”/legacy albo być definicją LEGACY_*. Identyfikatory techniczne piszemy małymi literami
 * (glucohost_id, glucohost-backend, glucohost-orchestrator), więc ten test ich nie dotyka.
 */
const FORMER_MENTION = /dawn|wcześniej jako|LEGACY_|former|legacy/i;

describe('widoczna nazwa produktu w backendzie', () => {
  it('backend/src i openapi.yaml nie zawierają dawnej nazwy GlucoHost poza jawnie oznaczonymi wzmiankami o dawnej marce', () => {
    const files = [...walk(join(BACKEND, 'src')), join(BACKEND, 'openapi.yaml')];
    const bad: string[] = [];
    for (const file of files) {
      readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (/GlucoHost/.test(line) && !FORMER_MENTION.test(line)) bad.push(`${relative(BACKEND, file)}:${i + 1}: ${line.trim().slice(0, 120)}`);
      });
    }
    expect(bad).toEqual([]);
  });

  it('podpis wpisów w Nightscoutach to marka z konfiguracji, a dawny podpis nadal jest rozpoznawany', () => {
    expect(ENTERED_BY).toBe(DEFAULT_BRAND);
    expect(ENTERED_BY).toBe('GlucareHub');
    expect([...LEGACY_ENTERED_BY]).toEqual(['GlucoHost']);
  });
});
