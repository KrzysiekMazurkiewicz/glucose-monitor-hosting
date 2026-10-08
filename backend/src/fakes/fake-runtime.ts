import { ContainerRenameRefused, type ContainerInfo, type ContainerRuntime, type ContainerSpec } from '../ports.js';
import { FailureInjector } from './failures.js';

export class FakeContainerRuntime implements ContainerRuntime {
  readonly failures = new FailureInjector();
  containers = new Map<string, ContainerInfo & { spec: ContainerSpec }>();
  /** Liczniki wywołań – do asercji idempotencji (ile razy faktycznie UTWORZONO kontener). */
  created = new Map<string, number>();
  removed: string[] = [];
  stopCalls: string[] = [];
  probeOk = true;
  /** jak docker-guard bez reguły rename: zmiana nazwy odrzucona */
  renameRefused = false;
  private seq = 0;

  async ensureContainer(spec: ContainerSpec): Promise<ContainerInfo> {
    this.failures.check('ensureContainer');
    const ex = this.containers.get(spec.name);
    if (ex) {
      ex.running = true;
      return { id: ex.id, name: ex.name, running: true, labels: ex.labels };
    }
    const id = `fakectr-${++this.seq}`;
    const c = { id, name: spec.name, running: true, labels: { ...spec.labels }, spec };
    this.containers.set(spec.name, c);
    this.created.set(spec.name, (this.created.get(spec.name) ?? 0) + 1);
    return { id, name: spec.name, running: true, labels: c.labels };
  }
  /** Próbne create: brak obrazu albo odmowa guarda symuluje `failures.failOn('checkCreatable')`; nic nie powstaje. */
  async checkCreatable(_spec: ContainerSpec) {
    this.failures.check('checkCreatable');
  }
  async inspect(name: string) {
    const c = this.containers.get(name);
    return c ? { id: c.id, name: c.name, running: c.running, labels: c.labels } : null;
  }
  async start(name: string) {
    this.failures.check('start');
    const c = this.containers.get(name);
    if (!c) throw new Error(`no such container ${name}`);
    c.running = true;
  }
  async stop(name: string) {
    this.failures.check('stop');
    this.stopCalls.push(name);
    const c = this.containers.get(name);
    if (c) c.running = false;
  }
  async restart(name: string) {
    this.failures.check('restart');
    const c = this.containers.get(name);
    if (!c) throw new Error(`no such container ${name}`);
    c.running = true;
  }
  async remove(name: string) {
    this.failures.check('remove');
    if (this.containers.delete(name)) this.removed.push(name);
  }
  async rename(from: string, to: string) {
    this.failures.check('rename');
    if (this.renameRefused) throw new ContainerRenameRefused(from);
    const c = this.containers.get(from);
    if (!c) throw new Error(`no such container ${from}`);
    if (this.containers.has(to)) throw new Error(`conflict: container ${to} already exists`);
    this.containers.delete(from);
    this.containers.set(to, { ...c, name: to }); // ten sam kontener (id, stan, specyfikacja), inna nazwa
  }
  async probeStatus(name: string) {
    this.failures.check('probeStatus');
    const c = this.containers.get(name);
    if (!c || !c.running) return { ok: false, error: 'not running' };
    return this.probeOk ? { ok: true, httpStatus: 200 } : { ok: false, httpStatus: 503 };
  }
}
