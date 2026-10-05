import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateKeyB64, SecretBox } from '../../src/crypto/secretbox.js';
import { SCRIPTS } from '../helpers/backup-container.js';

/*
 * scripts/drill-verify.mjs runs in the drill image WITHOUT the application code (only node:crypto), so this test keeps it in step with SecretBox
 * (backend/src/crypto/secretbox.ts): real blobs made by SecretBox must decrypt, and everything that SecretBox refuses must be refused here too.
 */

const VERIFY = join(SCRIPTS, 'drill-verify.mjs');
const TOTP = 'JBSWY3DPEHPK3PXP';
const MONGO = 'mongo-password-with-ünïcode-✓';
const API = 'api-secret-marker-1234567890';

interface Item { k: string; id: string; blob: string }

function sample(box: SecretBox, id = randomUUID()): { id: string; items: Item[] } {
  const line = (k: string, plain: string): Item => ({ k, id, blob: box.encrypt(plain, `${k}:${id}`) });
  return { id, items: [line('accounts.totp', TOTP), line('instances.mongo_password', MONGO), line('instances.api_secret', API)] };
}

/** Runs drill-verify.mjs on `items` with the given env file contents (written as env0, env1, ...). */
function verify(items: unknown[], envs: string[], raw?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'gh-drill-verify-'));
  const itemsFile = join(dir, 'items.jsonl');
  writeFileSync(itemsFile, raw ?? `${items.map((i) => JSON.stringify(i)).join('\n')}\n`);
  const args = ['--items', itemsFile];
  envs.forEach((text, i) => {
    const p = join(dir, `env${i}`);
    writeFileSync(p, text);
    args.push('--env', p);
  });
  const res = spawnSync(process.execPath, [VERIFY, ...args], { encoding: 'utf8' });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, dir, args };
}

describe('drill-verify.mjs: zgodność z SecretBox', () => {
  it('odszyfrowuje blob z prawdziwego SecretBox kluczem z .env: TOTP admina, hasło Mongo i sekret API instancji', () => {
    const key = generateKeyB64();
    const { items } = sample(new SecretBox(key));
    const r = verify(items, [`ENCRYPTION_KEY=${key}\n`]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe('{"checked":3,"ok":3,"keys":1}\n');
    expect(r.stderr).toBe('');
  });

  it('wypisuje same liczniki: ani klucza, ani tekstu jawnego, identyfikatorów, szyfrogramów, ani ścieżek', () => {
    const key = generateKeyB64();
    const { id, items } = sample(new SecretBox(key));
    for (const envs of [[`ENCRYPTION_KEY=${key}\n`], [`ENCRYPTION_KEY=${generateKeyB64()}\n`]]) {
      const r = verify(items, envs);
      const text = `${r.stdout}\n${r.stderr}`;
      for (const secret of [key, TOTP, MONGO, API, id, ...items.flatMap((i) => i.blob.split(':').slice(1)), r.dir]) expect(text, secret).not.toContain(secret);
      expect(JSON.parse(r.stdout.trim())).toEqual({ checked: 3, ok: envs[0] === `ENCRYPTION_KEY=${key}\n` ? 3 : 0, keys: 1 });
    }
  });

  it('zgadza się z SecretBox na tekstach o różnej długości i z Unicode (wspólny format v1:iv:tag:ct, AAD tabela.kolumna:id)', () => {
    const key = generateKeyB64();
    const box = new SecretBox(key);
    const plains = ['x', 'ą', 'zażółć gęślą jaźń', 'a'.repeat(5000), '🙂 emoji', 'JBSWY3DPEHPK3PXP'];
    const id = randomUUID();
    const items = plains.map((p) => ({ k: 'instances.api_secret', id, blob: box.encrypt(p, `instances.api_secret:${id}`) }));
    for (const it of items) expect(typeof box.decrypt(it.blob, `${it.k}:${it.id}`)).toBe('string');
    const r = verify(items, [`ENCRYPTION_KEY=${key}\n`]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe(`{"checked":${plains.length},"ok":${plains.length},"keys":1}\n`);
  });

  it('zły klucz: kod 3 i ok=0', () => {
    const { items } = sample(new SecretBox(generateKeyB64()));
    const r = verify(items, [`ENCRYPTION_KEY=${generateKeyB64()}\n`]);
    expect(r.status).toBe(3);
    expect(r.stdout).toBe('{"checked":3,"ok":0,"keys":1}\n');
  });

  it('szyfrogram przeniesiony do innego wiersza albo innej kolumny (AAD) nie przechodzi', () => {
    const key = generateKeyB64();
    const box = new SecretBox(key);
    const { items } = sample(box);
    const moved = [items[0]!, items[1]!, { ...items[2]!, id: randomUUID() }];
    const r1 = verify(moved, [`ENCRYPTION_KEY=${key}\n`]);
    expect(r1.status).toBe(3);
    expect(r1.stdout).toBe('{"checked":3,"ok":2,"keys":1}\n');
    const swapped = [items[0]!, items[1]!, { ...items[2]!, k: 'instances.mongo_password' }];
    const r2 = verify(swapped, [`ENCRYPTION_KEY=${key}\n`]);
    expect(r2.status).toBe(3);
    expect(r2.stdout).toBe('{"checked":3,"ok":2,"keys":1}\n');
  });

  it('uszkodzony szyfrogram (iv, tag, treść), zły prefiks wersji i brakujące części nie przechodzą', () => {
    const key = generateKeyB64();
    const { items } = sample(new SecretBox(key));
    const flip = (s: string) => (s.startsWith('A') ? `B${s.slice(1)}` : `A${s.slice(1)}`);
    const bad = (blob: string) => ({ ...items[0]!, blob });
    const [v, iv, tag, ct] = items[0]!.blob.split(':') as [string, string, string, string];
    for (const blob of [`${v}:${flip(iv)}:${tag}:${ct}`, `${v}:${iv}:${flip(tag)}:${ct}`, `${v}:${iv}:${tag}:${flip(ct)}`, `v2:${iv}:${tag}:${ct}`, `${v}:${iv}:${tag}`, '', 'not-a-blob']) {
      const r = verify([bad(blob)], [`ENCRYPTION_KEY=${key}\n`]);
      expect(r.status, blob).toBe(3);
      expect(r.stdout, blob).toBe('{"checked":1,"ok":0,"keys":1}\n');
    }
  });

  it('klucz jest szukany we wszystkich plikach env (.env.staging, .env.testmode): wystarczy jeden pasujący', () => {
    const key = generateKeyB64();
    const { items } = sample(new SecretBox(key));
    const only2 = verify(items, ['POSTGRES_PASSWORD=x\n', `ENCRYPTION_KEY=${key}\n`]);
    expect(only2.status, only2.stderr).toBe(0);
    expect(only2.stdout).toBe('{"checked":3,"ok":3,"keys":1}\n');
    const two = verify(items, [`ENCRYPTION_KEY=${generateKeyB64()}\n`, `ENCRYPTION_KEY=${key}\n`]);
    expect(two.status).toBe(0);
    expect(two.stdout).toBe('{"checked":3,"ok":3,"keys":2}\n');
  });

  it('wszystkie próbki muszą pasować do JEDNEGO klucza (aplikacja ma jeden ENCRYPTION_KEY): mieszanka dwóch kluczy to porażka', () => {
    const k1 = generateKeyB64();
    const k2 = generateKeyB64();
    const a = sample(new SecretBox(k1)).items[0]!;
    const b = sample(new SecretBox(k2)).items[0]!;
    const r = verify([a, b], [`ENCRYPTION_KEY=${k1}\n`, `ENCRYPTION_KEY=${k2}\n`]);
    expect(r.status).toBe(3);
    expect(r.stdout).toBe('{"checked":2,"ok":1,"keys":2}\n');
  });

  it('parsuje .env jak env_get: export, cudzysłowy, komentarz po wartości, CRLF; wygrywa ostatnie wystąpienie', () => {
    const key = generateKeyB64();
    const { items } = sample(new SecretBox(key));
    const forms = [
      `ENCRYPTION_KEY="${key}"\n`,
      `ENCRYPTION_KEY='${key}'\n`,
      `export ENCRYPTION_KEY=${key}\n`,
      `  ENCRYPTION_KEY=${key} # klucz produkcyjny\n`,
      `ENCRYPTION_KEY=${key}\r\nPOSTGRES_PASSWORD=x\r\n`,
      `ENCRYPTION_KEY=stary\nENCRYPTION_KEY=${key}\n`,
      `# ENCRYPTION_KEY=${generateKeyB64()}\nENCRYPTION_KEY=${key}\n`,
    ];
    for (const env of forms) {
      const r = verify(items, [env]);
      expect(r.status, JSON.stringify(env)).toBe(0);
    }
    const lastWins = verify(items, [`ENCRYPTION_KEY=${key}\nENCRYPTION_KEY=${generateKeyB64()}\n`]);
    expect(lastWins.status).toBe(3);
  });

  it('brak użytecznego klucza (pusty, za krótki, brak linii, brak pliku) to kod 4 i brak wyjścia', () => {
    const { items } = sample(new SecretBox(generateKeyB64()));
    for (const env of ['ENCRYPTION_KEY=\n', 'ENCRYPTION_KEY=krotki\n', `ENCRYPTION_KEY=${Buffer.alloc(31).toString('base64')}\n`, 'POSTGRES_PASSWORD=x\n', '']) {
      const r = verify(items, [env]);
      expect(r.status, JSON.stringify(env)).toBe(4);
      expect(r.stdout).toBe('');
    }
    const dir = mkdtempSync(join(tmpdir(), 'gh-drill-verify-'));
    const itemsFile = join(dir, 'items.jsonl');
    writeFileSync(itemsFile, `${JSON.stringify(items[0])}\n`);
    const missing = spawnSync(process.execPath, [VERIFY, '--items', itemsFile, '--env', join(dir, 'nie-ma')], { encoding: 'utf8' });
    expect(missing.status).toBe(4);
  });

  it('złe użycie i nieczytelne dane wejściowe to kod 2', () => {
    const key = generateKeyB64();
    const { items } = sample(new SecretBox(key));
    const env = `ENCRYPTION_KEY=${key}\n`;
    expect(spawnSync(process.execPath, [VERIFY], { encoding: 'utf8' }).status).toBe(2);
    expect(verify(items, []).status).toBe(2);                                   // no --env
    expect(verify([], [env]).status).toBe(2);                                   // no items
    expect(verify([], [env], 'to nie jest JSON\n').status).toBe(2);
    expect(verify([], [env], '{"k":"a",\n').status).toBe(2);
    const r = verify(items, [env]);
    expect(spawnSync(process.execPath, [VERIFY, ...r.args, '--nieznany'], { encoding: 'utf8' }).status).toBe(2);
    expect(spawnSync(process.execPath, [VERIFY, '--items', join(r.dir, 'nie-ma'), '--env', join(r.dir, 'env0')], { encoding: 'utf8' }).status).toBe(2);
  });
});

describe('drill-verify.mjs: etykiety AAD i kolumny są tymi, których używa aplikacja', () => {
  const app = (rel: string) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
  const drill = readFileSync(join(SCRIPTS, 'restore-drill-local.sh'), 'utf8');

  it('aplikacja szyfruje z AAD „tabela.kolumna:id”, a drill buduje dokładnie takie etykiety (zmiana nazwy po jednej stronie łamie test)', () => {
    const auth = app('src/services/auth.ts');
    const prov = app('src/orchestrator/provisioning.ts');
    expect(auth).toContain('`accounts.totp:${a.id}`');
    expect(prov).toContain('`instances.mongo_password:${inst.id}`');
    expect(prov).toContain('`instances.api_secret:${inst.id}`');
    for (const label of ['accounts.totp', 'instances.mongo_password', 'instances.api_secret']) expect(drill, label).toContain(`json_build_object('k','${label}','id',id::text,`);
  });

  it('kolumny z zaszyfrowanymi wartościami istnieją w schemacie tam, gdzie drill ich szuka', () => {
    const init = app('migrations/001_init.sql');
    expect(init).toMatch(/totp_secret_enc\s+text/);
    expect(init).toMatch(/mongo_password_enc\s+text/);
    expect(init).toMatch(/api_secret_enc\s+text/);
    expect(drill).toContain("'blob',totp_secret_enc) FROM accounts WHERE role = 'admin' AND totp_enabled AND deleted_at IS NULL");
    expect(drill).toContain("'blob',mongo_password_enc) FROM instances WHERE id =");
    expect(drill).toContain("'blob',api_secret_enc) FROM instances WHERE id =");
  });

  it('klucz trafia do drill-verify.mjs tylko jako ścieżki plików (--env), nigdy jako wartość w argv ani w środowisku', () => {
    expect(drill).toMatch(/node "\$APP_DIR\/drill-verify\.mjs" --items "\$R\/secrets\.jsonl" --env "\$ENVD\/\.env\.staging" --env "\$ENVD\/\.env\.testmode"/);
    expect(drill).not.toMatch(/export\s+ENCRYPTION_KEY|ENCRYPTION_KEY=["$]/);
  });
});
