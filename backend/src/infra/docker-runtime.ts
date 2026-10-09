import Docker from 'dockerode';
import { DEFAULT_BRAND } from '../config.js';
import { ContainerRenameRefused, type ContainerInfo, type ContainerRuntime, type ContainerSpec } from '../ports.js';

/**
 * Docker przez docker-socket-proxy (DOCKER_HOST_URL=http://docker-socket-proxy:2375). Nie wymaga /var/run/docker.sock.
 * Nie była uruchamiana na boxie (brak Dockera) – patrz README „Niezweryfikowane”.
 * Proxy zezwala: CONTAINERS=1, POST=1 (create/start/stop/restart/delete); EXEC=0, IMAGES=0 (obraz pobierany ręcznie/`docker pull` w deployu)...
 * Sprawdzanie /api/v1/status odbywa się przez HTTP w sieci ns-saas – nie przez exec.
 */
/** docker-guard's refusal to inspect a container without saas=true (src/infra/docker-guard.ts `saas()`), as dockerode reports it */
function foreignPerGuard(e: unknown): boolean {
  const err = e as { statusCode?: number; message?: string; json?: { message?: string } } | null;
  return err?.statusCode === 403 && /not managed/i.test(`${err.message ?? ''} ${err.json?.message ?? ''}`);
}
/** docker-guard bez reguły rename: odmowa domyślna 403 „POST /containers/<id>/rename is not allowed” */
function renameRefusedByGuard(e: unknown): boolean {
  const err = e as { statusCode?: number; message?: string; json?: { message?: string } } | null;
  return err?.statusCode === 403 && /rename is not allowed/i.test(`${err.message ?? ''} ${err.json?.message ?? ''}`);
}

/** Limity czasu żądań do Dockera w ms (AUD-112): ogólny oraz dłuższy dla stop, restart i remove, na które Docker odpowiada dopiero po zatrzymaniu procesu. */
export interface DockerTimeouts { requestMs: number; stopMs: number }

export class DockerContainerRuntime implements ContainerRuntime {
  private docker: Docker;
  constructor(hostUrl: string, private statusTimeoutMs = 4000, private probeScheme: 'http' = 'http', docker?: Docker, private timeouts: DockerTimeouts = { requestMs: 30_000, stopMs: 90_000 }) {
    const u = new URL(hostUrl);
    this.docker = docker ?? new Docker({ host: u.hostname, port: Number(u.port || 2375), protocol: u.protocol === 'https:' ? 'https' : 'http' });
  }

  /**
   * Jedno żądanie do Dockera z limitem czasu (AUD-112): sygnał przerywa żądanie HTTP, więc gniazdo nie wisi. Bez limitu zawieszony Docker trzymał sagę
   * (blokada doradcza), purge (FOR UPDATE w transakcji) i pętlę utrzymania. `long` = stop, restart, remove (Docker czeka na zatrzymanie procesu).
   */
  private async call<T>(op: string, name: string, f: (abortSignal: AbortSignal) => Promise<T>, long = false): Promise<T> {
    const ms = long ? this.timeouts.stopMs : this.timeouts.requestMs;
    const signal = AbortSignal.timeout(ms);
    try {
      return await f(signal);
    } catch (e) {
      if (signal.aborted) throw new Error(`docker ${op} ${name}: no response within ${ms} ms`);
      throw e;
    }
  }

  /**
   * Ochrona przed kolizją nazw z cudzymi kontenerami (np. Nightscouty Zosi): runtime działa wyłącznie na kontenerach z etykietą saas=true.
   * Kontener o tej samej nazwie bez tej etykiety NIE jest „adoptowany” ani modyfikowany (ensure/start/stop/restart = błąd, remove = no-op) (to druga linia obrony obok docker-guard).
   */
  private owned<T extends { info: Docker.ContainerInspectInfo }>(name: string, f: T | null): T | null {
    if (f && f.info.Config?.Labels?.saas !== 'true') throw new Error(`container ${name} exists but is not managed by ${DEFAULT_BRAND} (label saas=true missing) – refusing to touch it`);
    return f;
  }

  private async find(name: string): Promise<{ c: Docker.Container; info: Docker.ContainerInspectInfo } | null> {
    try {
      const c = this.docker.getContainer(name);
      const info = await this.call('inspect', name, (abortSignal) => c.inspect({ abortSignal }));
      return { c, info };
    } catch (e: any) {
      if (e.statusCode === 404) return null;
      throw e;
    }
  }
  private toInfo(info: Docker.ContainerInspectInfo): ContainerInfo {
    return { id: info.Id, name: info.Name.replace(/^\//, ''), running: !!info.State?.Running, labels: info.Config?.Labels ?? {} };
  }

  async ensureContainer(spec: ContainerSpec): Promise<ContainerInfo> {
    const ex = this.owned(spec.name, await this.find(spec.name));
    if (ex) {
      const mine = spec.labels['saas.instance'];
      if (mine && ex.info.Config?.Labels?.['saas.instance'] && ex.info.Config.Labels['saas.instance'] !== mine) throw new Error(`container ${spec.name} belongs to another instance – name collision`);
      if (!ex.info.State?.Running) await this.call('start', spec.name, (abortSignal) => ex.c.start({ abortSignal })).catch((e: any) => { if (e.statusCode !== 304) throw e; });
      return this.toInfo(await this.call('inspect', spec.name, (abortSignal) => ex.c.inspect({ abortSignal })));
    }
    let c: Docker.Container;
    try {
      c = await this.call('create', spec.name, (abortSignal) => this.docker.createContainer(this.createOptions(spec, abortSignal)));
    } catch (e: any) {
      if (e.statusCode === 409) return this.toInfo(this.owned(spec.name, await this.find(spec.name))!.info); // wyścig: ktoś już utworzył (cudzy kontener o tej nazwie => błąd)
      throw e;
    }
    await this.call('start', spec.name, (abortSignal) => c.start({ abortSignal }));
    return this.toInfo(await this.call('inspect', spec.name, (abortSignal) => c.inspect({ abortSignal })));
  }
  /**
   * Próbne create pod nazwą istniejącego kontenera (recreate przez docker-guard bez zmiany nazwy): Docker sprawdza obraz przed nazwą, więc 409
   * (nazwa zajęta) = obraz jest, a guard przepuścił ciało. Brak obrazu (404) albo odmowa guarda (403) = błąd i nic nie powstaje.
   */
  async checkCreatable(spec: ContainerSpec) {
    try {
      await this.call('create', spec.name, (abortSignal) => this.docker.createContainer(this.createOptions(spec, abortSignal)));
    } catch (e: any) {
      if (e.statusCode === 409) return;
      throw e;
    }
    // nazwa była wolna (kontener zniknął w międzyczasie): nowy, niewystartowany kontener zastąpi następny krok recreate (usuń i utwórz)
  }
  /** Ciało POST /containers/create, to samo dla ensureContainer i próbnego create (docker-guard sprawdza je w validateCreateBody). */
  private createOptions(spec: ContainerSpec, abortSignal: AbortSignal): Docker.ContainerCreateOptions {
    return {
      abortSignal,
      name: spec.name,
      Image: spec.image,
      Env: Object.entries(spec.env).map(([k, v]) => `${k}=${v}`),
      Labels: spec.labels,
      Healthcheck: {
        Test: spec.healthcheck.test,
        Interval: spec.healthcheck.intervalSec * 1e9, Timeout: spec.healthcheck.timeoutSec * 1e9,
        Retries: spec.healthcheck.retries, StartPeriod: spec.healthcheck.startPeriodSec * 1e9,
      },
      HostConfig: {
        Memory: spec.memLimitMb * 1024 * 1024,
        MemorySwap: spec.memLimitMb * 1024 * 1024, // bez swapu ponad limit
        ...(spec.cpus ? { NanoCpus: Math.round(spec.cpus * 1e9) } : {}),
        LogConfig: { Type: 'json-file', Config: { 'max-size': '10m', 'max-file': '3' } }, // bez rotacji logi kontenera zapełniłyby dysk hosta
        RestartPolicy: { Name: 'unless-stopped' },
        NetworkMode: spec.network,
        Privileged: false, CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges:true'], PidsLimit: 256,
        ReadonlyRootfs: false,
      },
      NetworkingConfig: { EndpointsConfig: { [spec.network]: {} } },
    };
  }
  async inspect(name: string) {
    const f = await this.find(name); // tylko odczyt: zwraca też cudzy kontener (etykiety widoczne dla wywołującego)
    return f ? this.toInfo(f.info) : null;
  }
  async start(name: string) {
    const f = this.owned(name, await this.find(name));
    if (!f) throw new Error(`no such container ${name}`);
    await this.call('start', name, (abortSignal) => f.c.start({ abortSignal })).catch((e: any) => { if (e.statusCode !== 304) throw e; });
  }
  async stop(name: string) {
    const f = this.owned(name, await this.find(name));
    if (!f) return;
    await this.call('stop', name, (abortSignal) => f.c.stop({ t: 15, abortSignal }), true).catch((e: any) => { if (e.statusCode !== 304) throw e; });
  }
  async restart(name: string) {
    const f = this.owned(name, await this.find(name));
    if (!f) throw new Error(`no such container ${name}`);
    await this.call('restart', name, (abortSignal) => f.c.restart({ t: 15, abortSignal }), true);
  }
  async remove(name: string) {
    // Cudzy kontener o tej nazwie (bez saas=true) NIE jest nasz: nie usuwamy go, a rollback/purge uznaje „nasz” zasób za nieistniejący (kolizja nazw nie blokuje sprzątania)
    let f: Awaited<ReturnType<DockerContainerRuntime['find']>>;
    try {
      f = await this.find(name);
    } catch (e) {
      // przez docker-guard inspekcja cudzego kontenera to 403 „not managed”, a nie dane kontenera – to też „nie nasz”, inaczej rollback ponawiałby się w nieskończoność i trzymał slot
      if (foreignPerGuard(e)) return;
      throw e;
    }
    if (!f || f.info.Config?.Labels?.saas !== 'true') return;
    await this.call('remove', name, (abortSignal) => f.c.remove({ force: true, v: true, abortSignal }), true);
  }
  async rename(from: string, to: string) {
    const f = this.owned(from, await this.find(from));
    if (!f) throw new Error(`no such container ${from}`);
    try {
      await this.call('rename', from, (abortSignal) => f.c.rename({ name: to, abortSignal }));
    } catch (e) {
      if (renameRefusedByGuard(e)) throw new ContainerRenameRefused(from);
      throw e;
    }
  }
  async probeStatus(name: string) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), this.statusTimeoutMs);
      const res = await fetch(`${this.probeScheme}://${name}:1337/api/v1/status`, { signal: ctl.signal });
      clearTimeout(t);
      // 401 = Nightscout działa i egzekwuje AUTH_DEFAULT_ROLES=denied (status bez klucza jest zabroniony); to znaczy „proces żyje i słucha”, a nie awaria
      return { ok: isAliveStatus(res.status), httpStatus: res.status };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }
}

/** Kody HTTP uznawane za „Nightscout żyje”: 200 oraz 401 (domyślna rola `denied`). 403/404/5xx nadal oznaczają błąd. */
export function isAliveStatus(code: number): boolean {
  return code === 200 || code === 401;
}
