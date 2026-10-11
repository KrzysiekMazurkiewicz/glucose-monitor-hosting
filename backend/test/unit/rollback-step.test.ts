import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ALL_MIGRATIONS, ROLLBACK_STEP, ROLLBACK_TAG, changes, migrationsUpTo, runRollback, type RollbackRun } from '../helpers/rollback-step.js';

/*
 * AUD-128: 09-rollback.sh przed przestawieniem tagów porównuje migracje w bazie z migracjami obrazów rollback. Migracja, której obraz rollback
 * nie zna, a która jest niezgodna wstecz (albo nie ma jej w tabeli ZGODNOSC_MIGRACJI), zatrzymuje cofnięcie: bez `docker tag` i bez `up`,
 * z krokami ręcznymi. Obejście tylko jawnym ROLLBACK_UNSAFE_ACK z numerami migracji. Błąd odczytu bazy albo obrazu = STOP.
 */
const script = readFileSync(ROLLBACK_STEP, 'utf8');
const readme = readFileSync(new URL('../../deploy/release/README.md', import.meta.url), 'utf8');
const deployMd = readFileSync(new URL('../../docs/DEPLOY.md', import.meta.url), 'utf8');

const tags = (r: RollbackRun) => r.docker.filter((l) => l.startsWith('docker tag '));
const upCalled = (r: RollbackRun) => r.docker.some((l) => /^docker compose .* up -d --no-deps api orchestrator$/.test(l));
const rolledBack = (r: RollbackRun) => {
  expect(r.status, r.out).toBe(0);
  expect(tags(r)).toEqual([
    `docker tag glucohost-backend:${ROLLBACK_TAG} glucohost-backend:staging`,
    `docker tag glucohost-orchestrator:${ROLLBACK_TAG} glucohost-orchestrator:testmode`,
  ]);
  expect(upCalled(r)).toBe(true);
};
const stopped = (r: RollbackRun) => {
  expect(r.status, r.out).toBe(1);
  expect(r.out).toMatch(/^STOP: /m);
  expect(changes(r), 'ani docker tag, ani compose up').toEqual([]);
};

/** ZGODNOSC_MIGRACJI z 09: plik -> klasa (zgodna | niezgodna) */
function table(): Map<string, string> {
  const m = /^ZGODNOSC_MIGRACJI='\n([\s\S]*?)\n'$/m.exec(script);
  expect(m, 'ZGODNOSC_MIGRACJI w deploy/release/09-rollback.sh').not.toBeNull();
  const res = new Map<string, string>();
  for (const line of m![1]!.split('\n')) {
    const e = /^(\d{3}_[a-z0-9_]+\.sql) (zgodna|niezgodna) \S.*$/.exec(line);
    expect(e, `linia tabeli: ${line}`).not.toBeNull();
    expect(res.has(e![1]!), `powtórzony wpis ${e![1]}`).toBe(false);
    res.set(e![1]!, e![2]!);
  }
  return res;
}

describe('09-rollback.sh: migracje bazy a obrazy rollback (AUD-128)', () => {
  it('baza z 043, obraz rollback kończy się na 030: STOP bez docker tag i bez up, z opisem i krokami ręcznymi dla 043', () => {
    const r = runRollback({ db: migrationsUpTo('044'), api: migrationsUpTo('030') });
    stopped(r);
    expect(r.out).toContain('ostatnia 044_glucose_stream.sql');
    expect(r.out).toContain(`glucohost-orchestrator:${ROLLBACK_TAG}: liczba migracji ${migrationsUpTo('030').length}, ostatnia 030_screen_features.sql`);
    expect(r.out).toContain('--- 043_alert_channels.sql');
    expect(r.out).toContain('telegram_send_failed');
    expect(r.out).toMatch(/^ {4}SELECT r\.id FROM alert_recipients r WHERE .+;$/m);
    expect(r.out).toMatch(/^ {4}UPDATE alert_recipients r SET enabled = false WHERE .+;$/m);
    expect(r.out).toMatch(/^ {4}UPDATE alert_recipients SET enabled = true WHERE id IN \(<zapisane id>\);$/m);
    expect(r.out).toContain('"ROLLBACK_UNSAFE_ACK=043 sh -s" < $R/09-rollback.sh');
    // migracje zgodne wstecz, których obraz nie zna, są wypisane z powodem, ale nie blokują
    expect(r.out).toMatch(/^ {2}031_ice_card\.sql: zgodna – /m);
    expect(r.out).not.toContain('--- 031_ice_card.sql');
  });

  it('tylko migracje zgodne wstecz (obraz z 6.10 kończy się na 044, baza do 055): odczyty przed zmianą tagów, potem cofnięcie jak dotąd', () => {
    const r = runRollback({ db: migrationsUpTo('055'), api: migrationsUpTo('044') });
    rolledBack(r);
    expect(r.out).not.toMatch(/^STOP/m);
    expect(r.out).toMatch(/^ {2}050_alert_ack_expiry\.sql: zgodna – /m);
    const firstTag = r.docker.findIndex((l) => l.startsWith('docker tag '));
    const reads = r.docker.flatMap((l, i) => (/^docker (exec glucohost-staging-postgres-1 psql|run --rm --network none --entrypoint ls )/.test(l) ? [i] : []));
    expect(reads).toHaveLength(3); // baza + obraz api + obraz orchestratora
    for (const i of reads) expect(i).toBeLessThan(firstTag);
    expect(r.docker[reads[1]!]).toBe(`docker run --rm --network none --entrypoint ls glucohost-backend:${ROLLBACK_TAG} dist/migrations`);
    expect(r.docker[reads[2]!]).toBe(`docker run --rm --network none --entrypoint ls glucohost-orchestrator:${ROLLBACK_TAG} dist/migrations`);
  });

  it('obrazy rollback znają wszystkie migracje bazy: cofa bez listy nieznanych', () => {
    const r = runRollback({ db: migrationsUpTo('057'), api: migrationsUpTo('057') });
    rolledBack(r);
    expect(r.out).toContain('obrazy rollback znają wszystkie migracje bazy');
  });

  it('ROLLBACK_UNSAFE_ACK=043 (po krokach ręcznych): cofa z ostrzeżeniem', () => {
    const r = runRollback({ db: migrationsUpTo('044'), api: migrationsUpTo('030'), env: { ROLLBACK_UNSAFE_ACK: '043' } });
    rolledBack(r);
    expect(r.out).toMatch(/^UWAGA: świadome obejście ROLLBACK_UNSAFE_ACK=043 dla: 043_alert_channels\.sql/m);
  });

  it('ROLLBACK_UNSAFE_ACK musi wymienić każdą blokującą migrację: 043 bez 056 = STOP z krokami dla 056; „043, 056” = cofa', () => {
    const base = { db: migrationsUpTo('057'), api: migrationsUpTo('042') };
    const part = runRollback({ ...base, env: { ROLLBACK_UNSAFE_ACK: '043' } });
    stopped(part);
    expect(part.out).toContain('--- 056_alert_channel_verification.sql');
    expect(part.out).toMatch(/^ {4}UPDATE alert_channels c SET enabled = false WHERE .+;$/m);
    expect(part.out).not.toContain('--- 043_alert_channels.sql'); // potwierdzona: kroki już wykonane
    expect(part.out).toContain('"ROLLBACK_UNSAFE_ACK=043,056 sh -s"');
    rolledBack(runRollback({ ...base, env: { ROLLBACK_UNSAFE_ACK: '043, 056' } }));
  });

  it.each([['43', '43'], ['all', 'all'], ['043;056', '043;056'], ['*', '*'], ['043,56', '56']])('ROLLBACK_UNSAFE_ACK w złym formacie (%s): STOP z tą wartością (bez rozwijania * w nazwy plików)', (ack, shown) => {
    const r = runRollback({ db: migrationsUpTo('044'), api: migrationsUpTo('030'), env: { ROLLBACK_UNSAFE_ACK: ack } });
    stopped(r);
    expect(r.out).toContain(`STOP: ROLLBACK_UNSAFE_ACK ma „${shown}”`);
  });

  it('błąd odczytu bazy (psql kod 2) albo pusty wynik: STOP, nie cofa na ślepo (także z ROLLBACK_UNSAFE_ACK)', () => {
    for (const r of [
      runRollback({ db: migrationsUpTo('044'), api: migrationsUpTo('030'), env: { STUB_PSQL_RC: '2', ROLLBACK_UNSAFE_ACK: '043' } }),
      runRollback({ db: [], api: migrationsUpTo('030') }),
    ]) {
      stopped(r);
      expect(r.out).toMatch(/^STOP: nie odczytałem migracji z bazy/m);
      expect(r.docker.some((l) => l.startsWith('docker run '))).toBe(false);
    }
  });

  it('błąd odczytu migracji z obrazu rollback albo pusty dist/migrations: STOP', () => {
    for (const r of [
      runRollback({ db: migrationsUpTo('057'), api: migrationsUpTo('057'), env: { STUB_RUN_RC_ORCH: '125' } }),
      runRollback({ db: migrationsUpTo('057'), api: [], orch: migrationsUpTo('057') }),
    ]) {
      stopped(r);
      expect(r.out).toMatch(/^STOP: nie odczytałem migracji z obrazu glucohost-(backend|orchestrator):/m);
    }
  });

  it('sprawdza oba obrazy: api zna 057, orchestrator tylko 044, więc 056 blokuje', () => {
    const r = runRollback({ db: migrationsUpTo('057'), api: migrationsUpTo('057'), orch: migrationsUpTo('044') });
    stopped(r);
    expect(r.out).toContain('--- 056_alert_channel_verification.sql');
  });

  it('migracja bez wpisu w tabeli (np. repo operatora starsze niż wdrożony kod): STOP jak niezgodna, ACK z jej numerem cofa', () => {
    const db = [...migrationsUpTo('057'), '099_future_change.sql'];
    const r = runRollback({ db, api: migrationsUpTo('057') });
    stopped(r);
    expect(r.out).toMatch(/^ {2}099_future_change\.sql: BRAK WPISU/m);
    expect(r.out).toContain('--- 099_future_change.sql');
    rolledBack(runRollback({ db, api: migrationsUpTo('057'), env: { ROLLBACK_UNSAFE_ACK: '099' } }));
  });

  it('brak obrazów rollback: STOP jak dotąd, zanim cokolwiek odczyta', () => {
    const r = runRollback({ db: migrationsUpTo('057'), api: migrationsUpTo('057'), env: { STUB_IMAGES_ABSENT: '1' } });
    stopped(r);
    expect(r.out).toContain(`STOP: brak obrazów :${ROLLBACK_TAG}`);
    expect(r.docker.some((l) => /^docker (exec|run) /.test(l))).toBe(false);
  });
});

describe('09-rollback.sh: tabela zgodności migracji i dokumentacja', () => {
  it('każda migracja od 031 ma wpis zgodna|niezgodna z powodem, a każdy wpis wskazuje istniejący plik', () => {
    const t = table();
    const missing = ALL_MIGRATIONS.filter((f) => f.slice(0, 3) >= '031' && !t.has(f));
    expect(missing, 'dopisz do ZGODNOSC_MIGRACJI w deploy/release/09-rollback.sh i do listy w deploy/release/README.md › Cofnięcie').toEqual([]);
    expect([...t.keys()].filter((f) => !ALL_MIGRATIONS.includes(f))).toEqual([]);
  });

  it('klasyfikacja 031–057: niezgodne wstecz są 043 (chat_id NULL) i 056 (niepotwierdzone kanały), reszta zgodna', () => {
    const t = table();
    const bad = ALL_MIGRATIONS.filter((f) => f.slice(0, 3) >= '031' && f.slice(0, 3) <= '057' && t.get(f) === 'niezgodna');
    expect(bad).toEqual(['043_alert_channels.sql', '056_alert_channel_verification.sql']);
  });

  it('README release: ta sama klasyfikacja w sekcji Cofnięcie, opis ROLLBACK_UNSAFE_ACK, bez „Bazy nie ruszaj ręcznie”', () => {
    for (const [f, k] of table()) expect(readme, f).toContain(`- \`${f}\` – ${k}:`);
    expect(readme).not.toContain('Bazy nie ruszaj ręcznie');
    expect(readme).toContain('"ROLLBACK_UNSAFE_ACK=043,056 sh -s" < $R/09-rollback.sh');
    // zapytania kroków ręcznych w README (łamane na krótkie linie) = te, które 09 wypisuje w jednej linii; operator kopiuje jedno albo drugie
    const stop = runRollback({ db: migrationsUpTo('057'), api: migrationsUpTo('042') });
    const sql = stop.out.split('\n').filter((l) => /^ {4}(SELECT|UPDATE) /.test(l)).map((l) => l.trim());
    expect(sql).toHaveLength(6);
    const flat = readme.replace(/\s+/g, ' ');
    for (const q of sql) expect(flat, q).toContain(q);
  });

  it('058 (PR-14, kolejka anulowań): STOP z krokami przed cofnięciem; te same zapytania są w README', () => {
    const r = runRollback({ db: migrationsUpTo('058'), api: migrationsUpTo('057') });
    stopped(r);
    expect(r.out).toContain('--- 058_provider_cancellations.sql');
    const sql = r.out.split('\n').filter((l) => /^ {4}(SELECT|UPDATE) /.test(l)).map((l) => l.trim());
    expect(sql).toHaveLength(2);
    const flat = readme.replace(/\s+/g, ' ');
    for (const q of sql) expect(flat, q).toContain(q);
    rolledBack(runRollback({ db: migrationsUpTo('058'), api: migrationsUpTo('057'), env: { ROLLBACK_UNSAFE_ACK: '058' } }));
  });

  it('074 (B8, telefony opiekunów): STOP z krokami przed cofnięciem i po powrocie; te same zapytania są w README', () => {
    const r = runRollback({ db: migrationsUpTo('074'), api: migrationsUpTo('073') });
    stopped(r);
    expect(r.out).toContain('--- 074_app_pairing_codes.sql');
    const sql = r.out.split('\n').filter((l) => /^ {4}(SELECT|UPDATE) /.test(l)).map((l) => l.trim());
    expect(sql).toHaveLength(3);
    const flat = readme.replace(/\s+/g, ' ');
    for (const q of sql) expect(flat, q).toContain(q);
    rolledBack(runRollback({ db: migrationsUpTo('074'), api: migrationsUpTo('073'), env: { ROLLBACK_UNSAFE_ACK: '074' } }));
  });

  it('DEPLOY.md (P15, cofnięcie obrazów) odsyła do STOP w 09 i nie powtarza starego warunku samego chat_id', () => {
    expect(deployMd).toContain('deploy/release/09-rollback.sh');
    expect(deployMd).toContain('ROLLBACK_UNSAFE_ACK=043');
    expect(deployMd).not.toContain('UPDATE alert_recipients SET enabled = false WHERE chat_id IS NULL;');
  });

  it('skrypt to POSIX sh (bash --posix -n jak na QNAP-ie) i całość biegnie w main </dev/null', () => {
    execFileSync('bash', ['--posix', '-n', ROLLBACK_STEP]);
    expect(script.trimEnd().endsWith('main </dev/null')).toBe(true);
    expect(script).not.toMatch(/<\(/);
  });
});
