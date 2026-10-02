/*
 * Dyspozytor budowania (orchestrator, wołany z tiku schedulera co ~60 s; w testach wprost). W jednej transakcji pod advisory lockiem:
 *  1) uzgadnia trwające budowanie z tym, co zgłasza host (status/pliki), 2) jeśli nic nie buduje – startuje najstarsze zlecenie z kolejki.
 * Zasady:
 *  - jedno budowanie naraz (advisory lock + unikalny indeks `aaps_builds_one_building`),
 *  - okno budowania sprawdzane w chwili STARTU zlecenia; zmiana okna nie przerywa trwającego budowania,
 *  - kod 75 hosta (za mało RAM) i brak podjęcia zlecenia = „spróbuj za chwilę”: zlecenie wraca do kolejki z backoffem (limit prób), to NIE jest błąd,
 *  - przy każdym zakończeniu sprzątamy: plik zlecenia, katalog roboczy i katalog klucza; klucz jest odszyfrowywany dopiero na etapie `signing`.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open as fsOpen, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Ctx } from '../../ctx.js';
import { withTx, type Tx } from '../../db.js';
import { audit } from '../audit.js';
import { enqueueEmail } from '../outbox.js';
import { decryptKey, type KeyRow } from './service.js';
import { getBuildWindow } from './settings.js';
import { MAX_LOG_LINES, sanitizeLogLine } from './sanitize.js';
import type { BuildRow, LogLevel, LogLine } from './types.js';
import { isInWindow } from './window.js';

const LOCK_KEY = 'aaps-dispatcher';
export const SIGNED_NAMES = ['signed.apk', 'app-signed.apk'];
const APK_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

export interface TickResult { ran: boolean; started: string | null; finished: string[]; retried: string[]; skipped: 'disabled' | 'outside_window' | 'low_disk' | 'unavailable' | 'empty' | 'busy' | null }

function addLog(row: BuildRow, now: Date, text: string, level: LogLevel = 'info', secrets: string[] = [], hide: string[] = []): LogLine[] {
  const logs = [...(Array.isArray(row.logs) ? row.logs : []), { at: now.toISOString(), text: sanitizeLogLine(text, secrets, hide), level }];
  return logs.slice(-MAX_LOG_LINES);
}
const backoffMs = (ctx: Ctx, attempts: number) => Math.min(60 * 60_000, ctx.config.aaps.retryBaseMs * 2 ** Math.max(0, attempts - 1));
const hhmm = (d: Date, tz: string) => new Intl.DateTimeFormat('pl-PL', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(d);

async function readHostArtifacts(ctx: Ctx, row: BuildRow): Promise<{ commit: string | null; tail: string[] }> {
  const vault = ctx.aaps!.vault;
  const dir = vault.buildDir(row.account_id, row.id);
  let commit: string | null = null;
  const tail: string[] = [];
  try {
    const p = await vault.safeReal(join(dir, 'build-info.txt'));
    if (p) { const m = /^commit\s*[=:]\s*([0-9a-f]{7,40})\s*$/im.exec((await readFile(p, 'utf8')).slice(0, 8192)); commit = m ? m[1]!.toLowerCase() : null; }
  } catch { /* brak informacji o źródle */ }
  try {
    const p = await vault.safeReal(join(dir, 'build.log'));
    if (p) {
      const fh = await fsOpen(p, 'r');
      try {
        const st = await fh.stat();
        const len = Math.min(st.size, 64 * 1024);
        const buf = Buffer.alloc(len);
        await fh.read(buf, 0, len, st.size - len);
        tail.push(...buf.toString('utf8').split('\n').filter((l) => l.trim()).slice(-25));
      } finally { await fh.close(); }
    }
  } catch { /* brak logu hosta */ }
  return { commit, tail };
}

async function notify(ctx: Ctx, tx: Tx, row: BuildRow, now: Date, kind: 'done' | 'failed'): Promise<void> {
  if (!row.notify) return;
  const a = (await tx.query('SELECT email, locale FROM accounts WHERE id=$1 AND deleted_at IS NULL', [row.account_id])).rows[0] as { email: string; locale: string } | undefined;
  if (!a) return;
  // w mailu NIE ma linku do pobrania (jednorazowy link powstaje dopiero w panelu) – tylko wejście do panelu
  await enqueueEmail(tx, now, {
    to: a.email, template: kind === 'done' ? 'aaps_build_done' : 'aaps_build_failed', dedupeKey: `aaps:${row.id}:${kind}`,
    payload: { locale: a.locale, version: row.version, ref: row.error_ref ?? undefined, fileDays: ctx.config.aaps.fileDays, panelUrl: ctx.config.appUrl },
  });
}

async function cleanupHost(ctx: Ctx, row: BuildRow, removeBuildDir: boolean): Promise<void> {
  const { runner, vault } = ctx.aaps!;
  try {
    await runner.cleanup(row.id);
    if (removeBuildDir) await vault.removeBuild(row.account_id, row.id);
  } catch (e) { ctx.log.warn({ err: (e as Error).message, build: row.id }, 'aaps host cleanup failed (sweep will retry)'); }
}

/** Błąd budowania. Domyślnie po naszej stronie => countsToLimit=false. */
async function fail(ctx: Ctx, tx: Tx, row: BuildRow, now: Date, code: string, message: string, detail: string, countsToLimit = false): Promise<void> {
  const art = await readHostArtifacts(ctx, row).catch(() => ({ commit: null, tail: [] as string[] }));
  let logs = row.logs;
  for (const l of art.tail.slice(-8)) logs = addLog({ ...row, logs }, now, l, 'info', [], [ctx.aaps!.runner.keyDirBase(), ctx.aaps!.vault.root]);
  logs = addLog({ ...row, logs }, now, `Build failed: ${message}`, 'error');
  const ref = `E-${randomBytes(3).toString('hex').toUpperCase()}`;
  await tx.query(
    `UPDATE aaps_builds SET status='error', finished_at=$2, error_code=$3, error_message=$4, error_ref=$5, counts_to_limit=$6, logs=$7::jsonb, source_commit=COALESCE(source_commit,$8) WHERE id=$1`,
    [row.id, now, code, message, ref, countsToLimit, JSON.stringify(logs), art.commit],
  );
  await audit(tx, now, { actorType: 'system', action: 'aaps.build.error', entityType: 'aaps_build', entityId: row.id, meta: { code, ref, detail: detail.slice(0, 200) } });
  await notify(ctx, tx, { ...row, error_ref: ref }, now, 'failed');
  ctx.log.warn({ build: row.id, code, ref, detail }, 'aaps build failed');
  await cleanupHost(ctx, row, true);
}

/** kod 75 / brak podjęcia zlecenia: wróć do kolejki z opóźnieniem; po wyczerpaniu prób dopiero błąd (też po naszej stronie) */
async function retryLater(ctx: Ctx, tx: Tx, row: BuildRow, now: Date, reason: string): Promise<'retried' | 'failed'> {
  const attempts = row.attempts + 1;
  if (attempts > ctx.config.aaps.retryMax) {
    await fail(ctx, tx, row, now, 'aaps_builder_busy', 'The build server stayed too busy; please try again later', `retry limit reached: ${reason}`);
    return 'failed';
  }
  const at = new Date(now.getTime() + backoffMs(ctx, attempts));
  const tz = (await getBuildWindow(ctx, tx)).timezone;
  const logs = addLog(row, now, `The build server is busy (${reason}); the build stays in the queue and will be retried after ${hhmm(at, tz)} (attempt ${attempts} of ${ctx.config.aaps.retryMax})`, 'info');
  await tx.query(
    `UPDATE aaps_builds SET status='queued', stage='queued', started_at=NULL, signing_at=NULL, attempts=$2, not_before=$3, logs=$4::jsonb WHERE id=$1`,
    [row.id, attempts, at, JSON.stringify(logs)],
  );
  await cleanupHost(ctx, row, true);
  return 'retried';
}

async function finalize(ctx: Ctx, tx: Tx, row: BuildRow, now: Date): Promise<void> {
  const { vault, runner } = ctx.aaps!;
  const cfg = ctx.config.aaps;
  const dir = vault.buildDir(row.account_id, row.id);
  let signed: string | null = null;
  for (const n of SIGNED_NAMES) { signed = await vault.safeReal(join(dir, n)); if (signed) break; }
  if (!signed) return fail(ctx, tx, row, now, 'aaps_result_missing', 'The build finished without a result file', 'signed apk missing');
  const st = await stat(signed);
  if (!st.isFile() || st.size < APK_MAGIC.length || st.size > cfg.maxApkMb * 1024 * 1024) return fail(ctx, tx, row, now, 'aaps_result_invalid', 'The build produced an unusable file', `size ${st.size}`);
  const fh = await fsOpen(signed, 'r');
  const head = Buffer.alloc(4);
  try { await fh.read(head, 0, 4, 0); } finally { await fh.close(); }
  if (!head.equals(APK_MAGIC)) return fail(ctx, tx, row, now, 'aaps_result_invalid', 'The build produced an unusable file', 'not a zip/apk');
  const sha = await new Promise<string>((res, rej) => {
    const h = createHash('sha256');
    createReadStream(signed!).on('data', (c) => h.update(c)).on('error', rej).on('end', () => res(h.digest('hex')));
  });
  const final = join(dir, 'app.apk');
  await rename(signed, final);
  await writeFile(join(dir, 'app.apk.sha256'), `${sha}  app.apk\n`, { mode: 0o640 });
  for (const n of ['unsigned.apk', ...SIGNED_NAMES]) await rm(join(dir, n), { force: true });
  const art = await readHostArtifacts(ctx, row);
  // klucz miał zniknąć razem z katalogiem (--wipe-key-dir); jeśli został – wycieramy, ostrzegamy i zapisujemy w audycie, ale build zostaje „done”
  if (await runner.keyDirExists(row.id)) {
    await runner.wipeKeyDir(row.id);
    ctx.log.warn({ build: row.id }, 'aaps key dir was left behind by the host and has been wiped');
    await audit(tx, now, { actorType: 'system', action: 'aaps.key_dir_left_behind', entityType: 'aaps_build', entityId: row.id });
  }
  const expires = new Date(now.getTime() + cfg.fileDays * 86_400_000);
  const logs = addLog(row, now, `Build finished: ${(st.size / 1048576).toFixed(1)} MB, SHA-256 ${sha.slice(0, 16)}…`, 'ok');
  await tx.query(
    `UPDATE aaps_builds SET status='done', stage='done', finished_at=$2, file_name=$3, file_size_bytes=$4, file_sha256=$5, file_expires_at=$6,
            source_commit=COALESCE($7, source_commit), logs=$8::jsonb WHERE id=$1`,
    [row.id, now, `aaps-${row.version}-${row.variant}.apk`, st.size, sha, expires, art.commit, JSON.stringify(logs)],
  );
  await audit(tx, now, { actorType: 'system', action: 'aaps.build.done', entityType: 'aaps_build', entityId: row.id, meta: { sizeBytes: st.size } });
  await notify(ctx, tx, row, now, 'done');
  await cleanupHost(ctx, row, false);
}

/** zwraca true, gdy stan się zmienił (pętla w ticku wykonuje kolejne kroki hosta, np. atrapy) */
async function reconcile(ctx: Ctx, tx: Tx, res: TickResult): Promise<boolean> {
  const { runner } = ctx.aaps!;
  const cfg = ctx.config.aaps;
  const row = (await tx.query(`SELECT * FROM aaps_builds WHERE status='building' FOR UPDATE`)).rows[0] as BuildRow | undefined;
  if (!row) return false;
  const now = ctx.clock.now();
  const st = await runner.poll(row.id);
  if (!st) {
    if (!(await runner.hasJob(row.id))) { // proces padł między oznaczeniem a zapisem zlecenia
      await runner.submit({ build_id: row.id, account_id: row.account_id, tag: row.version, repo: cfg.repo });
      return false;
    }
    if (row.started_at && now.getTime() - row.started_at.getTime() > cfg.pickupTimeoutMs) {
      if ((await retryLater(ctx, tx, row, now, 'the build host did not pick up the job')) === 'retried') res.retried.push(row.id); else res.finished.push(row.id);
      return true;
    }
    return false;
  }
  if (st.state === 'failed') {
    if (st.code === 75) { // za mało RAM po stronie hosta – to NIE jest błąd
      if ((await retryLater(ctx, tx, row, now, 'not enough memory on the build server')) === 'retried') res.retried.push(row.id); else res.finished.push(row.id);
    } else { await fail(ctx, tx, row, now, 'aaps_build_failed', 'The build failed on our build server', `host exit ${st.code ?? '?'}`); res.finished.push(row.id); }
    return true;
  }
  if (st.state === 'done') {
    try { await finalize(ctx, tx, row, now); } catch (e) {
      ctx.log.error({ build: row.id, err: (e as Error).message }, 'aaps finalize failed');
      await fail(ctx, tx, row, now, 'aaps_internal_error', 'Internal error while finishing the build', (e as Error).message);
    }
    res.finished.push(row.id);
    return true;
  }
  if (st.state === 'signing') {
    if (!row.signing_at) {
      let key: KeyRow | undefined;
      if (row.key_id) key = (await tx.query('SELECT * FROM aaps_keys WHERE id=$1', [row.key_id])).rows[0] as KeyRow | undefined;
      if (!key) { await runner.cancel(row.id); await fail(ctx, tx, row, now, 'aaps_key_missing', 'The signing key is no longer available', 'key row missing'); res.finished.push(row.id); return true; }
      const payload = decryptKey(ctx, key);
      const secrets = [payload.storePass, payload.keyPass];
      try {
        await runner.provideKey(row.id, { p12: Buffer.from(payload.p12, 'base64'), alias: payload.alias, storePass: payload.storePass, keyPass: payload.keyPass });
      } catch (e) {
        await runner.wipeKeyDir(row.id);
        await fail(ctx, tx, row, now, 'aaps_internal_error', 'Could not hand the signing key to the build server', sanitizeLogLine((e as Error).message, secrets));
        res.finished.push(row.id);
        return true;
      } finally { payload.storePass = payload.keyPass = payload.p12 = ''; }
      await tx.query(`UPDATE aaps_builds SET stage='sign', signing_at=$2, logs=$3::jsonb WHERE id=$1`, [row.id, now, JSON.stringify(addLog(row, now, 'Signing the APK with your key'))]);
      return true;
    }
    if (now.getTime() - row.signing_at.getTime() > cfg.keyWaitMs) {
      await runner.cancel(row.id);
      await fail(ctx, tx, row, now, 'aaps_sign_timeout', 'Signing took too long', 'signing timeout');
      res.finished.push(row.id);
      return true;
    }
    return false;
  }
  // queued | building na hoście
  const stage = st.state === 'queued' ? 'fetch' : 'compile';
  if (row.started_at && now.getTime() - row.started_at.getTime() > cfg.buildTimeoutMs) {
    await runner.cancel(row.id);
    await fail(ctx, tx, row, now, 'aaps_build_timeout', 'The build took too long and was stopped', 'build timeout');
    res.finished.push(row.id);
    return true;
  }
  if (stage !== row.stage) {
    const art = await readHostArtifacts(ctx, row).catch(() => ({ commit: null, tail: [] as string[] }));
    await tx.query(`UPDATE aaps_builds SET stage=$2, source_commit=COALESCE($3, source_commit), logs=$4::jsonb WHERE id=$1`,
      [row.id, stage, art.commit, JSON.stringify(addLog(row, now, stage === 'fetch' ? 'Fetching the sources' : 'Compiling AAPS'))]);
    return true;
  }
  return false;
}

async function startNext(ctx: Ctx, tx: Tx, res: TickResult): Promise<void> {
  const cfg = ctx.config.aaps;
  const { runner, vault } = ctx.aaps!;
  const now = ctx.clock.now();
  const busy = (await tx.query(`SELECT 1 FROM aaps_builds WHERE status='building'`)).rowCount;
  if (busy) { res.skipped = 'busy'; return; }
  if (!isInWindow(await getBuildWindow(ctx, tx), now)) { res.skipped = 'outside_window'; return; }
  if (!(await runner.available()).ok) { res.skipped = 'unavailable'; return; }
  if ((await vault.freeBytes().catch(() => 0)) < cfg.minFreeBytes) { res.skipped = 'low_disk'; return; } // czekamy w kolejce, to nie błąd
  const row = (await tx.query(`SELECT * FROM aaps_builds WHERE status='queued' AND not_before <= $1 ORDER BY queue_seq LIMIT 1 FOR UPDATE SKIP LOCKED`, [now])).rows[0] as BuildRow | undefined;
  if (!row) { res.skipped = 'empty'; return; }
  await tx.query(
    `UPDATE aaps_builds SET status='building', stage='fetch', started_at=$2, signing_at=NULL, logs=$3::jsonb WHERE id=$1`,
    [row.id, now, JSON.stringify(addLog(row, now, 'Build started'))],
  );
  await runner.submit({ build_id: row.id, account_id: row.account_id, tag: row.version, repo: cfg.repo });
  res.started = row.id;
}

/** Jeden tik dyspozytora. Bezpieczny przy równoległych wywołaniach (advisory lock + unikalny indeks). */
export async function aapsDispatcherTick(ctx: Ctx): Promise<TickResult> {
  const res: TickResult = { ran: false, started: null, finished: [], retried: [], skipped: null };
  if (!ctx.aaps) { res.skipped = 'disabled'; return res; }
  try {
    await withTx(ctx.db, async (tx) => {
      const ok = (await tx.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS ok', [LOCK_KEY])).rows[0].ok as boolean;
      if (!ok) { res.skipped = 'busy'; return; }
      res.ran = true;
      for (let i = 0; i < 6 && (await reconcile(ctx, tx, res)); i++) { /* kolejne kroki hosta w tym samym ticku */ }
      if (!ctx.config.aaps.enabled) { res.skipped = 'disabled'; return; } // wyłączony builder: kończymy trwające, nie startujemy nowych
      await startNext(ctx, tx, res);
      if (res.started) for (let i = 0; i < 6 && (await reconcile(ctx, tx, res)); i++) { /* atrapa hosta: od razu pierwsze kroki */ }
    });
  } catch (e) {
    if ((e as { code?: string }).code === '23505') { res.skipped = 'busy'; return res; } // wyścig o jedyny slot – wygrał inny proces
    throw e;
  }
  return res;
}
