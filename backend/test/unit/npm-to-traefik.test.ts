import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

/*
 * backend/ops/traefik/npm-to-traefik.mjs on a fictional Nginx Proxy Manager export (files written the way NPM's templates write them, plus
 * hand-written entries like deploy/staging/npm-glucohost.conf). No data of the owner: every name, address and hash below is made up.
 */

const SCRIPT = fileURLToPath(new URL('../../ops/traefik/npm-to-traefik.mjs', import.meta.url));
const FAKE_APR1 = 'alice:$apr1$abcdefgh$oGtPEaL9FwUeidFLumMRB1';
const FAKE_BCRYPT = 'bob:$2y$05$abcdefghijklmnopqrstuuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0';

const PROXY_LE = `# ------------------------------------------------------------
# app.home.test, www.home.test
# ------------------------------------------------------------

map $scheme $hsts_header {
    https   "max-age=63072000; includeSubDomains; preload";
}

server {
  set $forward_scheme http;
  set $server         "192.168.1.20";
  set $port           8080;

  listen 80;
listen [::]:80;

  listen 443 ssl;
listen [::]:443 ssl;

  server_name app.home.test www.home.test;

  http2 on;

  # Let's Encrypt SSL
  include conf.d/include/letsencrypt-acme-challenge.conf;
  include conf.d/include/ssl-cache.conf;
  include conf.d/include/ssl-ciphers.conf;
  ssl_certificate /etc/letsencrypt/live/npm-1/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/npm-1/privkey.pem;

  # Block Exploits
  include conf.d/include/block-exploits.conf;

  # HSTS (ngx_http_headers_module is required) (63072000 seconds = 2 years)
  add_header Strict-Transport-Security $hsts_header always;

    # Force SSL
    include conf.d/include/force-ssl.conf;

proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection $http_connection;
proxy_http_version 1.1;

  access_log /data/logs/proxy-host-1_access.log proxy;
  error_log /data/logs/proxy-host-1_error.log warn;

  location /api/ {
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Scheme $scheme;
    proxy_set_header X-Forwarded-Proto  $scheme;
    proxy_set_header X-Forwarded-For    $remote_addr;
    proxy_set_header X-Real-IP          $remote_addr;
    proxy_pass       http://192.168.1.21:9000/v2/;
  }

  location / {
  add_header Strict-Transport-Security $hsts_header always;

    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $http_connection;
    proxy_http_version 1.1;

    # Proxy!
    include conf.d/include/proxy.conf;
  }

  # Custom
  include /data/nginx/custom/server_proxy[.]conf;
}
`;

const PROXY_ACCESS = `server {
  set $forward_scheme https;
  set $server         "nextcloud";
  set $port           443;
  listen 80;
  listen 443 ssl;
  server_name cloud.home.test;
  # Custom SSL
  ssl_certificate /data/custom_ssl/npm-3/fullchain.pem;
  ssl_certificate_key /data/custom_ssl/npm-3/privkey.pem;
  access_log /data/logs/proxy-host-2_access.log proxy;
  location / {
    # Authorization
    auth_basic            "Authorization required";
    auth_basic_user_file  /data/access/7;
    proxy_set_header Authorization "";
    # Access Rules: 1 total
    allow 192.168.1.0/24;
    deny all;
    # Access checks must...
    satisfy any;
    include conf.d/include/proxy.conf;
  }
}
`;

const PROXY_PLAIN_ADVANCED = `server {
  set $forward_scheme http;
  set $server         "192.168.68.140";
  set $port           8123;
  listen 80;
  server_name ha.home.test;
  client_max_body_size 0;
  sub_filter 'http://' 'https://';
  add_header X-Frame-Options "SAMEORIGIN";
  location / {
    include conf.d/include/proxy.conf;
  }
}
`;

const PROXY_LOOPBACK = `server {
  set $forward_scheme http;
  set $server         "127.0.0.1";
  set $port           81;
  listen 80;
  server_name npm.home.test;
  location / { include conf.d/include/proxy.conf; }
}
`;

// hand-written GlucareHub entries (like deploy/staging/npm-glucohost.conf and the "-gh" regex host of TEST-MODE-QNAP.md 4.2)
const GLUCAREHUB = `server {
  listen 80;
  server_name panel.glucarehub.test;
  location / { return 301 https://$host$request_uri; }
}
server {
  listen 443 ssl;
  server_name panel.glucarehub.test;
  ssl_certificate /etc/letsencrypt/live/glucohost-staging/fullchain.pem;
  set_real_ip_from 173.245.48.0/20;
  real_ip_header CF-Connecting-IP;
  add_header Strict-Transport-Security "max-age=31536000" always;
  resolver 127.0.0.11 valid=10s;
  set $gh_upstream http://glucohost-staging-web-1:80;
  location / {
    proxy_pass $gh_upstream;
    proxy_set_header Host $host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $http_connection;
  }
}
server {
  listen 443 ssl;
  server_name ~^[a-z0-9-]+-gh\\.glucarehub\\.test$;
  ssl_certificate /etc/letsencrypt/live/glucohost-staging/fullchain.pem;
  location / { proxy_pass http://glucohost-staging-traefik-1:80; }
}
`;

const WILDCARD = `server {
  set $forward_scheme http;
  set $server         "192.168.1.40";
  set $port           3000;
  listen 80;
  listen 443 ssl;
  server_name *.lab.home.test;
  ssl_certificate /etc/letsencrypt/live/npm-5/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/npm-5/privkey.pem;
  include conf.d/include/force-ssl.conf;
  location / { include conf.d/include/proxy.conf; }
}
`;

const REDIRECT_KEEP_PATH = `server {
  listen 80;
  listen 443 ssl;
  server_name old.home.test;
  ssl_certificate /etc/letsencrypt/live/npm-2/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/npm-2/privkey.pem;
    include conf.d/include/force-ssl.conf;
  access_log /data/logs/redirection-host-1_access.log standard;
  location / {
    return 301 $scheme://app.home.test$request_uri;
  }
}
`;
const REDIRECT_PLAIN = `server {
  listen 80;
  server_name short.home.test;
  location / {
    return 302 https://example.org;
  }
}
`;
const REDIRECT_303 = `server {
  listen 80;
  server_name odd.home.test;
  location / { return 303 https://example.org$request_uri; }
}
`;
const DEAD = `server {
  listen 80;
  server_name gone.home.test;
  location / { return 404; }
}
`;
const STREAM = `# 2222 TCP: 1 UDP: 1
server {
  listen 2222;
  listen [::]:2222;
  proxy_pass 192.168.1.30:22;
  include /data/nginx/custom/server_stream[.]conf;
  include /data/nginx/custom/server_stream_tcp[.]conf;
}
server {
  listen 2222 udp;
  listen [::]:2222 udp;
  proxy_pass 192.168.1.30:22;
  include /data/nginx/custom/server_stream[.]conf;
  include /data/nginx/custom/server_stream_udp[.]conf;
}
`;

let dirs: string[] = [];
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });

function exportDir(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'gh-npm-export-'));
  dirs.push(root);
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), body);
  }
  return root;
}

const FULL = {
  'nginx/proxy_host/1.conf': PROXY_LE,
  'nginx/proxy_host/2.conf': PROXY_ACCESS,
  'nginx/proxy_host/3.conf': PROXY_PLAIN_ADVANCED,
  'nginx/proxy_host/4.conf': PROXY_LOOPBACK,
  'nginx/proxy_host/5.conf': GLUCAREHUB,
  'nginx/proxy_host/6.conf': WILDCARD,
  'nginx/proxy_host/7.conf.err': 'server { broken',
  'nginx/redirection_host/1.conf': REDIRECT_KEEP_PATH,
  'nginx/redirection_host/2.conf': REDIRECT_PLAIN,
  'nginx/redirection_host/3.conf': REDIRECT_303,
  'nginx/dead_host/1.conf': DEAD,
  'nginx/stream/1.conf': STREAM,
  'nginx/custom/server_proxy.conf': 'more_set_headers "X-Test: 1";\n',
  'nginx/custom/http.conf': '# nothing\n',
  'access/7': `${FAKE_APR1}\n${FAKE_BCRYPT}\n`,
};

function run(root: string, args: string[] = []) {
  const r = spawnSync(process.execPath, [SCRIPT, '--in', root, '--json', '--edge-ip', '192.168.68.140', ...args], { encoding: 'utf8', timeout: 30_000 });
  return { code: r.status, out: r.stdout, err: r.stderr, json: r.status === 0 ? JSON.parse(r.stdout) : null };
}
const todosOf = (j: any, who: string) => j.todos.filter((t: any) => t.who === who).map((t: any) => t.s).join('\n');

describe('npm-to-traefik: proxy hosts', () => {
  it('NPM template host: two names, force SSL, HSTS from the map, websocket, block exploits, custom location with a path, NPM Let\'s Encrypt certificate', () => {
    const { json: j } = run(exportDir(FULL));
    const r = j.config.http.routers;
    expect(r['npm-proxy-1']).toEqual({ rule: 'Host(`app.home.test`) || Host(`www.home.test`)', service: 'npm-proxy-1', entryPoints: ['web'], middlewares: ['npm-edge-headers', 'npm-proxy-1-headers'], tls: {} });
    // visitor-sent X-Real-Ip / X-Forwarded-Host never reach a migrated upstream (Traefik keeps them from trusted Cloudflare addresses)
    expect(j.config.http.middlewares['npm-edge-headers']).toEqual({ headers: { customRequestHeaders: { 'X-Real-Ip': '', 'X-Forwarded-Host': '' } } });
    expect(r['npm-proxy-1-http']).toEqual({ rule: 'Host(`app.home.test`) || Host(`www.home.test`)', service: 'noop@internal', entryPoints: ['http'], middlewares: ['npm-redirect-https'] });
    expect(j.config.http.middlewares['npm-proxy-1-headers']).toEqual({ headers: { stsSeconds: 63072000, stsIncludeSubdomains: true, stsPreload: true } });
    expect(j.config.http.middlewares['npm-redirect-https']).toEqual({ redirectScheme: { scheme: 'https', permanent: true } });
    expect(j.config.http.services['npm-proxy-1']).toEqual({ loadBalancer: { servers: [{ url: 'http://192.168.1.20:8080' }] } });
    // custom location /api/ → upstream /v2/: prefix replaced as nginx does
    expect(r['npm-proxy-1-loc1']).toMatchObject({ rule: '(Host(`app.home.test`) || Host(`www.home.test`)) && PathPrefix(`/api/`)', service: 'npm-proxy-1-loc1', entryPoints: ['web'] });
    expect(r['npm-proxy-1-loc1'].middlewares).toEqual(['npm-edge-headers', 'npm-proxy-1-headers', 'npm-proxy-1-loc1-path']);
    expect(j.config.http.middlewares['npm-proxy-1-loc1-path']).toEqual({ replacePathRegex: { regex: '^/api/(.*)', replacement: '/v2/$1' } });
    expect(j.config.http.services['npm-proxy-1-loc1']).toEqual({ loadBalancer: { servers: [{ url: 'http://192.168.1.21:9000' }] } });
    const h = j.hosts.find((x: any) => x.src === 'proxy_host/1.conf');
    expect(h.tls).toMatch(/file npm-le-npm-1/);
    expect(h.notes.join(' ')).toMatch(/block exploits/);
    expect(h.notes.join(' ')).toMatch(/websockets: Traefik passes them natively/);
    expect(j.config.tls.certificates).toContainEqual({ certFile: '/certs/npm-le-npm-1.pem', keyFile: '/certs/npm-le-npm-1.key' });
    expect(j.certs).toContainEqual({ name: 'npm-le-npm-1', cert: '/etc/letsencrypt/live/npm-1/fullchain.pem', key: '/etc/letsencrypt/live/npm-1/privkey.pem', kind: "Let's Encrypt (NPM)" });
    expect(todosOf(j, 'app.home.test, www.home.test')).toBe('');
  });

  it('access list: htpasswd hashes → basicAuth (Authorization removed), allow → ipAllowList, "satisfy any" → TODO (stricter AND); https upstream container', () => {
    const { json: j } = run(exportDir(FULL));
    const r = j.config.http.routers;
    expect(r['npm-proxy-2'].middlewares).toEqual(['npm-edge-headers', 'npm-proxy-2-allow', 'npm-proxy-2-auth']);
    expect(r['npm-proxy-2-http'].middlewares).toEqual(['npm-edge-headers', 'npm-proxy-2-allow', 'npm-proxy-2-auth']); // plain :80 kept (no force SSL in NPM)
    expect(j.config.http.middlewares['npm-proxy-2-allow']).toEqual({ ipAllowList: { sourceRange: ['192.168.1.0/24'] } });
    expect(j.config.http.middlewares['npm-proxy-2-auth']).toEqual({ basicAuth: { users: [FAKE_APR1, FAKE_BCRYPT], realm: 'Authorization required', removeHeader: true } });
    expect(todosOf(j, 'cloud.home.test')).toMatch(/satisfy any.*stricter/);
    expect(j.config.http.services['npm-proxy-2']).toEqual({ loadBalancer: { servers: [{ url: 'https://nextcloud:443' }], serversTransport: 'npm-upstream-no-verify' } });
    expect(j.config.http.serversTransports['npm-upstream-no-verify']).toEqual({ insecureSkipVerify: true });
    expect(j.networks).toEqual({ nextcloud: ['cloud.home.test'] });
    expect(j.config.tls.certificates).toContainEqual({ certFile: '/certs/npm-custom-npm-3.pem', keyFile: '/certs/npm-custom-npm-3.key' });
    // no cloudflare-only on a migrated host, ever
    expect(JSON.stringify(j.config)).not.toMatch(/cloudflare-only|gh-protect/);
  });

  it('plain HTTP host on the NAS itself: :80 only, custom response header kept; advanced config → TODO, timeouts/body size → notes', () => {
    const { json: j } = run(exportDir(FULL));
    const r = j.config.http.routers;
    expect(r['npm-proxy-3']).toBeUndefined();
    expect(r['npm-proxy-3-http']).toEqual({ rule: 'Host(`ha.home.test`)', service: 'npm-proxy-3', entryPoints: ['http'], middlewares: ['npm-edge-headers', 'npm-proxy-3-headers'] });
    expect(j.config.http.middlewares['npm-proxy-3-headers']).toEqual({ headers: { customResponseHeaders: { 'X-Frame-Options': 'SAMEORIGIN' } } });
    const h = j.hosts.find((x: any) => x.src === 'proxy_host/3.conf');
    expect(h.notes.join(' ')).toMatch(/upstream is the NAS itself \(192\.168\.68\.140:8123\)/);
    expect(h.notes.join(' ')).toMatch(/client_max_body_size is not copied/);
    expect(todosOf(j, 'ha.home.test')).toMatch(/directive not translated: `sub_filter http:\/\/ https:\/\/`.*proxy_host\/3\.conf:8/);
  });

  it('loopback upstream (NPM\'s own 127.0.0.1) is not migrated: TODO, no router, no service', () => {
    const { json: j } = run(exportDir(FULL));
    expect(Object.keys(j.config.http.routers).filter((k) => k.startsWith('npm-proxy-4'))).toEqual([]);
    expect(todosOf(j, 'npm.home.test')).toMatch(/127\.0\.0\.1:81 is NPM's own loopback.*not migrated/);
  });

  it('GlucareHub entries (upstream glucohost-staging-*) are skipped, hand-written :80 redirect + :443 pair and regex names included', () => {
    const { json: j } = run(exportDir(FULL));
    expect(j.skipped.map((s: any) => [s.names.join(' '), s.upstream])).toEqual([
      ['panel.glucarehub.test', 'glucohost-staging-web-1:80'],
      ['~^[a-z0-9-]+-gh\\.glucarehub\\.test$', 'glucohost-staging-traefik-1:80'],
    ]);
    expect(JSON.stringify(j.config)).not.toMatch(/glucarehub|glucohost-staging/);
    // --skip-host works for names as well
    const { json: k } = run(exportDir(FULL), ['--skip-host', 'cloud.home.test', '--skip-host', '~^ha\\.']);
    expect(k.skipped.map((s: any) => s.names[0])).toEqual(expect.arrayContaining(['cloud.home.test', 'ha.home.test']));
  });

  it('wildcard names → HostRegexp; a broken .err file → TODO; custom snippets → TODO', () => {
    const { json: j } = run(exportDir(FULL));
    expect(j.config.http.routers['npm-proxy-6'].rule).toBe('HostRegexp(`^[^.]+\\.lab\\.home\\.test$`)');
    expect(todosOf(j, 'proxy_host/7.conf.err')).toMatch(/broken \(\.err\)/);
    expect(todosOf(j, 'custom/server_proxy.conf')).toMatch(/custom nginx snippet/);
    expect(todosOf(j, 'custom/http.conf')).toBe('');
  });
});

// Pattern of a real NPM host with an access list on "/" and a public exact location (auth_basic off), both without "Pass Auth to Host"
// (`proxy_set_header Authorization ""`), plus a path redirect and the timeouts of an upload host. Names, addresses and hashes made up.
const PROXY_DESK = `server {
  set $forward_scheme https;
  set $server         "192.168.1.40";
  set $port           3001;
  listen 80;
  listen 443 ssl;
  server_name desk.home.test;
http2 off;
  include conf.d/include/force-ssl.conf;
  ssl_certificate /etc/letsencrypt/live/npm-21/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/npm-21/privkey.pem;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection $http_connection;
proxy_http_version 1.1;
client_max_body_size 2g;
proxy_read_timeout 3600s;
send_timeout 3600s;
  location = /manifest.json {
    auth_basic off;
    proxy_set_header Authorization "";
    include conf.d/include/proxy.conf;
  }
  location /photos {
    return 301 /gallery/all%20photos;
  }
  location / {
    auth_basic "Desk";
    auth_basic_user_file /data/access/desk;
    proxy_set_header Authorization "";
    include conf.d/include/proxy.conf;
  }
}
`;
const PROXY_FIXED_AUTH = `server {
  set $forward_scheme http;
  set $server         "192.168.1.41";
  set $port           80;
  listen 80;
  server_name printer.home.test;
  location / {
    proxy_set_header Authorization "Basic c2VjcmV0OnNlY3JldA==";
    include conf.d/include/proxy.conf;
  }
}
`;
const HAND_WRITTEN_REGEX_80 = `geo $realip_remote_addr $from_cf { default 0; 173.245.48.0/20 1; }
server {
  listen 80;
  server_name panel.glucarehub.test ~^[a-z0-9-]+\\.glucarehub\\.test$;
  location / { return 301 https://$host$request_uri; }
}
server {
  listen 443 ssl;
  server_name panel.glucarehub.test;
  ssl_certificate /etc/letsencrypt/glucarehub/fullchain.pem;
  add_header Strict-Transport-Security "max-age=31536000" always;
  add_header X-Robots-Tag "noindex, nofollow" always;
  if ($from_cf = 0) { return 444; }
  set $gh_upstream http://glucohost-staging-web-1:80;
  location ^~ /s/ { access_log off; proxy_pass $gh_upstream; }
  location / { proxy_pass $gh_upstream; }
}
`;

describe('npm-to-traefik: access lists without "Pass Auth to Host", path redirects, hand-written GlucareHub files', () => {
  it('Authorization "" → removed (basicAuth removeHeader, or a header removal where auth is off); htpasswd as usersFile; the public exact location has no auth', () => {
    const { json: j } = run(exportDir({ 'nginx/proxy_host/21.conf': PROXY_DESK }), ['--users-file-dir', '/certs/access']);
    const r = j.config.http.routers, m = j.config.http.middlewares;
    expect(r['npm-proxy-21'].middlewares).toEqual(['npm-edge-headers', 'npm-proxy-21-auth']);
    expect(m['npm-proxy-21-auth']).toEqual({ basicAuth: { usersFile: '/certs/access/desk', realm: 'Desk', removeHeader: true } });
    expect(r['npm-proxy-21-http']).toMatchObject({ entryPoints: ['http'], middlewares: ['npm-redirect-https'], service: 'noop@internal' });
    expect(r['npm-proxy-21-loc1']).toMatchObject({ rule: '(Host(`desk.home.test`)) && Path(`/manifest.json`)', entryPoints: ['web'], middlewares: ['npm-edge-headers', 'npm-proxy-21-loc1-headers'], tls: {} });
    expect(m['npm-proxy-21-loc1-headers']).toEqual({ headers: { customRequestHeaders: { Authorization: '' } } });
    // `http2 off` in NPM → HTTP/1.1 only for every router of this host (TLS options are chosen per SNI)
    for (const k of ['npm-proxy-21', 'npm-proxy-21-loc1', 'npm-proxy-21-loc2']) expect(r[k].tls, k).toEqual({ options: 'npm-http1' });
    expect(j.config.tls.options).toEqual({ 'npm-http1': { minVersion: 'VersionTLS12', alpnProtocols: ['http/1.1'] } });
    expect(j.config.http.services['npm-proxy-21']).toEqual({ loadBalancer: { servers: [{ url: 'https://192.168.1.40:3001' }], serversTransport: 'npm-upstream-no-verify' } });
    // no hashes read or written: the human copies /data/access/desk on the NAS (report)
    expect(JSON.stringify(j.config)).not.toMatch(/\$apr1\$|users"/);
    expect(j.checks.find((c: any) => c.host === 'desk.home.test')).toMatchObject({ https: true, forceSsl: true, auth: true, websocket: true });
    // timeouts and body size are notes (Traefik: readTimeout of the entrypoint), not TODO
    expect(todosOf(j, 'desk.home.test')).toBe('');
    expect(j.hosts[0].notes.join(' ')).toMatch(/without a time limit/);
    // the report tells the human what to copy on the NAS
    const root = exportDir({ 'nginx/proxy_host/21.conf': PROXY_DESK }), rep = join(root, 'r.md'), out = join(root, 'o.yml');
    expect(spawnSync(process.execPath, [SCRIPT, '--in', root, '--out', out, '--report', rep, '--users-file-dir', '/certs/access'], { encoding: 'utf8' }).status).toBe(0);
    expect(readFileSync(rep, 'utf8')).toContain('`desk`: `mkdir -p <EDGE_CERT_DIR>/access && docker cp <npm container>:/data/access/desk <EDGE_CERT_DIR>/access/desk && chmod 600 <EDGE_CERT_DIR>/access/desk` (container path `/certs/access/desk`)');
    expect(readFileSync(out, 'utf8')).toContain('usersFile: "/certs/access/desk"');
    // QA N4 r3 B1: no secrets in the file → 644, readable by Traefik (root without CAP_DAC_OVERRIDE), also when it existed with 600 before
    expect(statSync(out).mode & 0o777).toBe(0o644);
    chmodSync(out, 0o600);
    expect(spawnSync(process.execPath, [SCRIPT, '--in', root, '--out', out, '--users-file-dir', '/certs/access'], { encoding: 'utf8' }).status).toBe(0);
    expect(statSync(out).mode & 0o777).toBe(0o644);
    expect(readFileSync(rep, 'utf8')).toContain('sudo chown -R 0:0 <EDGE_CERT_DIR>');
    expect(readFileSync(rep, 'utf8')).toContain('keep it at mode 644');
    expect(spawnSync(process.execPath, [SCRIPT, '--in', root, '--json', '--users-file-dir', 'relative/dir'], { encoding: 'utf8' }).status).toBe(2);
  });

  it('location with `return 301 /path` → redirect router for that path (scheme and host kept), :80 still goes to https first', () => {
    const { json: j } = run(exportDir({ 'nginx/proxy_host/21.conf': PROXY_DESK }), ['--users-file-dir', '/certs/access']);
    const r = j.config.http.routers;
    expect(r['npm-proxy-21-loc2']).toEqual({ rule: '(Host(`desk.home.test`)) && PathPrefix(`/photos`)', service: 'noop@internal', entryPoints: ['web'], middlewares: ['npm-proxy-21-auth', 'npm-proxy-21-loc2-redirect'], tls: { options: 'npm-http1' } });
    expect(j.config.http.middlewares['npm-proxy-21-loc2-redirect']).toEqual({ redirectRegex: { regex: '^(https?)://([^/]+)(.*)$', replacement: '${1}://${2}/gallery/all%20photos', permanent: true } });
    expect(r['npm-proxy-21-loc2-http'].middlewares).toEqual(['npm-redirect-https']);
    // Go regexp semantics of the replacement, as Traefik applies it to the full request URL
    const re = /^(https?):\/\/([^/]+)(.*)$/;
    expect('https://desk.home.test/photos/x?y=1'.replace(re, '$1://$2/gallery/all%20photos')).toBe('https://desk.home.test/gallery/all%20photos');
  });

  it('Authorization with a fixed value → TODO without the value, nothing in the output', () => {
    const { json: j, out } = run(exportDir({ 'nginx/proxy_host/22.conf': PROXY_FIXED_AUTH }));
    expect(todosOf(j, 'printer.home.test')).toMatch(/proxy_set_header Authorization <value not shown>.*a fixed credential/);
    expect(out).not.toContain('c2VjcmV0');
    expect(j.config.http.routers['npm-proxy-22-http']).toEqual({ rule: 'Host(`printer.home.test`)', service: 'npm-proxy-22', entryPoints: ['http'], middlewares: ['npm-edge-headers'] });
  });

  it('without --users-file-dir a missing htpasswd file still keeps the host out', () => {
    const { json: j } = run(exportDir({ 'nginx/proxy_host/21.conf': PROXY_DESK }));
    expect(todosOf(j, 'desk.home.test')).toMatch(/htpasswd file \/data\/access\/desk is not in the export/);
    expect(Object.keys(j.config.http?.routers ?? {})).toEqual([]);
  });

  it('hand-written GlucareHub file: :80 block with a regex name = the catch-all redirect; geo/if/headers shown with the skipped host, no TODO', () => {
    const root = exportDir({ 'nginx/proxy_host/glucarehub.conf': HAND_WRITTEN_REGEX_80 });
    const { json: j } = run(root);
    expect(j.todos).toEqual([]);
    expect(JSON.stringify(j.config)).not.toMatch(/glucarehub|glucohost-staging/);
    expect(j.hosts).toEqual([expect.objectContaining({ kind: 'http→https', names: ['panel.glucarehub.test', '~^[a-z0-9-]+\\.glucarehub\\.test$'] })]);
    expect(j.skipped).toEqual([expect.objectContaining({
      names: ['panel.glucarehub.test'], upstream: 'glucohost-staging-web-1:80', locations: ['^~ /s/'],
      responseHeaders: { 'Strict-Transport-Security': 'max-age=31536000', 'X-Robots-Tag': 'noindex, nofollow' },
    })]);
    expect(j.skipped[0].npmOnly.join('\n')).toMatch(/if \(\$from_cf = 0\)[\s\S]*top-level `geo/);
    const rep = join(root, 'r.md');
    expect(spawnSync(process.execPath, [SCRIPT, '--in', root, '--out', join(root, 'o.yml'), '--report', rep], { encoding: 'utf8' }).status).toBe(0);
    expect(readFileSync(rep, 'utf8')).toMatch(/NPM response headers: `Strict-Transport-Security: max-age=31536000`, `X-Robots-Tag: noindex, nofollow`/);
  });
});

describe('npm-to-traefik: redirections, 404 hosts, streams', () => {
  it('redirection hosts: $scheme and $request_uri kept, 302 not permanent, 303 → TODO', () => {
    const { json: j } = run(exportDir(FULL));
    const m = j.config.http.middlewares;
    expect(m['npm-redirection-1-redirect']).toEqual({ redirectRegex: { regex: '^(https?)://[^/]+(.*)$', replacement: '${1}://app.home.test${2}', permanent: true } });
    expect(j.config.http.routers['npm-redirection-1']).toEqual({ rule: 'Host(`old.home.test`)', service: 'noop@internal', entryPoints: ['web'], middlewares: ['npm-redirection-1-redirect'], tls: {} });
    expect(j.config.http.routers['npm-redirection-1-http'].middlewares).toEqual(['npm-redirect-https']);
    expect(m['npm-redirection-2-redirect']).toEqual({ redirectRegex: { regex: '^(https?)://[^/]+(.*)$', replacement: 'https://example.org', permanent: false } });
    expect(j.config.http.routers['npm-redirection-2-http']).toEqual({ rule: 'Host(`short.home.test`)', service: 'noop@internal', entryPoints: ['http'], middlewares: ['npm-redirection-2-redirect'] });
    expect(todosOf(j, 'odd.home.test')).toMatch(/redirect code 303/);
    expect(j.counts).toEqual({ proxy: 5, redirect: 3, dead: 1, stream: 2 }); // hosts seen, TODO ones included (marked in the report)
  });

  it('404 host: nothing to route (Traefik answers 404 itself)', () => {
    const { json: j } = run(exportDir(FULL));
    expect(Object.keys(j.config.http.routers).some((k) => k.startsWith('npm-dead'))).toBe(false);
    expect(j.hosts.find((x: any) => x.src === 'dead_host/1.conf').kind).toBe('dead');
  });

  it('streams: TCP and UDP routers on their own entrypoints, listed for the static configuration', () => {
    const { json: j } = run(exportDir(FULL));
    expect(j.config.tcp.routers['npm-stream-1-tcp']).toEqual({ entryPoints: ['npm-tcp-2222'], rule: 'HostSNI(`*`)', service: 'npm-stream-1-tcp' });
    expect(j.config.tcp.services['npm-stream-1-tcp']).toEqual({ loadBalancer: { servers: [{ address: '192.168.1.30:22' }] } });
    expect(j.config.udp.routers['npm-stream-1-udp']).toEqual({ entryPoints: ['npm-udp-2222'], service: 'npm-stream-1-udp' });
    expect(j.entrypoints).toEqual([{ name: 'npm-tcp-2222', port: 2222, proto: 'tcp' }, { name: 'npm-udp-2222', port: 2222, proto: 'udp' }]);
  });
});

describe('npm-to-traefik: certificates per host', () => {
  it('--tls-default le: HTTP-01 resolver for single names; wildcard falls back to the NPM certificate with a TODO', () => {
    const { json: j } = run(exportDir(FULL), ['--tls-default', 'le']);
    expect(j.config.http.routers['npm-proxy-1'].tls).toEqual({ certResolver: 'le' });
    expect(j.config.http.routers['npm-proxy-6'].tls).toEqual({});
    expect(todosOf(j, '*.lab.home.test')).toMatch(/HTTP-01 cannot issue wildcard/);
    expect(j.config.tls.certificates).toEqual([{ certFile: '/certs/npm-le-npm-5.pem', keyFile: '/certs/npm-le-npm-5.key' }]);
  });
  it('--tls per suffix: cf, cf-wildcard with domains, origin certificate file; longest suffix wins', () => {
    const { json: j } = run(exportDir(FULL), ['--tls', 'home.test=cf', '--tls', 'lab.home.test=cf-wildcard', '--tls', 'cloud.home.test=origin:home-origin', '--cert-dir', '/c']);
    expect(j.config.http.routers['npm-proxy-1'].tls).toEqual({ certResolver: 'cf' });
    expect(j.config.http.routers['npm-proxy-6'].tls).toEqual({ certResolver: 'cf', domains: [{ main: 'lab.home.test', sans: ['*.lab.home.test'] }] });
    expect(j.config.http.routers['npm-proxy-2'].tls).toEqual({});
    expect(j.config.tls.certificates).toEqual([{ certFile: '/c/home-origin.pem', keyFile: '/c/home-origin.key' }]);
  });
  it('wrong usage: unknown TLS mode, missing --in, export without nginx/ → exit 2', () => {
    const root = exportDir(FULL);
    expect(spawnSync(process.execPath, [SCRIPT, '--in', root, '--json', '--tls-default', 'magic'], { encoding: 'utf8' }).status).toBe(2);
    expect(spawnSync(process.execPath, [SCRIPT, '--json'], { encoding: 'utf8' }).status).toBe(2);
    expect(spawnSync(process.execPath, [SCRIPT, '--in', exportDir({ 'other/x': '' }), '--out', join(root, 'x.yml')], { encoding: 'utf8' }).status).toBe(2);
  });
  it('an unparsable file is a TODO, not a crash; a missing htpasswd file keeps the host out', () => {
    const { json: j } = run(exportDir({ 'nginx/proxy_host/1.conf': 'server { listen 80; server_name a.home.test; location / {', 'nginx/proxy_host/2.conf': PROXY_ACCESS }));
    expect(todosOf(j, 'proxy_host/1.conf')).toMatch(/cannot parse/);
    expect(todosOf(j, 'cloud.home.test')).toMatch(/htpasswd file \/data\/access\/7 is not in the export.*not migrated/);
    expect(j.config.http?.routers ?? {}).toEqual({});
  });
});

describe('npm-to-traefik: the generated curl checks (run with stub curl/openssl)', () => {
  // stubs: curl prints "<code> <location>" from STUB_<host> (e.g. "200 ", "400 ", "301 https://x/"); without -k it fails for hosts in STUB_UNTRUSTED;
  // openssl prints the issuer from STUB_ISSUER_<host>
  function runChecks(script: string, env: Record<string, string>) {
    const dir = mkdtempSync(join(tmpdir(), 'gh-npm-chk-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'curl'), `#!/bin/sh
k=0; url=""; for a in "$@"; do case "$a" in -sk) k=1 ;; http*://*) url="$a" ;; esac; done
h=$(echo "$url" | sed -E 's#^https?://([^:/]+).*#\\1#' | tr '.-' '__')
case "$url" in
  https://*) if [ "$k" = 0 ]; then case " $STUB_UNTRUSTED " in *" $h "*) exit 60 ;; esac; exit 0; fi ;;
esac
eval "printf '%s' \\"\\$STUB_$h\\""
`, { mode: 0o755 });
    writeFileSync(join(dir, 'openssl'), `#!/bin/sh
if [ "$1" = s_client ]; then for a in "$@"; do case "$prev" in -servername) echo "$a" > "$TMPDIR_STUB/sni" ;; esac; prev="$a"; done; cat >/dev/null; echo CERT; exit 0; fi
h=$(tr '.-' '__' < "$TMPDIR_STUB/sni"); cat >/dev/null; eval "printf 'issuer=%s\\n' \\"\\$STUB_ISSUER_$h\\""
`, { mode: 0o755 });
    const sh = join(dir, 'checks.sh');
    writeFileSync(sh, script);
    const r = spawnSync('sh', [sh], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ''}`, TMPDIR_STUB: dir, EDGE: '192.0.2.1', ...env } });
    return { code: r.status, out: r.stdout + r.stderr };
  }
  const script = (files: Record<string, string>, args: string[] = []) => {
    const root = exportDir(files), chk = join(root, 'c.sh');
    expect(spawnSync(process.execPath, [SCRIPT, '--in', root, '--out', join(root, 'o.yml'), '--checks', chk, '--users-file-dir', '/certs/access', '--tls-default', 'cf', ...args], { encoding: 'utf8' }).status).toBe(0);
    return readFileSync(chk, 'utf8');
  };
  const LE = "C=US, O=Let's Encrypt, CN=R11";

  it('expected answers pass; 400 from an application that trusts only NPM fails; 401 is right only for a password host', () => {
    const sh = script({ 'nginx/proxy_host/21.conf': PROXY_DESK, 'nginx/proxy_host/22.conf': PROXY_FIXED_AUTH });
    const env = { STUB_desk_home_test: '401 ', STUB_printer_home_test: '200 ', STUB_ISSUER_desk_home_test: LE };
    // desk: https 401 (password), http 301 → https; printer: plain HTTP 200
    let r = runChecks(sh, { ...env, STUB_desk_home_test: '401 ' });
    expect(r.out).toMatch(/ok {3}https:\/\/desk\.home\.test -> 401/);
    expect(r.out).toMatch(/FAIL http:\/\/desk\.home\.test -> 401 {2}\(expected 301 to https\)/); // the stub answers 401 on :80 too
    r = runChecks(sh, { ...env, STUB_printer_home_test: '400 ' });
    expect(r.out).toMatch(/FAIL http:\/\/printer\.home\.test -> 400/);
    expect(r.code).toBe(1);
    r = runChecks(sh, { ...env, STUB_desk_home_test: '200 ' });
    expect(r.out).toMatch(/FAIL https:\/\/desk\.home\.test -> 200 {2}\(expected 401 without a password\)/);
  });

  it('certificates: Let\'s Encrypt trusted without -k passes; TRAEFIK DEFAULT CERT or an untrusted chain is a STOP', () => {
    const sh = script({ 'nginx/proxy_host/1.conf': PROXY_LE });
    const ok = { STUB_app_home_test: '200 ', STUB_www_home_test: '200 ', STUB_ISSUER_app_home_test: LE, STUB_ISSUER_www_home_test: LE };
    // only the https and cert lines (the :80 redirects are covered above)
    let r = runChecks(sh.replace(/^chk (\S+) http .*$/gm, ''), ok);
    expect(r.out).toMatch(/ok {3}cert app\.home\.test -> issuer=C=US, O=Let's Encrypt, CN=R11/);
    expect(r.code).toBe(0);
    r = runChecks(sh.replace(/^chk (\S+) http .*$/gm, ''), { ...ok, STUB_ISSUER_www_home_test: 'CN=TRAEFIK DEFAULT CERT' });
    expect(r.out).toMatch(/FAIL cert www\.home\.test -> issuer=CN=TRAEFIK DEFAULT CERT \(STOP/);
    r = runChecks(sh.replace(/^chk (\S+) http .*$/gm, ''), { ...ok, STUB_UNTRUSTED: 'app_home_test' });
    expect(r.out).toMatch(/FAIL cert app\.home\.test -> not trusted without -k/);
    expect(r.code).toBe(1);
  });
});

describe('npm-to-traefik: files for the runbook', () => {
  it('YAML behind the PLATFORM_DOMAIN guard (mode 600), report with TODO/actions, curl checks per host; deterministic', () => {
    const root = exportDir(FULL);
    const out = join(root, '20-npm-migrated.yml'), rep = join(root, 'report.md'), chk = join(root, 'checks.sh');
    const r = spawnSync(process.execPath, [SCRIPT, '--in', root, '--out', out, '--report', rep, '--checks', chk], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/5 proxy, 3 redirection, 1 404, 2 streams; 2 skipped \(GlucareHub\); \d+ TODO – see /);
    const y = readFileSync(out, 'utf8');
    expect(statSync(out).mode & 0o777).toBe(0o600); // FULL inlines htpasswd hashes (no --users-file-dir): root-owned 600 on the NAS (report)
    expect(readFileSync(rep, 'utf8')).toMatch(/sudo chown 0:0 traefik\/dynamic\/20-npm-migrated\.yml/);
    expect(y).toMatch(/^\{\{- if env "PLATFORM_DOMAIN" \}\}$/m);
    expect(y.trimEnd().endsWith('{{- end }}')).toBe(true);
    expect(y.replace(/\{\{- (if env "PLATFORM_DOMAIN"|end) \}\}/g, '')).not.toContain('{{');
    expect(y).toContain('    npm-proxy-1:\n      rule: "Host(`app.home.test`) || Host(`www.home.test`)"\n      service: "npm-proxy-1"\n      entryPoints: ["web"]\n      middlewares: ["npm-edge-headers", "npm-proxy-1-headers"]\n      tls: {}\n');
    expect(y).toContain('        servers:\n          - url: "http://192.168.1.20:8080"\n');
    const again = join(root, 'again.yml');
    spawnSync(process.execPath, [SCRIPT, '--in', root, '--out', again], { encoding: 'utf8' });
    const strip = (s: string) => s.replace(/^# Hosts migrated .*$/m, '');
    expect(strip(readFileSync(again, 'utf8'))).toBe(strip(y));
    const md = readFileSync(rep, 'utf8');
    expect(md).toMatch(/## TODO – resolve before switching the router/);
    expect(md).toMatch(/\*\*npm\.home\.test\*\*: upstream 127\.0\.0\.1:81/);
    expect(md).toMatch(/`nextcloud` \(used by: cloud\.home\.test\)/);
    expect(md).toContain('docker cp -L <npm container>:/etc/letsencrypt/live/npm-1/fullchain.pem certs/npm-le-npm-1.pem');
    expect(md).toMatch(/npm-tcp-2222:\n {4}address: ":2222"/);
    expect(md).not.toContain('$apr1$'); // hashes only in the YAML
    const sh = readFileSync(chk, 'utf8');
    expect(statSync(chk).mode & 0o111).not.toBe(0);
    // QA N4 r3 W5: an expected status per host (and Location for redirects), nothing else passes; W3: certificate trusted without -k
    expect(sh).toContain('chk app.home.test https "$HTTPS_PORT" "2??|3??" "" "the application (2xx/3xx)"');
    expect(sh).toContain('chk app.home.test http "$HTTP_PORT" "301|308" "https://app.home.test" "301 to https"');
    expect(sh).toContain('cert app.home.test "$HTTPS_PORT" trusted');
    expect(sh).toContain('chk cloud.home.test https "$HTTPS_PORT" "401" "" "401 without a password"');
    expect(sh).toContain('chk ha.home.test http "$HTTP_PORT" "2??|3??" "" "the application (2xx/3xx)"');
    expect(sh).toContain('chk old.home.test https "$HTTPS_PORT" "301|302|307|308" "https://app.home.test" "301 to https://app.home.test"');
    expect(sh).not.toMatch(/glucarehub|npm\.home\.test|lab\.home\.test/);
    expect(sh).not.toMatch(/^ {4}trusted\).*curl -sk/m);
    expect(spawnSync('sh', ['-n', chk]).status).toBe(0);
  });
});
