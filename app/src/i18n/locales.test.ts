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
      'problem_csrf_invalid', 'problem_bad_request', 'problem_payload_too_large', 'problem_unsupported_media_type', 'login_expired_h', 'login_expired_p', 'pv_rolled_back_p', 'pv_rolling_back', 'pv_rolling_back_p', 'problem_request_ref',
      'pay_p24_d', 'pay_sepa', 'pay_sepa_d', 'pay_mode_recurring', 'pay_mode_manual', 'method_mode_recurring', 'method_mode_manual', 'method_mode_manual_h', 'pay_method_gone', 'pay_methods_loading', 'pay_methods_empty',
      'del_cd_h', 'del_cd_p', 'del_cd_p_admin', 'del_cd_p_sched', 'del_cd_p_overdue', 'del_cd_urgent', 'del_cd_left', 'del_cd_overdue', 'del_cd_since',
      'bw_h', 'bw_allday', 'bw_from', 'bw_to', 'bw_days', 'bw_tz', 'bw_next', 'bw_not_interrupt', 'bw_save', 'bw_saved', 'problem_aaps_window_invalid', 'problem_aaps_window_forbidden', 'problem_builder_unavailable', 'problem_version_not_allowed', 'problem_versions_unavailable', 'problem_refresh_throttled', 'problem_refresh_throttled_in', 'problem_download_expired', 'problem_aaps_limit_reached', 'problem_aaps_limit_reached_at', 'problem_aaps_key_limit_reached', 'problem_aaps_key_limit_reached_n', 'problem_aaps_builder_busy',
      'mk_suspended_soon', 'mk_scheduled_deletion', 'mk_no_methods', 'mk_session_expired', 'mk_csrf_stale', 'mk_csrf_broken', 'mock_menu_right', 'mock_menu_left',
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

  it('every ProblemCode the client can see has a translated message (no code falls back to "problem_unknown" in any language)', () => {
    const codes = [
      'validation_error', 'validation_failed', 'stale_version', 'unauthorized', 'forbidden', 'not_found', 'capacity_full', 'subdomain_taken', 'subdomain_invalid', 'email_in_use', 'idempotency_key_required', 'idempotency_key_reuse',
      'idempotency_in_progress', 'idempotency_key_invalid', 'rate_limited', 'suspended_by_admin', 'not_suspended_by_admin', 'transition_not_allowed', 'subscription_exists', 'instance_limit_reached', 'outstanding_payment', 'not_manual_renewal',
      'renewal_not_allowed', 'free_plan', 'cancel_not_allowed', 'plan_not_found', 'subscription_not_found', 'instance_not_running', 'invalid_credentials', 'invalid_token', 'csrf_invalid', 'token_expired',
      'token_used', 'admin_2fa_required', 'totp_required', 'method_not_available', 'currency_not_supported_for_method', 'plus_yearly_only', 'price_not_purchasable', 'invalid_instance_settings', 'payment_not_found',
      'payment_not_received_on_admin_suspended', 'grant_not_allowed', 'grant_recurring_not_supported', 'region_not_open', 'country_locked', 'instance_not_found', 'empty_body', 'invalid_payload', 'invalid_signature', 'webhook_event_not_found', 'not_in_review',
      'confirm_mismatch', 'account_not_deletable', 'aaps_window_invalid', 'aaps_window_forbidden', 'builder_unavailable', 'version_not_allowed', 'versions_unavailable', 'refresh_throttled', 'download_expired', 'aaps_key_limit_reached', 'aaps_limit_reached', 'aaps_builder_busy', 'bad_request', 'payload_too_large', 'unsupported_media_type', 'internal_error', 'network_error', 'server_error', 'not_in_backend', 'payment_provider_error',
    ];
    for (const lang of ['en', 'pl', 'de']) for (const c of codes) expect(L[lang]![`problem_${c}`], `${lang}.problem_${c}`).toBeTruthy();
  });

  it('the generic 401 invalid_token message is about the session (the wizard hits it with a dead cookie); the link wording lives in verify_*', () => {
    expect(en.problem_invalid_token).toMatch(/session/i);
    expect(pl.problem_invalid_token).toMatch(/sesj/i);
    expect(de.problem_invalid_token).toMatch(/Sitzung/);
    for (const lang of ['en', 'pl', 'de']) {
      expect(L[lang]!.problem_invalid_token, lang).not.toMatch(/link/i);
      expect(L[lang]!.verify_invalid_p, lang).toMatch(/link/i);
    }
  });
});
