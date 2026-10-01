/* GlucoHost prototype – order wizard, provisioning, waitlist */
(function () {
  'use strict';
  var GH = window.GH, t = function (k, v) { return GH.t(k, v); }, ic = GH.ic, esc = GH.esc, $ = GH.$;

  var TAKEN = ['admin', 'test', 'demo', 'anna', 'www', 'status', 'app', 'api', 'mail', 'nightscout', 'krzysiek'];
  GH.subStatus = function (v) {
    v = (v || '').toLowerCase();
    if (!v) return 'empty';
    if (!/^[a-z0-9]([a-z0-9-]{1,28})[a-z0-9]$/.test(v)) return 'invalid';
    if (TAKEN.indexOf(v) >= 0) return 'taken';
    return 'ok';
  };
  GH.strength = function (s) {
    if (!s) return 0;
    var sc = 0;
    if (s.length >= 12) sc++;
    if (s.length >= 16) sc++;
    if (/[a-z]/.test(s) && /[A-Z]/.test(s) && /\d/.test(s)) sc++;
    if (/[^A-Za-z0-9]/.test(s) || s.length >= 22) sc++;
    return Math.max(1, Math.min(4, sc));
  };
  GH.genSecret = function () {
    var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789', out = '', a = new Uint32Array(20);
    (window.crypto || window.msCrypto).getRandomValues(a);
    for (var i = 0; i < 20; i++) out += chars[a[i] % chars.length];
    return out;
  };
  function conv(mg) { return GH.state.units === 'mmol' ? (Math.round(mg / 18.016 * 10) / 10).toFixed(1) : String(mg); }
  GH.toMg = function (v) { v = parseFloat(String(v).replace(',', '.')); if (isNaN(v)) return NaN; return GH.state.units === 'mmol' ? Math.round(v * 18.016) : Math.round(v); };
  GH.emailOk = function (e) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e || ''); };

  var SOURCES = {
    dexcom: { name: 'Dexcom Share', fields: [['user', 'f_user_dexcom', 'text', 'username'], ['pw', 'f_pass_src', 'password', 'current-password']], region: [['eu', 'r_outus'], ['us', 'r_us']], help: 'src_dexcom_h' },
    libre: { name: 'LibreLinkUp', fields: [['user', 'f_email_llu', 'email', 'username'], ['pw', 'f_pass_src', 'password', 'current-password']], region: [['eu', 'EU'], ['de', 'DE'], ['fr', 'FR'], ['us', 'US'], ['ap', 'AP'], ['jp', 'JP']], help: 'src_libre_h' },
    carelink: { name: 'Medtronic CareLink', fields: [['user', 'f_user_cl', 'text', 'username'], ['pw', 'f_pass_src', 'password', 'current-password']], region: [['eu', 'r_eu'], ['us', 'r_us']], help: 'src_cl_h' },
    glooko: { name: 'Glooko', fields: [['user', 'f_email_llu', 'email', 'username'], ['pw', 'f_pass_src', 'password', 'current-password']], region: [['eu', 'r_eu'], ['us', 'r_us']], help: 'src_glooko_h' },
    xdrip: { name: 'xDrip+ / AAPS / Loop', fields: [], help: 'src_push_h' },
    none: { name: '', fields: [], help: 'src_none_h' }
  };
  var TZS = ['Europe/Warsaw', 'Europe/Berlin', 'Europe/London', 'Europe/Madrid', 'Europe/Paris', 'Europe/Amsterdam', 'Europe/Dublin', 'Europe/Kyiv', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Asia/Dubai', 'Australia/Sydney', 'UTC'];

  /* ---------- summary sidebar ---------- */
  GH.summaryHtml = function () {
    var s = GH.state, pr = GH.price(s.plan), free = pr === 0;
    var nd = GH.nextDate(s.plan, s.per);
    var sub = (s.sub || '…') + '.' + GH.cfg.domain;
    return '<div class="card summary" id="summary" aria-labelledby="sum-h"><h3 id="sum-h">' + t('summary') + '</h3><dl>' +
      '<dt>' + t('plan') + '</dt><dd>' + GH.planName(s.plan) + '</dd>' +
      (free ? '' : '<dt>' + t('billing') + '</dt><dd>' + (s.per === 'y' ? t('yearly') : t('monthly')) + '</dd>') +
      '<dt>' + t('address') + '</dt><dd class="mono small">' + esc(sub) + '</dd>' +
      '<dt>' + (free ? t('trial_ends') : t('next_payment')) + '</dt><dd>' + GH.date(nd) + '</dd></dl>' +
      '<div class="total"><span>' + t('due_today') + '</span><span>' + GH.money(free ? 0 : pr) + '</span></div>' +
      (free ? '<p class="muted small" style="margin:10px 0 0">' + t('no_card_needed') + '</p>' : '<p class="muted small" style="margin:10px 0 0">' + t('renews_at', { p: GH.money(pr), d: GH.date(nd) }) + '</p>') +
      '<p class="muted small" style="margin:10px 0 0">' + ic('info') + ' ' + t('beta_short') + '</p></div>';
  };
  GH.updSummary = function () { var el = $('#summary'); if (el) el.outerHTML = GH.summaryHtml(); };

  function stepper(n) {
    var names = ['st_plan', 'st_account', 'st_ns', 'st_pay'];
    return '<ol class="stepper" aria-label="' + t('steps') + '">' + names.map(function (k, i) {
      var c = i + 1 < n ? 'done' : (i + 1 === n ? 'cur' : '');
      return '<li class="' + c + '"' + (i + 1 === n ? ' aria-current="step"' : '') + '><span class="dot">' + (i + 1 < n ? ic('check') : (i + 1)) + '</span><span class="st-t">' + t(k) + '</span></li>';
    }).join('') + '</ol>';
  }
  function wrapWiz(n, body, nav) {
    return '<div class="page"><div class="wrap"><div class="page-h"><h1 style="font-size:clamp(1.7rem,3.5vw,2.4rem)">' + t('order_h') + '</h1></div>' + stepper(n) +
      '<div class="wiz"><form class="card form-card" data-form="step' + n + '" novalidate>' + body + nav + '</form>' + GH.summaryHtml() + '</div></div></div>';
  }
  function nav(n, nextLbl, nextDisabled) {
    return '<div class="wiz-nav">' + (n > 1 ? '<a class="btn btn-secondary" href="#/order/' + (n - 1) + '">' + ic('back') + ' ' + t('back') + '</a>' : '<a class="btn btn-secondary" href="#/pricing">' + ic('back') + ' ' + t('back') + '</a>') +
      '<button type="submit" class="btn btn-primary btn-lg" data-submit="step' + n + '">' + nextLbl + ' ' + ic('arrow') + '</button></div>';
  }
  function errMsg(id, key) { return '<div class="err" id="' + id + '" role="alert">' + ic('alert') + '<span>' + t(key) + '</span></div>'; }
  function demoFill(q) {
    var s = GH.state;
    if (q.get('demo')) {
      if (!s.email) s.email = 'krzysztof@example.com';
      if (!s.sub) s.sub = 'kasia-cgm';
      s.consents.terms = true; s.consents.health = true;
      if (!GH.secrets.secret) GH.secrets.secret = 'kR7mQ2xVb9TnLp4YwZ3e';
      if (!GH.secrets.pass) GH.secrets.pass = 'correct-horse-battery-9';
      if (q.get('paid')) { s.plan = 'standard'; s.cur = 'PLN'; s.pay = 'blik'; s.renewOk = true; s.curTouched = true; }
      if (q.get('paypal')) { s.plan = 'standard'; s.pay = 'paypal'; s.renewOk = true; }
    }
  }

  /* ---------- step 1 ---------- */
  GH.route(/^\/order\/1$/, function () {
    var s = GH.state;
    var body = '<h2>' + t('s1_h') + '</h2><p class="muted" style="margin:-10px 0 0">' + t('s1_p') + '</p>' +
      '<div class="tgl-row" style="justify-content:flex-start;margin:0">' +
      '<div class="seg" role="group" aria-label="' + t('billing_period') + '"><button type="button" data-set="per" data-v="m" aria-pressed="' + (s.per === 'm') + '">' + t('monthly') + '</button><button type="button" data-set="per" data-v="y" aria-pressed="' + (s.per === 'y') + '">' + t('yearly') + '<span class="save-tag">' + t('save_pct', { n: GH.saveTag('standard') }) + '</span></button></div>' +
      '<div class="seg" role="group" aria-label="' + t('currency') + '">' + GH.cfg.currencies.map(function (c) { return '<button type="button" data-set="cur" data-v="' + c + '" aria-pressed="' + (s.cur === c) + '">' + c + '</button>'; }).join('') + '</div></div>' +
      '<fieldset><legend class="sr">' + t('plan') + '</legend><div class="choice">' +
      ['trial', 'standard', 'plus'].map(function (p) {
        var pr = GH.price(p, s.per);
        return '<label class="opt"><input type="radio" name="plan" value="' + p + '" data-bind="plan" data-rerender="1"' + (s.plan === p ? ' checked' : '') + '><span style="flex:1"><b>' + t('p_' + p) + (GH.cfg.plans[p].popular ? ' <span class="badge info">' + t('popular') + '</span>' : '') + '</b><span class="muted small">' + t('p_' + p + '_d') + '</span></span>' +
          '<span style="text-align:right;font-weight:800;font-size:1.15rem">' + GH.money(pr) + '<small class="muted" style="display:block;font-weight:500;font-size:.8rem">' + (pr === 0 ? t('days_trial', { days: GH.cfg.trialDays }) : (s.per === 'y' ? t('per_year') : t('per_month'))) + '</small></span></label>';
      }).join('') + '</div></fieldset>' +
      '<div class="banner info" style="margin:0" role="note">' + ic('info') + '<div class="b-body"><b>' + t('beta_title') + '</b>' + t('beta_pricing') + '</div></div>';
    return { title: t('st_plan'), html: wrapWiz(1, body, nav(1, t('next'))) };
  });

  /* ---------- step 2 ---------- */
  GH.route(/^\/order\/2$/, function (m, q) {
    demoFill(q); var s = GH.state, e = s.errors || {}, c = s.consents;
    var pwBlock = s.authMode === 'password' ?
      '<div class="field"><label for="f-pw">' + t('f_password') + '</label><div class="inline"><input class="input" id="f-pw" type="password" data-secret="pass" autocomplete="new-password" aria-describedby="pw-h pw-s"' + (e.pass ? ' aria-invalid="true"' : '') + ' value="' + esc(GH.secrets.pass) + '"><button type="button" class="btn btn-secondary btn-sm" data-toggle-pw="f-pw" aria-label="' + t('show_hide') + '">' + ic('eye') + '</button></div><span class="hint" id="pw-h">' + t('pw_hint') + '</span>' +
      '<div class="strength" id="pw-s"><div class="sbar s' + GH.strength(GH.secrets.pass) + '">' + [1, 2, 3, 4].map(function (i) { return '<i class="' + (i <= GH.strength(GH.secrets.pass) ? 'on' : '') + '"></i>'; }).join('') + '</div><span class="small" id="pw-s-t">' + t('str_' + GH.strength(GH.secrets.pass)) + '</span></div>' + (e.pass ? errMsg('e-pass', 'e_pass') : '') + '</div>' :
      '<div class="banner info" style="margin:0" role="note">' + ic('mail') + '<div class="b-body">' + t('magic_note') + '</div></div>';
    var body = '<h2>' + t('s2_h') + '</h2>' +
      '<div class="field"><label for="f-email">' + t('f_email') + '</label><input class="input" id="f-email" type="email" inputmode="email" autocomplete="email" data-bind="email" placeholder="name@example.com"' + (e.email ? ' aria-invalid="true" aria-describedby="e-email"' : '') + ' value="' + esc(s.email) + '">' + (e.email ? errMsg('e-email', 'e_email') : '') + '</div>' +
      '<fieldset><legend>' + t('f_auth') + '</legend><div class="choice">' +
      '<label class="opt"><input type="radio" name="auth" value="password" data-bind="authMode" data-rerender="1"' + (s.authMode === 'password' ? ' checked' : '') + '><span><b>' + t('auth_pw') + '</b><span class="muted small">' + t('auth_pw_d') + '</span></span></label>' +
      '<label class="opt"><input type="radio" name="auth" value="magic" data-bind="authMode" data-rerender="1"' + (s.authMode === 'magic' ? ' checked' : '') + '><span><b>' + t('auth_magic') + '</b><span class="muted small">' + t('auth_magic_d') + '</span></span></label></div></fieldset>' +
      pwBlock +
      '<fieldset><legend>' + t('consents') + '</legend><div class="choice">' +
      '<label class="check"><input type="checkbox" data-bind="consents.terms"' + (c.terms ? ' checked' : '') + (e.terms ? ' aria-invalid="true"' : '') + '><span>' + t('c_terms') + ' <a href="#/terms" target="_blank" rel="noopener">' + t('terms') + '</a> / <a href="#/privacy" target="_blank" rel="noopener">' + t('privacy') + '</a>.</span></label>' +
      '<label class="check"><input type="checkbox" data-bind="consents.health"' + (c.health ? ' checked' : '') + (e.terms ? ' aria-invalid="true"' : '') + '><span>' + t('c_health') + '</span></label>' +
      '<label class="check"><input type="checkbox" data-bind="consents.adult"' + (c.adult ? ' checked' : '') + '><span>' + t('c_adult') + '</span></label>' +
      '<label class="check"><input type="checkbox" data-bind="consents.marketing"' + (c.marketing ? ' checked' : '') + '><span>' + t('c_marketing') + '</span></label></div>' + (e.terms ? errMsg('e-terms', 'e_terms') : '') + '</fieldset>';
    return { title: t('st_account'), html: wrapWiz(2, body, nav(2, t('next'))) };
  });

  /* ---------- step 3 ---------- */
  function subStatusHtml(v) {
    var st = GH.subStatus(v);
    if (st === 'empty') return '<span class="hint">' + t('sub_hint') + '</span>';
    if (st === 'invalid') return '<span class="err">' + ic('alert') + t('sub_invalid') + '</span>';
    if (st === 'taken') return '<span class="err">' + ic('x') + t('sub_taken', { name: esc(v.toLowerCase()) }) + ' <span class="muted">' + t('sub_try') + ' <button type="button" class="btn btn-ghost" style="min-height:32px;padding:0 6px" data-sub-suggest="' + esc(v.toLowerCase()) + '-cgm">' + esc(v.toLowerCase()) + '-cgm</button></span></span>';
    return '<span class="okmsg">' + ic('check') + t('sub_ok', { addr: esc(v.toLowerCase() + '.' + GH.cfg.domain) }) + '</span>';
  }
  GH.updSub = function (immediate) {
    var el = $('#sub-status'); if (!el) return;
    var v = GH.state.sub;
    clearTimeout(GH._subT);
    if (GH.subStatus(v) === 'empty' || GH.subStatus(v) === 'invalid' || immediate) { el.innerHTML = subStatusHtml(v); GH.updSummary(); return; }
    el.innerHTML = '<span class="muted"><span class="spin"></span> ' + t('sub_checking') + '</span>';
    GH._subT = setTimeout(function () { var e2 = $('#sub-status'); if (e2) { e2.innerHTML = subStatusHtml(GH.state.sub); GH.announce($('#sub-status').textContent); } }, 700);
    GH.updSummary();
  };
  GH.updSecret = function () {
    var sc = GH.strength(GH.secrets.secret), el = $('#sec-s');
    if (!el) return;
    el.innerHTML = '<div class="sbar s' + sc + '">' + [1, 2, 3, 4].map(function (i) { return '<i class="' + (i <= sc ? 'on' : '') + '"></i>'; }).join('') + '</div><span class="small">' + t('str_' + sc) + ' · ' + t('sec_len', { n: GH.secrets.secret.length }) + '</span>';
  };
  GH.updRange = function () {
    var th = GH.state.th, el = $('#range-vis'); if (!el) return;
    var lo = 40, hi = 400, p = function (v) { return Math.max(0, Math.min(100, (v - lo) / (hi - lo) * 100)); };
    el.style.setProperty('--l1', p(th.low) + '%'); el.style.setProperty('--l2', p(th.bottom) + '%'); el.style.setProperty('--h1', p(th.top) + '%'); el.style.setProperty('--h2', p(th.high) + '%');
    el.innerHTML = [['low', th.low], ['bottom', th.bottom], ['top', th.top], ['high', th.high]].map(function (x) { return '<span style="left:' + Math.max(6, Math.min(94, p(x[1]))) + '%">' + conv(x[1]) + '</span>'; }).join('');
  };
  function srcFields() {
    var s = GH.state, S = SOURCES[s.src], h = '';
    S.fields.forEach(function (f) {
      var isPw = f[0] === 'pw', val = isPw ? GH.secrets.pw : (s.srcF.user || '');
      h += '<div class="field"><label for="src-' + f[0] + '">' + t(f[1]) + '</label><input class="input" id="src-' + f[0] + '" type="' + f[2] + '" autocomplete="off" ' + (isPw ? 'data-secret="pw"' : 'data-bind="srcF.user"') + ' value="' + esc(val) + '"></div>';
    });
    if (S.region) h += '<div class="field"><label for="src-region">' + t('f_region') + '</label><select class="input" id="src-region" data-bind="srcF.region">' + S.region.map(function (r) { var lbl = /^r_/.test(r[1]) ? t(r[1]) : r[1]; return '<option value="' + r[0] + '"' + (s.srcF.region === r[0] ? ' selected' : '') + '>' + lbl + '</option>'; }).join('') + '</select></div>';
    return h;
  }
  GH.route(/^\/order\/3$/, function (m, q) {
    demoFill(q); var s = GH.state, e = s.errors || {}, mm = s.units === 'mmol', S = SOURCES[s.src];
    var thF = [['low', 'th_low'], ['bottom', 'th_bottom'], ['top', 'th_top'], ['high', 'th_high']];
    var body = '<h2>' + t('s3_h') + '</h2><p class="muted" style="margin:-10px 0 0">' + t('s3_p') + '</p>' +
      '<div class="field"><label for="f-sub">' + t('f_sub') + '</label><div class="sub-row"><input class="input" id="f-sub" type="text" data-bind="sub" data-live="sub" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="' + t('sub_ph') + '" aria-describedby="sub-status"' + (e.sub ? ' aria-invalid="true"' : '') + ' value="' + esc(s.sub) + '"><span class="suffix">.' + esc(GH.cfg.domain) + '</span></div><div id="sub-status" aria-live="polite">' + subStatusHtml(s.sub) + '</div></div>' +
      '<div class="field"><label for="f-sec">' + t('f_secret') + '</label><div class="inline"><input class="input mono" id="f-sec" type="password" data-secret="secret" data-live="secret" autocomplete="new-password" aria-describedby="sec-h sec-s"' + (e.secret ? ' aria-invalid="true"' : '') + ' value="' + esc(GH.secrets.secret) + '"><button type="button" class="btn btn-secondary btn-sm" data-toggle-pw="f-sec" aria-label="' + t('show_hide') + '">' + ic('eye') + '</button><button type="button" class="btn btn-secondary btn-sm" data-act="gensecret">' + ic('refresh') + ' <span>' + t('generate') + '</span></button></div>' +
      '<span class="hint" id="sec-h">' + t('sec_hint') + '</span><div class="strength" id="sec-s"></div>' + (e.secret ? errMsg('e-secret', 'e_secret') : '') + '</div>' +
      '<fieldset><legend>' + t('f_units') + '</legend><div class="grid2"><label class="opt"><input type="radio" name="units" value="mgdl" data-bind="units" data-rerender="1"' + (!mm ? ' checked' : '') + '><span><b>mg/dL</b><span class="muted small">' + t('units_mgdl') + '</span></span></label><label class="opt"><input type="radio" name="units" value="mmol" data-bind="units" data-rerender="1"' + (mm ? ' checked' : '') + '><span><b>mmol/L</b><span class="muted small">' + t('units_mmol') + '</span></span></label></div></fieldset>' +
      '<fieldset><legend>' + t('f_thresholds') + ' (' + (mm ? 'mmol/L' : 'mg/dL') + ')</legend><div class="grid4">' + thF.map(function (f) { return '<div class="field"><label for="th-' + f[0] + '" class="small">' + t(f[1]) + '</label><input class="input" id="th-' + f[0] + '" inputmode="decimal" data-th="' + f[0] + '" value="' + conv(s.th[f[0]]) + '"></div>'; }).join('') + '</div>' +
      '<div class="range-vis" id="range-vis" style="margin-top:10px" role="img" aria-label="' + t('th_vis') + '"></div><span class="hint">' + t('th_hint') + '</span>' + (e.th ? errMsg('e-th', 'e_th') : '') + '</fieldset>' +
      '<div class="field"><label for="f-src">' + t('f_source') + '</label><select class="input" id="f-src" data-bind="src" data-rerender="1">' +
      [['dexcom', 'Dexcom Share'], ['libre', 'LibreLinkUp (FreeStyle Libre)'], ['xdrip', 'xDrip+ / AAPS / Loop / Juggluco'], ['carelink', 'Medtronic CareLink'], ['glooko', 'Glooko'], ['none', t('src_none')]].map(function (o) { return '<option value="' + o[0] + '"' + (s.src === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></div>' +
      '<div class="card flat" style="display:grid;gap:14px;background:var(--surface2)">' + '<div class="hint" style="color:var(--text)">' + ic('info') + ' ' + t(S.help) + '</div>' + srcFields() + (S.fields.length ? '<span class="hint">' + ic('lock') + ' ' + t('src_secure') + '</span>' : '') + '</div>' +
      '<div class="grid2"><div class="field"><label for="f-tz">' + t('f_tz') + '</label><select class="input" id="f-tz" data-bind="tz">' + (TZS.indexOf(s.tz) < 0 ? [s.tz] : []).concat(TZS).map(function (z) { return '<option' + (s.tz === z ? ' selected' : '') + '>' + z + '</option>'; }).join('') + '</select></div>' +
      '<div class="field"><label for="f-nsl">' + t('f_nslang') + '</label><select class="input" id="f-nsl" data-bind="nsLang">' + GH.cfg.langs.map(function (l) { return '<option value="' + l.code + '"' + (s.nsLang === l.code ? ' selected' : '') + '>' + l.label + '</option>'; }).join('') + '</select></div></div>' +
      '<label class="toggle"><input type="checkbox" role="switch" data-bind="alarms"' + (s.alarms ? ' checked' : '') + '><span>' + t('f_alarms') + '</span></label>';
    return { title: t('st_ns'), html: wrapWiz(3, body, nav(3, t('next'))), after: function () { GH.updSecret(); GH.updRange(); } };
  });

  /* ---------- step 4 (+ states) ---------- */
  function payBlock(state) {
    var s = GH.state, pr = GH.price(s.plan, s.per), free = pr === 0, e = s.errors || {};
    var nd = GH.nextDate(s.plan, s.per);
    var body = '<h2>' + t('s4_h') + '</h2>';
    if (state === 'blik-error') body += '<div class="banner bad" role="alert">' + ic('alert') + '<div class="b-body"><b>' + t('blik_err_h') + '</b>' + t('blik_err_p') + '<div class="btn-row"><button type="button" class="btn btn-primary btn-sm" data-act="blikretry">' + t('try_again') + '</button><button type="button" class="btn btn-secondary btn-sm" data-act="usepaypal">' + t('use_paypal') + '</button></div></div></div>';
    if (free) {
      body += '<div class="free-box">' + ic('check') + '<div><b>' + t('free_h') + '</b><p style="margin:.3em 0 0">' + t('free_p', { days: GH.cfg.trialDays, d: GH.date(nd) }) + '</p></div></div>' +
        '<div class="arch" role="note">' + ic('info') + '<div>' + t('arch_free') + '</div></div>' +
        '<label class="check"><input type="checkbox" data-bind="renewOk"' + (s.renewOk ? ' checked' : '') + (e.renew ? ' aria-invalid="true"' : '') + '><span>' + t('renew_free') + '</span></label>' + (e.renew ? errMsg('e-renew', 'e_renew') : '');
    } else {
      var pl = s.cur === 'PLN';
      body += '<fieldset><legend>' + t('pay_method') + '</legend><div class="paytabs">' +
        '<label class="paytab"><input type="radio" name="pay" value="paypal" data-bind="pay" data-rerender="1"' + (s.pay === 'paypal' ? ' checked' : '') + '><span style="font-size:1.1rem">PayPal</span><small>' + t('pay_paypal_d') + '</small></label>' +
        '<label class="paytab' + (pl ? '' : ' dis') + '"><input type="radio" name="pay" value="blik" data-bind="pay" data-rerender="1"' + (s.pay === 'blik' ? ' checked' : '') + '><span style="font-size:1.1rem">BLIK</span><small>' + (pl ? t('pay_blik_d') : t('pay_blik_pln')) + '</small></label>' +
        '<label class="paytab"><input type="radio" name="pay" value="card" data-bind="pay" data-rerender="1"' + (s.pay === 'card' ? ' checked' : '') + '><span style="font-size:1.1rem">' + t('pay_card') + '</span><small>Visa · Mastercard</small></label></div></fieldset>';
      if (s.pay === 'blik') {
        if (!pl) body += '<div class="banner warn" style="margin:0" role="note">' + ic('alert') + '<div class="b-body">' + t('blik_pln_only') + '<div class="btn-row"><button type="button" class="btn btn-secondary btn-sm" data-set="cur" data-v="PLN">' + t('switch_pln') + '</button></div></div></div>';
        else body += '<div class="field"><label for="f-blik">' + t('f_blik') + '</label><input class="input blik-code" id="f-blik" inputmode="numeric" maxlength="6" pattern="[0-9]{6}" autocomplete="one-time-code" data-secret="blik" placeholder="••••••" aria-describedby="blik-h"' + (e.blik ? ' aria-invalid="true"' : '') + ' value="' + esc(GH.secrets.blik) + '"><span class="hint" id="blik-h">' + t('blik_hint') + '</span>' + (e.blik ? errMsg('e-blik', 'e_blik') : '') + '</div>';
      } else if (s.pay === 'paypal') {
        body += '<div class="field"><button type="button" class="btn btn-paypal btn-lg" data-act="paypalmock">' + t('paypal_btn') + '</button><span class="hint">' + t('paypal_hint') + '</span></div>';
      } else {
        body += '<div class="field"><label for="f-card">' + t('f_card') + '</label><input class="input mono" id="f-card" inputmode="numeric" autocomplete="cc-number" placeholder="4242 4242 4242 4242" data-secret="card"></div><div class="grid2"><div class="field"><label for="f-exp">' + t('f_exp') + '</label><input class="input mono" id="f-exp" autocomplete="cc-exp" placeholder="MM/YY"></div><div class="field"><label for="f-cvc">CVC</label><input class="input mono" id="f-cvc" inputmode="numeric" autocomplete="cc-csc" placeholder="123"></div></div><span class="hint">' + ic('lock') + ' ' + t('card_hint') + '</span>';
      }
      body += '<div class="arch" role="note">' + ic('info') + '<div>' + t('arch_paid') + '</div></div>' +
        '<label class="check"><input type="checkbox" data-bind="renewOk"' + (s.renewOk ? ' checked' : '') + (e.renew ? ' aria-invalid="true"' : '') + '><span>' + t('renew_paid', { p: GH.money(pr), per: s.per === 'y' ? t('year_w') : t('month_w'), d: GH.date(nd) }) + '</span></label>' + (e.renew ? errMsg('e-renew', 'e_renew') : '');
    }
    body += '<p class="muted small" style="margin:0">' + ic('clock') + ' ' + (free ? t('reminder_free') : t('reminder_paid')) + '</p>';
    return wrapWiz(4, body, '<div class="wiz-nav"><a class="btn btn-secondary" href="#/order/3">' + ic('back') + ' ' + t('back') + '</a><button type="submit" class="btn btn-primary btn-lg" data-submit="step4" id="pay-btn">' + (free ? t('create_free') : t('pay_now', { p: GH.money(pr) })) + ' ' + ic('arrow') + '</button></div>');
  }
  GH.route(/^\/order\/4(?:\/(blik-error|free))?$/, function (m, q) {
    demoFill(q); var s = GH.state;
    if (m[1] === 'blik-error') { s.plan = 'standard'; s.cur = 'PLN'; s.pay = 'blik'; s.curTouched = true; if (!s.sub) s.sub = 'kasia-cgm'; }
    if (m[1] === 'free') { s.plan = 'trial'; }
    if (!q.get('demo') && !m[1] && GH.subStatus(s.sub) !== 'ok' && !s.errors.__noguard) { /* allow direct visit in prototype */ }
    return { title: t('st_pay'), html: payBlock(m[1]) };
  });

  /* ---------- provisioning ---------- */
  var PSTEPS = ['pv_pay', 'pv_container', 'pv_db', 'pv_ssl', 'pv_ready'];
  GH.route(/^\/provision$/, function (m, q) {
    var s = GH.state, hold = q.get('hold') ? parseInt(q.get('hold'), 10) : -1, free = GH.price(s.plan) === 0;
    var sub = (s.sub || 'kasia-cgm') + '.' + GH.cfg.domain;
    function list(idx) {
      return PSTEPS.map(function (k, i) {
        var st = i < idx ? 'done' : (i === idx ? 'run' : 'wait');
        if (idx >= PSTEPS.length) st = 'done';
        var name = (i === 0 && free) ? t('pv_account') : t(k);
        return '<li class="' + st + '"><span class="pi">' + (st === 'done' ? ic('check') : '') + '</span><span class="pt">' + name + '<span class="ps">' + t(k + '_d') + '</span></span>' + (st === 'done' ? '<span class="badge ok">' + t('pv_done') + '</span>' : (st === 'run' ? '<span class="badge info">' + t('pv_running') + '</span>' : '<span class="badge neutral">' + t('pv_waiting') + '</span>')) + '</li>';
      }).join('');
    }
    function readyHtml() {
      return '<div class="ready" role="status"><h2 style="margin:0 0 6px">' + ic('check') + ' ' + t('pv_ready_h') + '</h2><p style="margin:0">' + t('pv_ready_p') + '</p>' +
        '<div class="urlbox"><span style="flex:1">https://' + esc(sub) + '</span><button type="button" class="btn btn-secondary btn-sm" data-copy="https://' + esc(sub) + '">' + ic('copy') + ' ' + t('copy') + '</button></div>' +
        '<div class="btn-row"><button type="button" class="btn btn-primary" data-act="openns">' + ic('external') + ' ' + t('open_ns') + '</button><a class="btn btn-secondary" href="#/dashboard">' + t('go_dash') + '</a></div>' +
        '<p class="muted small" style="margin:14px 0 0">' + t('pv_next') + '</p></div>';
    }
    var idx = hold >= 0 ? hold : 0, total = PSTEPS.length;
    var html = '<div class="page"><div class="wrap"><div class="prov card" style="padding:32px"><h1 style="font-size:clamp(1.6rem,3.5vw,2.2rem)">' + t('pv_h') + '</h1><p class="muted">' + t('pv_p') + '</p>' +
      '<div class="pbar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + Math.round(idx / total * 100) + '" id="pbar" aria-label="' + t('pv_h') + '"><i style="width:' + Math.round((idx + 0.5) / total * 100) + '%"></i></div>' +
      '<ol class="plist" id="plist">' + list(idx) + '</ol><div id="pready"></div></div></div></div>';
    return {
      title: t('pv_h'), html: html, after: function () {
        if (hold >= 0) return;
        var i = 0, timer = setInterval(function () {
          i++;
          var pl = $('#plist'); if (!pl) { clearInterval(timer); return; }
          pl.innerHTML = list(i);
          var b = $('#pbar'); b.setAttribute('aria-valuenow', Math.min(100, Math.round(i / total * 100))); b.firstChild.style.width = Math.min(100, Math.round((i + (i < total ? 0.5 : 0)) / total * 100)) + '%';
          if (i >= total) { clearInterval(timer); $('#pready').innerHTML = readyHtml(); GH.announce(t('pv_ready_h')); }
        }, 1500);
        GH.cleanup = function () { clearInterval(timer); };
      }
    };
  });

  /* ---------- waitlist ---------- */
  GH.route(/^\/waitlist$/, function (m, q) {
    var s = GH.state, w = s.waitlist, e = s.errors || {}, full = GH.cap.full();
    var h = '<div class="page"><div class="wrap" style="max-width:760px"><h1 style="font-size:clamp(1.7rem,3.5vw,2.4rem)">' + t('wl_h') + '</h1>';
    h += full ? '<div class="banner warn" role="status">' + ic('alert') + '<div class="b-body"><b>' + t('wl_full_h') + '</b>' + t('wl_full_p', { n: GH.cap.total() }) + '</div></div>' : '<p class="muted">' + t('wl_open_p') + '</p>';
    if (w) {
      h += '<div class="ready" role="status"><h2 style="margin:0 0 6px">' + ic('check') + ' ' + t('wl_ok_h') + '</h2><p style="margin:0">' + t('wl_ok_p', { email: esc(w.email), pos: w.pos }) + '</p><div class="btn-row" style="margin-top:14px"><a class="btn btn-secondary" href="#/">' + t('nav_home') + '</a><a class="btn btn-ghost" href="#/status">' + t('nav_status') + '</a></div></div>';
    } else {
      h += '<form class="card form-card" data-form="waitlist" novalidate><div class="field"><label for="w-email">' + t('f_email') + '</label><input class="input" id="w-email" type="email" inputmode="email" autocomplete="email" data-bind="email"' + (e.wemail ? ' aria-invalid="true" aria-describedby="e-wemail"' : '') + ' value="' + esc(s.email) + '">' + (e.wemail ? errMsg('e-wemail', 'e_email') : '') + '</div>' +
        '<div class="grid2"><div class="field"><label for="w-plan">' + t('wl_plan') + '</label><select class="input" id="w-plan" data-bind="plan">' + ['trial', 'standard', 'plus'].map(function (p) { return '<option value="' + p + '"' + (s.plan === p ? ' selected' : '') + '>' + t('p_' + p) + '</option>'; }).join('') + '</select></div>' +
        '<div class="field"><label for="w-src">' + t('f_source') + '</label><select class="input" id="w-src" data-bind="src">' + [['dexcom', 'Dexcom Share'], ['libre', 'LibreLinkUp'], ['xdrip', 'xDrip+ / AAPS / Loop'], ['carelink', 'Medtronic CareLink'], ['glooko', 'Glooko'], ['none', t('src_none')]].map(function (o) { return '<option value="' + o[0] + '"' + (s.src === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></div></div>' +
        '<label class="check"><input type="checkbox" data-bind="consents.wl"' + (s.consents.wl ? ' checked' : '') + (e.wconsent ? ' aria-invalid="true"' : '') + '><span>' + t('wl_consent') + ' <a href="#/privacy" target="_blank" rel="noopener">' + t('privacy') + '</a>.</span></label>' + (e.wconsent ? errMsg('e-wconsent', 'e_wl_consent') : '') +
        '<div class="btn-row"><button type="submit" class="btn btn-primary btn-lg" data-submit="waitlist">' + t('wl_btn') + '</button></div><p class="muted small" style="margin:0">' + t('wl_note', { n: GH.cfg.capacity.waitlist }) + '</p></form>';
    }
    return { title: t('wl_h'), html: h + '</div></div>' };
  });
  GH.route(/^\/sim\/(full|open)$/, function (m) { GH.state.capSim = m[1] === 'full' ? 'full' : 'open'; GH.save(); setTimeout(function () { location.hash = '#/'; }, 0); return { title: '', html: '' }; });
})();
