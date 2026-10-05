#!/usr/bin/env node
// Restore drill: proves that the ENCRYPTION_KEY found in the RESTORED .env files decrypts secrets sampled from the RESTORED database.
//
// Usage: drill-verify.mjs --items <file.jsonl> --env <env file> [--env <env file> ...]
//   items: one JSON object per line: {"k": "<table.column>", "id": "<row id>", "blob": "v1:<iv>:<tag>:<ciphertext>"}
//   The AAD is "<k>:<id>", exactly like SecretBox in backend/src/crypto/secretbox.ts (AES-256-GCM, base64url parts).
// Prints ONE line of JSON with counters only: {"checked":N,"ok":M,"keys":K}. Never prints a key, a plaintext, an id or a blob.
// Exit: 0 every item decrypts with one of the keys, 3 at least one item does not, 4 no usable key in the env files, 2 bad usage or unreadable input.
//
// Only node:crypto and node:fs: it runs in the drill image without the application code (a unit test keeps it in step with SecretBox).
import { createDecipheriv } from 'node:crypto';
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
let itemsFile = '';
const envFiles = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--items') itemsFile = args[++i] ?? '';
  else if (args[i] === '--env') envFiles.push(args[++i] ?? '');
  else process.exit(2);
}
if (!itemsFile || envFiles.length === 0) process.exit(2);

/** Last ENCRYPTION_KEY= assignment of an env file (same rules as env_get in restore.sh): quotes and a trailing comment are dropped. */
function keyFromEnv(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return null;
  }
  let value = null;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?ENCRYPTION_KEY=(.*)$/.exec(line);
    if (m) value = m[1];
  }
  if (value === null) return null;
  const clean = value.split('#')[0].replace(/["'\s]/g, '');
  return clean || null;
}

const keys = [];
for (const f of envFiles) {
  const k = keyFromEnv(f);
  if (!k) continue;
  let buf;
  try {
    buf = Buffer.from(k, 'base64');
  } catch {
    continue;
  }
  if (buf.length === 32 && !keys.some((x) => x.equals(buf))) keys.push(buf);
}
if (keys.length === 0) process.exit(4);

let items;
try {
  items = readFileSync(itemsFile, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l));
} catch {
  process.exit(2);
}
if (items.length === 0) process.exit(2);

function decrypts(key, item) {
  try {
    const [v, iv, tag, ct] = String(item.blob).split(':');
    if (v !== 'v1' || !iv || !tag || !ct) return false;
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    d.setAAD(Buffer.from(`${item.k}:${item.id}`));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    const plain = Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]);
    return plain.length > 0;
  } catch {
    return false;
  }
}

let best = 0;
for (const key of keys) {
  const okCount = items.reduce((n, it) => n + (decrypts(key, it) ? 1 : 0), 0);
  if (okCount > best) best = okCount;
}
process.stdout.write(`${JSON.stringify({ checked: items.length, ok: best, keys: keys.length })}\n`);
process.exit(best === items.length ? 0 : 3);
