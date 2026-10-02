/*
 * Sprzątanie AAPS (tik schedulera): ponowienia kasowania plików, wygasłe tokeny, katalogi kluczy bez trwającego budowania (zawsze, bo to materiał wrażliwy),
 * a raz dziennie (po 04:00 Europe/Warsaw) – wygasłe pliki (30 dni), osierocone katalogi APK, resztki work/ i jobs/.
 */
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Ctx } from '../../ctx.js';
import { runFileCleanup } from './service.js';
import { getSetting, putSetting } from './settings.js';
import { UUID_RE } from './vault.js';
import { localParts } from './window.js';

const HOUR = 3_600_000;

export interface HousekeepingReport { cleanupRetried: number; tokensPurged: number; keyDirsWiped: number; nightly: { filesExpired: number; orphanDirs: number; staleJobs: number; staleWork: number } | null }

/** katalogi klucza, dla których nie ma trwającego budowania (host je kasuje po podpisie; to siatka bezpieczeństwa) */
async function sweepKeyDirs(ctx: Ctx): Promise<number> {
  const { runner } = ctx.aaps!;
  const base = runner.keyDirBase();
  const names = (await readdir(base).catch(() => [])).filter((n) => UUID_RE.test(n));
  if (!names.length) return 0;
  const live = new Set(((await ctx.db.query(`SELECT id FROM aaps_builds WHERE status='building' AND id = ANY($1)`, [names])).rows as { id: string }[]).map((r) => r.id));
  let n = 0;
  for (const id of names) {
    if (live.has(id)) continue;
    const st = await stat(join(base, id)).catch(() => null);
    if (!st || ctx.clock.now().getTime() - st.mtimeMs < 2 * 60_000) continue; // świeży katalog może być w trakcie zapisu
    await runner.wipeKeyDir(id);
    n++;
    ctx.log.warn({ build: id }, 'aaps: stale key dir wiped');
  }
  return n;
}

export async function nightlyCleanup(ctx: Ctx): Promise<NonNullable<HousekeepingReport['nightly']>> {
  const { vault } = ctx.aaps!;
  const now = ctx.clock.now();
  const out = { filesExpired: 0, orphanDirs: 0, staleJobs: 0, staleWork: 0 };
  // 1) wygasłe pliki
  const exp = (await ctx.db.query(
    `UPDATE aaps_builds SET file_deleted_at=$1 WHERE status='done' AND file_deleted_at IS NULL AND file_expires_at <= $1 RETURNING id, account_id`, [now],
  )).rows as { id: string; account_id: string }[];
  for (const r of exp) await ctx.db.query('INSERT INTO aaps_file_cleanup(rel_path) VALUES ($1) ON CONFLICT DO NOTHING', [vault.relBuildDir(r.account_id, r.id)]);
  out.filesExpired = exp.length;
  await runFileCleanup(ctx);
  // 2) osierocone katalogi APK (brak wiersza / plik usunięty / zlecenie nieudane) starsze niż 1 h
  const dirs = await vault.listBuildDirs();
  if (dirs.length) {
    const rows = (await ctx.db.query(`SELECT id, status, file_deleted_at FROM aaps_builds WHERE id = ANY($1)`, [dirs.map((d) => d.build)])).rows as { id: string; status: string; file_deleted_at: Date | null }[];
    const keep = new Set(rows.filter((r) => r.status === 'queued' || r.status === 'building' || (r.status === 'done' && !r.file_deleted_at)).map((r) => r.id));
    for (const d of dirs) {
      if (keep.has(d.build) || now.getTime() - d.mtimeMs < HOUR) continue;
      await vault.rmRel(vault.relBuildDir(d.account, d.build)).catch((e) => ctx.log.warn({ err: (e as Error).message }, 'aaps orphan dir not removed'));
      out.orphanDirs++;
    }
  }
  // 3) work/ i jobs/ bez trwającego zlecenia
  const active = new Set(((await ctx.db.query(`SELECT id FROM aaps_builds WHERE status IN ('queued','building')`)).rows as { id: string }[]).map((r) => r.id));
  for (const w of await vault.listNames('work')) {
    if (!UUID_RE.test(w.name) || active.has(w.name) || now.getTime() - w.mtimeMs < HOUR) continue;
    await vault.rmAbs(join(vault.root, 'work', w.name)); out.staleWork++;
  }
  for (const j of await vault.listNames('jobs')) {
    const id = j.name.split('.')[0]!;
    if (now.getTime() - j.mtimeMs < HOUR) continue;
    if (UUID_RE.test(id) && active.has(id)) continue;
    await vault.rmAbs(join(vault.root, 'jobs', j.name)); out.staleJobs++;
  }
  // 4) wygasłe tokeny pobrania
  await ctx.db.query(`DELETE FROM aaps_download_tokens WHERE expires_at < $1`, [new Date(now.getTime() - 24 * HOUR)]);
  return out;
}

export async function aapsHousekeeping(ctx: Ctx): Promise<HousekeepingReport> {
  const rep: HousekeepingReport = { cleanupRetried: 0, tokensPurged: 0, keyDirsWiped: 0, nightly: null };
  if (!ctx.aaps) return rep;
  rep.cleanupRetried = (await runFileCleanup(ctx)).done;
  rep.tokensPurged = (await ctx.db.query(`DELETE FROM aaps_download_tokens WHERE expires_at < $1`, [new Date(ctx.clock.now().getTime() - 24 * HOUR)])).rowCount ?? 0;
  rep.keyDirsWiped = await sweepKeyDirs(ctx);
  const now = ctx.clock.now();
  const l = localParts(now, 'Europe/Warsaw');
  const last = await getSetting<{ at: string }>(ctx.db, 'cleanup_last');
  const lastDay = last ? localParts(new Date(last.at), 'Europe/Warsaw') : null;
  const today = l.y * 10000 + l.m * 100 + l.d;
  const doneToday = lastDay && lastDay.y * 10000 + lastDay.m * 100 + lastDay.d >= today;
  if (l.h >= 4 && !doneToday) {
    await putSetting(ctx.db, 'cleanup_last', { at: now.toISOString() }, now, null); // najpierw znacznik: awaria w połowie nie powoduje pętli co minutę
    rep.nightly = await nightlyCleanup(ctx);
  }
  return rep;
}

/**
 * Usunięcie danych AAPS osoby przy purge subskrypcji (wołane W TRANSAKCJI purge): klucze (zniszczenie opakowanych DEK), zlecenia i tokeny znikają z bazy,
 * a pliki z vaultu trafiają do `aaps_file_cleanup` (atomowo z transakcją) i są kasowane po commicie; jeśli się nie uda, ponawia je tik schedulera.
 */
export async function purgeAapsForSubscription(
  ctx: Ctx, tx: { query: (t: string, p?: unknown[]) => Promise<{ rows: any[] }> }, after: (fn: () => Promise<void> | void) => void,
  subscriptionId: string, accountId: string, lastOfAccount: boolean,
): Promise<void> {
  if (!ctx.aaps) return;
  const { vault, runner } = ctx.aaps;
  const builds = (await tx.query('SELECT id, account_id, status FROM aaps_builds WHERE subscription_id=$1', [subscriptionId])).rows as { id: string; account_id: string; status: string }[];
  const rels = builds.map((b) => vault.relBuildDir(b.account_id, b.id));
  if (lastOfAccount) rels.push(vault.relAccountDir(accountId));
  for (const rel of rels) await tx.query('INSERT INTO aaps_file_cleanup(rel_path) VALUES ($1) ON CONFLICT DO NOTHING', [rel]);
  await tx.query('DELETE FROM aaps_builds WHERE subscription_id=$1', [subscriptionId]);
  await tx.query('DELETE FROM aaps_keys WHERE subscription_id=$1', [subscriptionId]);
  const active = builds.filter((b) => b.status === 'queued' || b.status === 'building').map((b) => b.id);
  after(async () => {
    for (const id of active) await runner.cancel(id).then(() => runner.cleanup(id)).catch(() => {});
    await runFileCleanup(ctx, rels);
  });
}
