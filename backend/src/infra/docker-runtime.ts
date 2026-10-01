import Docker from 'dockerode';
import type { ContainerInfo, ContainerRuntime, ContainerSpec } from '../ports.js';

/**
 * Docker przez docker-socket-proxy (DOCKER_HOST_URL=http://docker-socket-proxy:2375). Nie wymaga /var/run/docker.sock.
 * Nie była uruchamiana na boxie (brak Dockera) – patrz README „Niezweryfikowane”.
 * Proxy zezwala: CONTAINERS=1, POST=1 (create/start/stop/restart/delete); EXEC=0, IMAGES=0 (obraz pobierany ręcznie/`docker pull` w deployu)...
 * Sprawdzanie /api/v1/status odbywa się przez HTTP w sieci ns-saas – nie przez exec.
 */
export class DockerContainerRuntime implements ContainerRuntime {
  private docker: Docker;
  constructor(hostUrl: string, private statusTimeoutMs = 4000, private probeScheme: 'http' = 'http') {
    const u = new URL(hostUrl);
    this.docker = new Docker({ host: u.hostname, port: Number(u.port || 2375), protocol: u.protocol === 'https:' ? 'https' : 'http' });
  }

  private async find(name: string) {
    try {
      const c = this.docker.getContainer(name);
      const info = await c.inspect();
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
    const ex = await this.find(spec.name);
    if (ex) {
      if (!ex.info.State?.Running) await ex.c.start().catch((e: any) => { if (e.statusCode !== 304) throw e; });
      return this.toInfo((await ex.c.inspect()));
    }
    let c: Docker.Container;
    try {
      c = await this.docker.createContainer({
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
          RestartPolicy: { Name: 'unless-stopped' },
          NetworkMode: spec.network,
          Privileged: false, CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges:true'], PidsLimit: 256,
          ReadonlyRootfs: false,
        },
        NetworkingConfig: { EndpointsConfig: { [spec.network]: {} } },
      });
    } catch (e: any) {
      if (e.statusCode === 409) return this.toInfo((await this.find(spec.name))!.info); // wyścig: ktoś już utworzył
      throw e;
    }
    await c.start();
    return this.toInfo(await c.inspect());
  }
  async inspect(name: string) {
    const f = await this.find(name);
    return f ? this.toInfo(f.info) : null;
  }
  async start(name: string) {
    const f = await this.find(name);
    if (!f) throw new Error(`no such container ${name}`);
    await f.c.start().catch((e: any) => { if (e.statusCode !== 304) throw e; });
  }
  async stop(name: string) {
    const f = await this.find(name);
    if (!f) return;
    await f.c.stop({ t: 15 }).catch((e: any) => { if (e.statusCode !== 304) throw e; });
  }
  async restart(name: string) {
    const f = await this.find(name);
    if (!f) throw new Error(`no such container ${name}`);
    await f.c.restart({ t: 15 });
  }
  async remove(name: string) {
    const f = await this.find(name);
    if (!f) return;
    await f.c.remove({ force: true, v: true });
  }
  async probeStatus(name: string) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), this.statusTimeoutMs);
      const res = await fetch(`${this.probeScheme}://${name}:1337/api/v1/status`, { signal: ctl.signal });
      clearTimeout(t);
      return { ok: res.status === 200, httpStatus: res.status };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }
}
