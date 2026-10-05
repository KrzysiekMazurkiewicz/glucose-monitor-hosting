// Przejście domeny Nightscoutów. Domyślnie dry-run (nic nie zapisuje). Zapis: --apply.
// Nie startuje sam, nie woła Nightscouta po HTTP i nie rusza kontenerów.
// Uruchamiaj jednorazowy kontener z już podstawionym nowym env, nie docker exec w starym API.
//   node dist/scripts/migrate.js
//   node dist/scripts/domain-cutover.js --except zosiam,mama
//   node dist/scripts/domain-cutover.js --all-confirmed --except zosiam,mama --apply
//   node dist/scripts/domain-cutover.js --only anna,beata --apply
//   node dist/scripts/domain-cutover.js --all-confirmed --except zosiam,mama --notify --apply
//   node dist/scripts/domain-cutover.js --all-confirmed --except zosiam,mama --notify --renotify --apply
//   node dist/scripts/domain-cutover.js --expire --dry-run
//   node dist/scripts/domain-cutover.js --all-confirmed --except zosiam,mama --rollback --apply
// --apply bez --only albo bez --all-confirmed z denylistą kończy kodem 2, zanim otworzy bazę.
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db.js';
import { routeWriterFromConfig } from '../src/infra/traefik-file.js';
import { assertCutoverDomains, assertCutoverScope, CutoverConfigError, CutoverRefused, CutoverScopeError, exitCodeAfterCutover, parseCutoverArgs, runDomainCutover } from '../src/services/domain-cutover.js';

const args = parseCutoverArgs(process.argv.slice(2));
if (args.help) {
  console.log([
    'domain:cutover  (domyślnie: migracja, dry-run)',
    '  --apply           zapisuje pliki Traefika i bazę (bez tej flagi nic się nie zmienia)',
    '  --dry-run         wymusza podgląd, także razem z --apply; bez listy pokazuje excluded i held',
    '  --only a,b        zapis tylko tych subdomen albo etykiet legacy',
    '  --all-confirmed   zapis reszty; wymaga denylisty (--except, CUTOVER_EXCLUDE albo RESERVED_SUBDOMAINS_EXTRA)',
    '  --except a,b      pomija subdomeny albo etykiety legacy (np. zosiam,mama); wygrywa z --only',
    '  --rollback        przywraca sam stary host jako kanoniczny',
    '  --expire          zdejmuje stary host po legacy_until',
    '  --notify          kolejkuje jeden mail na instancję (nie wysyła przy starcie)',
    '  --renotify        z --notify: ponawia mail, gdy outbox jest failed (czyści znacznik i klucz)',
    '  --apply bez --only i bez --all-confirmed z denylistą kończy kodem 2, zanim otworzy bazę.',
    '  Błąd jednej instancji nie przerywa reszty (pole errors); potem kod wyjścia jest różny od 0.',
    '  Subskrypcja suspended albo scheduled_deletion trafia do held: bez pliku, bazy i maila.',
    '  Migracja 029_instance_host_unique.sql: unikalne canonical_host i legacy_host, gdy nie są NULL.',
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
  assertCutoverScope({
    dryRun: args.dryRun, only: args.only, allConfirmed: args.allConfirmed, except: args.except, config,
  });
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(err instanceof CutoverConfigError || err instanceof CutoverScopeError ? err.exitCode : 2);
}
const db = createPool(config.databaseUrl);
const log = (entry: Record<string, unknown>) => {
  console.log(JSON.stringify({ ts: new Date().toISOString(), ...entry }));
};
let code = 0;
try {
  const result = await runDomainCutover({
    db, writer: routeWriterFromConfig(config), config, now: new Date(),
    dryRun: args.dryRun, action: args.action, except: args.except, only: args.only, allConfirmed: args.allConfirmed,
    renotify: args.renotify, log,
  });
  code = exitCodeAfterCutover(result);
  console.log(JSON.stringify({ ok: code === 0, ...result }));
} catch (err) {
  if (err instanceof CutoverRefused || err instanceof CutoverScopeError) {
    console.error(err.message);
    code = err.exitCode;
  } else {
    throw err;
  }
} finally {
  await db.end();
}
if (code) process.exit(code);
