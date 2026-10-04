// Przejście domeny Nightscoutów. Domyślnie dry-run (nic nie zapisuje). Zapis: --apply.
// Nie startuje sam, nie woła Nightscouta po HTTP i nie rusza kontenerów.
// Uruchamiaj jednorazowy kontener z już podstawionym nowym env, nie docker exec w starym API.
//   npm run migrate
//   npm run domain:cutover -- --except zosiam,mama
//   npm run domain:cutover -- --except zosiam,mama --apply
//   npm run domain:cutover -- --notify --apply
//   npm run domain:cutover -- --notify --renotify --apply
//   npm run domain:cutover -- --expire --dry-run
//   npm run domain:cutover -- --rollback --apply
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db.js';
import { routeWriterFromConfig } from '../src/infra/traefik-file.js';
import { assertCutoverDomains, CutoverConfigError, CutoverRefused, parseCutoverArgs, runDomainCutover } from '../src/services/domain-cutover.js';

const args = parseCutoverArgs(process.argv.slice(2));
if (args.help) {
  console.log([
    'domain:cutover  (domyślnie: migracja, dry-run)',
    '  --apply      zapisuje pliki Traefika i bazę (bez tej flagi nic się nie zmienia)',
    '  --dry-run    wymusza podgląd, także razem z --apply',
    '  --except a,b pomija subdomeny albo etykiety legacy (np. zosiam,mama)',
    '  --rollback   przywraca sam stary host jako kanoniczny',
    '  --expire     zdejmuje stary host po legacy_until',
    '  --notify     kolejkuje jeden mail na instancję (nie wysyła przy starcie)',
    '  --renotify   z --notify: ponawia mail, gdy outbox jest failed (czyści znacznik i klucz)',
  ].join('\n'));
  process.exit(0);
}

const config = loadConfig();
if (config.traefik.mode !== 'file') {
  console.error('domain:cutover writes Traefik files; set TRAEFIK_MODE=file');
  process.exit(2);
}
try {
  assertCutoverDomains(config);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(err instanceof CutoverConfigError ? err.exitCode : 2);
}
const db = createPool(config.databaseUrl);
const log = (entry: Record<string, unknown>) => {
  console.log(JSON.stringify({ ts: new Date().toISOString(), ...entry }));
};
let code = 0;
try {
  const result = await runDomainCutover({
    db, writer: routeWriterFromConfig(config), config, now: new Date(),
    dryRun: args.dryRun, action: args.action, except: args.except, renotify: args.renotify, log,
  });
  console.log(JSON.stringify({ ok: true, ...result }));
} catch (err) {
  if (err instanceof CutoverRefused) {
    console.error(err.message);
    code = err.exitCode;
  } else {
    throw err;
  }
} finally {
  await db.end();
}
if (code) process.exit(code);
