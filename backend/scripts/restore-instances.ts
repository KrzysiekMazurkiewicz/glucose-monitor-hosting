// Odtworzenie instancji Nightscout po przywróceniu baz na NOWYM sprzęcie: użytkownicy Mongo + kontenery ns-<sub> + trasy Traefika.
// Domyślnie podgląd (nic nie zmienia). Zapis: --apply. Niczego nie kasuje, istniejące kontenery zostają.
// Najpierw odtwórz Postgres i bazy Mongo ns_* (pg_restore, mongorestore), wstań stosem z TYM SAMYM ENCRYPTION_KEY, pobierz obraz NS_IMAGE.
// Uruchamiaj w kontenerze orchestratora (ma env, docker-guard i Mongo admin):
//   docker compose <pliki compose> --env-file .env.staging --profile real-deps exec orchestrator node dist/scripts/restore-instances.js
//   docker compose <pliki compose> --env-file .env.staging --profile real-deps exec orchestrator node dist/scripts/restore-instances.js --apply
//   ... restore-instances.js --only anna,beata --apply
// Kod wyjścia: 0 = bez błędów, 1 = błąd przynajmniej jednej instancji (reszta i tak jest przetworzona).
import { buildFromEnv } from '../src/runtime.js';
import { restoreInstances } from '../src/services/restore-instances.js';

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log([
    'restore:instances  (domyślnie: podgląd)',
    '  --apply        tworzy użytkowników Mongo, brakujące kontenery i pliki tras',
    '  --only a,b     tylko wskazane subdomeny',
    '  Pomija instancje provisioning i bez danych dostępowych. Istniejący kontener zostaje nietknięty.',
    '  Zawieszona (stopped) dostaje użytkownika i kontener, który od razu jest zatrzymany; bez trasy.',
  ].join('\n'));
  process.exit(0);
}
const apply = argv.includes('--apply');
const onlyIdx = argv.indexOf('--only');
const only = onlyIdx >= 0 ? (argv[onlyIdx + 1] ?? '').split(',') : undefined;
if (onlyIdx >= 0 && !argv[onlyIdx + 1]) {
  console.error('--only wymaga listy subdomen po przecinku');
  process.exit(2);
}

const { ctx, redis, bull } = buildFromEnv('orchestrator');
let code = 0;
try {
  const report = await restoreInstances(ctx, { apply, only });
  console.log(JSON.stringify(report, null, 2));
  if (!apply) console.log('Podgląd. Żeby zapisać: dodaj --apply.');
  if (report.errors > 0) code = 1;
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  code = 1;
} finally {
  await bull.close();
  redis.disconnect();
  await ctx.db.end();
}
process.exit(code);
