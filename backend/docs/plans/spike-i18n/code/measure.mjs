// Measures the built bundle: raw + gzip (level 6 = vite's default, level 9) per JS chunk, "initial load" set
// (entry script + modulepreload links from dist/index.html) and the vendor chunk. Usage: node measure.mjs <dist dir> [out.json]
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import path from 'node:path';

const dist = path.resolve(process.argv[2] ?? 'dist');
const out = process.argv[3];
const viteLog = process.argv[4];
const assets = path.join(dist, 'assets');
const size = (buf) => ({ raw: buf.length, gz6: gzipSync(buf, { level: 6 }).length, gz9: gzipSync(buf, { level: 9 }).length });
const chunks = {};
for (const f of readdirSync(assets).filter((n) => n.endsWith('.js'))) chunks[f] = size(readFileSync(path.join(assets, f)));

const vite = {};
if (viteLog) {
  for (const m of readFileSync(viteLog, 'utf8').matchAll(/dist\/assets\/(\S+\.js)\s+([\d.]+) kB \u2502 gzip:\s+([\d.]+) kB/g)) vite[m[1]] = { raw: Math.round(+m[2] * 1000), gz: Math.round(+m[3] * 1000) };
}
for (const [n, v] of Object.entries(vite)) if (chunks[n]) chunks[n].viteGz = v.gz;
const html = readFileSync(path.join(dist, 'index.html'), 'utf8');
const initialFiles = [...html.matchAll(/(?:src|href)="\/assets\/([^"]+\.js)"/g)].map((m) => m[1]);
const sum = (names) => names.reduce((a, n) => ({ raw: a.raw + chunks[n].raw, gz6: a.gz6 + chunks[n].gz6, gz9: a.gz9 + chunks[n].gz9, viteGz: a.viteGz + (chunks[n].viteGz ?? 0) }), { raw: 0, gz6: 0, gz9: 0, viteGz: 0 });
const vendorName = Object.keys(chunks).find((n) => n.startsWith('vendor-react-'));
const langChunks = Object.keys(chunks).filter((n) => /^(en|pl|de)-/.test(n));
const result = {
  vendorReact: { file: vendorName, ...chunks[vendorName] },
  entry: (() => { const n = initialFiles[0]; return { file: n, ...chunks[n] }; })(),
  initialLoad: { files: initialFiles.length, ...sum(initialFiles) },
  allJs: { files: Object.keys(chunks).length, ...sum(Object.keys(chunks)) },
  langChunks: Object.fromEntries(langChunks.map((n) => [n, chunks[n]])),
  chunks,
};
if (out) writeFileSync(out, JSON.stringify(result, null, 2));
const kb = (n) => (n / 1000).toFixed(2);
const fmt = (s) => `${kb(s.raw)} kB raw | gz(vite) ${s.viteGz != null ? kb(s.viteGz) : 'n/a'} | gz(zlib6) ${kb(s.gz6)} | gz(zlib9) ${kb(s.gz9)}`;
console.log('vendor-react   ', result.vendorReact.file, fmt(result.vendorReact));
console.log('entry          ', result.entry.file, fmt(result.entry));
console.log('initial load   ', result.initialLoad.files, 'files', fmt(result.initialLoad));
console.log('all JS         ', result.allJs.files, 'files', fmt(result.allJs));
for (const [n, s] of Object.entries(result.langChunks)) console.log('lang chunk     ', n, fmt(s));
