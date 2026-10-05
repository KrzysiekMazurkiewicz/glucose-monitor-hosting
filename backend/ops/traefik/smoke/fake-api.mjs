// Stand-in for the API in the Traefik smoke test (../smoke.sh): the REAL client-address logic of the backend, nothing else.
// Same as src/api/app.ts: Fastify `trustProxy` = TRUST_PROXY parsed by loadConfig, plus registerClientIpHeader (CLIENT_IP_HEADER / _FROM).
// Runs in node:24 with backend/ mounted at /backend (needs `npm run build`: dist/). Answers every /v1/… request with what the API would see.
import { randomBytes } from 'node:crypto';
import Fastify from 'fastify';
import { loadConfig } from '../../../dist/src/config.js';
import { registerClientIpHeader } from '../../../dist/src/api/client-ip.js';

// loadConfig needs these three; nothing here connects to a database or decrypts anything.
const cfg = loadConfig({ ...process.env, DATABASE_URL: 'postgres://unused', JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: randomBytes(32).toString('base64') });
const app = Fastify({ trustProxy: cfg.trustProxy });
registerClientIpHeader(app, cfg.clientIpHeader);

const seen = (req) => ({
  ip: req.ip,
  peer: req.socket.remoteAddress,
  xff: req.headers['x-forwarded-for'] ?? null,
  cfConnectingIp: req.headers['cf-connecting-ip'] ?? null,
  host: req.headers.host ?? null,
  proto: req.headers['x-forwarded-proto'] ?? null,
});
app.get('/healthz', async () => ({ ok: true }));
app.all('/v1/*', async (req) => {
  const s = seen(req);
  console.log(JSON.stringify({ msg: 'request', path: req.url.split('?')[0].replace(/[A-Za-z0-9_-]{20,}/g, '<redacted>'), ...s }));
  return s;
});
await app.listen({ host: '0.0.0.0', port: 3000 });
console.log(JSON.stringify({ msg: 'fake api up', trustProxy: cfg.trustProxy, clientIpHeader: cfg.clientIpHeader }));
