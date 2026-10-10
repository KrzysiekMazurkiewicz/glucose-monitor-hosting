// Wzorzec testu 3 (ml/PLAN.md 9): oryginalne `evaluateRule` z backend/src/services/alerts.ts oraz lib/plugins/ar2.js
// i lib/plugins/bgnow.js z Nightscouta 15.0.8 uruchomione w node na scenariuszach z scenarios.json.
// Użycie: node golden_node.mjs <scenarios.json> <alerts.ts> <katalog z plikami Nightscouta> <katalog wyjściowy>
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [scenPath, alertsPath, nsDir, outDir] = process.argv.slice(2);
const scen = JSON.parse(readFileSync(scenPath, 'utf8'));

// 1. Czysta część alerts.ts (stałe, pastReadings, evaluateRule) wycięta bez zmian w treści; node usuwa typy sam (.mts).
const src = readFileSync(alertsPath, 'utf8');
const a = src.indexOf('const MIN = 60_000;');
const b = src.indexOf('/** czy `minute` (od północy)');
if (a < 0 || b < a) throw new Error('nie znaleziono fragmentu z evaluateRule w alerts.ts');
const dir = mkdtempSync(join(tmpdir(), 'ghml-golden-'));
writeFileSync(join(dir, 'rule.mts'), src.slice(a, b) + '\n');
const { evaluateRule } = await import(pathToFileURL(join(dir, 'rule.mts')).href);
const rules = scen.rules.map((c) => evaluateRule(c.rule, c.threshold, {
  readings: c.readings.map(([t, v]) => [t, v, null]), loop: c.loop_at != null ? { at: c.loop_at } : null, device: null,
  sensorLifeDays: 10, lastReadingAt: c.last_reading_at ?? null,
}, c.now));
writeFileSync(join(outDir, 'rules_golden.json'), JSON.stringify(rules) + '\n');

// 2. AR2: oryginalne pliki Nightscouta jako moduły CommonJS; z lib/utils.js tylko `isEmpty` (wiersz 62 w 15.0.8, bez zmian).
function loadCjs(path, modules) {
  const module = { exports: {} };
  const req = (name) => { if (!(name in modules)) throw new Error(`brak modułu ${name}`); return modules[name]; };
  new Function('require', 'module', 'exports', readFileSync(path, 'utf8'))(req, module, module.exports);
  return module.exports;
}
const times = loadCjs(join(nsDir, 'times.js'), {});
const utils = () => ({ isEmpty: obj => [Object, Array].includes((obj || {}).constructor) && !Object.entries((obj || {})).length });
const ctx = { moment: null, language: { translate: (x) => x } };
const bgnow = loadCjs(join(nsDir, 'bgnow.js'), { '../times': times, '../utils': utils })(ctx);
const ar2 = loadCjs(join(nsDir, 'ar2.js'), { '../times': times })(ctx);
const LEVELS = { URGENT: 2, WARN: 1, INFO: 0, LOW: -1, LOWEST: -2, NONE: -3, toDisplay: (l) => String(l) }; // lib/constants.js
const ar2out = scen.ar2.map((c) => {
  const sgvs = c.sgvs.map(([t, v]) => ({ mills: t, mgdl: v }));
  const sent = [];
  const sbx = {
    time: c.now, data: { sgvs }, properties: {}, levels: LEVELS, unitsLabel: 'mg/dl',
    settings: { units: 'mg/dl', alarmHigh: true, alarmLow: true, thresholds: { bgTargetTop: c.bgTargetTop ?? 180, bgTargetBottom: c.bgTargetBottom ?? 80 } },
    lastSGVMills() { return sgvs.length ? sgvs[sgvs.length - 1].mills : 0; },
    lastScaledSGV() { return sgvs.length ? sgvs[sgvs.length - 1].mgdl : null; },
    scaleEntry(e) { e.scaled = e.mgdl; return e.mgdl; }, scaleMgdl: (x) => x, roundBGToDisplayFormat: (x) => x,
    offerProperty(name, fn) { this.properties[name] = fn(); }, translate: (x) => x, buildDefaultMessage: () => '',
    notifications: { requestNotify(n) { sent.push(n.level); } },
  };
  bgnow.setProperties(sbx);
  ar2.setProperties(sbx);
  ar2.checkNotifications(sbx);
  const p = sbx.properties.ar2;
  return { predicted: p.forecast.predicted.map((q) => [q.mills, q.mgdl]), avgLoss: p.forecast.avgLoss, level: p.level ?? 0, event: p.eventName ?? '', notify: sent.length > 0 };
});
writeFileSync(join(outDir, 'ar2_golden.json'), JSON.stringify(ar2out) + '\n');
console.log(`wzorzec: ${rules.length} przypadków reguł, ${ar2out.length} przypadków AR2`);
