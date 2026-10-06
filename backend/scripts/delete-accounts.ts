// Usunięcie kont klientów na polecenie właściciela: ta sama ścieżka co „Usuń konto” w panelu klienta (RODO). Każda subskrypcja konta
// przechodzi do scheduled_deletion, a purge orchestratora kasuje kontener, bazę Mongo, kopie i dane, potem anonimizuje konto.
// Domyślnie podgląd (nic nie zmienia). Konta admina i już usunięte są odrzucane. Dane w kopiach zapasowych znikają dopiero z ich rotacją.
// Uruchamiaj w jednorazowym kontenerze orchestratora (ma env, bazę i kolejkę):
//   docker compose <pliki compose> --env-file .env.staging --profile real-deps run --rm --no-deps orchestrator \
//     node dist/scripts/delete-accounts.js --email a@example.com --email b@example.com
//   ... --now --apply      purge przy najbliższym ticku orchestratora (bez 72 h okna RODO)
// Kod wyjścia: 0 = wszystko przyjęte, 1 = błąd, 2 = złe argumenty albo przynajmniej jedno konto odrzucone.
import { buildFromEnv } from '../src/runtime.js';
import { deleteAccounts } from '../src/services/admin-account-deletion.js';

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log([
    'delete-accounts  (domyślnie: podgląd)',
    '  --email a@b    konto do usunięcia (można powtórzyć)',
    '  --apply        zapis: subskrypcje do scheduled_deletion (RODO), sesje unieważnione',
    '  --now          bez okna GDPR_DELETE_DELAY_HOURS: purge przy najbliższym ticku orchestratora',
    '  --mail         wyślij klientowi zwykły mail o zaplanowanym usunięciu (domyślnie bez maila)',
  ].join('\n'));
  process.exit(0);
}
const emails: string[] = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--email') {
    const v = argv[i + 1];
    if (!v || v.startsWith('--') || !v.includes('@')) {
      console.error('--email wymaga adresu');
      process.exit(2);
    }
    emails.push(v);
    i++;
  } else if (!['--apply', '--now', '--mail'].includes(argv[i])) {
    console.error(`nieznany argument: ${argv[i]}`);
    process.exit(2);
  }
}
if (!emails.length) {
  console.error('podaj przynajmniej jedno --email');
  process.exit(2);
}
const apply = argv.includes('--apply');

const { ctx, redis, bull } = buildFromEnv('orchestrator');
let code = 0;
try {
  const report = await deleteAccounts(ctx, emails, { apply, now: argv.includes('--now'), mail: argv.includes('--mail') });
  for (const e of report) console.log(JSON.stringify(e));
  if (!apply) console.log('Podgląd. Żeby zapisać: dodaj --apply.');
  if (report.some((e) => e.result === 'refused')) code = 2;
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  code = 1;
} finally {
  await bull.close();
  redis.disconnect();
  await ctx.db.end();
}
process.exit(code);
