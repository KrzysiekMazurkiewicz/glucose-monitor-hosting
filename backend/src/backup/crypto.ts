import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';

/**
 * Szyfrowanie backupów: `openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt` (hasło z env, nie z argv – nie widać go w `ps`).
 * Integralność: sha256 jawnego dumpu zapisany w metadanych (backups.sha256) i sprawdzany przy restore.
 * Odszyfrowanie ręczne: openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:BACKUP_PASSPHRASE -in x.enc | gunzip ...
 */
const ARGS = ['enc', '-aes-256-cbc', '-pbkdf2', '-iter', '600000', '-salt', '-pass', 'env:GH_BACKUP_PASS'];

function run(args: string[], input: Buffer, passphrase: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (!passphrase) return reject(new Error('BACKUP_PASSPHRASE is empty'));
    const p = spawn('openssl', args, { env: { PATH: process.env.PATH, GH_BACKUP_PASS: passphrase } });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => err.push(d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`openssl exited ${code}: ${Buffer.concat(err).toString().slice(0, 200)}`))));
    p.stdin.on('error', () => {});
    p.stdin.end(input);
  });
}
export const encryptBackup = (plain: Buffer, pass: string) => run(ARGS, plain, pass);
export const decryptBackup = (enc: Buffer, pass: string) => run(['enc', '-d', ...ARGS.slice(1)], enc, pass);
export const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
