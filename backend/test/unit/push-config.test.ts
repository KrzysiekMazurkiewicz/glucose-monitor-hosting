import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { generateVapidKeys } from '../../src/infra/web-push.js';
import { pushCanSend } from '../../src/services/alert-channels.js';

/*
 * PUSH_VAPID_PUBLIC_KEY, PUSH_VAPID_PRIVATE_KEY and PUSH_VAPID_SUBJECT go together (QA F7). A public key alone would let browsers subscribe devices the
 * server never uses (alarms leave the orchestrator, which needs the private key and a `sub` for the VAPID signature). QA Q14: an incomplete or malformed
 * set does NOT stop the start any more (a crash loop of API and orchestrator means no alarms on ANY channel): the push channel is unavailable, the error
 * log names the variables (never a value) and the panel says so (`channelIssues.push`, GET /v1/me/alerts channels.push.misconfigured).
 */

const base = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'j'.repeat(48), ENCRYPTION_KEY: generateKeyB64() };
const k = generateVapidKeys();
const PUBLIC = { PUSH_VAPID_PUBLIC_KEY: k.publicKey };
const PRIVATE = { PUSH_VAPID_PRIVATE_KEY: k.privateKey };
const SUBJECT = { PUSH_VAPID_SUBJECT: 'mailto:ops@example.test' };

describe('PUSH_VAPID_*: all three together, otherwise the channel is off and the server still starts', () => {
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

  it('CONTRACT CHANGE (QA Q14): a partial set no longer refuses to start: the channel is off, the error names what is missing, no value is echoed', () => {
    const cases: [Record<string, string>, string[]][] = [
      [{ ...PUBLIC }, ['PUSH_VAPID_PRIVATE_KEY', 'PUSH_VAPID_SUBJECT']],
      [{ ...PUBLIC, ...PRIVATE }, ['PUSH_VAPID_SUBJECT']],
      [{ ...PUBLIC, ...SUBJECT }, ['PUSH_VAPID_PRIVATE_KEY']],
      [{ ...PRIVATE }, ['PUSH_VAPID_PUBLIC_KEY', 'PUSH_VAPID_SUBJECT']],
      [{ ...PRIVATE, ...SUBJECT }, ['PUSH_VAPID_PUBLIC_KEY']],
      [{ ...SUBJECT }, ['PUSH_VAPID_PUBLIC_KEY', 'PUSH_VAPID_PRIVATE_KEY']],
    ];
    for (const [env, missing] of cases) {
      const logged: { obj: unknown; msg?: string }[] = [];
      const cfg = loadConfig({ ...base, ...env }, undefined, (obj, msg) => logged.push({ obj, msg }));
      expect(cfg.push, JSON.stringify(Object.keys(env))).toEqual({ publicKey: null, privateKey: null, subject: null });
      expect(pushCanSend(cfg)).toBe(false);
      expect(cfg.channelIssues).toEqual({ push: { problem: 'incomplete', variables: missing } });
      expect(logged).toHaveLength(1);
      expect(logged[0]!.obj).toEqual({ channel: 'push', problem: 'incomplete', variables: missing });
      expect(JSON.stringify(logged)).not.toContain(k.privateKey);
      expect(JSON.stringify(logged)).not.toContain(k.publicKey);
    }
  });

  it('a malformed value (a typo in a key, a subject that is neither mailto: nor https://) switches push off the same way, naming only the variable', () => {
    const cases: [Record<string, string>, string[]][] = [
      [{ ...PUBLIC, ...PRIVATE, PUSH_VAPID_SUBJECT: 'ops@example.test' }, ['PUSH_VAPID_SUBJECT']],
      [{ PUSH_VAPID_PUBLIC_KEY: 'not a key', ...PRIVATE, ...SUBJECT }, ['PUSH_VAPID_PUBLIC_KEY']],
      [{ ...PUBLIC, PUSH_VAPID_PRIVATE_KEY: `${k.privateKey}!!`, ...SUBJECT }, ['PUSH_VAPID_PRIVATE_KEY']],
      [{ PUSH_VAPID_PUBLIC_KEY: 'x', PUSH_VAPID_PRIVATE_KEY: 'y', PUSH_VAPID_SUBJECT: 'z' }, ['PUSH_VAPID_PUBLIC_KEY', 'PUSH_VAPID_PRIVATE_KEY', 'PUSH_VAPID_SUBJECT']],
    ];
    for (const [env, variables] of cases) {
      const logged: unknown[] = [];
      const cfg = loadConfig({ ...base, ...env }, undefined, (obj) => logged.push(obj));
      expect(cfg.push).toEqual({ publicKey: null, privateKey: null, subject: null });
      expect(cfg.channelIssues.push).toEqual({ problem: 'invalid', variables });
      expect(logged).toEqual([{ channel: 'push', problem: 'invalid', variables }]);
    }
  });

  it('a complete valid set reports no issue and logs nothing', () => {
    const logged: unknown[] = [];
    const cfg = loadConfig({ ...base, ...PUBLIC, ...PRIVATE, ...SUBJECT }, undefined, (obj) => logged.push(obj));
    expect(cfg.channelIssues).toEqual({});
    expect(logged).toEqual([]);
  });
});
