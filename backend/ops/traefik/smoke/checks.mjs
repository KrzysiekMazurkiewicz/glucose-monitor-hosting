// Requests of the Traefik smoke test (../smoke.sh), run in a node:24 container attached to one of the test networks:
//   cf       source 173.245.48.10 (CF_SRC) – inside a real Cloudflare range (173.245.48.0/20), like a Cloudflare edge talking to the origin
//   outside  source 198.51.100.10 – anyone else on the internet (TEST-NET-2); the networks come from SMOKE_CF_NET / SMOKE_OUT_NET of smoke.sh
//   migrated the same outside client against the hosts migrated from NPM (no Cloudflare-only there)
//   back     a container in the `back` network next to nginx, talking to the API directly (not through the proxy)
//   edge-other  another address in proxy-edge (stands for the Docker gateway / host / another container), talking to the API and the instance
//            Traefik directly
//   npm      the Nginx Proxy Manager address (.4 of the npm network) talking to the stack's instance Traefik; npm-other: any other address there
// Prints one PASS/FAIL line per check; exit code 1 when anything failed. Hostnames resolve to the proxy through --add-host (smoke.sh).
import http from 'node:http';
import https from 'node:https';

const mode = process.argv[2];
const results = [];
const check = (name, ok, detail) => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} [${mode}] ${name}${ok ? '' : `: ${detail}`}`); };

function request(url, { method = 'GET', headers = {}, chunks = 0, chunkBytes = 1024, chunkDelayMs = 0, body } = {}) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const len = body !== undefined ? Buffer.byteLength(body) : chunks * chunkBytes;
    const req = lib.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, servername: u.hostname,
      headers: { ...headers, ...(method === 'POST' ? { 'content-length': String(len), 'content-type': 'application/octet-stream' } : {}) } }, (res) => {
      let b = '';
      res.on('data', (d) => { b += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    });
    req.on('error', (e) => resolve({ status: 0, headers: {}, body: '', error: e.code ?? e.message }));
    if (body !== undefined) { req.end(body); return; }
    if (!chunks) { req.end(); return; }
    let sent = 0;
    const tick = () => { req.write(Buffer.alloc(chunkBytes, 0x61)); sent++; if (sent < chunks) setTimeout(tick, chunkDelayMs); else req.end(); };
    tick();
  });
}
const json = (r) => { try { return JSON.parse(r.body); } catch { return {}; } };
const show = (r) => JSON.stringify({ status: r.status, error: r.error, body: r.body.slice(0, 300) });

function websocketIdle(url, idleSec) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const ws = new WebSocket(url);
    const done = (v) => { try { ws.close(); } catch {} resolve({ ...v, afterSec: Math.round((Date.now() - t0) / 1000) }); };
    ws.onopen = () => setTimeout(() => ws.send('after-idle'), idleSec * 1000);
    ws.onmessage = (m) => { if (m.data === 'after-idle') done({ ok: true }); };
    ws.onclose = (e) => done({ ok: false, why: `closed ${e.code}` });
    ws.onerror = () => done({ ok: false, why: 'error' });
  });
}

const APP = 'https://app.example.test', APEX = 'https://example.test', API = 'https://api.example.test';
const LEGACY_PANEL = 'https://panel.legacy.test', NS_LEGACY = 'https://legacy-gh.legacy.test', NS_VPS = 'https://vps.example.test';
const CF_SRC = process.env.CF_SRC ?? '173.245.48.10';
const OUT_SRC_RE = (process.env.OUT_SRC ?? '198.51.100.11').replace(/\./g, '\\.');

if (mode === 'cf') {
  const IDLE = Number(process.env.WS_IDLE_SEC ?? 75);
  const SLOW = Number(process.env.SLOW_UPLOAD_SEC ?? 70);
  // long checks first, in parallel with the rest
  const ws = websocketIdle(`${NS_LEGACY.replace('https', 'wss')}/echo`, IDLE);
  const slow = request(`${NS_VPS}/api/v1/entries`, { method: 'POST', chunks: SLOW, chunkDelayMs: 1000 });

  let r = await request('http://app.example.test/dashboard?x=1');
  check('http :80 → permanent redirect to https (same path and query)', [301, 308].includes(r.status) && r.headers.location === 'https://app.example.test/dashboard?x=1', show(r) + r.headers.location);

  r = await request(`${APP}/`);
  check('app.<domain> → web (nginx): SPA index', r.status === 200 && r.body.includes('SMOKE-INDEX'), show(r));
  check('security headers of nginx pass through (CSP, X-Frame-Options)', /script-src 'self' 'sha256-/.test(r.headers['content-security-policy'] ?? '') && r.headers['x-frame-options'] === 'DENY', JSON.stringify(r.headers));
  check('HSTS from Traefik: one year, without includeSubDomains', r.headers['strict-transport-security'] === 'max-age=31536000', r.headers['strict-transport-security']);
  check('no X-Robots-Tag on the main domain', r.headers['x-robots-tag'] === undefined, r.headers['x-robots-tag']);

  r = await request(`${APEX}/dashboard/settings`);
  check('<domain> (apex) → web, SPA fallback for a deep path', r.status === 200 && r.body.includes('SMOKE-INDEX'), show(r));
  r = await request(`${APP}/assets/missing-0000.js`);
  check('missing hashed asset → 404 (not index.html)', r.status === 404, show(r));

  r = await request(`${APP}/v1/echo`, { headers: { 'cf-connecting-ip': '203.0.113.50', 'x-forwarded-for': '198.18.0.1' } });
  let j = json(r);
  check('app.<domain>/v1/… → api (same origin as the front)', r.status === 200 && j.host === 'app.example.test', show(r));
  check('API sees the client from CF-Connecting-IP, not the Cloudflare edge or a spoofed X-Forwarded-For', j.ip === '203.0.113.50', show(r));
  check('QA W7: the edge trusts no forwarded headers – X-Forwarded-For is the TCP peer (the Cloudflare edge), a sent value is dropped', j.xff === CF_SRC, j.xff);
  check('API peer is the edge Traefik at its fixed address (<EDGE_NET>.2)', j.peer === `${process.env.EDGE_NET ?? '10.213.67'}.2` || j.peer === `::ffff:${process.env.EDGE_NET ?? '10.213.67'}.2`, j.peer);
  check('X-Forwarded-Proto https', j.proto === 'https', j.proto);
  r = await request('https://svc.home.test/hello', { headers: { 'x-real-ip': '6.6.6.6', 'x-forwarded-host': 'evil.test' } });
  check('migrated host through Cloudflare: X-Real-Ip = the Cloudflare edge (TCP peer, as NPM); a visitor\'s X-Real-Ip / X-Forwarded-Host never reach the upstream', r.status === 200 && r.body.includes('Host: svc.home.test') && new RegExp(`X-Real-Ip: ${CF_SRC.replace(/\./g, '\\.')}\r?\n`).test(r.body) && !r.body.includes('6.6.6.6') && !r.body.includes('evil.test'), show(r));
  r = await request(`${APP}/v1/echo`);
  check('/v1/… gets the response headers nginx adds today (nosniff, strict-origin-when-cross-origin, DENY)', r.headers['x-content-type-options'] === 'nosniff' && r.headers['referrer-policy'] === 'strict-origin-when-cross-origin' && r.headers['x-frame-options'] === 'DENY', JSON.stringify(r.headers));

  r = await request(`${API}/v1/echo`, { headers: { 'cf-connecting-ip': '2001:db8::50' } });
  j = json(r);
  check('api.<domain> → api; IPv6 client address from CF-Connecting-IP', r.status === 200 && j.ip === '2001:db8::50' && j.host === 'api.example.test', show(r));
  r = await request(`${API}/v1/echo`, { headers: { 'x-forwarded-for': '198.18.0.2' } });
  j = json(r);
  check('without CF-Connecting-IP the API falls back to the Cloudflare edge (never to a spoofed X-Forwarded-For entry)', j.ip === CF_SRC, show(r));
  r = await request(`${API}/healthz`);
  check('api.<domain>/healthz → api (monitoring)', r.status === 200 && json(r).ok === true, show(r));
  r = await request(`${APP}/v1/share/SMOKETOKEN0123456789abcdef`);
  check('token path reaches the API (the edge access log must not contain it – checked by smoke.sh)', r.status === 200, show(r));
  check('token path gets the strict headers of nginx (no-store, noindex, no-referrer, DENY, nosniff)', r.headers['cache-control'] === 'no-store' && r.headers['x-robots-tag'] === 'noindex' && r.headers['referrer-policy'] === 'no-referrer' && r.headers['x-frame-options'] === 'DENY' && r.headers['x-content-type-options'] === 'nosniff', JSON.stringify(r.headers));

  r = await request(`${LEGACY_PANEL}/`);
  check('PLATFORM_EXTRA_HOSTS → web with X-Robots-Tag noindex', r.status === 200 && r.body.includes('SMOKE-INDEX') && r.headers['x-robots-tag'] === 'noindex, nofollow', show(r) + r.headers['x-robots-tag']);
  r = await request(`${LEGACY_PANEL}/v1/echo`, { headers: { 'cf-connecting-ip': '203.0.113.51' } });
  check('PLATFORM_EXTRA_HOSTS /v1/… → api', r.status === 200 && json(r).ip === '203.0.113.51', show(r));

  r = await request(`${NS_LEGACY}/`, { headers: { 'cf-connecting-ip': '203.0.113.52' } });
  check('instance <sub>-gh.<zone> through the proxy → the stack\'s instance Traefik (only-npm allows the proxy) → ns-<sub>; it trusts the proxy\'s X-Forwarded-For', r.status === 200 && new RegExp(`X-Forwarded-For: .*${CF_SRC.replace(/\./g, '\\.')}`, 'i').test(r.body), show(r));
  r = await request(`${NS_LEGACY}/`, { headers: { 'x-real-ip': '6.6.6.6', 'x-forwarded-host': 'evil.test', 'x-forwarded-proto': 'http' } });
  check('a visitor\'s X-Real-Ip and X-Forwarded-Host never reach an instance; X-Forwarded-Proto is https', r.status === 200 && !r.body.includes('6.6.6.6') && !r.body.includes('evil.test') && /X-Forwarded-Proto: https\r?\n/.test(r.body) && !/X-Forwarded-Proto: http\r?\n/.test(r.body), show(r));
  check('instance router of the proxy (gh-instance) as NPM served it: X-Robots-Tag noindex, no HSTS', r.headers['x-robots-tag'] === 'noindex, nofollow' && r.headers['strict-transport-security'] === undefined, `${r.headers['x-robots-tag']} / ${r.headers['strict-transport-security']}`);
  r = await request(`${NS_VPS}/api/v1/status`);
  check('instance without suffix (<sub>.<domain>, after the domain cutover / VPS) through the proxy: noindex, no HSTS', r.status === 200 && json(r).method === 'GET' && r.headers['x-robots-tag'] === 'noindex, nofollow' && r.headers['strict-transport-security'] === undefined, show(r));
  r = await request(`${NS_VPS}/api/v1/entries`, { method: 'POST', body: Buffer.alloc(8 * 1024 * 1024, 0x62) });
  check('8 MB upload to an instance passes (no body limit on the edge)', r.status === 200 && json(r).bytes === 8 * 1024 * 1024, show(r));
  r = await request('https://unknown.example.test/');
  check('unknown host → 404', r.status === 404, show(r));
  r = await request(`${APP}/api/rawdata`);
  check('no Traefik API/dashboard on the public hosts (/api/rawdata is the SPA)', r.status === 200 && r.body.includes('SMOKE-INDEX'), show(r));
  r = await request(`http://${process.env.EDGE_CF_IP ?? '173.245.48.2'}:8080/api/rawdata`);
  check('no dashboard port (8080) on the edge', r.status === 0, show(r));

  const w = await ws;
  check(`websocket to an instance survives ${IDLE} s without traffic (> Traefik's 60 s default readTimeout)`, w.ok === true, JSON.stringify(w));
  r = await slow;
  check(`slow upload (${SLOW} KB over ${SLOW} s) to an instance completes (no readTimeout)`, r.status === 200 && json(r).bytes === SLOW * 1024, show(r));
} else if (mode === 'outside') {
  for (const [name, url, headers] of [
    ['app.<domain>', `${APP}/`, {}],
    ['api.<domain> with a forged CF-Connecting-IP', `${API}/v1/echo`, { 'cf-connecting-ip': '203.0.113.99' }],
    ['/v1 on app.<domain>', `${APP}/v1/echo`, {}],
    ['extra panel host', `${LEGACY_PANEL}/`, {}],
    ['instance <sub>-gh.<zone>', `${NS_LEGACY}/`, {}],
    ['instance <sub>.<domain>', `${NS_VPS}/`, {}],
  ]) {
    const r = await request(url, { headers });
    check(`not from Cloudflare → 403: ${name}`, r.status === 403, show(r));
  }
  const r = await request('http://app.example.test/');
  check('plain :80 only redirects (no content) for anyone', [301, 308].includes(r.status), show(r));
} else if (mode === 'migrated') {
  // hosts from the fictional NPM export (smoke/npm-export), converted by npm-to-traefik.mjs; reached by a client that is NOT Cloudflare
  const SVC = 'https://svc.home.test', SEC = 'https://secure.home.test';
  const ws = websocketIdle('wss://svc.home.test/echo', 5);
  let r = await request(`${SVC}/hello`, { headers: { 'x-real-ip': '6.6.6.6' } });
  check('migrated proxy host answers anyone (no Cloudflare-only), upstream gets the client in X-Forwarded-For and X-Real-Ip (as NPM; a sent X-Real-Ip is replaced)', r.status === 200 && r.body.includes('Host: svc.home.test') && new RegExp(`X-Forwarded-For: ${OUT_SRC_RE}\r?\n`).test(r.body) && new RegExp(`X-Real-Ip: ${OUT_SRC_RE}\r?\n`).test(r.body) && !r.body.includes('6.6.6.6'), show(r));
  check('migrated HSTS as in NPM (2 years, includeSubDomains, preload)', r.headers['strict-transport-security'] === 'max-age=63072000; includeSubDomains; preload', r.headers['strict-transport-security']);
  r = await request('http://svc.home.test/x?y=1');
  check('migrated force SSL: :80 → 301 https (same path and query)', r.status === 301 && r.headers.location === 'https://svc.home.test/x?y=1', show(r) + r.headers.location);
  r = await request(`${SVC}/api/test?q=1`);
  check('migrated custom location /api/ → upstream /v2/ (prefix replaced as nginx does)', r.status === 200 && /GET \/v2\/test\?q=1 HTTP/.test(r.body), show(r));
  r = await request(`${SEC}/`);
  check('migrated access list: 401 without a password', r.status === 401 && /Basic realm="Authorization required"/.test(r.headers['www-authenticate'] ?? ''), show(r));
  r = await request(`${SEC}/`, { headers: { authorization: `Basic ${Buffer.from('smoke:wrong').toString('base64')}` } });
  check('migrated access list: 401 with a wrong password', r.status === 401, show(r));
  r = await request(`${SEC}/`, { headers: { authorization: `Basic ${Buffer.from('smoke:smoke-pass').toString('base64')}` } });
  check('migrated access list: 200 with the password from the htpasswd hash; Authorization not passed on; no HSTS (none in NPM)', r.status === 200 && !/Authorization:/i.test(r.body) && r.headers['strict-transport-security'] === undefined, show(r));
  r = await request('http://plain.home.test/');
  check('migrated plain-HTTP host served on :80 (no redirect, as in NPM)', r.status === 200 && r.body.includes('Host: plain.home.test'), show(r));
  r = await request('https://old.home.test/p/q?z=1');
  check('migrated redirection host: 301 to the target, path and query kept', r.status === 301 && r.headers.location === 'https://svc.home.test/p/q?z=1', show(r) + r.headers.location);
  r = await request('http://old.home.test/p');
  check('migrated redirection host on :80: force SSL first (as in NPM)', r.status === 301 && r.headers.location === 'https://old.home.test/p', show(r) + r.headers.location);
  const w = await ws;
  check('websocket through a migrated host', w.ok === true, JSON.stringify(w));
} else if (mode === 'npm' || mode === 'npm-other') {
  // the stack's instance Traefik (plain :80) as NPM reaches it during the switch
  const asHost = (host, path = '/') => request(`http://traefik${path}`, { headers: { host } });
  let r = await asHost('legacy-gh.legacy.test');
  if (mode === 'npm') {
    check('instance Traefik: still serves NPM (only-npm keeps NPM\'s address until it is retired)', r.status === 200 && r.body.includes('Host: legacy-gh.legacy.test'), show(r));
    r = await asHost('app.example.test', '/v1/echo');
    check('instance Traefik: no platform routes there (they live in the proxy) → 404', r.status === 404, show(r));
  } else {
    check('instance Traefik: another address in its network is refused (403)', r.status === 403, show(r));
  }
} else if (mode === 'home-only') {
  // after the GlucareHub stack has been removed completely: the proxy of the server alone, the home hosts as before
  let r = await request('https://svc.home.test/hello');
  check('stack removed: migrated proxy host still 200', r.status === 200 && r.body.includes('Host: svc.home.test'), show(r));
  r = await request('http://plain.home.test/');
  check('stack removed: plain-HTTP host still 200', r.status === 200 && r.body.includes('Host: plain.home.test'), show(r));
  r = await request('https://secure.home.test/');
  check('stack removed: access list still 401 without a password', r.status === 401, show(r));
  r = await request('https://old.home.test/p');
  check('stack removed: redirection host still 301', r.status === 301 && r.headers.location === 'https://svc.home.test/p', show(r) + r.headers.location);
} else if (mode === 'gh-gone') {
  // after the GlucareHub stack has been removed: its routes fail fast (dialTimeout 5 s), not after Traefik's 30 s default
  for (const url of ['https://app.example.test/', 'https://legacy-gh.legacy.test/']) {
    const t0 = Date.now();
    const r = await request(url);
    const s = (Date.now() - t0) / 1000;
    check(`stack removed: ${url} → 502/504 within 10 s (${s.toFixed(1)} s)`, [502, 504].includes(r.status) && s < 10, show(r));
  }
} else if (mode === 'edge-other') {
  let r = await request('http://api:3000/v1/echo', { headers: { 'cf-connecting-ip': '203.0.113.68' } });
  const j = json(r);
  check('direct to the API from another address of proxy-edge (gateway/host stand-in): CF-Connecting-IP is ignored', r.status === 200 && j.ip === j.peer && j.ip !== '203.0.113.68', show(r));
  r = await request(`http://${process.env.EDGE_NET ?? '10.213.67'}.4/`, { headers: { host: 'legacy-gh.legacy.test' } });
  check('direct to the instance Traefik from another address of proxy-edge: refused (403: only-npm = Cloudflare ranges + NPM + the proxy)', r.status === 403, show(r));
} else if (mode === 'back') {
  let r = await request('http://api:3000/v1/echo', { headers: { 'cf-connecting-ip': '203.0.113.66' } });
  const self = json(r).peer;
  check('direct to the API from the back network: CF-Connecting-IP is ignored (only the edge Traefik may send it)', r.status === 200 && json(r).ip === self && self !== '203.0.113.66', show(r));
  r = await request('http://api:3000/v1/echo', { headers: { 'cf-connecting-ip': '203.0.113.67', 'x-forwarded-for': '198.51.100.77' } });
  check('nginx path (back network, TRUST_PROXY): X-Forwarded-For set by nginx decides, as today', json(r).ip === '198.51.100.77', show(r));
} else {
  console.error('mode: cf | outside | back | edge-other | npm | npm-other | migrated | home-only | gh-gone');
  process.exit(2);
}
process.exit(results.every(Boolean) ? 0 : 1);
