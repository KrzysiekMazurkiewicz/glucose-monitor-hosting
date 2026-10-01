import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppConfig } from '../config.js';
import type { RouteWriter } from '../ports.js';
import { instanceLabel, isValidHostSuffix } from '../domain/subdomain.js';
import { containerNameFor } from '../services/instance-spec.js';

/** Znacznik na początku każdego pliku: tylko takie pliki orchestrator wolno kasować/uzgadniać (nigdy cudze pliki w katalogu). */
export const ROUTE_FILE_MARKER = '# managed-by: glucohost-orchestrator (nie edytuj ręcznie; plik jest generowany)';

const SUB = /^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$/;
const HOST = /^(?=.{3,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const MW = /^[A-Za-z0-9_.@-]+$/;
const FILE = /^ns-([a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9])\.yml$/;
const q = (s: string) => JSON.stringify(s); // łańcuch JSON jest poprawnym łańcuchem YAML

export interface TraefikFileOptions { dir: string; baseDomain: string; hostSuffix?: string; entryPoint: string; tls: boolean; certResolver?: string; middlewares: string[]; port?: number }

/**
 * Traefik file provider: orchestrator zapisuje `<dir>/ns-<sub>.yml` (router Host(`<sub><INSTANCE_HOST_SUFFIX>.<BASE_DOMAIN>`) + service http://ns-<sub>:1337).
 * Traefik czyta katalog (`providers.file.directory`, `watch: true`) i NIE potrzebuje dostępu do Dockera, więc nie widzi ENV kontenerów klientów (API_SECRET, MONGODB_URI).
 * Zapis atomowy (plik tymczasowy + rename), nazwy walidowane (brak path traversal / wstrzyknięcia do YAML). NIE było uruchamiane z prawdziwym Traefikiem.
 */
export class FileRouteWriter implements RouteWriter {
  constructor(private o: TraefikFileOptions) {
    if (!HOST.test(o.baseDomain)) throw new Error(`FileRouteWriter: invalid base domain "${o.baseDomain}"`);
    if (!isValidHostSuffix(o.hostSuffix ?? '')) throw new Error(`FileRouteWriter: invalid host suffix "${o.hostSuffix}"`);
    if (!/^[A-Za-z0-9_-]+$/.test(o.entryPoint)) throw new Error('FileRouteWriter: invalid entrypoint');
    for (const m of o.middlewares) if (!MW.test(m)) throw new Error(`FileRouteWriter: invalid middleware "${m}"`);
    if (o.certResolver !== undefined && o.certResolver !== '' && !/^[A-Za-z0-9_-]+$/.test(o.certResolver)) throw new Error('FileRouteWriter: invalid cert resolver');
  }

  fileFor(subdomain: string): string {
    if (!SUB.test(subdomain)) throw new Error(`FileRouteWriter: invalid subdomain "${subdomain}"`);
    return join(this.o.dir, `ns-${subdomain}.yml`);
  }

  /** Treść pliku – czysta funkcja (testowalna). Zawiera wyłącznie nazwę hosta i adres usługi w sieci Dockera. */
  render(subdomain: string): string {
    if (!SUB.test(subdomain)) throw new Error(`FileRouteWriter: invalid subdomain "${subdomain}"`);
    const name = containerNameFor(subdomain);
    const host = `${instanceLabel(subdomain, this.o.hostSuffix ?? '')}.${this.o.baseDomain}`;
    const lines = [
      ROUTE_FILE_MARKER,
      'http:',
      '  routers:',
      `    ${name}:`,
      `      rule: ${q(`Host(\`${host}\`)`)}`,
      `      entryPoints: [${q(this.o.entryPoint)}]`,
      `      service: ${q(name)}`,
      ...(this.o.middlewares.length ? ['      middlewares:', ...this.o.middlewares.map((m) => `        - ${q(m)}`)] : []),
      ...(this.o.tls ? (this.o.certResolver ? ['      tls:', `        certResolver: ${q(this.o.certResolver)}`] : ['      tls: {}']) : []),
      '  services:',
      `    ${name}:`,
      '      loadBalancer:',
      '        servers:',
      `          - url: ${q(`http://${name}:${this.o.port ?? 1337}`)}`,
      '',
    ];
    return lines.join('\n');
  }

  async writeRoute(subdomain: string): Promise<void> {
    const file = this.fileFor(subdomain);
    const body = this.render(subdomain);
    await mkdir(this.o.dir, { recursive: true });
    const current = await readFile(file, 'utf8').catch(() => null);
    if (current === body) return; // bez zbędnych zapisów (Traefik przeładowuje konfigurację przy każdej zmianie pliku)
    const tmp = `${file}.${process.pid}.tmp`; // rozszerzenie .tmp: Traefik ignoruje pliki spoza .yml/.yaml/.toml
    await writeFile(tmp, body, { mode: 0o644 });
    await rename(tmp, file);
  }

  async removeRoute(subdomain: string): Promise<void> {
    await rm(this.fileFor(subdomain), { force: true });
  }

  async listRoutes(): Promise<string[]> {
    const names = await readdir(this.o.dir).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? [] : Promise.reject(e)));
    const out: string[] = [];
    for (const n of names) {
      const m = FILE.exec(n);
      if (!m) continue;
      const head = await readFile(join(this.o.dir, n), 'utf8').then((t) => t.split('\n', 1)[0], () => '');
      if (head === ROUTE_FILE_MARKER) out.push(m[1]!);
    }
    return out.sort();
  }
}

export const routeWriterFromConfig = (c: Pick<AppConfig, 'baseDomain' | 'instanceHostSuffix' | 'traefikCertResolver' | 'traefik'>): FileRouteWriter =>
  new FileRouteWriter({ dir: c.traefik.dynamicDir, baseDomain: c.baseDomain, hostSuffix: c.instanceHostSuffix, entryPoint: c.traefik.entryPoint, tls: c.traefik.tls, certResolver: c.traefikCertResolver, middlewares: c.traefik.middlewares });
