import { createGuardServer, defaultPolicy } from './docker-guard.js';
const port = Number(process.env.GUARD_PORT ?? 2375);
const policy = defaultPolicy({
  network: process.env.DOCKER_NETWORK ?? 'ns-saas',
  baseDomain: process.env.BASE_DOMAIN || undefined,
  reservedExtra: (process.env.RESERVED_SUBDOMAINS_EXTRA ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  allowedImagePrefixes: (process.env.NS_IMAGE_ALLOWLIST ?? 'nightscout/cgm-remote-monitor').split(',').map((s) => s.trim()),
});
const srv = createGuardServer({ upstreamSocket: process.env.DOCKER_SOCKET ?? '/var/run/docker.sock', policy, log: (m) => console.log(JSON.stringify({ level: 'warn', msg: m })) });
srv.listen(port, '0.0.0.0', () => console.log(JSON.stringify({ level: 'info', msg: 'docker-guard listening', port })));
