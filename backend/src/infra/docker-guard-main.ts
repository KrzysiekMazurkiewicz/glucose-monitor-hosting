import { isValidHostSuffix } from '../domain/subdomain.js';
import { createGuardServer, defaultPolicy } from './docker-guard.js';
function validHostSuffix(s: string): string {
  if (!isValidHostSuffix(s)) throw new Error(`INSTANCE_HOST_SUFFIX is invalid: "${s}"`); // ta sama walidacja co w API/orchestratorze: odmowa startu
  return s;
}
const port = Number(process.env.GUARD_PORT ?? 2375);
const policy = defaultPolicy({
  network: process.env.DOCKER_NETWORK ?? 'ns-saas',
  baseDomain: process.env.BASE_DOMAIN || undefined,
  hostSuffix: validHostSuffix(process.env.INSTANCE_HOST_SUFFIX ?? ''),
  reservedExtra: (process.env.RESERVED_SUBDOMAINS_EXTRA ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  allowedImagePrefixes: (process.env.NS_IMAGE_ALLOWLIST ?? 'nightscout/cgm-remote-monitor').split(',').map((s) => s.trim()),
});
// limit żądania do socketu Dockera (AUD-112); brak albo zła wartość = domyślne 120 s (GUARD_UPSTREAM_TIMEOUT_MS), bez odmowy startu
const upstreamTimeoutMs = Number(process.env.GUARD_UPSTREAM_TIMEOUT_MS) >= 1000 ? Number(process.env.GUARD_UPSTREAM_TIMEOUT_MS) : undefined;
const srv = createGuardServer({ upstreamSocket: process.env.DOCKER_SOCKET ?? '/var/run/docker.sock', policy, upstreamTimeoutMs, log: (m) => console.log(JSON.stringify({ level: 'warn', msg: m })) });
srv.listen(port, '0.0.0.0', () => console.log(JSON.stringify({ level: 'info', msg: 'docker-guard listening', port })));
