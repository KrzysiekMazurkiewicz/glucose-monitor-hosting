#!/usr/bin/env node
// Nginx Proxy Manager → Traefik (file provider) for the Traefik-only edge (backend/deploy/TRAEFIK-ONLY-QNAP.md, "Migrating every NPM host").
//
// Input: a copy of NPM's /data/nginx and /data/access (one `docker exec … tar` on the NAS, runbook step 1.7). The generated nginx files are what NPM
// really serves, including hand-written entries the NPM database does not know about; /data/access holds the htpasswd hashes of access lists, which
// the NPM API does not return. Certificates and keys are NOT part of the export.
// Output: a dynamic Traefik file (routers, services, middlewares, TCP/UDP routers, certificate paths), a report with every TODO the converter could
// not translate safely (advanced config, unknown directives, loopback upstreams, …) and an optional curl script to test each host before the switch.
// Nothing is guessed: what does not map 1:1 is left out of the output and listed as TODO with the host name.
//
// Usage: node npm-to-traefik.mjs --in <export dir> --out <20-npm-migrated.yml> [--report <report.md>] [--checks <checks.sh>]
//          [--tls-default npm|le|cf|cf-wildcard|file:<name>|origin:<name>] [--tls <host-or-suffix>=<mode>]...
//          [--skip-host <host>|~<regex>]... [--skip-upstream <regex>] [--cert-dir /certs] [--users-file-dir <dir>] [--edge-ip <LAN IP of the NAS>] [--json]
// --users-file-dir /certs/access: basic auth reads the htpasswd file NPM keeps (/data/access/<id>) from that directory of the edge container
// (`usersFile`), so neither the export nor the output holds the hashes; the report lists the files to copy. Without it the hashes are inlined.
// Exit codes: 0 = written (read the TODO count), 2 = wrong usage or unreadable input.
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { isIP } from 'node:net';

// ---------------------------------------------------------------- nginx parsing

/** nginx configuration → tokens (words, `{`, `}`, `;`). `#` starts a comment only at the start of a token; quotes keep spaces. */
export function tokenize(text) {
  const toks = [];
  let i = 0, line = 1;
  while (i < text.length) {
    const c = text[i];
    if (c === '\n') { line++; i++; continue; }
    if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
    if (c === '#') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (c === '{' || c === '}' || c === ';') { toks.push({ t: c, line }); i++; continue; }
    if (c === '"' || c === "'") {
      let v = ''; i++;
      while (i < text.length && text[i] !== c) {
        if (text[i] === '\\' && (text[i + 1] === c || text[i + 1] === '\\')) { v += text[i + 1]; i += 2; continue; }
        if (text[i] === '\n') line++;
        v += text[i++];
      }
      i++;
      toks.push({ t: 'w', v, line });
      continue;
    }
    let v = '';
    while (i < text.length && !/[\s;{}]/.test(text[i]) && !(v === '' && (text[i] === '"' || text[i] === "'"))) v += text[i++];
    toks.push({ t: 'w', v, line });
  }
  return toks;
}

/** tokens → [{ name, args, line, block? }] */
export function parseNginx(text) {
  const toks = tokenize(text);
  let p = 0;
  const block = (top) => {
    const out = [];
    while (p < toks.length) {
      const tk = toks[p];
      if (tk.t === '}') { if (top) throw new Error(`unexpected "}" on line ${tk.line}`); p++; return out; }
      if (tk.t !== 'w') throw new Error(`unexpected "${tk.t}" on line ${tk.line}`);
      p++;
      const args = [];
      while (p < toks.length && toks[p].t === 'w') args.push(toks[p++].v);
      const end = toks[p++];
      if (!end) throw new Error(`"${tk.v}" on line ${tk.line} is not terminated`);
      if (end.t === ';') out.push({ name: tk.v, args, line: tk.line });
      else if (end.t === '{') out.push({ name: tk.v, args, line: tk.line, block: block(false) });
      else throw new Error(`unexpected "}" after "${tk.v}" on line ${tk.line}`);
    }
    if (!top) throw new Error('missing "}"');
    return out;
  };
  return block(true);
}

const text = (d) => [d.name, ...d.args].join(' ');

// ---------------------------------------------------------------- interpretation

const IGNORED_INCLUDES = [
  'conf.d/include/letsencrypt-acme-challenge.conf', 'conf.d/include/ssl-ciphers.conf', 'conf.d/include/ssl-cache.conf',
  'conf.d/include/ssl-cache-stream.conf', 'conf.d/include/resolvers.conf',
];
const TEMPLATE_REQUEST_HEADERS = new Set(['host', 'x-forwarded-scheme', 'x-forwarded-proto', 'x-forwarded-for', 'x-real-ip', 'upgrade', 'connection', 'x-forwarded-host']);
const NOTE_DIRECTIVES = {
  set_real_ip_from: 'real IP handling of nginx (set_real_ip_from/real_ip_header) is not copied: Traefik trusts X-Forwarded-For only from Cloudflare ranges',
  real_ip_header: null,
  client_max_body_size: 'client_max_body_size is not copied: Traefik has no request body limit (the upstream keeps its own)',
  proxy_read_timeout: 'nginx proxy timeouts are not copied: Traefik reads a request (with its body) and waits for upstream answers without a time limit',
  proxy_send_timeout: null, proxy_connect_timeout: null, send_timeout: null, client_body_timeout: null,
  proxy_buffering: 'proxy_buffering is not copied: Traefik streams responses',
  proxy_request_buffering: null, proxy_buffers: null, proxy_buffer_size: null,
  gzip: 'gzip is not copied (add a Traefik compress middleware if the upstream does not compress)',
  gzip_types: null, gzip_proxied: null, gzip_vary: null,
  resolver: null, ssl_protocols: 'TLS settings of nginx are not copied: Traefik uses TLS 1.2+ with its defaults', ssl_ciphers: null,
  ssl_prefer_server_ciphers: null, ssl_session_cache: null, ssl_session_timeout: null, ssl_stapling: null, ssl_stapling_verify: null,
  proxy_http_version: null, access_log: null, error_log: null, ssl_certificate_key: null, server_tokens: null, charset: null,
};

function addNote(arr, s) { if (s && !arr.includes(s)) arr.push(s); }

/** One nginx `server` block of an http host → plain facts. Unknown things go to todos, nothing is dropped silently. */
function readServer(dirs, file) {
  const s = { names: [], listens: [], vars: {}, certPath: null, includes: [], forceSsl: false, hsts: null, websocket: false, blockExploits: false,
    assets: false, locations: [], returns: [], reqHeaders: {}, respHeaders: {}, removeAuthHeader: false, access: null, notes: [], todos: [], hasProxy: false, http2: null };
  for (const d of dirs) handle(d, s, s, 'server', file);
  return s;
}

function handle(d, s, target, where, file) {
  const a = d.args;
  switch (d.name) {
    case 'server_name': s.names.push(...a); return;
    case 'listen': s.listens.push(a); return;
    case 'set':
      if (a.length === 2 && a[0].startsWith('$')) { target.vars = target.vars ?? {}; target.vars[a[0].slice(1)] = a[1]; return; }
      break;
    case 'ssl_certificate': s.certPath = a[0]; return;
    case 'http2': if (where === 'server' && ['on', 'off'].includes(a[0])) { s.http2 = a[0]; return; } break;
    case 'include': {
      const f = a[0] ?? '';
      if (IGNORED_INCLUDES.includes(f) || f.startsWith('/data/nginx/custom/')) return;
      if (f === 'conf.d/include/force-ssl.conf') { s.forceSsl = true; return; }
      if (f === 'conf.d/include/block-exploits.conf') { s.blockExploits = true; return; }
      if (f === 'conf.d/include/assets.conf') { s.assets = true; return; }
      if (f === 'conf.d/include/proxy.conf') { target.hasProxy = true; return; }
      if (f === 'conf.d/include/ip_ranges.conf') { addNote(s.notes, 'ip_ranges.conf (real IP from Cloudflare) is not copied: Traefik trusts X-Forwarded-For only from Cloudflare ranges'); return; }
      break;
    }
    case 'proxy_set_header': {
      const h = (a[0] ?? '').toLowerCase(), v = a[1] ?? '';
      if (h === 'upgrade' || (h === 'connection' && /upgrade|\$http_connection/i.test(v))) { s.websocket = true; return; }
      if (h === 'authorization') {
        if (v === '' && a.length === 2) { target.removeAuthHeader = true; return; } // NPM without "Pass Auth to Host"
        // a fixed credential for the upstream: never copied into the output or the report (the value is not printed)
        s.todos.push(`${where === 'location' ? 'location directive' : 'directive'} not translated: \`proxy_set_header Authorization <value not shown>\` (${file}:${d.line}) – a fixed credential for the upstream; add it by hand (headers.customRequestHeaders in a file kept off git) or drop it`);
        return;
      }
      if (TEMPLATE_REQUEST_HEADERS.has(h)) return;
      if (a.length === 2 && !v.includes('$')) { target.reqHeaders = target.reqHeaders ?? {}; target.reqHeaders[a[0]] = v; return; }
      break;
    }
    case 'add_header': {
      const name = a[0] ?? '', v = a[1] ?? '';
      if (name.toLowerCase() === 'strict-transport-security') { s.hsts = v; return; }
      if (name.toLowerCase() === 'x-served-by') return; // NPM's proxy.conf
      if (a.length >= 2 && a.length <= 3 && (a[2] === undefined || a[2] === 'always') && !v.includes('$')) { target.respHeaders = target.respHeaders ?? {}; target.respHeaders[name] = v; return; }
      break;
    }
    case 'auth_basic':
      target.access = target.access ?? {};
      if (a[0] === 'off') { target.access.authOff = true; return; }
      target.access.realm = a[0]; return;
    case 'auth_basic_user_file': target.access = target.access ?? {}; target.access.userFile = a[0]; return;
    case 'allow': case 'deny': target.access = target.access ?? {}; (target.access[d.name] = target.access[d.name] ?? []).push(a[0]); return;
    case 'satisfy': target.access = target.access ?? {}; target.access.satisfy = a[0]; return;
    case 'proxy_pass': target.proxyPass = a[0]; return;
    case 'return': target.returns = target.returns ?? []; target.returns.push(a); return;
    case 'location':
      if (where === 'server') { s.locations.push(readLocation(d, s, file)); return; }
      break;
    case 'if': {
      const cond = a.join(' ');
      const only = d.block?.length === 1 && d.block[0].name === 'return' ? d.block[0].args : null;
      if (where === 'server' && /\$scheme/.test(cond) && /http\b/.test(cond) && only && ['301', '308'].includes(only[0]) && /^https:\/\/\$(host|server_name)\$request_uri$/.test(only[1] ?? '')) { s.forceSsl = true; return; }
      break;
    }
    default:
      if (d.name in NOTE_DIRECTIVES) { addNote(s.notes, NOTE_DIRECTIVES[d.name]); return; }
  }
  s.todos.push(`${where === 'location' ? 'location directive' : 'directive'} not translated: \`${text(d)}${d.block ? ' { … }' : ''}\` (${file}:${d.line})`);
}

function readLocation(d, s, file) {
  let mod = '', path = d.args[0];
  if (['=', '~', '~*', '^~'].includes(d.args[0])) { mod = d.args[0]; path = d.args[1]; }
  const loc = { mod, path, line: d.line, vars: {}, reqHeaders: {}, respHeaders: {} };
  for (const x of d.block ?? []) {
    if (x.name === 'location' || x.name === 'if') { s.todos.push(`nested \`${x.name}\` in location ${path} not translated (${file}:${x.line})`); continue; }
    handle(x, s, loc, 'location', file);
  }
  return loc;
}

/** `$forward_scheme://$server:$port$request_uri`, `http://host:8080/path`, `$myvar` → { scheme, host, port, path } or a reason. */
function resolveUpstream(raw, vars) {
  let v = raw;
  for (let i = 0; i < 4 && /\$[a-z_]+/i.test(v); i++) v = v.replace(/\$([a-z_][a-z0-9_]*)/gi, (m, k) => (k === 'request_uri' ? m : vars[k] ?? m));
  v = v.replace(/\$request_uri$/, '');
  if (v.includes('$')) return { error: `upstream uses variables (\`${raw}\` → \`${v}\`)` };
  const m = /^(https?):\/\/(\[[0-9a-f:]+\]|[^/:]+)(?::(\d+))?(\/.*)?$/i.exec(v);
  if (!m) return { error: `upstream not understood: \`${raw}\`` };
  const scheme = m[1].toLowerCase();
  return { scheme, host: m[2], port: Number(m[3] ?? (scheme === 'https' ? 443 : 80)), path: m[4] ?? '' };
}

const isHttpsSelf = (r) => ['301', '308'].includes(r[0]) && /^https:\/\/\$(host|server_name)\$request_uri$/.test(r[1] ?? '');
/** A server block whose only job is "return 301 https://$host$request_uri" (the :80 half of a hand-written host). */
function isForceSslHalf(s) {
  const rs = [...(s.returns ?? []), ...s.locations.flatMap((l) => l.returns ?? [])];
  return rs.length > 0 && rs.every(isHttpsSelf) && !s.hasProxy && s.locations.every((l) => !l.proxyPass && !l.hasProxy);
}

function listenPorts(listens) {
  const out = [];
  for (const a of listens) {
    const m = /(?:^|:)(\d+)$/.exec(a[0] ?? '');
    if (!m) continue;
    out.push({ port: Number(m[1]), ssl: a.includes('ssl'), udp: a.includes('udp') });
  }
  return out;
}

// ---------------------------------------------------------------- Traefik model

const q = (s) => s.replace(/`/g, '');
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** server_name list → Traefik rule, or a TODO reason. */
export function hostRule(names) {
  const parts = [];
  for (const n of names) {
    if (n === '_' || n === '' || n === 'localhost') return { error: `server_name "${n}" (default/catch-all server) has no Traefik equivalent here` };
    if (n.startsWith('~')) {
      let re = n.replace(/^~\*?/, '');
      if (n.startsWith('~*')) re = `(?i)${re}`;
      if (/\(\?[=!<]|\\[1-9]/.test(re)) return { error: `regex server_name "${n}" uses lookaround/backreferences (not supported by Go regexp)` };
      parts.push(`HostRegexp(\`${q(re)}\`)`);
    } else if (n.startsWith('*.')) parts.push(`HostRegexp(\`^[^.]+\\.${escRe(n.slice(2).toLowerCase())}$\`)`);
    else if (n.startsWith('.')) parts.push(`Host(\`${q(n.slice(1).toLowerCase())}\`)`, `HostRegexp(\`^.+\\.${escRe(n.slice(1).toLowerCase())}$\`)`);
    else if (n.endsWith('.*')) return { error: `server_name "${n}" (wildcard at the end) has no Traefik equivalent` };
    else if (/^[a-z0-9.-]+$/i.test(n)) parts.push(`Host(\`${n.toLowerCase()}\`)`);
    else return { error: `server_name "${n}" not understood` };
  }
  if (!parts.length) return { error: 'no server_name' };
  return { rule: parts.length === 1 ? parts[0] : parts.join(' || ') };
}

function hstsMiddleware(value, mapValue) {
  const v = value === '$hsts_header' ? mapValue : value;
  if (!v) return { error: `HSTS header value not found (\`${value}\`)` };
  const m = /max-age=(\d+)/i.exec(v);
  if (!m) return { error: `HSTS header not understood: \`${v}\`` };
  return { stsSeconds: Number(m[1]), stsIncludeSubdomains: /includeSubDomains/i.test(v), stsPreload: /preload/i.test(v) };
}

/** `ssl_certificate` path of NPM → certificate name and where to copy it from (inside the NPM container). */
function npmCert(path) {
  let m = /^\/etc\/letsencrypt\/live\/([^/]+)\/fullchain\.pem$/.exec(path ?? '');
  if (m) return { name: `npm-le-${m[1]}`, cert: path, key: `/etc/letsencrypt/live/${m[1]}/privkey.pem`, kind: "Let's Encrypt (NPM)" };
  m = /^\/data\/custom_ssl\/([^/]+)\/fullchain\.pem$/.exec(path ?? '');
  if (m) return { name: `npm-custom-${m[1]}`, cert: path, key: `/data/custom_ssl/${m[1]}/privkey.pem`, kind: 'custom (NPM)' };
  return null;
}

// ---------------------------------------------------------------- conversion

function parseArgs(argv) {
  const o = { tls: [], skipHost: [], skipUpstream: '^glucohost-staging-', tlsDefault: 'npm', certDir: '/certs' };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = argv[i + 1];
    const need = () => { if (v === undefined) throw new Error(`${k} needs a value`); i++; return v; };
    switch (k) {
      case '--in': o.in = need(); break;
      case '--out': o.out = need(); break;
      case '--report': o.report = need(); break;
      case '--checks': o.checks = need(); break;
      case '--tls-default': o.tlsDefault = need(); break;
      case '--tls': { const x = need(); const j = x.indexOf('='); if (j < 1) throw new Error('--tls expects <host-or-suffix>=<mode>'); o.tls.push([x.slice(0, j).toLowerCase(), x.slice(j + 1)]); break; }
      case '--skip-host': o.skipHost.push(need()); break;
      case '--skip-upstream': o.skipUpstream = need(); break;
      case '--cert-dir': o.certDir = need(); break;
      case '--users-file-dir': o.usersFileDir = need().replace(/\/+$/, ''); if (!/^\/[A-Za-z0-9._/-]*$/.test(o.usersFileDir)) throw new Error('--users-file-dir expects an absolute path'); break;
      case '--edge-ip': o.edgeIp = need(); break;
      case '--json': o.json = true; break;
      case '-h': case '--help': throw new Error('help');
      default: throw new Error(`unknown argument: ${k}`);
    }
  }
  if (!o.in) throw new Error('--in is required');
  if (!o.out && !o.json) throw new Error('--out (or --json) is required');
  for (const [, mode] of [['', o.tlsDefault], ...o.tls]) if (!/^(npm|le|cf|cf-wildcard|file:[A-Za-z0-9._-]+|origin:[A-Za-z0-9._-]+)$/.test(mode)) throw new Error(`unknown TLS mode "${mode}"`);
  return o;
}

function tlsModeFor(names, o) {
  const pick = (n) => {
    const host = n.replace(/^~\*?/, '').replace(/^\*\./, '').replace(/^\./, '').toLowerCase();
    let best = null;
    for (const [key, mode] of o.tls) if ((host === key || host.endsWith(`.${key}`)) && (!best || key.length > best[0].length)) best = [key, mode];
    return best ?? [null, o.tlsDefault];
  };
  const picks = names.map(pick);
  const distinct = new Set(picks.map((p) => p[1]));
  return { key: picks[0][0], mode: picks[0][1], conflict: distinct.size > 1 ? [...distinct].join(', ') : null };
}

export function convert(o) {
  const root = existsSync(join(o.in, 'nginx')) ? o.in : join(o.in, '..');
  const nginxDir = existsSync(join(o.in, 'nginx')) ? join(o.in, 'nginx') : o.in;
  if (!existsSync(nginxDir) || !statSync(nginxDir).isDirectory() || !['proxy_host', 'redirection_host', 'dead_host', 'stream'].some((d) => existsSync(join(nginxDir, d)))) {
    throw new Error(`${o.in}: not an export of NPM's /data/nginx (proxy_host/, redirection_host/, dead_host/ or stream/ expected)`);
  }
  const accessDir = join(root, 'access');
  const skipUp = new RegExp(o.skipUpstream);
  const out = { http: { routers: {}, middlewares: {}, services: {}, serversTransports: {} }, tcp: { routers: {}, services: {} }, udp: { routers: {}, services: {} }, tls: { options: {}, certificates: [] } };
  const R = { hosts: [], skipped: [], todos: [], notes: [], networks: new Map(), certs: new Map(), entrypoints: [], checks: [], usersFiles: new Map() };
  const todo = (who, s) => R.todos.push({ who, s });

  const ensure = (name, def) => { if (!out.http.middlewares[name]) out.http.middlewares[name] = def; return name; };
  const files = (dir) => (existsSync(join(nginxDir, dir)) ? readdirSync(join(nginxDir, dir)).sort((x, y) => x.localeCompare(y, 'en', { numeric: true })) : []);

  for (const dir of readdirSync(nginxDir).sort()) {
    if (!['proxy_host', 'redirection_host', 'dead_host', 'stream', 'custom', 'default_host', 'default_www', 'temp'].includes(dir)) todo(`nginx/${dir}`, 'unknown directory in the export: check it by hand');
  }
  for (const f of files('custom')) {
    const body = readFileSync(join(nginxDir, 'custom', f), 'utf8').replace(/#.*$/gm, '').trim();
    if (body) todo(`custom/${f}`, 'custom nginx snippet applied by NPM to every host of its kind: translate by hand');
  }
  for (const f of files('default_host')) {
    const body = readFileSync(join(nginxDir, 'default_host', f), 'utf8');
    if (/return\s+30[1278]/.test(body)) todo(`default_host/${f}`, 'NPM redirects unknown hosts somewhere: Traefik answers 404 (unknown host on :443) or redirects to https (on :80)');
    else addNote(R.notes, 'NPM default site: Traefik answers 404 for unknown hosts on :443 and redirects unknown hosts on :80 to https.');
  }

  for (const kind of ['proxy_host', 'redirection_host', 'dead_host']) {
    for (const f of files(kind)) {
      const src = `${kind}/${f}`;
      if (!f.endsWith('.conf')) { if (/\.conf\.err$/.test(f)) todo(src, 'NPM marked this configuration as broken (.err): it is not active in NPM either; fix it in NPM or recreate by hand'); continue; }
      let ast;
      try { ast = parseNginx(readFileSync(join(nginxDir, kind, f), 'utf8')); } catch (e) { todo(src, `cannot parse: ${e.message}`); continue; }
      const id = f.replace(/\.conf$/, '').replace(/[^A-Za-z0-9-]/g, '-');
      // map $scheme $hsts_header { https "..."; } of the NPM template
      let hstsMap = null;
      for (const d of ast) if (d.name === 'map' && d.args[1] === '$hsts_header') for (const e of d.block ?? []) if (e.name === 'https') hstsMap = e.args[0];
      const servers = [], fileTodos = [];
      for (const d of ast) {
        if (d.name === 'server') servers.push(readServer(d.block ?? [], src));
        else if (d.name !== 'map') fileTodos.push(`top-level \`${text(d)}\` not translated`);
      }
      const results = [];
      // the same server_name in several blocks (hand-written: one :80 block redirecting to https + one :443 block) = one host
      const groups = new Map();
      for (const s of servers) {
        const key = [...s.names].sort().join(' ');
        groups.set(key, [...(groups.get(key) ?? []), s]);
      }
      let n = 0;
      for (const list of groups.values()) {
        n++;
        const halves = list.filter(isForceSslHalf), rest = list.filter((x) => !isForceSslHalf(x));
        if (!rest.length) {
          // a hand-written ":80 → https" block whose names differ from its :443 block (e.g. it also lists a regex): the edge's catch-all router
          // edge-http-to-https (10-platform.yml) does exactly this for every name without its own :80 router
          const names = list.flatMap((x) => x.names);
          R.hosts.push({ src, names, kind: 'http→https', upstream: '→ https://$host$request_uri (301)', entrypoints: ['http'], tls: '-', middlewares: ['edge-http-to-https (catch-all)'], notes: ['covered by the catch-all edge-http-to-https of 10-platform.yml'], todos: [] });
          for (const n of names) if (/^[a-z0-9.-]+$/i.test(n)) R.checks.push({ host: n.toLowerCase(), https: false, http: true, forceSsl: true, kind: 'http→https', auth: false, allowOnly: false, websocket: false, tlsCheck: null, redirect: null });
          results.push('covered');
          continue;
        }
        const g = rest[0];
        for (const s of [...rest.slice(1), ...halves]) {
          g.listens.push(...s.listens); g.notes.push(...s.notes); g.todos.push(...s.todos);
          if (halves.includes(s)) { g.forceSsl = true; continue; }
          g.certPath ??= s.certPath; g.forceSsl ||= s.forceSsl; g.hsts ??= s.hsts; g.websocket ||= s.websocket;
          g.http2 ??= s.http2; g.blockExploits ||= s.blockExploits; g.assets ||= s.assets; g.access ??= s.access; g.removeAuthHeader ||= s.removeAuthHeader; g.hasProxy ||= s.hasProxy;
          Object.assign(g.vars, s.vars); Object.assign(g.reqHeaders, s.reqHeaders); Object.assign(g.respHeaders, s.respHeaders);
          g.locations.push(...s.locations); g.returns = [...(g.returns ?? []), ...(s.returns ?? [])];
        }
        results.push(convertHttp(g, { kind, src, key: `npm-${kind.replace('_host', '')}-${id}${groups.size > 1 ? `-${n}` : ''}`, hstsMap }));
      }
      // rules outside `server` (geo, map, …) of a file whose hosts are all GlucareHub are shown with the skipped hosts, not as TODO
      const own = R.skipped.filter((x) => x.src === src);
      if (fileTodos.length && results.length && results.every((x) => x === 'skipped' || x === 'covered') && own.length) own[0].npmOnly.push(...fileTodos);
      else for (const t of fileTodos) todo(src, t);
    }
  }

  function convertHttp(s, c) {
    const who = s.names.join(', ') || c.src;
    const host = { src: c.src, names: s.names, kind: c.kind.replace('_host', ''), notes: [...s.notes], todos: [...s.todos], entrypoints: [], tls: '-', middlewares: [], upstream: '-' };
    const hostTodo = (x) => host.todos.push(x);
    const rule = hostRule(s.names);
    if (rule.error) hostTodo(rule.error);
    const ports = listenPorts(s.listens);
    const plain = ports.some((p) => p.port === 80);
    const secure = ports.some((p) => p.port === 443) || !!s.certPath;
    for (const p of ports) if (![80, 443].includes(p.port)) hostTodo(`listens on port ${p.port}: only 80/443 are migrated (add an entrypoint by hand)`);
    if (s.blockExploits) addNote(host.notes, 'block exploits: no Traefik equivalent without plugins (not translated)');
    if (s.assets) addNote(host.notes, 'asset caching: not translated (the upstream sends its own cache headers)');
    if (s.websocket) addNote(host.notes, 'websockets: Traefik passes them natively');

    // the default location and what it does
    const def = s.locations.find((l) => l.path === '/' && l.mod === '');
    const custom = s.locations.filter((l) => l !== def);
    const defReturns = [...(s.returns ?? []), ...(def?.returns ?? [])];
    let action = null;
    if (defReturns.length) {
      const [code, url] = defReturns[0];
      if (code === '404' && !url) action = { dead: true };
      else if (url) action = { redirect: { code, url } };
      else hostTodo(`\`return ${defReturns[0].join(' ')}\` not translated`);
    } else if (def?.hasProxy || s.hasProxy) {
      action = { up: resolveUpstream('$forward_scheme://$server:$port$request_uri', { ...s.vars, ...def?.vars }) };
    } else if (def?.proxyPass) {
      action = { up: resolveUpstream(def.proxyPass, { ...s.vars, ...def.vars }) };
    } else if (c.kind === 'dead_host') action = { dead: true };
    if (!action) hostTodo('no upstream and no redirect found in location /');

    if (action?.dead) {
      host.kind = 'dead'; addNote(host.notes, 'dead host (404): not migrated, Traefik answers 404 for unknown hosts');
      for (const l of custom) hostTodo(`location ${l.path} of a 404 host not translated`);
      return finish(host);
    }
    if (rule.error) return finish(host);

    // skip GlucareHub: served by 10-platform.yml and ns-<sub>.yml
    const upHost = action?.up?.host ?? '';
    if ((upHost && skipUp.test(upHost)) || s.names.some((n) => o.skipHost.some((h) => (h.startsWith('~') ? new RegExp(h.slice(1)).test(n) : h.toLowerCase() === n.toLowerCase())))) {
      const respH = { ...(s.hsts ? { 'Strict-Transport-Security': s.hsts === '$hsts_header' ? c.hstsMap ?? s.hsts : s.hsts } : {}), ...s.respHeaders, ...def?.respHeaders };
      R.skipped.push({ src: c.src, names: s.names, upstream: action?.up && !action.up.error ? `${action.up.host}:${action.up.port}` : '-',
        responseHeaders: respH, locations: custom.map((l) => `${l.mod ? `${l.mod} ` : ''}${l.path}`), npmOnly: [...s.todos] });
      return 'skipped';
    }

    // middlewares common to every router of the host
    const mws = [];
    const access = def?.access ?? s.access;
    const accessMws = accessMiddlewares(access, c.key, host, def?.removeAuthHeader || s.removeAuthHeader);
    if (accessMws === null) return finish(host);
    mws.push(...accessMws);
    const headers = {};
    if (s.hsts && secure) {
      const h = hstsMiddleware(s.hsts, c.hstsMap);
      if (h.error) hostTodo(h.error); else Object.assign(headers, h);
    }
    const reqH = { ...s.reqHeaders, ...def?.reqHeaders }, respH = { ...s.respHeaders, ...def?.respHeaders };
    // `proxy_set_header Authorization ""` without a password on this host: removed for the upstream all the same (empty value = removed)
    if ((def?.removeAuthHeader || s.removeAuthHeader) && !accessMws.some((m) => m.endsWith('-auth'))) reqH.Authorization = '';
    if (Object.keys(reqH).length) headers.customRequestHeaders = reqH;
    if (Object.keys(respH).length) headers.customResponseHeaders = respH;
    if (Object.keys(headers).length) mws.push(ensure(`${c.key}-headers`, { headers }));

    // TLS
    let tls = null, tlsCheck = null;
    if (secure) {
      const t = tlsModeFor(s.names, o);
      if (t.conflict) hostTodo(`names of this host fall under different --tls modes (${t.conflict}); "${t.mode}" used`);
      const wildcardOrRegex = s.names.some((x) => x.startsWith('~') || x.startsWith('*.') || x.startsWith('.'));
      let mode = t.mode;
      if (mode === 'le' && wildcardOrRegex) { hostTodo('Let\'s Encrypt HTTP-01 cannot issue wildcard/regex names: NPM certificate used instead (choose cf-wildcard or a file)'); mode = 'npm'; }
      if (mode === 'cf' && wildcardOrRegex) { hostTodo('wildcard/regex names need --tls <domain>=cf-wildcard: NPM certificate used instead'); mode = 'npm'; }
      if (mode === 'npm') {
        const cert = npmCert(s.certPath);
        if (!cert) hostTodo(s.certPath ? `certificate at \`${s.certPath}\` is not an NPM certificate: copy it by hand and use --tls ${s.names[0]}=file:<name>` : 'served on :443 without a certificate in NPM');
        else { R.certs.set(cert.name, cert); tls = {}; tlsCheck = cert.name.startsWith('npm-le-') ? 'trusted' : 'file'; host.tls = `file ${cert.name} (${cert.kind}, copy from NPM)`; }
      } else if (mode === 'le') { tls = { certResolver: 'le' }; tlsCheck = 'trusted'; host.tls = "Let's Encrypt HTTP-01 (resolver le)"; }
      else if (mode === 'cf') { tls = { certResolver: 'cf' }; tlsCheck = 'trusted'; host.tls = "Let's Encrypt DNS-01 Cloudflare (resolver cf)"; }
      else if (mode === 'cf-wildcard') {
        if (!t.key) hostTodo('cf-wildcard needs a domain: --tls <domain>=cf-wildcard');
        else { tls = { certResolver: 'cf', domains: [{ main: t.key, sans: [`*.${t.key}`] }] }; tlsCheck = 'trusted'; host.tls = `Let's Encrypt DNS-01 wildcard ${t.key} (resolver cf)`; }
      } else {
        const name = mode.slice(mode.indexOf(':') + 1);
        R.certs.set(name, { name, cert: null, kind: mode.startsWith('origin:') ? 'Cloudflare origin certificate' : 'certificate file' });
        tls = {}; tlsCheck = mode.startsWith('origin:') ? 'origin' : 'file'; host.tls = `file ${name} (${mode.startsWith('origin:') ? 'Cloudflare origin; only for proxied hosts' : 'certificate file'})`;
      }
    } else addNote(host.notes, 'HTTP only in NPM (no certificate): served on :80 only');
    // `http2 off` in NPM: the same for this host's TLS (ALPN only http/1.1; Traefik picks TLS options per SNI, so every router of the host gets it)
    if (tls && s.http2 === 'off') {
      out.tls.options['npm-http1'] = { minVersion: 'VersionTLS12', alpnProtocols: ['http/1.1'] };
      tls = { ...tls, options: 'npm-http1' };
      addNote(host.notes, 'HTTP/2 off as in NPM (TLS option npm-http1)');
    }

    const routers = [];
    const addRouters = (name, ruleStr, service, extraIn, prio) => {
      const base = { rule: ruleStr, service, ...(prio ? { priority: prio } : {}) };
      // every router that forwards to an upstream drops X-Real-Ip and X-Forwarded-Host sent by the visitor (Traefik keeps them from trusted
      // Cloudflare addresses, and Cloudflare passes them through); NPM sent no X-Forwarded-Host and its own X-Real-IP
      const extra = service === 'noop@internal' ? extraIn : [ensure('npm-edge-headers', { headers: { customRequestHeaders: { 'X-Real-Ip': '', 'X-Forwarded-Host': '' } } }), ...extraIn];
      if (secure && tls) routers.push([name, { ...base, entryPoints: ['web'], ...(extra.length ? { middlewares: extra } : {}), tls }]);
      if (plain || !secure) {
        if (secure && tls && s.forceSsl) routers.push([`${name}-http`, { ...base, entryPoints: ['http'], middlewares: [ensure('npm-redirect-https', { redirectScheme: { scheme: 'https', permanent: true } })], service: 'noop@internal' }]);
        else if (plain || !secure) routers.push([`${name}-http`, { ...base, entryPoints: ['http'], ...(extra.length ? { middlewares: extra } : {}) }]);
      }
    };

    if (action?.redirect) {
      host.kind = 'redirect';
      const red = redirectMiddleware(action.redirect);
      if (red.error) { hostTodo(red.error); return finish(host); }
      const mw = ensure(`${c.key}-redirect`, { redirectRegex: red.def });
      addRouters(c.key, rule.rule, 'noop@internal', [...mws, mw]);
      host.upstream = `→ ${action.redirect.url} (${action.redirect.code})`;
      for (const l of custom) hostTodo(`location ${l.path} of a redirection host not translated`);
    } else if (action?.up) {
      if (action.up.error) { hostTodo(action.up.error); return finish(host); }
      const svc = service(c.key, action.up, host, who);
      if (!svc) return finish(host);
      if (action.up.path) hostTodo(`upstream path \`${action.up.path}\` on location / not translated`);
      addRouters(c.key, rule.rule, svc, mws);
      host.upstream = `${action.up.scheme}://${action.up.host}:${action.up.port}`;
      let i = 0;
      for (const l of custom) {
        i++;
        const lk = `${c.key}-loc${i}`;
        if (l.returns?.length) {
          // `location /x { return 301 /y; }`: a redirect router for that path (nginx makes /y absolute with the request's scheme and host)
          const [code, url] = l.returns[0];
          const red = url && !l.proxyPass && !l.hasProxy ? redirectMiddleware({ code, url }) : { error: `\`return ${l.returns[0].join(' ')}\` not translated` };
          if (red.error) { hostTodo(`location ${l.path}: ${red.error}`); continue; }
          const lAccess = l.access ? accessMiddlewares(l.access, lk, host, l.removeAuthHeader) : null;
          if (l.access && lAccess === null) continue;
          addRouters(lk, `(${rule.rule}) && ${locationRule(l)}`, 'noop@internal', [...(lAccess ?? mws), ensure(`${lk}-redirect`, { redirectRegex: red.def })]);
          host.upstream += `; ${l.mod ? `${l.mod} ` : ''}${l.path} → ${url} (${code})`;
          continue;
        }
        const up = l.hasProxy ? resolveUpstream('$forward_scheme://$server:$port$request_uri', { ...s.vars, ...l.vars }) : l.proxyPass ? resolveUpstream(l.proxyPass, { ...s.vars, ...l.vars }) : null;
        if (!up) { hostTodo(`location ${l.path}: no proxy_pass`); continue; }
        if (up.error) { hostTodo(`location ${l.path}: ${up.error}`); continue; }
        const pathRule = locationRule(l);
        let rewrite = null;
        if (up.path) {
          if (l.mod === '' || l.mod === '^~') rewrite = ensure(`${lk}-path`, { replacePathRegex: { regex: `^${escRe(l.path)}(.*)`, replacement: `${up.path}$1` } });
          else { hostTodo(`location ${l.mod} ${l.path}: upstream path \`${up.path}\` with a regex/exact location not translated`); continue; }
        }
        const lAccess = l.access ? accessMiddlewares(l.access, lk, host, l.removeAuthHeader) : null;
        if (l.access && lAccess === null) continue;
        const lHeaders = {};
        if (l.removeAuthHeader && !(lAccess ?? []).some((m) => m.endsWith('-auth'))) l.reqHeaders = { ...l.reqHeaders, Authorization: '' };
        if (Object.keys(l.reqHeaders ?? {}).length) lHeaders.customRequestHeaders = l.reqHeaders;
        if (Object.keys(l.respHeaders ?? {}).length) lHeaders.customResponseHeaders = l.respHeaders;
        const lmws = [...(lAccess ?? mws.filter((m) => !m.endsWith('-headers'))), ...(Object.keys(headers).length ? [`${c.key}-headers`] : []),
          ...(Object.keys(lHeaders).length ? [ensure(`${lk}-headers`, { headers: lHeaders })] : []), ...(rewrite ? [rewrite] : [])];
        const lsvc = service(lk, up, host, who);
        if (!lsvc) continue;
        addRouters(lk, `(${rule.rule}) && ${pathRule}`, lsvc, lmws);
        host.upstream += `; ${l.mod ? `${l.mod} ` : ''}${l.path} → ${up.scheme}://${up.host}:${up.port}${up.path}`;
      }
    }
    for (const [name, r] of routers) {
      if (JSON.stringify(r).includes('{{')) { hostTodo('a value contains "{{" (Traefik would read it as a template)'); return finish(host); }
      out.http.routers[name] = r;
      for (const ep of r.entryPoints) if (!host.entrypoints.includes(ep)) host.entrypoints.push(ep);
    }
    host.middlewares = [...new Set(routers.flatMap(([, r]) => r.middlewares ?? []))];
    const allowOnly = !access?.userFile && (access?.allow ?? []).some((x) => x !== 'all') && !(access?.allow ?? []).includes('all');
    for (const n of s.names) if (/^[a-z0-9.-]+$/i.test(n)) R.checks.push({ host: n.toLowerCase(), https: secure && !!tls, http: plain || !secure, forceSsl: s.forceSsl && secure && !!tls, kind: host.kind, auth: !!access?.userFile && !access?.authOff, allowOnly, websocket: s.websocket, tlsCheck, redirect: action?.redirect ?? null });
    return finish(host);
  }

  function accessMiddlewares(access, key, host, removeAuth) {
    if (!access || access.authOff) return [];
    const out = [];
    const allow = (access.allow ?? []).filter((x) => x !== 'all');
    const deny = (access.deny ?? []).filter((x) => x !== 'all');
    if (deny.length) { host.todos.push(`access rule \`deny ${deny.join(', ')}\` (deny specific addresses) has no Traefik equivalent: host not migrated`); return null; }
    if ((access.allow ?? []).includes('all') && allow.length) host.notes.push('access list allows all and specific addresses: only "all" kept');
    if (allow.length && !(access.allow ?? []).includes('all')) {
      for (const a of allow) if (!/^[0-9a-f.:]+(\/\d+)?$/i.test(a) || !isIP(a.split('/')[0])) { host.todos.push(`access rule \`allow ${a}\` not understood: host not migrated`); return null; }
      out.push(ensure(`${key}-allow`, { ipAllowList: { sourceRange: allow } }));
    }
    if (access.userFile && o.usersFileDir) {
      const id = basename(access.userFile);
      if (!/^\/data\/access\/[A-Za-z0-9._-]+$/.test(access.userFile)) { host.todos.push(`htpasswd file ${access.userFile} is not an NPM access list: host not migrated`); return null; }
      R.usersFiles.set(id, { from: access.userFile, to: `${o.usersFileDir}/${id}` });
      out.push(ensure(`${key}-auth`, { basicAuth: { usersFile: `${o.usersFileDir}/${id}`, realm: access.realm ?? 'Authorization required', removeHeader: !!removeAuth } }));
      if (!removeAuth) host.notes.push('basic auth: the Authorization header is passed to the upstream (NPM "pass auth to host")');
    } else if (access.userFile) {
      const id = basename(access.userFile);
      const file = join(accessDir, id);
      if (!/^\/data\/access\/[^/]+$/.test(access.userFile) || !existsSync(file)) { host.todos.push(`htpasswd file ${access.userFile} is not in the export (access/${id}): host not migrated`); return null; }
      const users = readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
      const bad = users.filter((u) => !/^[^:\s]+:\$(apr1|2[aby]|5|6)\$\S+$|^[^:\s]+:\{SHA\}\S+$/.test(u));
      if (bad.length || !users.length) { host.todos.push(`htpasswd file access/${id}: ${users.length ? `${bad.length} line(s) in a format Traefik does not read` : 'empty'}: host not migrated`); return null; }
      R.inlineHashes = true;
      out.push(ensure(`${key}-auth`, { basicAuth: { users, realm: access.realm ?? 'Authorization required', removeHeader: !!removeAuth } }));
      if (!removeAuth) host.notes.push('basic auth: the Authorization header is passed to the upstream (NPM "pass auth to host")');
    }
    if (out.length === 2 && access.satisfy === 'any') host.todos.push('NPM access list had "satisfy any" (password OR address); Traefik requires both now (stricter): users from allowed addresses must also log in');
    return out;
  }

  function service(name, up, host, who) {
    const h = up.host.replace(/^\[|\]$/g, '');
    const ipv = isIP(h);
    if (h === 'localhost' || (ipv === 4 && h.startsWith('127.')) || h === '::1') {
      host.todos.push(`upstream ${up.host}:${up.port} is NPM's own loopback: from Traefik it is another machine. Point it to the service's LAN address, its container name (shared network) or host.docker.internal (service on the NAS listening on its bridge); host not migrated`);
      return null;
    }
    if (skipUp.test(up.host)) { host.todos.push(`a location points to GlucareHub (${up.host}): not migrated`); return null; }
    if (!ipv && !h.includes('.')) {
      const list = R.networks.get(h) ?? [];
      list.push(who); R.networks.set(h, list);
      addNote(host.notes, `upstream is the container "${h}": the edge must share a Docker network with it`);
    } else if (ipv && o.edgeIp && h === o.edgeIp) addNote(host.notes, `upstream is the NAS itself (${h}:${up.port}): the service must listen on that address; from the edge container it is reached through the LAN address`);
    else if (ipv) addNote(host.notes, `upstream ${h} is reached from the edge container through the host's routing (LAN)`);
    out.http.services[name] = { loadBalancer: { servers: [{ url: `${up.scheme}://${up.host}:${up.port}` }], ...(up.scheme === 'https' ? { serversTransport: 'npm-upstream-no-verify' } : {}) } };
    if (up.scheme === 'https') {
      out.http.serversTransports['npm-upstream-no-verify'] = { insecureSkipVerify: true };
      addNote(host.notes, 'https upstream: certificate not verified (as in NPM)');
    }
    return name;
  }

  function finish(host) {
    R.hosts.push(host);
    for (const t of host.todos) todo(host.names.join(', ') || host.src, t);
    return host;
  }

  // streams (TCP/UDP)
  for (const f of files('stream')) {
    const src = `stream/${f}`;
    if (!f.endsWith('.conf')) { if (/\.conf\.err$/.test(f)) todo(src, 'NPM marked this stream as broken (.err)'); continue; }
    let ast;
    try { ast = parseNginx(readFileSync(join(nginxDir, 'stream', f), 'utf8')); } catch (e) { todo(src, `cannot parse: ${e.message}`); continue; }
    for (const d of ast) {
      if (d.name !== 'server') { todo(src, `top-level \`${text(d)}\` not translated`); continue; }
      const ports = [], other = [];
      let pass = null;
      for (const x of d.block ?? []) {
        if (x.name === 'listen') ports.push(...listenPorts([x.args]).map((p) => ({ ...p, raw: x.args })));
        else if (x.name === 'proxy_pass') pass = x.args[0];
        else if (x.name === 'include' && (x.args[0] ?? '').startsWith('/data/nginx/custom/')) continue;
        else if (['ssl_certificate', 'ssl_certificate_key'].includes(x.name) || (x.name === 'include' && /ssl/.test(x.args[0] ?? ''))) other.push('tls');
        else other.push(text(x));
      }
      const p = ports[0];
      const m = /^(\[[0-9a-f:]+\]|[^:]+):(\d+)$/i.exec(pass ?? '');
      const who = `stream :${p?.port ?? '?'}`;
      if (!p || !m) { todo(who, `stream in ${src} not understood (listen/proxy_pass)`); continue; }
      if (ports.some((x) => x.ssl) || other.includes('tls')) { todo(who, `stream with TLS termination in ${src} not translated (NPM terminated TLS for it)`); continue; }
      for (const x of other.filter((y) => y !== 'tls')) todo(who, `stream directive not translated: \`${x}\` (${src})`);
      const proto = p.udp ? 'udp' : 'tcp';
      const ep = `npm-${proto}-${p.port}`;
      const name = `npm-stream-${f.replace(/\.conf$/, '')}-${proto}`;
      if (proto === 'tcp') {
        out.tcp.routers[name] = { entryPoints: [ep], rule: 'HostSNI(`*`)', service: name };
        out.tcp.services[name] = { loadBalancer: { servers: [{ address: `${m[1]}:${m[2]}` }] } };
      } else {
        out.udp.routers[name] = { entryPoints: [ep], service: name };
        out.udp.services[name] = { loadBalancer: { servers: [{ address: `${m[1]}:${m[2]}` }] } };
      }
      if (!/^[0-9.:[\]a-f]+$/i.test(m[1]) && !m[1].includes('.')) { const list = R.networks.get(m[1]) ?? []; list.push(who); R.networks.set(m[1], list); }
      R.entrypoints.push({ name: ep, port: p.port, proto });
      R.hosts.push({ src, names: [`:${p.port}/${proto}`], kind: 'stream', upstream: `${m[1]}:${m[2]}`, entrypoints: [ep], tls: '-', middlewares: [], notes: [], todos: [] });
    }
  }

  for (const [name, c] of [...R.certs.entries()].sort()) out.tls.certificates.push({ certFile: `${o.certDir}/${name}.pem`, keyFile: `${o.certDir}/${name}.key` });
  return { out, R };
}

/** nginx location → Traefik path matcher (prefix, exact, regex). */
function locationRule(l) {
  if (l.mod === '' || l.mod === '^~') return `PathPrefix(\`${q(l.path)}\`)`;
  if (l.mod === '=') return `Path(\`${q(l.path)}\`)`;
  return `PathRegexp(\`${q(l.mod === '~*' ? `(?i)${l.path}` : l.path)}\`)`;
}

function redirectMiddleware({ code, url }) {
  const permanent = { 301: true, 308: true, 302: false, 307: false }[code];
  if (permanent === undefined) return { error: `redirect code ${code} has no Traefik equivalent (301/302/307/308)` };
  // a path on the same host (`return 301 /photos/`): absolute with the scheme and host of the request, as nginx sends it
  if (/^\/[^$\s]*$/.test(url)) return { def: { regex: '^(https?)://([^/]+)(.*)$', replacement: `\${1}://\${2}${url}`, permanent } };
  const m = /^(\$scheme|https?):\/\/([^/$]+)(\/[^$]*)?(\$request_uri)?$/.exec(url);
  if (!m) return { error: `redirect target \`${url}\` not translated (variables other than $scheme/$request_uri)` };
  const scheme = m[1] === '$scheme' ? '${1}' : m[1];
  // nginx appends $request_uri (path + query, with its leading "/") to whatever precedes it, so does ${2}
  return { def: { regex: '^(https?)://[^/]+(.*)$', replacement: `${scheme}://${m[2]}${m[3] ?? ''}${m[4] ? '${2}' : ''}`, permanent } };
}

// ---------------------------------------------------------------- output

function yamlScalar(v) {
  if (typeof v === 'boolean' || typeof v === 'number') return String(v);
  return JSON.stringify(v); // a JSON string is a valid YAML double-quoted string
}
export function toYaml(v, indent = 0) {
  const pad = ' '.repeat(indent);
  if (Array.isArray(v)) {
    if (v.every((x) => typeof x !== 'object')) return `[${v.map(yamlScalar).join(', ')}]`;
    return v.map((x) => `\n${pad}- ${toYaml(x, indent + 2).replace(/^\n\s*/, '')}`).join('');
  }
  if (v && typeof v === 'object') {
    const keys = Object.keys(v);
    if (!keys.length) return '{}';
    return keys.map((k) => {
      const key = /^[A-Za-z0-9_.-]+$/.test(k) ? k : JSON.stringify(k);
      const val = v[k];
      if (val && typeof val === 'object' && !(Array.isArray(val) && val.every((x) => typeof x !== 'object'))) {
        const inner = toYaml(val, indent + 2);
        return `\n${pad}${key}:${inner.startsWith('\n') ? inner : ` ${inner}`}`;
      }
      return `\n${pad}${key}: ${toYaml(val, indent + 2)}`;
    }).join('');
  }
  return yamlScalar(v);
}

/** Drop empty sections (http.serversTransports, tcp, tls.certificates, …); never touches the definitions inside them (tls: {} on a router matters). */
function prune(o) {
  const out = {};
  for (const [section, parts] of Object.entries(o)) {
    const kept = Object.fromEntries(Object.entries(parts).filter(([, v]) => (Array.isArray(v) ? v.length : Object.keys(v).length)));
    if (Object.keys(kept).length) out[section] = kept;
  }
  return out;
}
const sortKeys = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true })));

function reportMd({ R }, o, counts) {
  const L = [];
  L.push('# NPM → Traefik conversion report', '');
  L.push(`Generated by backend/ops/traefik/npm-to-traefik.mjs on ${new Date().toISOString().slice(0, 16)}Z from \`${o.in}\`; output \`${o.out ?? '(json)'}\`.`);
  L.push(`Hosts: ${counts.proxy} proxy, ${counts.redirect} redirection, ${counts.dead} 404, ${counts.stream} streams; ${R.skipped.length} skipped as GlucareHub; **${R.todos.length} TODO**.`, '');
  L.push('## TODO – resolve before switching the router', '');
  if (!R.todos.length) L.push('None.');
  for (const t of R.todos) L.push(`- **${t.who}**: ${t.s}`);
  L.push('', '## Actions', '', '### Docker networks the edge must join', '');
  if (!R.networks.size) L.push('None: every upstream is an address.');
  else {
    L.push('Upstreams given as container names. On the NAS, for each name: `docker inspect <name> --format \'{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}\'`, then add those networks to the `edge` service in `docker-compose.traefik-only.local.yml` (runbook, step 1.8).', '');
    for (const [h, users] of [...R.networks.entries()].sort()) L.push(`- \`${h}\` (used by: ${[...new Set(users)].join('; ')})`);
  }
  L.push('', '### Certificates to place in EDGE_CERT_DIR', '');
  const certs = [...R.certs.values()];
  if (!certs.length) L.push('None.');
  for (const c of certs) {
    if (c.cert) L.push(`- \`${c.name}\` – ${c.kind}: \`docker cp -L <npm container>:${c.cert} certs/${c.name}.pem\` and \`docker cp -L <npm container>:${c.key} certs/${c.name}.key\` (chmod 600 the key). NPM no longer renews it once stopped: move the host to \`le\`/\`cf\` before it expires (runbook, section 8).`);
    else L.push(`- \`${c.name}\` – ${c.kind}: put \`${c.name}.pem\` and \`${c.name}.key\` into EDGE_CERT_DIR.`);
  }
  if (R.usersFiles.size) {
    L.push('', '### Access lists (htpasswd) to copy into the edge', '', 'Basic auth reads these files in the edge container (`usersFile`). On the NAS, with `EDGE_CERT_DIR` mounted at `/certs` (runbook, step 1.3); never into git:', '');
    for (const [id, f] of R.usersFiles) L.push(`- \`${id}\`: \`mkdir -p <EDGE_CERT_DIR>/${f.to.replace(/^\/certs\//, '').replace(/\/[^/]+$/, '')} && docker cp <npm container>:${f.from} <EDGE_CERT_DIR>/${f.to.replace(/^\/certs\//, '')} && chmod 600 <EDGE_CERT_DIR>/${f.to.replace(/^\/certs\//, '')}\` (container path \`${f.to}\`)`);
    L.push('', 'Then `sudo chown -R 0:0 <EDGE_CERT_DIR>`: Traefik (root without CAP_DAC_OVERRIDE) reads a 600 file only as its owner.');
  }
  L.push('', '### File permissions', '', R.inlineHashes
    ? 'The YAML contains password hashes (no `--users-file-dir`): it was written with mode 600. Traefik runs as root without CAP_DAC_OVERRIDE, so on the NAS the file must be owned by root: `sudo chown 0:0 traefik/dynamic/20-npm-migrated.yml` (then check both Traefik logs for `permission denied`). Better: convert again with `--users-file-dir`.'
    : 'No secrets in the YAML: keep it at mode 644 in `traefik/dynamic` (Traefik runs as root without CAP_DAC_OVERRIDE and reads files of the NAS user only through "others"). After copying, check both Traefik logs for `permission denied`.');
  L.push('', '### Streams: entrypoints and ports (static configuration, by hand)', '');
  if (!R.entrypoints.length) L.push('None.');
  else {
    L.push('Add to `traefik-only/traefik.yml` under `entryPoints:` and publish the ports in `docker-compose.traefik-only.local.yml` (`ports:` of `edge`), then forward them on the router:', '', '```yaml');
    for (const e of R.entrypoints) L.push(`  ${e.name}:`, `    address: ":${e.port}${e.proto === 'udp' ? '/udp' : ''}"`);
    L.push('```', '', '```yaml');
    for (const e of R.entrypoints) L.push(`      - "\${EDGE_BIND:-127.0.0.1}:${e.port}:${e.port}${e.proto === 'udp' ? '/udp' : ''}"`);
    L.push('```');
  }
  L.push('', '## Hosts', '', '| Source | Names | Kind | Upstream / target | Entrypoints | TLS | Middlewares | Notes |', '|---|---|---|---|---|---|---|---|');
  for (const h of R.hosts) L.push(`| ${h.src} | ${h.names.join(' ')} | ${h.kind}${h.todos.length ? ' (TODO)' : ''} | ${h.upstream} | ${h.entrypoints.join(', ') || '-'} | ${h.tls} | ${h.middlewares.join(', ') || '-'} | ${h.notes.join('; ') || '-'} |`);
  L.push('', '## Skipped: GlucareHub (served by 10-platform.yml and the orchestrator\'s ns-<sub>.yml)', '');
  if (!R.skipped.length) L.push('None.');
  for (const s of R.skipped) {
    L.push(`- ${s.src}: ${s.names.join(' ')} → ${s.upstream}`);
    const hs = Object.entries(s.responseHeaders ?? {});
    if (hs.length) L.push(`  - NPM response headers: ${hs.map(([k, v]) => `\`${k}: ${v}\``).join(', ')}`);
    if (s.locations?.length) L.push(`  - NPM locations: ${s.locations.map((x) => `\`${x}\``).join(', ')}`);
    for (const x of s.npmOnly ?? []) L.push(`  - NPM rule: ${x}`);
  }
  if (R.skipped.length) L.push('', 'Compare these with what the edge does for GlucareHub (gh-protect, PLATFORM_NOINDEX, the instance middlewares): the converter does not.');
  if (R.notes.length) L.push('', '## Notes', '', ...R.notes.map((n) => `- ${n}`));
  L.push('', 'Not translated for any host: NPM "block exploits" and asset caching (no Traefik equivalent without plugins). Upstreams get the client in X-Forwarded-For from Traefik (for hosts behind Cloudflare the Cloudflare chain) and no X-Real-Ip / X-Forwarded-Host (npm-edge-headers: a visitor could send them through Cloudflare).', '');
  return L.join('\n');
}

/** Expected answer per host: a `case` pattern for the status and, for redirects, the start of Location. Nothing else passes (400, 403, 500 …). */
function expectation(c, scheme) {
  const target = (r) => r.url.replace(/^\$scheme/, scheme).replace(/\$request_uri$/, '');
  if (scheme === 'http' && c.forceSsl) return { codes: '301|308', loc: `https://${c.host}`, text: '301 to https' };
  if (c.kind === 'redirect' && c.redirect) return { codes: '301|302|307|308', loc: target(c.redirect), text: `${c.redirect.code} to ${target(c.redirect)}` };
  if (c.auth) return { codes: '401', loc: '', text: '401 without a password' };
  if (c.allowOnly) return { codes: '2??|3??|403', loc: '', text: 'the application, 403 if this computer is not on the access list' };
  return { codes: '2??|3??', loc: '', text: 'the application (2xx/3xx)' };
}

function checksSh({ R }) {
  const L = ['#!/bin/sh', '# Generated by npm-to-traefik.mjs: every migrated host through the edge, BEFORE the router is switched (runbook, step 3.2).',
    '# Run on a computer in the LAN:  EDGE=<address of the edge> sh checks.sh   (HTTPS_PORT / HTTP_PORT default 18443 / 18081; own LAN address: 443 / 80)',
    '# chk: the status (and Location) must be the expected one – anything else is FAIL (also 400/403/500: e.g. an application that trusts only NPM).',
    '# cert: the certificate must be trusted WITHOUT -k (Let\'s Encrypt; never "TRAEFIK DEFAULT CERT") or, for origin certificates, issued by Cloudflare.',
    'EDGE="${EDGE:?set EDGE=<address of the edge>}"; HTTPS_PORT="${HTTPS_PORT:-18443}"; HTTP_PORT="${HTTP_PORT:-18081}"; fail=0',
    'chk() { # host scheme port codes(case pattern) [Location prefix] [text]',
    '  out=$(curl -sk -o /dev/null --max-time 15 -w \'%{http_code} %{redirect_url}\' --resolve "$1:$3:$EDGE" "$2://$1:$3/")',
    '  code=${out%% *}; loc=${out#* }; ok=0',
    '  eval "case \\"\\$code\\" in $4) ok=1 ;; esac"',
    '  if [ "$ok" = 1 ] && [ -n "$5" ]; then case "$loc" in "$5"*) ;; *) ok=0 ;; esac; fi',
    '  if [ "$ok" = 1 ]; then echo "ok   $2://$1 -> $out"; else echo "FAIL $2://$1 -> $out (expected $6)"; fail=1; fi',
    '}',
    'issuer() { openssl s_client -connect "$EDGE:$2" -servername "$1" </dev/null 2>/dev/null | openssl x509 -noout -issuer 2>/dev/null; }',
    'cert() { # host port trusted|origin|file',
    '  iss=$(issuer "$1" "$2")',
    '  case "$iss" in *"TRAEFIK DEFAULT CERT"*|"") echo "FAIL cert $1 -> ${iss:-no certificate} (STOP: no certificate for this host yet)"; fail=1; return ;; esac',
    '  case "$3" in',
    '    trusted) if curl -s -o /dev/null --max-time 15 --resolve "$1:$2:$EDGE" "https://$1:$2/"; then echo "ok   cert $1 -> $iss"; else echo "FAIL cert $1 -> not trusted without -k ($iss)"; fail=1; fi ;;',
    '    origin) case "$iss" in *CloudFlare*|*Cloudflare*) echo "ok   cert $1 -> $iss (origin certificate: trusted by Cloudflare only)" ;; *) echo "FAIL cert $1 -> $iss (expected a Cloudflare origin certificate)"; fail=1 ;; esac ;;',
    '    *) echo "ok   cert $1 -> $iss (certificate file: check the issuer yourself)" ;;',
    '  esac',
    '}'];
  for (const c of R.checks) {
    for (const scheme of ['https', 'http']) {
      if (!c[scheme]) continue;
      const e = expectation(c, scheme);
      L.push(`chk ${c.host} ${scheme} "$${scheme === 'https' ? 'HTTPS_PORT' : 'HTTP_PORT'}" ${JSON.stringify(e.codes)} ${JSON.stringify(e.loc)} ${JSON.stringify(e.text)}`);
    }
    if (c.https && c.tlsCheck) L.push(`cert ${c.host} "$HTTPS_PORT" ${c.tlsCheck}`);
  }
  const ws = R.checks.filter((c) => c.websocket && c.https).map((c) => c.host);
  if (ws.length) L.push(`# websockets (manual): open the application of ${ws.join(', ')} in a browser with the hosts file pointing to the edge, or after the switch`);
  L.push('exit "$fail"', '');
  return L.join('\n');
}

function main() {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) {
    process.stderr.write(`${e.message === 'help' ? '' : `npm-to-traefik: ${e.message}\n`}usage: node npm-to-traefik.mjs --in <export dir> --out <file.yml> [--report <file.md>] [--checks <file.sh>] [--tls-default npm|le|cf|cf-wildcard|file:<name>|origin:<name>] [--tls <host-or-suffix>=<mode>]... [--skip-host <host>|~<regex>]... [--skip-upstream <regex>] [--cert-dir /certs] [--edge-ip <LAN IP>] [--json]\n`);
    process.exit(2);
  }
  let res;
  try { res = convert(o); } catch (e) { process.stderr.write(`npm-to-traefik: ${e.message}\n`); process.exit(2); }
  const { out, R } = res;
  out.http.routers = sortKeys(out.http.routers); out.http.services = sortKeys(out.http.services); out.http.middlewares = sortKeys(out.http.middlewares);
  const cfg = prune(out);
  const counts = { proxy: R.hosts.filter((h) => h.kind === 'proxy').length, redirect: R.hosts.filter((h) => h.kind === 'redirect').length, dead: R.hosts.filter((h) => h.kind === 'dead').length, stream: R.hosts.filter((h) => h.kind === 'stream').length };
  if (o.json) {
    process.stdout.write(`${JSON.stringify({ config: cfg, todos: R.todos, notes: R.notes, hosts: R.hosts, skipped: R.skipped, networks: Object.fromEntries(R.networks), certs: [...R.certs.values()], entrypoints: R.entrypoints, checks: R.checks, counts }, null, 2)}\n`);
  }
  if (o.out) {
    const header = [`# Hosts migrated from Nginx Proxy Manager by backend/ops/traefik/npm-to-traefik.mjs on ${new Date().toISOString().slice(0, 16)}Z.`,
      R.inlineHashes
        ? '# Review the conversion report (TODO list) before using it. Contains password hashes of NPM access lists: keep it on the server, never in git; owner root, mode 600 (report).'
        : '# Review the conversion report (TODO list) before using it. No secrets (access lists are read from usersFile): mode 644, readable by Traefik.',
      '# Go template guard: only the edge (PLATFORM_DOMAIN set) loads it; the NPM-era Traefik reading the same directory gets nothing.',
      '{{- if env "PLATFORM_DOMAIN" }}'];
    writeFileSync(o.out, `${header.join('\n')}${Object.keys(cfg).length ? toYaml(cfg) : '\n{}'}\n{{- end }}\n`);
    // Traefik runs as root WITHOUT CAP_DAC_OVERRIDE (cap_drop ALL): it reads a file of the NAS user only if "others" may read it. A 600 file of
    // the user = no file provider at all (no routers, and the NPM-era Traefik reading the same directory loses the instances too).
    chmodSync(o.out, R.inlineHashes ? 0o600 : 0o644);
  }
  if (o.report) writeFileSync(o.report, reportMd(res, o, counts));
  if (o.checks) writeFileSync(o.checks, checksSh(res), { mode: 0o755 });
  if (!o.json) process.stdout.write(`npm-to-traefik: ${counts.proxy} proxy, ${counts.redirect} redirection, ${counts.dead} 404, ${counts.stream} streams; ${R.skipped.length} skipped (GlucareHub); ${R.todos.length} TODO${o.report ? ` – see ${o.report}` : ''}\n`);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('npm-to-traefik.mjs')) main();
