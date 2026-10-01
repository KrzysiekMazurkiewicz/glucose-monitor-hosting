// Tworzy konto admina z TOTP. Użycie: DATABASE_URL=... ENCRYPTION_KEY=... tsx scripts/create-admin.ts admin@example.com 'hasło-min-10-znaków'
import { SecretBox } from '../src/crypto/secretbox.js';
import { hashPassword } from '../src/crypto/password.js';
import { generateTotpSecret, otpauthUri } from '../src/crypto/totp.js';
import { createPool } from '../src/db.js';
const [email, password] = process.argv.slice(2);
if (!email || !password || password.length < 10) throw new Error('usage: create-admin <email> <password (>=10 chars)>');
const db = createPool(process.env.DATABASE_URL!, 2);
const box = new SecretBox(process.env.ENCRYPTION_KEY!);
const secret = generateTotpSecret();
const r = await db.query(
  `INSERT INTO accounts(email, password_hash, role, totp_enabled, consents) VALUES ($1,$2,'admin',true,'{}') RETURNING id`,
  [email.toLowerCase(), await hashPassword(password)],
);
const id = r.rows[0].id;
await db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, box.encrypt(secret, `accounts.totp:${id}`)]);
console.log('admin id:', id);
console.log('TOTP secret (dodaj do aplikacji uwierzytelniającej, pokazane RAZ):', secret);
console.log(otpauthUri(secret, email));
await db.end();
