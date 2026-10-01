/* GlucoHost prototype – landing, legal */
(function () {
  'use strict';
  var GH = window.GH, t = function (k, v) { return GH.t(k, v); }, ic = GH.ic, esc = GH.esc;

  function pricingHtml() {
    var s = GH.state, cfg = GH.cfg, per = s.per, cur = s.cur;
    var h = '<div class="tgl-row">' +
      '<div class="seg" role="group" aria-label="' + t('billing_period') + '">' +
      '<button type="button" data-set="per" data-v="m" aria-pressed="' + (per === 'm') + '">' + t('monthly') + '</button>' +
      '<button type="button" data-set="per" data-v="y" aria-pressed="' + (per === 'y') + '">' + t('yearly') + '<span class="save-tag">' + t('save_pct', { n: GH.saveTag('standard') }) + '</span></button></div>' +
      '<div class="seg" role="group" aria-label="' + t('currency') + '">' +
      cfg.currencies.map(function (c) { return '<button type="button" data-set="cur" data-v="' + c + '" aria-pressed="' + (cur === c) + '">' + c + '</button>'; }).join('') + '</div></div>';
    h += '<div class="plans">';
    ['trial', 'standard', 'plus'].forEach(function (p) {
      var pl = cfg.plans[p], pr = GH.price(p, per), free = pr === 0;
      var sub;
      if (free) sub = t('price_free_sub', { days: cfg.trialDays });
      else if (per === 'y') sub = t('price_year_sub', { total: GH.money(pr), m: GH.money(Math.round(pr / 12 * 100) / 100) });
      else sub = t('price_month_sub');
      h += '<article class="card plan' + (pl.popular ? ' pop' : '') + '" aria-labelledby="pl-' + p + '">' +
        (pl.popular ? '<span class="ribbon">' + t('popular') + '</span>' : '') +
        '<h3 id="pl-' + p + '">' + t('p_' + p) + '</h3><p class="muted small" style="margin:0">' + t('p_' + p + '_d') + '</p>' +
        '<div class="price">' + (free ? GH.money(0) : GH.money(pr)) + '<small> ' + (free ? '' : (per === 'y' ? t('per_year') : t('per_month'))) + '</small></div>' +
        '<div class="muted small note">' + sub + '</div>' +
        '<ul>' + pl.feat.map(function (f) { return '<li>' + ic('check') + '<span>' + t(f) + '</span></li>'; }).join('') + '</ul>' +
        '<a class="btn ' + (pl.popular ? 'btn-primary' : 'btn-secondary') + '" href="' + GH.startHref() + '" data-pick="' + p + '">' + (GH.cap.full() ? t('cta_waitlist') : (free ? t('cta_start') : t('choose_plan', { plan: t('p_' + p) }))) + '</a>' +
        '</article>';
    });
    return h + '</div><div class="banner info" style="margin:28px auto 0;max-width:820px" role="note">' + ic('info') + '<div class="b-body"><b>' + t('beta_title') + '</b>' + t('beta_pricing') + ' <a href="#/status">' + t('nav_status') + '</a></div></div><p class="pricing-foot small">' + t('pricing_foot') + '</p>';
  }

  function slotsHtml() {
    var f = GH.cap.free(), cls = f === 0 ? 'zero' : (f <= 20 ? 'low' : '');
    return '<div class="slots" role="group" aria-label="' + t('slots_h') + '"><div class="row"><span>' + ic('server') + ' ' + t('slots_h') + '</span><span>' + (f === 0 ? t('slots_none') : t('slots_free', { n: f, total: GH.cap.total() })) + '</span></div>' +
      '<div class="meter ' + cls + '" role="progressbar" aria-valuemin="0" aria-valuemax="' + GH.cap.total() + '" aria-valuenow="' + GH.cap.taken() + '" aria-label="' + t('slots_h') + '"><i style="width:' + GH.cap.pct() + '%"></i></div>' +
      '<span class="muted small">' + (f === 0 ? t('slots_full_note', { n: GH.cfg.capacity.waitlist }) : t('slots_note')) + '</span></div>';
  }

  function faqHtml() {
    var h = '<div class="faq">';
    for (var i = 1; i <= 8; i++) h += '<details><summary>' + t('faq_q' + i) + '</summary><p>' + t('faq_a' + i) + '</p></details>';
    return h + '</div>';
  }

  GH.route(/^\/(how|pricing|faq)?$/, function (m) {
    var s = GH.state, h = '';
    h += '<section class="hero"><div class="wrap hero-grid"><div>' +
      '<span class="eyebrow">' + ic('heart') + ' ' + t('eyebrow') + ' · ' + t('beta') + '</span>' +
      '<h1>' + t('hero_h') + '</h1><p class="lead">' + t('hero_p') + '</p>' +
      '<div class="btn-row"><a class="btn btn-primary btn-lg" href="' + GH.startHref() + '" data-act="startfree">' + (GH.cap.full() ? t('cta_waitlist') : t('cta_start')) + ' ' + ic('arrow') + '</a>' +
      '<a class="btn btn-secondary btn-lg" href="#/how">' + t('cta_how') + '</a></div>' +
      slotsHtml() + '<div class="trust-row"><span class="chip">' + ic('shield') + ' ' + t('trust_eu') + '</span><span class="chip">' + ic('lock') + ' ' + t('trust_ssl') + '</span><span class="chip">' + ic('card') + ' ' + t('trust_nocard') + '</span><span class="chip">' + ic('users') + ' ' + t('trust_oss') + '</span></div>' +
      '</div>' +
      '<div class="card gcard" aria-label="' + t('demo_card') + '"><div class="gcard-h"><div><div class="muted small">' + t('demo_card') + '</div>' +
      '<div class="bg-big">' + GH.chartLast() + '<small>mg/dL</small></div></div><span class="badge ok">' + t('inst_online') + '</span></div>' +
      GH.chart() +
      '<div class="demo-tag">' + t('demo_note') + ' · <span class="mono">anna.' + GH.cfg.domain + '</span></div></div>' +
      '</div></section>';

    h += '<section class="section" id="how" aria-labelledby="how-h"><div class="wrap"><div class="section-h"><h2 id="how-h">' + t('how_h') + '</h2><p>' + t('how_p') + '</p></div><div class="steps3">';
    [['1', 'chart', 'how1'], ['2', 'key', 'how2'], ['3', 'phone', 'how3']].forEach(function (x) {
      h += '<div class="card step3"><span class="num" aria-hidden="true">' + x[0] + '</span><h3>' + t(x[2] + '_h') + '</h3><p class="muted">' + t(x[2] + '_p') + '</p><span class="time">' + ic('clock') + ' ' + t(x[2] + '_t') + '</span></div>';
    });
    h += '</div></div></section>';

    h += '<section class="section alt" aria-labelledby="feat-h"><div class="wrap"><div class="section-h"><h2 id="feat-h">' + t('feat_h') + '</h2></div><div class="feat-grid">';
    [['server', 'ft1'], ['bell', 'ft2'], ['db', 'ft3'], ['users', 'ft4'], ['lock', 'ft5'], ['download', 'ft6']].forEach(function (x) {
      h += '<div class="card flat feat"><div class="ficon">' + ic(x[0]) + '</div><h3>' + t(x[1] + '_h') + '</h3><p class="muted" style="margin:0">' + t(x[1] + '_p') + '</p></div>';
    });
    h += '</div><p class="center muted" style="margin:28px 0 10px">' + t('sources_h') + '</p><div class="sources">' +
      ['Dexcom Share', 'LibreLinkUp', 'xDrip+', 'Medtronic CareLink', 'Glooko', 'AAPS / Loop'].map(function (x) { return '<span class="chip">' + x + '</span>'; }).join('') + '</div></div></section>';

    h += '<section class="section" id="pricing" aria-labelledby="pr-h"><div class="wrap"><div class="section-h"><h2 id="pr-h">' + t('pr_h') + '</h2><p>' + t('pr_p') + '</p></div><div id="pricing-box">' + pricingHtml() + '</div></div></section>';
    h += '<section class="section alt" id="faq" aria-labelledby="faq-h"><div class="wrap"><div class="section-h"><h2 id="faq-h">' + t('faq_h') + '</h2></div>' + faqHtml() + '</div></section>';
    h += '<section class="section"><div class="wrap"><div class="cta-band"><h2>' + t('band_h') + '</h2><p>' + t('band_p') + '</p><a class="btn btn-lg" href="' + GH.startHref() + '" data-act="startfree">' + (GH.cap.full() ? t('cta_waitlist') : t('cta_start')) + '</a></div></div></section>';
    return { title: t('t_landing'), html: h, scroll: m[1] || null };
  });

  function legal(kind) {
    var items = ''; var beta = kind === 'terms' ? '<div class="banner warn" role="note">' + ic('alert') + '<div class="b-body"><b>' + t('beta_title') + '</b>' + t('beta_terms') + '</div></div>' : '';
    for (var i = 1; i <= 5; i++) items += '<h3>' + t(kind + '_h' + i) + '</h3><p>' + t(kind + '_p' + i) + '</p>';
    return { title: t(kind), html: '<div class="page"><div class="wrap legal"><h1>' + t(kind) + '</h1><p class="muted">' + t('legal_draft') + '</p>' + beta + items + '<a class="btn btn-secondary" href="#/">' + ic('back') + ' ' + t('nav_home') + '</a></div></div>' };
  }
  GH.route(/^\/terms$/, function () { return legal('terms'); });
  GH.route(/^\/privacy$/, function () { return legal('privacy'); });
})();
