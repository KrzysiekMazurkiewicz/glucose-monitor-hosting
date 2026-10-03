import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Kolumny zdjęte z `plans` przez migrację 018. Cena jest w `plan_prices` albo na subskrypcji. */
const DROPPED = ['price_minor', 'currency', 'interval_count', 'stripe_price_id', 'interval'] as const;
const SQL_KEYWORDS = new Set(['where', 'set', 'on', 'join', 'left', 'right', 'inner', 'outer', 'full', 'cross', 'group', 'order', 'limit', 'offset', 'returning', 'union', 'having', 'using', 'for', 'window']);

/** Literały (w tym szablony) — skanujemy tylko SQL, nie identyfikatory w kodzie. */
function stringLiterals(source: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < source.length; i++) {
    const q = source[i];
    if (q !== "'" && q !== '"' && q !== '`') continue;
    let s = '';
    let j = i + 1;
    while (j < source.length) {
      if (source[j] === '\\') { s += source[j + 1] ?? ''; j += 2; continue; }
      if (q === '`' && source[j] === '$' && source[j + 1] === '{') {
        j += 2;
        let depth = 1;
        while (j < source.length && depth > 0) {
          if (source[j] === '{') depth++;
          else if (source[j] === '}') depth--;
          j++;
        }
        continue;
      }
      if (source[j] === q) break;
      s += source[j++];
    }
    out.push(s);
    i = j;
  }
  return out;
}

/** Odwołania do usuniętych kolumn `plans` (także przez alias z FROM/JOIN plans). `plan_prices` i `pp.price_minor` nie łapią. */
export function droppedPlanColumnRefs(sql: string): string[] {
  const text = sql.replace(/\s+/g, ' ');
  const hits: string[] = [];
  for (const col of DROPPED) {
    const direct = col === 'interval' ? /\bplans\.interval\b(?!_)/gi : new RegExp(`\\bplans\\.${col}\\b`, 'gi');
    if (direct.test(text)) hits.push(`plans.${col}`);
  }
  const aliases = [...text.matchAll(/\b(?:FROM|JOIN)\s+plans\s+(?:AS\s+)?([A-Za-z_][A-Za-z0-9_]*)/gi)]
    .map((m) => m[1]!)
    .filter((a) => !SQL_KEYWORDS.has(a.toLowerCase()));
  for (const alias of aliases) {
    for (const col of DROPPED) {
      const ref = col === 'interval'
        ? new RegExp(`\\b${alias}\\.interval\\b(?!_)`, 'gi')
        : new RegExp(`\\b${alias}\\.${col}\\b`, 'gi');
      if (ref.test(text)) hits.push(`${alias}.${col}`);
    }
  }
  return hits;
}

function walk(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, acc);
    else acc.push(p);
  }
  return acc;
}

describe('SQL nie czyta usuniętych kolumn plans', () => {
  it('wykrywa stare zapytanie staging-pay i nie myli go z plan_prices', () => {
    expect(droppedPlanColumnRefs(
      'SELECT p.price_minor, p.currency FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.id=$1',
    )).toEqual(['p.price_minor', 'p.currency']);
    expect(droppedPlanColumnRefs(
      'SELECT pp.price_minor, pp.currency, pp.interval FROM plan_prices pp JOIN plans p ON p.id = pp.plan_id WHERE p.is_active',
    )).toEqual([]);
    expect(droppedPlanColumnRefs('SELECT * FROM plans WHERE id=$1')).toEqual([]);
  });

  it('backend/scripts, backend/src i backend/deploy nie odwołują się do plans.price_minor, currency, interval, interval_count, stripe_price_id', () => {
    const root = new URL('../..', import.meta.url).pathname;
    const hits: string[] = [];
    for (const dir of ['scripts', 'src', 'deploy']) {
      for (const file of walk(join(root, dir))) {
        const text = readFileSync(file, 'utf8');
        for (const literal of stringLiterals(text)) {
          const refs = droppedPlanColumnRefs(literal);
          if (refs.length) hits.push(`${file.slice(root.length)}: ${refs.join(', ')}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });
});
