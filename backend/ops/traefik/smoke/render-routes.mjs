// Writes instance routing files for the Traefik smoke test (../smoke.sh) with the orchestrator's own FileRouteWriter (dist/), so the edge is tested
// against the exact format the orchestrator produces. Usage: node render-routes.mjs <dynamic dir>
import { FileRouteWriter } from '../../../dist/src/infra/traefik-file.js';

const dir = process.argv[2];
if (!dir) throw new Error('usage: render-routes.mjs <dir>');
// The QNAP today (.env.testmode): TRAEFIK_ENTRYPOINT=web, TRAEFIK_TLS=false, TRAEFIK_ROUTER_MIDDLEWARES=only-npm@file, host <sub>-gh.<domain>.
await new FileRouteWriter({ dir, baseDomain: 'legacy.test', hostSuffix: '-gh', entryPoint: 'web', tls: false, middlewares: ['only-npm@file'] }).writeRoute('legacy');
// A fresh server (VPS) with the runbook values: TRAEFIK_ROUTER_MIDDLEWARES=cloudflare-only@file, no suffix.
await new FileRouteWriter({ dir, baseDomain: 'example.test', hostSuffix: '', entryPoint: 'web', tls: false, middlewares: ['cloudflare-only@file'] }).writeRoute('vps');
console.log('routes written: ns-legacy.yml, ns-vps.yml');
