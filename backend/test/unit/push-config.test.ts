import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { generateVapidKeys } from '../../src/infra/web-push.js';
import { pushCanSend } from '../../src/services/alert-channels.js';

/*
 * PUSH_VAPID_PUBLIC_KEY, PUSH_VAPID_PRIVATE_KEY and PUSH_VAPID_SUBJECT are set together or not at all (QA F7). A public key alone would let browsers
 * subscribe devices the server never uses (alarms leave the orchestrator, which needs the private key and a `sub` for the VAPID signature).
 */

const base = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'j'.repeat(48), ENCRYPTION_KEY: generateKeyB64() };
const k = generateVapidKeys();
const PUBLIC = { PUSH_VAPID_PUBLIC_KEY: k.publicKey };
const PRIVATE = { PUSH_VAPID_PRIVATE_KEY: k.privateKey };
const SUBJECT = { PUSH_VAPID_SUBJECT: 'mailto:ops@example.test' };

describe('PUSH_VAPID_*: all three or none', () => {
  it('none or all three start; push can send only with the whole set', () => {
    const none = loadConfig(base);
    expect(none.push).toEqual({ publicKey: null, privateKey: null, subject: null });
    expect(pushCanSend(none)).toBe(false);
    const all = loadConfig({ ...base, ...PUBLIC, ...PRIVATE, ...SUBJECT });
    expect(all.push).toEqual({ publicKey: k.publicKey, privateKey: k.privateKey, subject: 'mailto:ops@example.test' });
    expect(pushCanSend(all)).toBe(true);
    // empty strings (an .env with the names but no values) count as not set
    expect(loadConfig({ ...base, PUSH_VAPID_PUBLIC_KEY: '', PUSH_VAPID_PRIVATE_KEY: '', PUSH_VAPID_SUBJECT: '' }).push.publicKey).toBeNull();
    expect(loadConfig({ ...base, ...PUBLIC, ...PRIVATE, PUSH_VAPID_SUBJECT: 'https://example.test/contact' }).push.subject).toBe('https://example.test/contact');
  });

  it('a partial set refuses to start and names what is missing, without echoing any value', () => {
    const cases: [Record<string, string>, string[]][] = [
      [{ ...PUBLIC }, ['PUSH_VAPID_PRIVATE_KEY', 'PUSH_VAPID_SUBJECT']],
      [{ ...PUBLIC, ...PRIVATE }, ['PUSH_VAPID_SUBJECT']],
      [{ ...PUBLIC, ...SUBJECT }, ['PUSH_VAPID_PRIVATE_KEY']],
      [{ ...PRIVATE }, ['PUSH_VAPID_PUBLIC_KEY', 'PUSH_VAPID_SUBJECT']],
      [{ ...PRIVATE, ...SUBJECT }, ['PUSH_VAPID_PUBLIC_KEY']],
      [{ ...SUBJECT }, ['PUSH_VAPID_PUBLIC_KEY', 'PUSH_VAPID_PRIVATE_KEY']],
    ];
    for (const [env, missing] of cases) {
      let message = '';
      try { loadConfig({ ...base, ...env }); } catch (e) { message = (e as Error).message; }
      expect(message, JSON.stringify(Object.keys(env))).toMatch(/must be set together \(all three or none\)/);
      expect(message).toContain(`missing: ${missing.join(', ')}`);
      expect(message).not.toContain(k.privateKey);
      expect(message).not.toContain(k.publicKey);
    }
  });
});
