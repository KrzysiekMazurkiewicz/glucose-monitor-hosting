// Przejście domeny Nightscoutów. Domyślnie dry-run (nic nie zapisuje). Zapis: --apply.
// Nie startuje sam, nie woła Nightscouta po HTTP i nie rusza kontenerów.
//   npm run domain:cutover
//   npm run domain:cutover -- --apply
//   npm run domain:cutover -- --notify --apply
//   npm run domain:cutover -- --expire --dry-run
//   npm run domain:cutover -- --rollback --apply
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db.js';
import { routeWriterFromConfig } from '../src/infra/traefik-file.js';
import { parseCutoverArgs, runDomainCutover } from '../src/services/domain-cutover.js';

const args = parseCutoverArgs(process.argv.slice(2));
if (args.help) {
  console.log([
    'domain:cutover  (domyślnie: migracja, dry-run)',
    '  --apply      zapisuje pliki Traefika i bazę (bez tej flagi nic się nie zmienia)',
    '  --dry-run    wymusza podgląd, także razem z --apply',
    '  --rollback   przywraca sam stary host jako kanoniczny',
    '  --expire     zdejmuje stary host po legacy_until',
    '  --notify     kolejkuje jeden mail na instancję (nie wysyła przy starcie)',
  ].join('\n'));
  process.exit(0);
}

const config = loadConfig();
if (config.traefik.mode !== 'file') {
  console.error('domain:cutover writes Traefik files; set TRAEFIK_MODE=file');
  process.exit(2);
}
const db = createPool(config.databaseUrl);
const log = (entry: Record<string, unknown>) => {
  console.log(JSON.stringify({ ts: new Date().toISOString(), ...entry }));
};
try {
  const result = await runDomainCutover({
    db, writer: routeWriterFromConfig(config), config, now: new Date(), dryRun: args.dryRun, action: args.action, log,
  });
  console.log(JSON.stringify({ ok: true, ...result }));
} finally {
  await db.end();
}
