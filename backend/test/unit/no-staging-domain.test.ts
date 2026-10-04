import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const source = (p: string) => /\.(ts|tsx|js|jsx|yml|yaml|json|html)$/.test(p);
const fixture = (p: string) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(p) || p.includes(`${sep}e2e${sep}`);

describe('staging domain stays out of production code', () => {
  it('backend/src, app/src (bez testów) i openapi.yaml nie zawierają xyz-365.com', () => {
    const roots = [new URL('../../src', import.meta.url).pathname, new URL('../../../app/src', import.meta.url).pathname];
    const hits: string[] = [];
    for (const root of roots) {
      for (const file of walk(root)) {
        if (!source(file) || fixture(file)) continue;
        if (readFileSync(file, 'utf8').includes('xyz-365.com')) hits.push(file);
      }
    }
    const openapi = new URL('../../openapi.yaml', import.meta.url).pathname;
    if (readFileSync(openapi, 'utf8').includes('xyz-365.com')) hits.push(openapi);
    expect(hits).toEqual([]);
  });
});
