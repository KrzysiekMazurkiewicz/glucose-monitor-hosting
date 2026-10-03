import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR } from '../../src/db.js';

/**
 * Runner (src/db.ts) sortuje pliki po nazwie i zapamiętuje NAZWĘ w schema_migrations. Wspólny prefiks dwóch gałęzi zmienia kolejność
 * na bazach, które mają już późniejsze migracje. Te pary są już zastosowane – zmiana nazwy wykonałaby je drugi raz, więc zostają.
 */
const GRANDFATHERED: Record<string, string[]> = {
  '012': ['012_aaps_legacy_android.sql', '012_account_erase_on_last_purge.sql'],
  '018': ['018_alert_resolved.sql', '018_plan_catalog.sql'],
};
const NAME = /^(\d{3})_[a-z0-9_]+\.sql$/;

function namingProblems(files: string[], grandfathered = GRANDFATHERED): string[] {
  const problems: string[] = [];
  const byPrefix = new Map<string, string[]>();
  for (const f of files) {
    const m = NAME.exec(f);
    if (!m) { problems.push(`${f}: expected NNN_lowercase_name.sql`); continue; }
    byPrefix.set(m[1]!, [...(byPrefix.get(m[1]!) ?? []), f]);
  }
  for (const [prefix, names] of byPrefix) {
    if (names.length < 2) continue;
    const allowed = grandfathered[prefix];
    if (!allowed || [...names].sort().join() !== [...allowed].sort().join()) problems.push(`prefix ${prefix} used by ${names.join(', ')}`);
  }
  return problems;
}

describe('migracje: unikalne numery (L8)', () => {
  const files = readdirSync(MIGRATIONS_DIR);

  it('każdy plik w migrations/ to NNN_nazwa.sql, a numer jest unikalny poza historycznymi parami 012 i 018', () => {
    expect(files.filter((f) => !f.endsWith('.sql')), 'runner pomija inne pliki').toEqual([]);
    expect(namingProblems(files)).toEqual([]);
  });

  it('historyczne pary nadal istnieją pod tymi samymi nazwami (zmiana nazwy = ponowne wykonanie na istniejących bazach)', () => {
    for (const name of Object.values(GRANDFATHERED).flat()) expect(existsSync(join(MIGRATIONS_DIR, name)), name).toBe(true);
  });

  it('reguła: kolejne numery z równoległych gałęzi przechodzą, powtórzony numer albo trzeci plik w historycznej parze nie', () => {
    const base = ['011_aaps_builder.sql', ...GRANDFATHERED['012']!, ...GRANDFATHERED['018']!, '019_school.sql'];
    expect(namingProblems([...base, '020_orchestrator_heartbeat.sql', '021_privacy_purge.sql'])).toEqual([]);
    expect(namingProblems([...base, '020_a.sql', '020_b.sql'])).toEqual(['prefix 020 used by 020_a.sql, 020_b.sql']);
    expect(namingProblems([...base, '012_late_fix.sql'])).toEqual([expect.stringMatching(/^prefix 012 used by/)]);
    expect(namingProblems([...base, '20_short.sql', '022_Upper.sql', '023_x.SQL'])).toHaveLength(3);
  });
});
