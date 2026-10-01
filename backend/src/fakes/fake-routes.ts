import type { RouteWriter } from '../ports.js';

/** Zapamiętuje „pliki routingu” w pamięci (testy i tryb fake). */
export class FakeRouteWriter implements RouteWriter {
  routes = new Set<string>();
  writes: string[] = [];
  removes: string[] = [];
  failWrite = false;
  async writeRoute(sub: string) { if (this.failWrite) throw new Error('injected route failure'); this.routes.add(sub); this.writes.push(sub); }
  async removeRoute(sub: string) { this.routes.delete(sub); this.removes.push(sub); }
  async listRoutes() { return [...this.routes].sort(); }
}
