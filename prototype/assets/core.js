/* GlucoHost prototype – core: state, i18n, routing, helpers */
(function () {
  'use strict';
  var GH = window.GH;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  GH.$ = $; GH.$$ = $$;
  GH.esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  GH.ic = function (n, cls) { return '<svg class="ic ' + (cls || '') + '" aria-hidden="true"><use href="#i-' + n + '"/></svg>'; };

  /* ---------- state ---------- */
  var SKEY = 'gh-state-v1', VOLATILE = { pass: 1, secret: 1, pw: 1, blik: 1, card: 1 };
  function defaults() {
    var tz = 'Europe/Warsaw';
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || tz; } catch (e) { /* keep default */ }
    return {
      lang: 'en', cur: 'EUR', curTouched: false, per: 'm', plan: 'trial',
      email: '', authMode: 'password', consents: { terms: false, health: false, adult: false, marketing: false },
      sub: '', units: 'mgdl', th: { low: 55, bottom: 80, top: 180, high: 260 },
      src: 'dexcom', srcF: { region: 'eu' }, tz: tz, nsLang: 'en', alarms: true,
      pay: 'paypal', renewOk: false, capSim: null, waitlist: null, errors: {},
      sess: { canceled: false, plan: 'standard', per: 'm', autoRenew: true, restarted: false }
    };
  }
  GH.state = defaults();
  GH.secrets = { pass: '', secret: '', pw: '', blik: '', card: '' };
  try {
    var saved = JSON.parse(localStorage.getItem(SKEY) || 'null');
    if (saved) { GH.state = Object.assign(defaults(), saved); GH.state.consents = Object.assign(defaults().consents, saved.consents); GH.state.th = Object.assign(defaults().th, saved.th); GH.state.sess = Object.assign(defaults().sess, saved.sess); }
  } catch (e) { /* ignore corrupted state */ }
  GH.save = function () { try { localStorage.setItem(SKEY, JSON.stringify(GH.state, function (k, v) { return VOLATILE[k] ? undefined : v; })); } catch (e) { /* storage unavailable */ } };
  GH.resetState = function () { GH.state = defaults(); GH.save(); };
  GH.setPath = function (path, val) { var o = GH.state, p = path.split('.'); for (var i = 0; i < p.length - 1; i++) o = o[p[i]]; o[p[p.length - 1]] = val; };
  GH.getPath = function (path) { var o = GH.state, p = path.split('.'); for (var i = 0; i < p.length; i++) { if (o == null) return undefined; o = o[p[i]]; } return o; };

  /* ---------- i18n ---------- */
  GH.t = function (k, v) {
    v = v || {};
    var d = GH.dict[GH.state.lang] || {};
    var s = d[k]; if (s == null) s = GH.dict.en[k];
    if (s == null) { if (window.console) console.warn('i18n missing', k); return k; }
    return s.replace(/\{(\w+)\}/g, function (m, n) {
      if (n in v) return v[n];
      if (n === 'brand') return GH.cfg.brand;
      if (n === 'domain') return GH.cfg.domain;
      return m;
    });
  };
  GH.locale = function () { return GH.cfg.langs.filter(function (l) { return l.code === GH.state.lang; })[0].locale; };
  GH.money = function (n, cur) {
    return new Intl.NumberFormat(GH.locale(), { style: 'currency', currency: cur || GH.state.cur, minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 }).format(n);
  };
  GH.date = function (d) { return new Intl.DateTimeFormat(GH.locale(), { dateStyle: 'medium' }).format(d); };
  GH.addDays = function (n, from) { var d = new Date(from || Date.now()); d.setDate(d.getDate() + n); return d; };
  GH.addMonths = function (n, from) { var d = new Date(from || Date.now()); d.setMonth(d.getMonth() + n); return d; };
  GH.price = function (plan, per, cur) { return GH.cfg.prices[cur || GH.state.cur][plan][per || GH.state.per]; };
  GH.planName = function (p) { return GH.t('p_' + p); };
  GH.nextDate = function (plan, per) {
    if (plan === 'trial') return GH.addDays(GH.cfg.trialDays);
    return per === 'y' ? GH.addMonths(12) : GH.addMonths(1);
  };
  GH.saveTag = function (plan) {
    var m = GH.price(plan, 'm'), y = GH.price(plan, 'y');
    return m ? Math.round((1 - y / (m * 12)) * 100) : 0;
  };


  /* ---------- capacity (beta seats) ---------- */
  GH.cap = {
    total: function () { return GH.cfg.capacity.total; },
    taken: function () { return GH.state.capSim === 'full' ? GH.cfg.capacity.total : (GH.state.capSim === 'open' ? 41 : GH.cfg.capacity.taken); },
    free: function () { return Math.max(0, GH.cap.total() - GH.cap.taken()); },
    full: function () { return GH.cap.free() === 0; },
    pct: function () { return Math.round(GH.cap.taken() / GH.cap.total() * 100); }
  };
  GH.startHref = function () { return GH.cap.full() ? '#/waitlist' : '#/order/1'; };

  /* ---------- feedback ---------- */
  GH.announce = function (msg) { var l = $('#live'); l.textContent = ''; setTimeout(function () { l.textContent = msg; }, 30); };
  GH.toast = function (msg) {
    var old = $('.toast'); if (old) old.remove();
    var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
    document.body.appendChild(t); setTimeout(function () { if (t.parentNode) t.remove(); }, 3200);
  };
  GH.dialog = function (html, mount) {
    var d = document.createElement('dialog'); d.className = 'modal';
    d.setAttribute('aria-labelledby', 'dlg-title');
    d.innerHTML = '<div class="modal-in">' + html + '</div>';
    document.body.appendChild(d);
    d.addEventListener('close', function () { d.remove(); });
    d.addEventListener('click', function (e) { if (e.target === d) d.close(); });
    if (mount) mount(d);
    d.showModal();
    return d;
  };

  /* ---------- theme / lang / currency ---------- */
  GH.setTheme = function (t) { document.documentElement.dataset.theme = t; try { localStorage.setItem('gh-theme', t); } catch (e) { /* ignore */ } };
  GH.setLang = function (l) {
    GH.state.lang = l; document.documentElement.lang = l;
    if (!GH.state.curTouched) GH.state.cur = (l === 'pl') ? 'PLN' : 'EUR';
    GH.save(); GH.render(true);
    var ls = $('#langsel'); if (ls) ls.focus();
  };

  /* ---------- routing ---------- */
  GH.routes = [];
  GH.route = function (re, fn) { GH.routes.push([re, fn]); };
  GH.parseHash = function () {
    var h = location.hash.replace(/^#/, '') || '/';
    var parts = h.split('?');
    var path = parts[0].replace(/\/+$/, '') || '/';
    return { path: path, q: new URLSearchParams(parts[1] || '') };
  };
  GH.go = function (h) { if (location.hash === h) GH.render(); else location.hash = h; };
  GH.rerender = function () {
    var ae = document.activeElement, key = null;
    if (ae && ae.dataset && ae.dataset.bind) key = { b: ae.dataset.bind, v: ae.type === 'radio' ? ae.value : null };
    else if (ae && ae.dataset && ae.dataset.set) key = { s: ae.dataset.set, v: ae.dataset.v };
    var y = window.scrollY; GH.render(true); window.scrollTo(0, y);
    if (key) {
      var sel = key.s ? '[data-set="' + key.s + '"][data-v="' + key.v + '"]' : '[data-bind="' + key.b + '"]' + (key.v != null ? '[value="' + key.v + '"]' : '');
      var el = $(sel); if (el) el.focus({ preventScroll: true });
    }
  };

  var lastPath = null;
  GH.render = function (keep) {
    var r = GH.parseHash(), view = null, m;
    for (var i = 0; i < GH.routes.length; i++) { m = r.path.match(GH.routes[i][0]); if (m) { view = GH.routes[i][1](m, r.q); break; } }
    if (!view) view = GH.views.notFound();
    GH.cur = r;
    if (GH.cleanup) { GH.cleanup(); GH.cleanup = null; }
    $('#app').innerHTML = view.html;
    document.title = (view.title ? view.title + ' – ' : '') + GH.cfg.brand + ' (' + GH.t('proto_word') + ')';
    GH.renderChrome(view);
    if (view.after) view.after();
    if (!keep && lastPath !== r.path) {
      if (view.scroll) { var el = document.getElementById(view.scroll); if (el) el.scrollIntoView({ block: 'start' }); else window.scrollTo(0, 0); }
      else window.scrollTo(0, 0);
      if (lastPath !== null) { $('#main').focus({ preventScroll: true }); GH.announce(view.title || ''); }
    }
    lastPath = r.path;
  };

  /* ---------- chrome: header, footer, prototype menu ---------- */
  GH.renderChrome = function (view) {
    var s = GH.state, t = GH.t, cfg = GH.cfg;
    var dr = $('#draft');
    dr.hidden = !cfg.brandDraft; dr.textContent = t('draft_note', { brand: cfg.brand });
    $('.skip').textContent = t('skip');
    var dark = document.documentElement.dataset.theme === 'dark';
    var langs = cfg.langs.map(function (l) {
      return '<option value="' + l.code + '"' + (l.soon ? ' disabled' : '') + (l.code === s.lang ? ' selected' : '') + '>' + l.label + (l.soon ? ' (' + t('soon') + ')' : '') + '</option>';
    }).join('');
    var open = $('#nav') && $('#nav').classList.contains('open');
    $('#hdr').innerHTML =
      '<div class="wrap">' +
      '<a class="logo" href="#/" aria-label="' + GH.esc(cfg.brand) + ' – ' + t('nav_home') + '"><span class="logo-mark">' + GH.ic('drop') + '</span><span class="nm">' + GH.esc(cfg.brand) + '</span><span class="beta-tag">' + t('beta') + '</span></a>' +
      '<nav id="nav" class="nav' + (open ? ' open' : '') + '" aria-label="' + t('nav_main') + '">' +
      '<a href="#/how">' + t('nav_how') + '</a><a href="#/pricing">' + t('nav_pricing') + '</a><a href="#/faq">' + t('nav_faq') + '</a><a href="#/dashboard">' + t('nav_dash') + '</a></nav>' +
      '<div class="hdr-actions">' +
      '<label class="sr" for="langsel">' + t('language') + '</label><select id="langsel" class="lang" data-change="lang">' + langs + '</select>' +
      '<button type="button" class="iconbtn" data-act="theme" aria-label="' + (dark ? t('theme_light') : t('theme_dark')) + '">' + GH.ic(dark ? 'sun' : 'moon') + '</button>' +
      '<a class="btn btn-secondary btn-sm signin" href="#/dashboard">' + t('signin') + '</a>' +
      '<a class="btn btn-primary btn-sm hdr-cta" href="' + GH.startHref() + '" data-act="startfree">' + (GH.cap.full() ? t('cta_waitlist') : t('cta_start')) + '</a>' +
      '<button type="button" class="iconbtn menu-btn" data-act="menu" aria-expanded="' + (open ? 'true' : 'false') + '" aria-controls="nav" aria-label="' + t('menu') + '">' + GH.ic('menu') + '</button>' +
      '</div></div>';
    $('#ftr').innerHTML =
      '<div class="wrap"><div class="ftr-grid">' +
      '<div><a class="logo" href="#/"><span class="logo-mark">' + GH.ic('drop') + '</span><span class="nm">' + GH.esc(cfg.brand) + '</span></a>' +
      '<p class="muted" style="margin-top:12px;max-width:30em">' + t('ftr_about') + '</p></div>' +
      '<div><h4>' + t('ftr_product') + '</h4><ul><li><a href="#/how">' + t('nav_how') + '</a></li><li><a href="#/pricing">' + t('nav_pricing') + '</a></li><li><a href="#/faq">' + t('nav_faq') + '</a></li><li><a href="#/status">' + t('nav_status') + '</a></li><li><a href="#/dashboard">' + t('nav_dash') + '</a></li></ul></div>' +
      '<div><h4>' + t('ftr_legal') + '</h4><ul><li><a href="#/terms">' + t('terms') + '</a></li><li><a href="#/privacy">' + t('privacy') + '</a></li><li><a href="mailto:' + cfg.supportEmail + '">' + t('contact') + '</a></li></ul></div>' +
      '</div>' +
      '<div class="disclaimer" style="margin-top:28px" role="note">' + GH.ic('info') + '<div><b>' + t('beta_title') + '</b> ' + t('beta_short') + '</div></div>' +
      '<div class="disclaimer" style="margin-top:12px" role="note">' + GH.ic('alert') + '<div><b>' + t('disc_title') + '</b> ' + t('disc_body') + '</div></div>' +
      '<span class="fine" style="display:block;margin-top:14px;color:var(--muted);font-size:.88rem">© 2026 ' + GH.esc(cfg.brand) + ' · ' + t('ftr_gdpr') + ' · ' + t('ftr_oss') + '</span></div>';
    GH.renderProto();
  };

  GH.protoLinks = function () {
    return [
      ['proto_g_flow', [['#/', 'v_landing'], ['#/order/1', 'v_step1'], ['#/order/2', 'v_step2'], ['#/order/3?demo=1', 'v_step3'], ['#/order/4?demo=1', 'v_step4'], ['#/provision', 'v_prov'], ['#/dashboard', 'v_dash']]],
      ['proto_g_owner', [['#/admin', 'v_admin'], ['#/emails', 'v_emails'], ['#/status', 'v_status']]],
      ['proto_g_states', [['#/status', 'v_status'], ['#/waitlist', 'v_waitlist'], ['#/sim/full', 'v_sim_full'], ['#/sim/open', 'v_sim_open'], ['#/order/4/blik-error', 'v_blik'], ['#/order/4/free?demo=1', 'v_free'], ['#/dashboard/pastdue', 'v_pastdue'], ['#/dashboard/suspended', 'v_suspended'], ['#/dashboard/empty', 'v_empty'], ['#/dashboard/loading', 'v_loading'], ['#/provision?hold=3', 'v_prov_mid']]]
    ];
  };
  GH.renderProto = function () {
    var open = $('#proto').classList.contains('open');
    var h = '<button type="button" data-act="proto" aria-expanded="' + open + '" aria-controls="proto-menu">' + GH.ic('menu') + ' ' + GH.t('proto_btn') + '</button><div class="proto-menu" id="proto-menu">';
    GH.protoLinks().forEach(function (g) {
      h += '<h4>' + GH.t(g[0]) + '</h4>';
      g[1].forEach(function (l) { h += '<a href="' + l[0] + '" data-act="protoclose">' + GH.t(l[1]) + '</a>'; });
    });
    $('#proto').innerHTML = h + '</div>';
  };

  /* ---------- views registry ---------- */
  GH.views = {
    notFound: function () {
      return { title: '404', html: '<div class="page"><div class="wrap empty"><h1>404</h1><p class="muted">' + GH.t('nf') + '</p><a class="btn btn-primary" href="#/">' + GH.t('nav_home') + '</a></div></div>' };
    }
  };

  /* ---------- SVG glucose chart (demo data only) ---------- */
  GH.chart = function () {
    var W = 520, H = 200, n = 40, pts = [], i, v;
    for (i = 0; i < n; i++) { v = 122 + 44 * Math.sin(i / 6.2) + 14 * Math.sin(i / 2.3 + 1) - i * 0.5; pts.push(v); }
    var y = function (val) { return H - 18 - (val - 40) / (300 - 40) * (H - 30); };
    var x = function (k) { return 34 + k / (n - 1) * (W - 48); };
    var d = pts.map(function (p, k) { return (k ? 'L' : 'M') + x(k).toFixed(1) + ' ' + y(p).toFixed(1); }).join(' ');
    var last = pts[n - 1];
    return '<svg class="gchart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + GH.esc(GH.t('chart_alt')) + '">' +
      '<rect x="34" y="' + y(180).toFixed(1) + '" width="' + (W - 48) + '" height="' + (y(70) - y(180)).toFixed(1) + '" rx="6" style="fill:var(--chart-band)"/>' +
      '<g style="stroke:var(--border)" stroke-width="1"><line x1="34" x2="' + (W - 14) + '" y1="' + y(250).toFixed(1) + '" y2="' + y(250).toFixed(1) + '" stroke-dasharray="3 5"/><line x1="34" x2="' + (W - 14) + '" y1="' + y(54).toFixed(1) + '" y2="' + y(54).toFixed(1) + '" stroke-dasharray="3 5"/></g>' +
      '<g style="fill:var(--muted)" font-size="12" font-family="system-ui,sans-serif"><text x="2" y="' + (y(250) + 4).toFixed(1) + '">250</text><text x="2" y="' + (y(180) + 4).toFixed(1) + '">180</text><text x="10" y="' + (y(70) + 4).toFixed(1) + '">70</text></g>' +
      '<path d="' + d + '" fill="none" style="stroke:var(--chart-line)" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<circle cx="' + x(n - 1).toFixed(1) + '" cy="' + y(last).toFixed(1) + '" r="7" style="fill:var(--chart-line);stroke:var(--surface)" stroke-width="3"/></svg>';
  };
  GH.chartLast = function () {
    var i = 39; return Math.round(122 + 44 * Math.sin(i / 6.2) + 14 * Math.sin(i / 2.3 + 1) - i * 0.5);
  };
})();
