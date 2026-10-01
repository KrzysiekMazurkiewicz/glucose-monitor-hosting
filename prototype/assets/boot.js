/* GlucoHost prototype – event wiring & bootstrap (delegated) */
(function () {
  'use strict';
  var GH = window.GH, t = function (k, v) { return GH.t(k, v); }, $ = GH.$, ic = GH.ic, esc = GH.esc;

  document.addEventListener('click', function (ev) {
    var el = ev.target.closest('[data-act],[data-set],[data-pick],[data-adm],[data-toggle-pw],[data-sub-suggest],[data-copy]');
    if (!el) { var pr = $('#proto'); if (pr && !ev.target.closest('#proto')) pr.classList.remove('open'); return; }
    var s = GH.state;
    if (el.dataset.set) {
      var k = el.dataset.set, v = el.dataset.v; s[k] = v; if (k === 'cur') s.curTouched = true; GH.save(); GH.rerender(); return;
    }
    if (el.dataset.pick) { s.plan = el.dataset.pick; GH.save(); return; }
    if (el.dataset.adm != null) {
      var i = +el.dataset.adm, rows = GH.adminRows(), r = rows[i]; s.adm = s.adm || {};
      var susp = r[4] === 'suspended';
      s.adm[i] = susp ? { pay: 'active', inst: 'online' } : { pay: 'suspended', inst: 'suspended' };
      GH.save(); $('#admin-box').innerHTML = GH.adminHtml(); GH.toast(susp ? t('a_resumed', { n: r[0] }) : t('a_suspended', { n: r[0] }));
      var b = $('[data-adm="' + i + '"]'); if (b) b.focus(); return;
    }
    if (el.dataset.togglePw) { var inp = document.getElementById(el.dataset.togglePw); inp.type = inp.type === 'password' ? 'text' : 'password'; return; }
    if (el.dataset.subSuggest) { s.sub = el.dataset.subSuggest; GH.save(); var f = $('#f-sub'); f.value = s.sub; GH.updSub(true); f.focus(); return; }
    if (el.dataset.copy) { if (navigator.clipboard) navigator.clipboard.writeText(el.dataset.copy).catch(function () { /* ignore */ }); GH.toast(t('copied')); return; }
    var a = el.dataset.act;
    switch (a) {
      case 'theme': GH.setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'); GH.render(true); var tb = $('[data-act="theme"]'); if (tb) tb.focus(); break;
      case 'menu': var nv = $('#nav'); nv.classList.toggle('open'); el.setAttribute('aria-expanded', nv.classList.contains('open')); break;
      case 'proto': var p = $('#proto'); p.classList.toggle('open'); el.setAttribute('aria-expanded', p.classList.contains('open')); break;
      case 'protoclose': $('#proto').classList.remove('open'); break;
      case 'startfree': s.plan = 'trial'; GH.save(); break;
      case 'gensecret': GH.secrets.secret = GH.genSecret(); var fs = $('#f-sec'); fs.value = GH.secrets.secret; fs.type = 'text'; GH.updSecret(); GH.announce(t('secret_generated')); break;
      case 'paypalmock': GH.toast(t('paypal_mock')); setTimeout(function () { s.renewOk = true; location.hash = '#/provision'; }, 900); break;
      case 'blikretry': s.errors = {}; location.hash = '#/order/4'; break;
      case 'usepaypal': s.pay = 'paypal'; GH.save(); location.hash = '#/order/4'; break;
      case 'openns': if (el.getAttribute('aria-disabled') === 'true') ev.preventDefault(); else { ev.preventDefault(); GH.toast(t('ns_mock')); } break;
      case 'restart': confirmDlg({ title: t('restart_h'), body: t('restart_p'), ok: t('restart'), onOk: function () { s.sess.restarted = true; GH.save(); GH.rerender(); GH.toast(t('restart_started')); setTimeout(function () { s.sess.restarted = false; GH.save(); if (GH.parseHash().path.indexOf('/dashboard') === 0) GH.rerender(); }, 4000); } }); break;
      case 'changeplan': planDlg(); break;
      case 'cancel': cancelDlg(); break;
      case 'uncancel': s.sess.canceled = false; GH.save(); GH.rerender(); GH.toast(t('canc_undone')); break;
      case 'secret': secretDlg(); break;
      case 'export': GH.toast(t('export_started')); break;
      case 'invoice': GH.toast(t('invoice_dl')); break;
      case 'delete': deleteDlg(); break;
      case 'paynow': GH.toast(t('paynow_mock')); setTimeout(function () { location.hash = '#/dashboard'; }, 900); break;
      case 'subscribe': GH.toast(t('st_subscribed')); break;
    }
  });

  document.addEventListener('change', function (ev) {
    var el = ev.target;
    if (el.dataset.change === 'lang') { GH.setLang(el.value); return; }
    bind(el, true);
  });
  document.addEventListener('input', function (ev) {
    var el = ev.target;
    if (el.dataset.secret) {
      var k = el.dataset.secret; GH.secrets[k] = el.value;
      if (k === 'blik') { el.value = GH.secrets.blik = el.value.replace(/\D/g, '').slice(0, 6); }
      if (k === 'secret') GH.updSecret();
      if (k === 'pass') { var sc = GH.strength(el.value); $('#pw-s').innerHTML = '<div class="sbar s' + sc + '">' + [1, 2, 3, 4].map(function (i) { return '<i class="' + (i <= sc ? 'on' : '') + '"></i>'; }).join('') + '</div><span class="small">' + t('str_' + sc) + '</span>'; }
      return;
    }
    if (el.dataset.th) { var mg = GH.toMg(el.value); if (!isNaN(mg)) { GH.state.th[el.dataset.th] = mg; GH.save(); GH.updRange(); } return; }
    if (el.dataset.bind && el.type !== 'checkbox' && el.type !== 'radio' && el.tagName !== 'SELECT') bind(el, false);
  });
  function bind(el, isChange) {
    var b = el.dataset.bind; if (!b) return;
    var v = el.type === 'checkbox' ? el.checked : el.value;
    if (b === 'sub') v = String(v).toLowerCase().replace(/[^a-z0-9-]/g, '');
    GH.setPath(b, v); GH.save();
    if (b === 'sub') { if (el.value !== v) el.value = v; GH.updSub(false); return; }
    if (b === 'admQ') { $('#admin-box').innerHTML = GH.adminHtml(); var q = $('#adm-q'); q.focus(); q.setSelectionRange(v.length, v.length); return; }
    if (isChange && el.dataset.rerender) GH.rerender(); else GH.updSummary();
  }

  /* forms */
  document.addEventListener('submit', function (ev) {
    var f = ev.target.closest('[data-form]'); if (!f) return; ev.preventDefault();
    var s = GH.state, which = f.dataset.form, e = {}, ok = true;
    if (which === 'step2') {
      if (!GH.emailOk(s.email)) e.email = 1;
      if (s.authMode === 'password' && GH.strength(GH.secrets.pass) < 2) e.pass = 1;
      if (!s.consents.terms || !s.consents.health) e.terms = 1;
    } else if (which === 'step3') {
      if (GH.subStatus(s.sub) !== 'ok') e.sub = 1;
      if (GH.secrets.secret.length < 12) e.secret = 1;
      var th = s.th; if (!(th.low < th.bottom && th.bottom < th.top && th.top < th.high)) e.th = 1;
    } else if (which === 'step4') {
      var free = GH.price(s.plan, s.per) === 0;
      if (!s.renewOk) e.renew = 1;
      if (!free && s.pay === 'blik' && s.cur === 'PLN' && GH.secrets.blik.length !== 6) e.blik = 1;
    } else if (which === 'waitlist') {
      if (!GH.emailOk(s.email)) e.wemail = 1;
      if (!s.consents.wl) e.wconsent = 1;
    }
    s.errors = e; ok = !Object.keys(e).length;
    if (!ok) {
      GH.rerender();
      var first = $('[aria-invalid="true"]'); if (first) first.focus();
      GH.announce(t('form_errors')); return;
    }
    if (which === 'waitlist') { s.waitlist = { email: s.email, pos: GH.cfg.capacity.waitlist + 1 }; GH.save(); GH.rerender(); GH.announce(t('wl_ok_h')); return; }
    if (which === 'step4' && !(GH.price(s.plan, s.per) === 0) && s.pay === 'blik') {
      var btn = $('#pay-btn'); btn.disabled = true; btn.innerHTML = '<span class="spin"></span> ' + t('blik_wait');
      setTimeout(function () { s.errors = {}; location.hash = GH.secrets.blik === '000000' ? '#/order/4/blik-error' : '#/provision'; }, 1400); return;
    }
    if (which === 'step4' && GH.price(s.plan, s.per) !== 0 && s.pay === 'paypal') { GH.toast(t('paypal_mock')); setTimeout(function () { location.hash = '#/provision'; }, 900); return; }
    s.errors = {};
    var nxt = { step1: '#/order/2', step2: '#/order/3', step3: '#/order/4', step4: '#/provision' }[which];
    if (which === 'step4') { s.sess.plan = s.plan; s.sess.per = s.per; GH.save(); }
    location.hash = nxt;
  });

  /* dialogs */
  function confirmDlg(o) {
    GH.dialog('<h3 id="dlg-title">' + o.title + '</h3><p style="margin:0">' + o.body + '</p><div class="btn-row" style="justify-content:flex-end"><button type="button" class="btn btn-secondary" data-close>' + t('cancel') + '</button><button type="button" class="btn ' + (o.danger ? 'btn-danger' : 'btn-primary') + '" data-ok>' + o.ok + '</button></div>', function (d) {
      d.querySelector('[data-close]').onclick = function () { d.close(); };
      d.querySelector('[data-ok]').onclick = function () { d.close(); o.onOk(); };
    });
  }
  function cancelDlg() {
    var nd = GH.addDays(23);
    confirmDlg({ title: t('cancel_h'), body: t('cancel_p', { d: GH.date(nd) }) + '<br><br>' + t('cancel_p2'), ok: t('cancel_confirm'), danger: true, onOk: function () { GH.state.sess.canceled = true; GH.save(); GH.rerender(); GH.toast(t('cancel_done')); } });
  }
  function planDlg() {
    var s = GH.state, ss = s.sess;
    GH.dialog('<h3 id="dlg-title">' + t('change_plan') + '</h3><fieldset><legend class="sr">' + t('plan') + '</legend><div class="choice">' + ['trial', 'standard', 'plus'].map(function (p) { return '<label class="opt"><input type="radio" name="np" value="' + p + '"' + (ss.plan === p ? ' checked' : '') + '><span style="flex:1"><b>' + t('p_' + p) + '</b><span class="muted small">' + t('p_' + p + '_d') + '</span></span><b>' + GH.money(GH.price(p, ss.per)) + '</b></label>'; }).join('') + '</div></fieldset><p class="muted small" style="margin:0">' + t('change_note') + '</p><div class="btn-row" style="justify-content:flex-end"><button type="button" class="btn btn-secondary" data-close>' + t('cancel') + '</button><button type="button" class="btn btn-primary" data-ok>' + t('save') + '</button></div>', function (d) {
      d.querySelector('[data-close]').onclick = function () { d.close(); };
      d.querySelector('[data-ok]').onclick = function () { var v = d.querySelector('input:checked').value; ss.plan = v; GH.save(); d.close(); GH.rerender(); GH.toast(t('plan_changed', { plan: t('p_' + v) })); };
    });
  }
  function secretDlg() {
    GH.dialog('<h3 id="dlg-title">' + t('act_secret') + '</h3><div class="field"><label for="ns-sec">' + t('f_secret') + '</label><div class="inline"><input class="input mono" id="ns-sec" type="text" autocomplete="off" value="' + esc(GH.genSecret()) + '"><button type="button" class="btn btn-secondary btn-sm" data-gen>' + ic('refresh') + '</button></div><span class="hint">' + t('secret_warn') + '</span></div><div class="btn-row" style="justify-content:flex-end"><button type="button" class="btn btn-secondary" data-close>' + t('cancel') + '</button><button type="button" class="btn btn-primary" data-ok>' + t('act_secret_b') + '</button></div>', function (d) {
      d.querySelector('[data-close]').onclick = function () { d.close(); };
      d.querySelector('[data-gen]').onclick = function () { d.querySelector('#ns-sec').value = GH.genSecret(); };
      d.querySelector('[data-ok]').onclick = function () { d.close(); GH.toast(t('secret_changed')); };
    });
  }
  function deleteDlg() {
    GH.dialog('<h3 id="dlg-title" style="color:var(--bad)">' + t('act_delete') + '</h3><p style="margin:0">' + t('del_p') + '</p><div class="field"><label for="del-c">' + t('del_type', { w: t('del_word') }) + '</label><input class="input" id="del-c" autocomplete="off"></div><div class="btn-row" style="justify-content:flex-end"><button type="button" class="btn btn-secondary" data-close>' + t('cancel') + '</button><button type="button" class="btn btn-danger" data-ok disabled>' + t('act_delete_b') + '</button></div>', function (d) {
      var ok = d.querySelector('[data-ok]'), inp = d.querySelector('#del-c');
      inp.oninput = function () { ok.disabled = inp.value.trim().toUpperCase() !== t('del_word'); };
      d.querySelector('[data-close]').onclick = function () { d.close(); };
      ok.onclick = function () { d.close(); GH.resetState(); GH.toast(t('del_done')); location.hash = '#/dashboard/empty'; };
    });
  }

  /* keyboard: Escape closes proto menu / nav */
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { $('#proto').classList.remove('open'); var n = $('#nav'); if (n) n.classList.remove('open'); } });
  window.addEventListener('hashchange', function () { var n = $('#nav'); if (n) n.classList.remove('open'); GH.render(); });
  if (new URLSearchParams(location.search).has('noproto')) document.body.classList.add('noproto');
  document.documentElement.lang = GH.state.lang;
  var qs = new URLSearchParams(location.search); if (qs.get('lang') && GH.dict[qs.get('lang')]) { GH.state.lang = qs.get('lang'); document.documentElement.lang = qs.get('lang'); }
  if (qs.get('theme')) GH.setTheme(qs.get('theme'));
  if (qs.get('cur')) { GH.state.cur = qs.get('cur'); GH.state.curTouched = true; }
  if (qs.get('reset')) { GH.resetState(); GH.state.lang = qs.get('lang') || 'en'; }
  GH.render();
})();
