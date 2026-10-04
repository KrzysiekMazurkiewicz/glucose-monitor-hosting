import { join } from 'node:path';
import { productUserAgent, type AppConfig } from '../../config.js';
import { FakeBuildRunner } from './fake-host.js';
import { SpoolBuildRunner, type BuildRunner } from './runner.js';
import { GitHubVersionSource, type VersionSource } from './versions.js';
import { Vault } from './vault.js';

/** Zależności funkcji AAPS w Ctx (wstrzykiwane; w testach: atrapy w katalogu tymczasowym). */
export interface AapsDeps { vault: Vault; runner: BuildRunner; versions: VersionSource }

export function buildAapsDeps(config: AppConfig): AapsDeps {
  const a = config.aaps;
  const vault = new Vault(a.vaultDir);
  if (a.runner === 'spool' && !a.keyDir) throw new Error('AAPS_RUNNER=spool requires AAPS_KEY_DIR (a tmpfs directory shared with the build host)');
  if (a.enabled && a.runner === 'fake' && config.env === 'production' && !config.allowFakesInProduction)
    throw new Error('AAPS_RUNNER=fake with AAPS_BUILDER_ENABLED is refused when NODE_ENV=production (the fake runner produces fake APK files; staging in a trusted network: ALLOW_FAKES_IN_PRODUCTION=true)');
  const keyBase = a.keyDir || join(vault.root, 'keytmp');
  const runner: BuildRunner = a.runner === 'spool' ? new SpoolBuildRunner(vault, keyBase) : new FakeBuildRunner(vault, keyBase, true);
  return { vault, runner, versions: new GitHubVersionSource(fetch, 8000, productUserAgent(config.brand, 'aaps-builder')) };
}
