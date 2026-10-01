/* GlucoHost prototype – dashboard, admin, emails, status */
(function () {
  'use strict';
  var GH = window.GH, t = function (k, v) { return GH.t(k, v); }, ic = GH.ic, esc = GH.esc;
  var NOW = function () { return new Date(); };

  /* ---------- dashboard ---------- */
  function subOf() { return (GH.state.sub && GH.state.sub !== '' ? GH.state.sub : 'kasia-cgm'); }
  function backupsHtml(suspended) {
    var last = new Date(Date.now() - 3.2 * 3600 * 1000);
    var rows = [[3.2, 'auto'], [27.2, 'auto'], [51.2, 'auto']].map(function (r) { return '<tr><td>' + new Intl.DateTimeFormat(GH.locale(), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(Date.now() - r[0] * 3600 * 1000)) + '</td><td>' + t('bk_auto') + '</td><td class="num">' + (48.2 - r[0] / 50).toFixed(1) + ' MB</td><td class="num"><button type="button" class="btn btn-ghost btn-sm" data-act="export">' + ic('download') + ' ' + t('bk_download') + '</button></td></tr>'; }).join('');
    return '<section class="card c-12" aria-labelledby="bk-h"><h3 id="bk-h"><span>' + ic('db') + ' ' + t('bk_h') + '</span><span class="badge ok">' + t('bk_ok') + '</span></h3>' +
      '<dl class="kv kv4"><dt>' + t('bk_last') + '</dt><dd style="text-align:left">' + new Intl.DateTimeFormat(GH.locale(), { dateStyle: 'medium', timeStyle: 'short' }).format(last) + '</dd><dt>' + t('bk_freq') + '</dt><dd style="text-align:left">' + t('bk_freq_v', { n: GH.cfg.plans[GH.state.sess.plan].feat.indexOf('f_bk90') >= 0 ? 90 : (GH.state.sess.plan === 'trial' ? 7 : 30) }) + '</dd></dl>' +
      '<div class="tbl-wrap"><table class="tbl"><caption class="sr">' + t('bk_h') + '</caption><thead><tr><th scope="col">' + t('bk_when') + '</th><th scope="col">' + t('bk_type') + '</th><th scope="col" class="num">' + t('bk_size') + '</th><th scope="col"><span class="sr">' + t('actions') + '</span></th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<div class="btn-row" style="margin-top:14px"><button type="button" class="btn btn-primary" data-act="export">' + ic('download') + ' ' + t('bk_export_now') + '</button></div><p class="muted small" style="margin:10px 0 0">' + t('bk_note') + (suspended ? ' ' + t('bk_susp') : '') + '</p></section>';
  }
  function dashLoading() {
    var sk = function (w, h) { return '<div class="skel" style="width:' + w + ';height:' + h + 'px;margin:10px 0"></div>'; };
    return '<div class="page" aria-busy="true"><div class="wrap"><div class="dash-h"><div>' + sk('260px', 34) + sk('180px', 18) + '</div></div><p class="muted" role="status"><span class="spin"></span> ' + t('loading') + '</p><div class="dash-grid">' +
      [6, 6, 12, 6, 6].map(function (c) { return '<div class="card c-' + c + '">' + sk('50%', 22) + sk('90%', 16) + sk('80%', 16) + sk('40%', 44) + '</div>'; }).join('') + '</div></div></div>';
  }
  function dashEmpty() {
    return '<div class="page"><div class="wrap"><h1 style="font-size:clamp(1.7rem,3.5vw,2.4rem)">' + t('dash_h') + '</h1><div class="card empty"><div class="eic">' + ic('server') + '</div><h2>' + t('empty_h') + '</h2><p class="muted" style="max-width:32em;margin:0 auto 20px">' + t('empty_p') + '</p><a class="btn btn-primary btn-lg" href="' + GH.startHref() + '">' + (GH.cap.full() ? t('cta_waitlist') : t('cta_start')) + '</a></div></div></div>';
  }
  GH.route(/^\/dashboard(?:\/(pastdue|suspended|empty|loading))?$/, function (m) {
    var mode = m[1] || '', s = GH.state, ss = s.sess;
    if (mode === 'loading') return { title: t('loading'), html: dashLoading() };
    if (mode === 'empty') return { title: t('dash_h'), html: dashEmpty() };
    var plan = ss.plan, per = ss.per, pr = GH.price(plan, per), sub = subOf(), url = 'https://' + sub + '.' + GH.cfg.domain;
    var susp = mode === 'suspended', pd = mode === 'pastdue', canc = ss.canceled;
    var nextD = GH.addDays((pd || susp) ? -2 : (canc ? 19 : 23));
    var h = '<div class="page"><div class="wrap"><div class="dash-h"><div><h1 style="font-size:clamp(1.7rem,3.5vw,2.4rem);margin:0">' + t('dash_h') + '</h1><p class="muted" style="margin:4px 0 0">' + esc(s.email || 'krzysztof@example.com') + '</p></div><a class="btn btn-secondary btn-sm" href="#/emails">' + ic('mail') + ' ' + t('v_emails') + '</a></div>';
    if (pd) h += '<div class="banner warn" role="alert">' + ic('alert') + '<div class="b-body"><b>' + t('dun_pd_h') + '</b>' + t('dun_pd_p', { d: GH.date(GH.addDays(5)) }) + '<div class="btn-row"><button type="button" class="btn btn-primary btn-sm" data-act="paynow">' + t('dun_pay') + '</button><a class="btn btn-secondary btn-sm" href="#/order/4">' + t('dun_method') + '</a></div></div></div>';
    if (susp) h += '<div class="banner bad" role="alert">' + ic('alert') + '<div class="b-body"><b>' + t('dun_s_h') + '</b>' + t('dun_s_p', { d: GH.date(GH.addDays(25)) }) + '<div class="btn-row"><button type="button" class="btn btn-primary btn-sm" data-act="paynow">' + t('dun_resume') + '</button><button type="button" class="btn btn-secondary btn-sm" data-act="export">' + ic('download') + ' ' + t('bk_export_now') + '</button></div></div></div>';
    if (canc && !susp) h += '<div class="banner info" role="status">' + ic('info') + '<div class="b-body"><b>' + t('canc_h') + '</b>' + t('canc_p', { d: GH.date(nextD) }) + '<div class="btn-row"><button type="button" class="btn btn-secondary btn-sm" data-act="uncancel">' + t('canc_undo') + '</button></div></div></div>';
    h += '<div class="dash-grid">';
    // instance
    h += '<section class="card c-6" aria-labelledby="in-h"><h3 id="in-h"><span>' + ic('server') + ' ' + t('inst_h') + '</span>' + (susp ? '<span class="badge bad">' + t('inst_susp') + '</span>' : (ss.restarted ? '<span class="badge warn">' + t('inst_restarting') + '</span>' : '<span class="badge ok">' + t('inst_online') + '</span>')) + '</h3>' +
      '<dl class="kv"><dt>' + t('address') + '</dt><dd class="mono small">' + esc(sub + '.' + GH.cfg.domain) + '</dd><dt>' + t('version') + '</dt><dd>Nightscout 15.0.3</dd><dt>' + t('uptime30') + '</dt><dd>' + (susp ? '—' : '99,7 %'.replace(',', GH.state.lang === 'en' ? '.' : ',')) + '</dd><dt>' + t('last_data') + '</dt><dd>' + (susp ? '—' : t('ago_min', { n: 2 })) + '</dd></dl>' +
      '<div class="btn-row"><a class="btn btn-primary" href="' + (susp ? '#/dashboard/suspended' : '#/provision?hold=4') + '" data-act="openns"' + (susp ? ' aria-disabled="true"' : '') + '>' + ic('external') + ' ' + t('open_ns') + '</a><button type="button" class="btn btn-secondary" data-act="restart"' + (susp ? ' disabled' : '') + '>' + ic('refresh') + ' ' + t('restart') + '</button><a class="btn btn-ghost" href="#/status">' + t('nav_status') + '</a></div></section>';
    // billing
    h += '<section class="card c-6" aria-labelledby="bl-h"><h3 id="bl-h"><span>' + ic('card') + ' ' + t('bill_h') + '</span>' + (susp ? '<span class="badge bad">' + t('pay_unpaid') + '</span>' : (pd ? '<span class="badge warn">' + t('pay_failed') + '</span>' : (canc ? '<span class="badge neutral">' + t('canc_badge') + '</span>' : '<span class="badge ok">' + t('pay_active') + '</span>'))) + '</h3>' +
      '<dl class="kv"><dt>' + t('plan') + '</dt><dd>' + GH.planName(plan) + ' · ' + GH.money(pr) + ' ' + (per === 'y' ? t('per_year') : t('per_month')) + '</dd><dt>' + (canc ? t('access_until') : t('next_payment')) + '</dt><dd>' + (canc ? GH.date(nextD) : GH.date(nextD) + ' · ' + GH.money(pr)) + '</dd><dt>' + t('pay_method') + '</dt><dd>' + (s.cur === 'PLN' || GH.state.lang === 'pl' ? 'BLIK ••• (' + t('mandate') + ')' : 'PayPal') + '</dd><dt>' + t('auto_renew') + '</dt><dd>' + (canc ? t('off') : t('on')) + '</dd></dl>' +
      '<div class="btn-row"><button type="button" class="btn btn-secondary" data-act="changeplan">' + t('change_plan') + '</button>' + (canc ? '' : '<button type="button" class="btn btn-outline-danger" data-act="cancel">' + t('cancel_sub') + '</button>') + '</div></section>';
    // backups
    h += backupsHtml(susp);
    // invoices
    var inv = [[0, plan === 'trial' ? 0 : pr, 'paid'], [-1, pr, 'paid'], [-2, pr, 'paid']];
    if (pd) inv.unshift([0, pr, 'failed']);
    h += '<section class="card c-12" aria-labelledby="iv-h"><h3 id="iv-h"><span>' + ic('mail') + ' ' + t('inv_h') + '</span></h3><div class="tbl-wrap"><table class="tbl"><caption class="sr">' + t('inv_h') + '</caption><thead><tr><th scope="col">' + t('inv_date') + '</th><th scope="col">' + t('inv_no') + '</th><th scope="col">' + t('pay_method') + '</th><th scope="col" class="num">' + t('inv_amt') + '</th><th scope="col">' + t('inv_st') + '</th><th scope="col"><span class="sr">' + t('actions') + '</span></th></tr></thead><tbody>' +
      inv.map(function (r, i) { var d = GH.addMonths(r[0] - (r[2] === 'failed' ? 0 : 1)); var st = r[2] === 'paid' ? '<span class="badge ok">' + t('inv_paid') + '</span>' : '<span class="badge bad">' + t('inv_failed') + '</span>';
        return '<tr><td>' + GH.date(d) + '</td><td class="mono">GH-2026-' + (1042 - i) + '</td><td>' + (s.cur === 'PLN' ? 'BLIK' : 'PayPal') + '</td><td class="num">' + GH.money(r[1]) + '</td><td>' + st + '</td><td class="num">' + (r[2] === 'paid' ? '<button type="button" class="btn btn-ghost btn-sm" data-act="invoice">' + ic('download') + ' PDF</button>' : '') + '</td></tr>'; }).join('') + '</tbody></table></div></section>';
    // settings
    h += '<section class="card c-12" aria-labelledby="st-h"><h3 id="st-h"><span>' + ic('key') + ' ' + t('sett_h') + '</span></h3><div class="actions-list">' +
      '<div class="action"><div class="at"><b>' + t('act_secret') + '</b><div class="muted small">' + t('act_secret_d') + '</div></div><button type="button" class="btn btn-secondary btn-sm" data-act="secret">' + t('act_secret_b') + '</button></div>' +
      '<div class="action"><div class="at"><b>' + t('act_export') + '</b><div class="muted small">' + t('act_export_d') + '</div></div><button type="button" class="btn btn-secondary btn-sm" data-act="export">' + ic('download') + ' ' + t('act_export_b') + '</button></div>' +
      '</div></section>';
    h += '<section class="card c-12 danger-zone" aria-labelledby="dz-h"><h3 id="dz-h" style="color:var(--bad)">' + ic('alert') + ' ' + t('dz_h') + '</h3><div class="action"><div class="at"><b>' + t('act_delete') + '</b><div class="muted small">' + t('act_delete_d') + '</div></div><button type="button" class="btn btn-outline-danger btn-sm" data-act="delete">' + ic('trash') + ' ' + t('act_delete_b') + '</button></div></section>';
    h += '</div></div></div>';
    return { title: t('dash_h'), html: h };
  });

  /* ---------- admin ---------- */
  var CUSTOMERS = [
    ['anna.k@example.de', 'anna', 'standard', 'y', 'active', 'online', 'DE'],
    ['piotr@example.pl', 'piotr-t1d', 'standard', 'm', 'active', 'online', 'PL'],
    ['mike.jones@example.co.uk', 'mikej', 'plus', 'm', 'active', 'online', 'GB'],
    ['ola.m@example.pl', 'ola-cgm', 'standard', 'm', 'pastdue', 'online', 'PL'],
    ['jan.de@example.nl', 'jan-nl', 'trial', 'm', 'trial', 'online', 'NL'],
    ['sofia@example.es', 'sofia-ns', 'plus', 'y', 'active', 'offline', 'ES'],
    ['hans.b@example.de', 'hans-b', 'standard', 'm', 'suspended', 'suspended', 'DE'],
    ['kasia@example.pl', 'kasia-cgm', 'standard', 'm', 'active', 'online', 'PL']
  ];
  GH.adminRows = function () { var st = GH.state.adm || (GH.state.adm = {}); return CUSTOMERS.map(function (c, i) { var o = st[i]; return o ? [c[0], c[1], c[2], c[3], o.pay, o.inst, c[6]] : c; }); };
  function mrr(rows) {
    var eur = 0; rows.forEach(function (r) { if (r[4] === 'active' || r[4] === 'pastdue') { var p = GH.cfg.prices.EUR[r[2]]; eur += r[3] === 'y' ? p.y / 12 : p.m; } });
    return eur;
  }
  GH.adminHtml = function () {
    var rows = GH.adminRows(), q = (GH.state.admQ || '').toLowerCase(), f = GH.state.admF || 'all';
    var shown = rows.map(function (r, i) { return [r, i]; }).filter(function (x) { var r = x[0]; return (f === 'all' || r[4] === f) && (!q || r[0].toLowerCase().indexOf(q) >= 0 || r[1].indexOf(q) >= 0); });
    var cnt = function (k) { return rows.filter(function (r) { return r[4] === k; }).length; };
    var payB = { active: ['ok', 'pay_active'], pastdue: ['warn', 'pay_failed'], suspended: ['bad', 'pay_unpaid'], trial: ['info', 'p_trial'] };
    var instB = { online: ['ok', 'inst_online'], offline: ['bad', 'inst_offline'], suspended: ['bad', 'inst_susp'] };
    var h = '<div class="kpis">' +
      [[GH.money(Math.round(mrr(rows) * 100) / 100, 'EUR'), 'k_mrr'], [String(rows.length), 'k_cust'], [String(cnt('trial')), 'k_trial'], [String(cnt('pastdue')), 'k_pastdue'], [String(cnt('suspended')), 'k_susp']].map(function (k) { return '<div class="card kpi"><div class="v">' + k[0] + '</div><div class="l">' + t(k[1]) + '</div></div>'; }).join('') + '</div>' +
      '<div class="card c-12" style="margin-bottom:20px"><h3>' + ic('server') + ' ' + t('k_seats') + '</h3><div class="row" style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;font-weight:650"><span>' + t('slots_free', { n: GH.cap.free(), total: GH.cap.total() }) + '</span><span>' + t('k_waitlist', { n: GH.cfg.capacity.waitlist }) + '</span></div><div class="meter" style="margin-top:8px" role="progressbar" aria-valuemin="0" aria-valuemax="' + GH.cap.total() + '" aria-valuenow="' + GH.cap.taken() + '" aria-label="' + t('k_seats') + '"><i style="width:' + GH.cap.pct() + '%"></i></div></div>' +
      '<div class="card"><div class="filters"><div class="field" style="flex:1;min-width:200px"><label for="adm-q" class="sr">' + t('search') + '</label><input class="input" id="adm-q" type="search" placeholder="' + t('search') + '" data-bind="admQ" data-live="admin" value="' + esc(GH.state.admQ || '') + '"></div>' +
      '<div class="seg" role="group" aria-label="' + t('filter') + '">' + [['all', 'f_all'], ['active', 'pay_active'], ['pastdue', 'pay_failed'], ['suspended', 'pay_unpaid'], ['trial', 'p_trial']].map(function (o) { return '<button type="button" data-set="admF" data-v="' + o[0] + '" aria-pressed="' + (f === o[0]) + '">' + t(o[1]) + '</button>'; }).join('') + '</div></div>' +
      '<div class="tbl-wrap"><table class="tbl"><caption class="sr">' + t('v_admin') + '</caption><thead><tr><th scope="col">' + t('a_cust') + '</th><th scope="col">' + t('plan') + '</th><th scope="col">' + t('a_pay') + '</th><th scope="col">' + t('a_inst') + '</th><th scope="col" class="num">MRR</th><th scope="col"><span class="sr">' + t('actions') + '</span></th></tr></thead><tbody>' +
      (shown.length ? shown.map(function (x) {
        var r = x[0], i = x[1], p = GH.cfg.prices.EUR[r[2]], m = r[3] === 'y' ? p.y / 12 : p.m, susp = r[4] === 'suspended';
        return '<tr><td><b>' + esc(r[0]) + '</b><div class="muted small mono">' + esc(r[1]) + '.' + GH.cfg.domain + ' · ' + r[6] + '</div></td><td>' + GH.planName(r[2]) + '<div class="muted small">' + (r[2] === 'trial' ? '—' : (r[3] === 'y' ? t('yearly') : t('monthly'))) + '</div></td><td><span class="badge ' + payB[r[4]][0] + '">' + t(payB[r[4]][1]) + '</span></td><td><span class="badge ' + instB[r[5]][0] + '">' + t(instB[r[5]][1]) + '</span></td><td class="num">' + GH.money(Math.round(m * 100) / 100, 'EUR') + '</td><td class="num">' +
          '<button type="button" class="btn ' + (susp ? 'btn-primary' : 'btn-outline-danger') + ' btn-sm" data-adm="' + i + '" aria-label="' + (susp ? t('a_resume') : t('a_suspend')) + ': ' + esc(r[0]) + '">' + ic(susp ? 'play' : 'pause') + ' ' + (susp ? t('a_resume') : t('a_suspend')) + '</button></td></tr>';
      }).join('') : '<tr><td colspan="6" class="center muted" style="padding:32px">' + t('a_none') + '</td></tr>') + '</tbody></table></div></div>' +
      '<div class="card" style="margin-top:20px"><h3>' + ic('bolt') + ' ' + t('a_events') + '</h3><ul class="events">' +
      [['invoice.payment_failed', 'ola.m@…', '2h'], ['customer.subscription.deleted', 'hans-b', '1d'], ['instance.suspended', 'hans-b', '1d'], ['blik.mandate.created', 'kasia-cgm', '3d'], ['paypal.PAYMENT.SALE.COMPLETED', 'mikej', '4d']].map(function (e) { return '<li><code>' + e[0] + '</code><span class="muted">' + e[1] + ' · ' + t('ago_' + (e[2] === '2h' ? 'h' : 'd'), { n: parseInt(e[2], 10) }) + '</span></li>'; }).join('') + '</ul></div>';
    return h;
  };
  GH.route(/^\/admin$/, function () {
    return { title: t('v_admin'), html: '<div class="page"><div class="wrap"><div class="dash-h"><div><h1 style="font-size:clamp(1.7rem,3.5vw,2.4rem);margin:0">' + t('admin_h') + '</h1><p class="muted" style="margin:4px 0 0">' + t('admin_p') + '</p></div><span class="badge info">' + t('owner_only') + '</span></div><div id="admin-box">' + GH.adminHtml() + '</div></div></div>' };
  });

  /* ---------- emails ---------- */
  GH.route(/^\/emails$/, function () {
    var sub = subOf(), url = sub + '.' + GH.cfg.domain, pr = GH.price('standard', 'm', 'EUR');
    var mail = function (from, subj, inner) { return '<article class="mail-frame" aria-label="' + esc(subj) + '"><div class="mail-meta"><div><b>' + t('m_from') + ':</b> ' + GH.esc(GH.cfg.brand) + ' &lt;' + GH.cfg.supportEmail + '&gt;</div><div><b>' + t('m_to') + ':</b> ' + esc(GH.state.email || 'krzysztof@example.com') + '</div><div><b>' + t('m_subj') + ':</b> ' + esc(subj) + '</div></div><div class="mail-body"><div class="mail-card"><div class="mlogo"><i></i> ' + esc(GH.cfg.brand) + '</div>' + inner + '<div class="mfoot">' + t('m_foot') + '</div></div></div></article>'; };
    var m1 = mail('', t('m1_subj', { brand: GH.cfg.brand }), '<h4>' + t('m1_h') + '</h4><p>' + t('m1_p') + '</p><table><tr><td>' + t('address') + '</td><td>' + esc(url) + '</td></tr><tr><td>' + t('plan') + '</td><td>Standard</td></tr><tr><td>' + t('paid') + '</td><td>' + GH.money(pr, 'EUR') + '</td></tr><tr><td>' + t('next_payment') + '</td><td>' + GH.date(GH.addMonths(1)) + '</td></tr></table><a class="mbtn" href="#/dashboard">' + t('open_ns') + '</a><p style="font-size:.9rem">' + t('m1_p2') + '</p>');
    var m2 = mail('', t('m2_subj'), '<h4>' + t('m2_h') + '</h4><p>' + t('m2_p', { d: GH.date(GH.addDays(3)), p: GH.money(pr, 'EUR') }) + '</p><div class="mwarn">' + t('m2_warn') + '</div><table><tr><td>' + t('plan') + '</td><td>Standard</td></tr><tr><td>' + t('amount') + '</td><td>' + GH.money(pr, 'EUR') + '</td></tr><tr><td>' + t('pay_method') + '</td><td>PayPal</td></tr></table><a class="mbtn" href="#/dashboard">' + t('m2_btn') + '</a>');
    return { title: t('v_emails'), html: '<div class="page"><div class="wrap"><h1 style="font-size:clamp(1.7rem,3.5vw,2.4rem)">' + t('emails_h') + '</h1><p class="muted">' + t('emails_p') + '</p><div class="emails"><div><h2 style="font-size:1.2rem">1 · ' + t('m1_name') + '</h2>' + m1 + '</div><div><h2 style="font-size:1.2rem">2 · ' + t('m2_name') + '</h2>' + m2 + '</div></div></div></div>' };
  });

  /* ---------- status page ---------- */
  GH.route(/^\/status$/, function (m, q) {
    var dt = function (n, hr) { return new Intl.DateTimeFormat(GH.locale(), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(Date.now() - n * 86400000 - (hr || 0) * 3600000)); };
    var comps = [['sc_web', 'ok', 'inst_operational'], ['sc_inst', 'ok', 'inst_operational'], ['sc_pay', 'ok', 'inst_operational'], ['sc_mail', 'warn', 'sc_degraded'], ['sc_bk', 'ok', 'inst_operational']];
    var inc = [[2, 'in1'], [9, 'in2'], [21, 'in3']];
    var days = ''; for (var i = 0; i < 30; i++) days += '<i class="' + ([4, 17].indexOf(i) >= 0 ? 'w' : (i === 11 ? 'd' : '')) + '" title="' + i + '"></i>';
    var h = '<div class="page"><div class="wrap" style="max-width:860px"><div class="dash-h"><div><h1 style="font-size:clamp(1.7rem,3.5vw,2.4rem);margin:0">' + t('status_h') + '</h1><p class="muted mono" style="margin:4px 0 0">' + GH.cfg.statusHost + '.' + GH.cfg.domain + '</p></div><span class="badge warn">' + t('beta') + '</span></div>' +
      '<div class="banner warn" role="status">' + ic('alert') + '<div class="b-body"><b>' + t('status_partial') + '</b>' + t('status_partial_p') + '</div></div>' +
      '<div class="banner info" role="note">' + ic('info') + '<div class="b-body"><b>' + t('beta_title') + '</b>' + t('beta_status') + '</div></div>' +
      '<div class="kpis" style="grid-template-columns:repeat(3,1fr)"><div class="card kpi"><div class="v">83</div><div class="l">' + t('st_online') + '</div></div><div class="card kpi"><div class="v" style="color:var(--bad)">1</div><div class="l">' + t('st_offline') + '</div></div><div class="card kpi"><div class="v">' + GH.cap.taken() + '/' + GH.cap.total() + '</div><div class="l">' + t('st_seats') + '</div></div></div>' +
      '<section class="card" style="margin-bottom:20px" aria-labelledby="sc-h"><h2 id="sc-h" style="font-size:1.3rem">' + t('sc_h') + '</h2>' +
      comps.map(function (c) { return '<div class="comp"><span>' + t(c[0]) + '</span><span class="badge ' + c[1] + '">' + t(c[2]) + '</span></div>'; }).join('') + '</section>' +
      '<section class="card" style="margin-bottom:20px" aria-labelledby="up-h"><h2 id="up-h" style="font-size:1.3rem">' + t('up_h') + '</h2><div class="uptime" role="img" aria-label="' + t('up_alt') + '">' + days + '</div><div class="row" style="display:flex;justify-content:space-between" ><span class="muted small">' + t('up_30') + '</span><span class="muted small">' + t('up_today') + '</span></div><p class="muted small" style="margin:12px 0 0">' + t('up_measured', { v: '99.6' }) + '</p></section>' +
      '<section class="card" aria-labelledby="inc-h"><h2 id="inc-h" style="font-size:1.3rem">' + t('inc_h') + '</h2>' +
      inc.map(function (x) { var open = x[1] === 'in1'; return '<div class="incident"><span class="badge ' + (open ? 'warn' : 'ok') + '">' + t(open ? 'inc_monitoring' : 'inc_resolved') + '</span> <span class="muted small">' + dt(x[0]) + '</span><h4>' + t(x[1] + '_h') + '</h4><p class="muted" style="margin:0">' + t(x[1] + '_p') + '</p></div>'; }).join('') + '</section>' +
      '<div class="btn-row" style="margin-top:20px"><button type="button" class="btn btn-secondary" data-act="subscribe">' + ic('bell') + ' ' + t('st_subscribe') + '</button><a class="btn btn-ghost" href="#/">' + ic('back') + ' ' + t('nav_home') + '</a></div></div></div>';
    return { title: t('status_h'), html: h };
  });
})();
