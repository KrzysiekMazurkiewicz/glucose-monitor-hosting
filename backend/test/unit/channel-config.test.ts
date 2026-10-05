import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { smsAvailable } from '../../src/services/alert-channels.js';

/*
 * Optional channels fail safe (QA Q14): an incomplete or malformed SMS (TWILIO_*) or PUBLIC_API_URL configuration does not stop the start (the API and the
 * orchestrator in a crash loop would mean no alarms on any channel); SMS is unavailable, the error log names the variables (never a value), the panel says so.
 */

const base = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'j'.repeat(48), ENCRYPTION_KEY: generateKeyB64(), APP_URL: 'https://app.example.test' };
const SID = 'AC0123456789abcdef0123456789abcdef';
const TWILIO = { TWILIO_ACCOUNT_SID: SID, TWILIO_AUTH_TOKEN: 'secret-auth-token-value', TWILIO_FROM: '+48500100200' };
const load = (env: Record<string, string>) => {
  const logged: unknown[] = [];
  const cfg = loadConfig({ ...base, ...env }, undefined, (obj) => logged.push(obj));
  return { cfg, logged };
};

describe('TWILIO_*: SMS is on only with a complete valid set', () => {
  it('nothing set = not configured (no issue, no log); a complete set = available; PUBLIC_API_URL defaults to APP_URL', () => {
    const none = load({});
    expect(smsAvailable(none.cfg)).toBe(false);
    expect(none.cfg.channelIssues).toEqual({});
    expect(none.logged).toEqual([]);
    expect(none.cfg.publicApiUrl).toBe('https://app.example.test');
    const all = load({ ...TWILIO, PUBLIC_API_URL: 'https://api.example.test/' });
    expect(smsAvailable(all.cfg)).toBe(true);
    expect(all.cfg.sms).toMatchObject({ accountSid: SID, authToken: 'secret-auth-token-value', senders: { default: '+48500100200' } });
    expect(all.cfg.publicApiUrl).toBe('https://api.example.test');
    expect(all.cfg.channelIssues).toEqual({});
    expect(all.logged).toEqual([]);
    expect(smsAvailable(load({ TWILIO_ACCOUNT_SID: SID, TWILIO_AUTH_TOKEN: 'x', TWILIO_SENDERS: 'us-east=+14155550100' }).cfg)).toBe(true); // sender only in TWILIO_SENDERS
  });

  it('an incomplete set does not stop the start: SMS is off and the log names the missing variables, never a value', () => {
    const cases: [Record<string, string>, string[]][] = [
      [{ TWILIO_AUTH_TOKEN: TWILIO.TWILIO_AUTH_TOKEN, TWILIO_FROM: TWILIO.TWILIO_FROM }, ['TWILIO_ACCOUNT_SID']],
      [{ TWILIO_ACCOUNT_SID: SID, TWILIO_FROM: TWILIO.TWILIO_FROM }, ['TWILIO_AUTH_TOKEN']],
      [{ TWILIO_ACCOUNT_SID: SID, TWILIO_AUTH_TOKEN: TWILIO.TWILIO_AUTH_TOKEN }, ['TWILIO_FROM']],
      [{ TWILIO_FROM: TWILIO.TWILIO_FROM }, ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN']],
    ];
    for (const [env, variables] of cases) {
      const { cfg, logged } = load(env);
      expect(smsAvailable(cfg), JSON.stringify(Object.keys(env))).toBe(false);
      expect(cfg.sms).toMatchObject({ accountSid: '', authToken: '', senders: {} }); // nothing of a half-set group stays usable (webhooks: no token = 400)
      expect(cfg.channelIssues).toEqual({ sms: { problem: 'incomplete', variables } });
      expect(logged).toEqual([{ channel: 'sms', problem: 'incomplete', variables }]);
      expect(JSON.stringify(logged)).not.toContain('secret-auth-token-value');
    }
  });

  it('a typo in TWILIO_ACCOUNT_SID, TWILIO_FROM or PUBLIC_API_URL (these were zod errors = refusal to start) turns SMS off and names the variable', () => {
    const cases: [Record<string, string>, string[]][] = [
      [{ ...TWILIO, TWILIO_ACCOUNT_SID: 'AC123' }, ['TWILIO_ACCOUNT_SID']],
      [{ ...TWILIO, TWILIO_ACCOUNT_SID: `AX${SID.slice(2)}` }, ['TWILIO_ACCOUNT_SID']],
      [{ ...TWILIO, TWILIO_FROM: '48500100200' }, ['TWILIO_FROM']],
      [{ ...TWILIO, PUBLIC_API_URL: 'api.example.test' }, ['PUBLIC_API_URL']],
      [{ ...TWILIO, TWILIO_ACCOUNT_SID: 'x', PUBLIC_API_URL: 'ftp://x' }, ['TWILIO_ACCOUNT_SID', 'PUBLIC_API_URL']],
    ];
    for (const [env, variables] of cases) {
      const { cfg, logged } = load(env);
      expect(smsAvailable(cfg), JSON.stringify(env).slice(0, 60)).toBe(false);
      expect(cfg.channelIssues).toEqual({ sms: { problem: 'invalid', variables } });
      expect(logged).toEqual([{ channel: 'sms', problem: 'invalid', variables }]);
      expect(cfg.publicApiUrl).toBe('https://app.example.test'); // a wrong PUBLIC_API_URL falls back to APP_URL
    }
  });

  it('a malformed PUBLIC_API_URL without SMS configured is still logged (names only) and falls back to APP_URL; push stays untouched', () => {
    const { cfg, logged } = load({ PUBLIC_API_URL: 'not-a-url' });
    expect(cfg.publicApiUrl).toBe('https://app.example.test');
    expect(cfg.channelIssues).toEqual({});
    expect(logged).toEqual([{ variables: ['PUBLIC_API_URL'], problem: 'invalid', fallback: 'APP_URL' }]);
  });
});

describe('Prawdziwe błędy konfiguracji nadal zatrzymują start (kanały opcjonalne są wyjątkiem, nie regułą; QA R2 / Q14)', () => {
  const throws = (env: Record<string, string>) => {
    try { loadConfig({ ...base, ...env }, undefined, () => undefined); return false; } catch { return true; }
  };
  it('za krótki JWT_SECRET, zła liczba skoków TRUST_PROXY i zły TELEGRAM_BOT_TOKEN rzucają; Telegram jest kanałem głównym i zostaje surowy jak w main', () => {
    expect(throws({ JWT_SECRET: 'short' })).toBe(true);
    expect(throws({ TRUST_PROXY: '1' })).toBe(true);
    expect(throws({ TELEGRAM_BOT_TOKEN: 'not-a-token' })).toBe(true);
    expect(throws({})).toBe(false);
  });
});
