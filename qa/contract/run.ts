// Uruchamia obszary po kolei; po KAŻDYM zapisuje raport częściowy. Użycie: tsx run.ts [prefiks-obszarów, np. 01 02]
import { readdirSync, writeFileSync } from 'node:fs';
import { db, savePartial, cases, recs, DIR, RUN } from './common.ts';
import { redactForSave } from './report-util.ts';

const only = process.argv.slice(2);
const files = readdirSync(`${DIR}/areas`).filter((f) => f.endsWith('.ts')).sort().filter((f) => !only.length || only.some((p) => f.startsWith(p)));
await db.connect();
for (const f of files) {
  const mod = await import(`./areas/${f}`);
  console.log(`== ${f}: ${mod.name}`);
  try { await mod.run(); } catch (e: any) {
    cases.push({ id: `X${cases.length + 1}`, area: f, name: `WYJĄTEK w obszarze ${f}`, ok: false, detail: String(e?.stack ?? e).split('\n').slice(0, 3).join(' | ') });
    console.log('  WYJĄTEK', e);
  }
  savePartial(f);
  writeFileSync(`${DIR}/partial/results.json`, JSON.stringify(redactForSave(RUN, cases, recs), null, 1));
}
await db.end();
console.log(`== ${cases.filter((c) => c.ok).length}/${cases.length} przypadków; odpowiedzi: ${recs.length}`);
