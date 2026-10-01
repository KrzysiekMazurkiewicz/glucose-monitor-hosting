import { describe, expect, it } from 'vitest';
import de from './locales/de.json';
import en from './locales/en.json';
import pl from './locales/pl.json';

const L = { en, pl, de } as Record<string, Record<string, string>>;
const placeholders = (s: string) => [...s.matchAll(/{{\s*(\w+)\s*}}/g)].map((m) => m[1]!).sort();

describe('locales', () => {
  it('pl and de have exactly the keys of en, sorted alphabetically', () => {
    const keys = Object.keys(en);
    expect(Object.keys(pl)).toEqual(keys);
    expect(Object.keys(de)).toEqual(keys);
    expect([...keys].sort()).toEqual(keys);
  });

  it('every message uses the same {{placeholders}} in all three languages and none is empty', () => {
    for (const [k, v] of Object.entries(en)) {
      for (const lang of ['pl', 'de']) {
        const other = L[lang]![k]!;
        expect(other.trim(), `${lang}.${k}`).not.toBe('');
        expect(placeholders(other), `${lang}.${k}`).toEqual(placeholders(v));
      }
    }
  });

  it('all four invalid_instance_settings codes, method_not_available and the admin-login / refund problems exist in PL, EN and DE', () => {
    const need = [
      'is_err_out_of_range', 'is_err_wrong_units_mmol', 'is_err_wrong_units_mgdl', 'is_err_threshold_order', 'is_err_timeago_order',
      'problem_invalid_instance_settings', 'problem_method_not_available', 'problem_totp_required', 'problem_admin_2fa_required',
      'problem_currency_not_supported_for_method', 'cur_err_h', 'cur_err_wizard_card', 'cur_err_wizard_nocard', 'cur_err_renew_card', 'cur_err_renew_nocard', 'cur_err_switch', 'cur_err_switched',
      'cur_err_change_plan', 'cur_err_contact', 'pay_method_unavailable_currency', 'is_default_hint', 'is_err_threshold_order_default', 'sec_canceled_h', 'sec_canceled_p', 'a_signout_done', 'a_signout_failed', 'signout_done', 'signout_failed', 'signout_hint',
      'problem_subdomain_invalid', 'problem_subdomain_invalid_too_short', 'problem_subdomain_invalid_too_long', 'problem_subdomain_invalid_invalid_chars', 'problem_subdomain_invalid_invalid_edges', 'problem_subdomain_invalid_reserved',
      'problem_payment_not_found', 'problem_payment_not_received_on_admin_suspended', 'problem_invalid_credentials', 'problem_rate_limited',
    ];
    for (const lang of ['en', 'pl', 'de']) for (const k of need) expect(L[lang]![k], `${lang}.${k}`).toBeTruthy();
  });

  it('sign-out messages honestly say the user is signed out on ALL devices (POST /auth/logout bumps token_version)', () => {
    expect(en.a_signout_done).toBe('Signed out on all devices.');
    expect(pl.a_signout_done).toBe('Wylogowano ze wszystkich urządzeń.');
    expect(de.a_signout_done).toBe('Auf allen Geräten abgemeldet.');
    for (const [lang, re] of [['en', /all devices/i], ['pl', /wszystkich urządzeń/i], ['de', /allen Geräten/i]] as const) {
      for (const k of ['a_signout_done', 'a_signout_failed', 'signout_done', 'signout_failed', 'signout_hint']) expect(L[lang]![k], `${lang}.${k}`).toMatch(re);
    }
  });
});
