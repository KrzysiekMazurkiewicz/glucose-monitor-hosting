/*
 * Symulator hosta budowania (QNAP) nad TYM SAMYM protokołem katalogów co prawdziwy host – do testów i do stagingu bez budowania.
 * Nie buduje nic prawdziwego: produkuje plik zaczynający się od `PK\x03\x04` o ustalonym rozmiarze.
 * Zachowania (wstrzykiwane błędy) pozwalają przetestować: porażkę, kod 75, brak pliku wynikowego, zostawiony katalog klucza, zawieszenie.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SpoolBuildRunner, type KeyMaterial } from './runner.js';
import { Vault, type HostStatus, type JobSpec } from './vault.js';

export type HostBehavior = 'ok' | 'fail' | 'ram' | 'ignore' | 'noResult' | 'leaveKeyDir' | 'hang' | 'signFail' | 'badApk' | 'hugeApk';

export class FakeHost {
  /** zachowanie hosta dla zlecenia (domyślnie ok); funkcja pozwala na „najpierw 75 dwa razy, potem ok” */
  behavior: (job: JobSpec, attempt: number) => HostBehavior = () => 'ok';
  apkBytes = 64 * 1024;
  /** ostatnio odebrany materiał klucza (tylko do asercji w testach – NIGDY w produkcji) */
  lastKey: { p12: Buffer; alias: string; storePass: string; keyPass: string } | null = null;
  private attempts = new Map<string, number>();
  constructor(private readonly vault: Vault, private readonly keyBase: string) {}

  private statusPath(id: string) { return this.vault.jobPath(id, 'status'); }
  private async setStatus(id: string, line: string) { await this.vault.atomicWrite(this.statusPath(id), `${line}\n`); }

  /** jedna transakcja stanu na każde zlecenie (kolejność wg nazw plików); zwraca, czy coś zrobił */
  async step(): Promise<boolean> {
    let did = false;
    const jobs = (await readdir(join(this.vault.root, 'jobs')).catch(() => [])).filter((n) => n.endsWith('.json')).sort();
    for (const n of jobs) {
      const job = JSON.parse(await readFile(join(this.vault.root, 'jobs', n), 'utf8')) as JobSpec;
      const st = await this.vault.readStatus(job.build_id);
      if (st && (st.state === 'done' || st.state === 'failed')) continue;
      did = (await this.advance(job, st)) || did;
      break; // host jest sekwencyjny – jedno zlecenie naraz
    }
    return did;
  }

  /** wykonuje kroki aż nic się nie zmienia (maks. 10) */
  async runAll(): Promise<void> { for (let i = 0; i < 10; i++) if (!(await this.step())) return; }

  private async advance(job: JobSpec, st: HostStatus | null): Promise<boolean> {
    const id = job.build_id;
    const attempt = this.attempts.get(id) ?? 0;
    const b = this.behavior(job, attempt);
    const dir = this.vault.buildDir(job.account_id, id);
    if (await this.vault.safeReal(this.vault.jobPath(id, 'cancel'))) {
      await rm(this.vault.jobPath(id, 'json'), { force: true });
      await this.setStatus(id, 'failed 143');
      return true;
    }
    if (!st) {
      if (b === 'ignore') return false;
      this.attempts.set(id, attempt + 1);
      if (b === 'ram') { await this.setStatus(id, 'failed 75'); return true; }
      if (b === 'fail') { await mkdir(dir, { recursive: true }); await writeFile(join(dir, 'build.log'), 'Compiling...\nFAILURE: Build failed with an exception.\n'); await this.setStatus(id, 'failed 1'); return true; }
      await mkdir(dir, { recursive: true });
      await mkdir(this.vault.workDir(id), { recursive: true });
      await writeFile(join(dir, 'build-info.txt'), `repo=${job.repo}\ntag=${job.tag}\ncommit=${createHash('sha1').update(job.tag).digest('hex')}\n`);
      await writeFile(join(dir, 'build.log'), `Fetching ${job.repo} ${job.tag}\nCompiling...\n`);
      await this.setStatus(id, 'building');
      return true;
    }
    if (st.state === 'queued') { await this.setStatus(id, 'building'); return true; }
    if (st.state === 'building') {
      if (b === 'hang') return false;
      const size = b === 'hugeApk' ? 12 * 1024 * 1024 : this.apkBytes;
      await writeFile(join(dir, 'unsigned.apk'), Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.alloc(size - 4, 7)]));
      await rm(this.vault.workDir(id), { recursive: true, force: true });
      await this.setStatus(id, 'signing');
      return true;
    }
    if (st.state === 'signing') {
      const kd = join(this.keyBase, id);
      if (!(await stat(join(kd, 'READY')).catch(() => null))) return false;
      const rd = (f: string) => readFile(join(kd, f));
      const key: KeyMaterial = { p12: await rd('keystore.p12'), alias: (await rd('alias')).toString('utf8'), storePass: (await rd('storepass')).toString('utf8'), keyPass: (await rd('keypass')).toString('utf8') };
      this.lastKey = key;
      if (b === 'signFail') { await rm(kd, { recursive: true, force: true }); await this.setStatus(id, 'failed 2'); return true; }
      const unsigned = await readFile(join(dir, 'unsigned.apk'));
      if (b !== 'noResult') await writeFile(join(dir, 'signed.apk'), b === 'badApk' ? Buffer.from('<html>not an apk</html>') : Buffer.concat([unsigned, Buffer.from('SIG')]));
      if (b !== 'leaveKeyDir') await rm(kd, { recursive: true, force: true });
      await this.setStatus(id, 'done');
      return true;
    }
    return false;
  }
}

/** Runner dla stagingu/testów: SpoolBuildRunner + wbudowany FakeHost wykonujący jeden krok przy każdym odpytaniu (queued → building → signing → done) */
export class FakeBuildRunner extends SpoolBuildRunner {
  override readonly kind = 'fake' as const;
  readonly host: FakeHost;
  /** autoStep=false: testy sterują hostem ręcznie (host.step()/runAll()) */
  constructor(vault: Vault, keyBase: string, public autoStep = true) {
    super(vault, keyBase);
    this.host = new FakeHost(vault, keyBase);
  }
  override async poll(buildId: string): Promise<HostStatus | null> {
    if (this.autoStep) await this.host.step();
    return super.poll(buildId);
  }
}
