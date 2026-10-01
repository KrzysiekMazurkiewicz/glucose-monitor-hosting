import { S, check, eq, show, call, recs, isProblem, signup, checkoutC, sub, idem, db, HEALTH_NUMBERS } from '../common.ts';
export const name = 'instanceSettings 422, audyt alarms_disabled, trial';
export async function run() {
  const G = await signup('G signup', 'g'); S.G = G;
  const gsub = sub('g');
  const t = async (name: string, s: Record<string, unknown>, units: 'mg/dl' | 'mmol' | undefined, exp: { field: string; code: string }[]) => {
    const r = await checkoutC(`G ${name}`, G.token, 'standard-month-pln', 'card', gsub, { settings: { units: units ?? 'mg/dl' }, instanceSettings: s });
    const errs = r.body?.errors ?? [];
    const ok = isProblem(r, 422, 'invalid_instance_settings') && errs.length === exp.length && exp.every((e, i) => errs[i]?.field === e.field && errs[i]?.code === e.code);
    check('instanceSettings', `422 invalid_instance_settings: ${name}`, ok, `status=${r.status} code=${r.body?.code} errors=${show(errs.map((e: any) => [e.field, e.code]))}`);
  };
  const f = (k: string) => `instanceSettings.${k}`;
  await t('mmol bgHigh=40 → out_of_range', { units: 'mmol', bgHigh: 40 }, undefined, [{ field: f('bgHigh'), code: 'out_of_range' }]);
  await t('mmol bgHigh=33.4 (luka 33,4–49) → out_of_range', { units: 'mmol', bgHigh: 33.4 }, undefined, [{ field: f('bgHigh'), code: 'out_of_range' }]);
  await t('mg/dl bgHigh=700 → out_of_range', { bgHigh: 700 }, 'mg/dl', [{ field: f('bgHigh'), code: 'out_of_range' }]);
  await t('mg/dl bgTargetTop=50 → out_of_range', { bgTargetTop: 50 }, 'mg/dl', [{ field: f('bgTargetTop'), code: 'out_of_range' }]);
  await t('mmol bgTargetTop=16.7 → out_of_range (maks. 16,6)', { units: 'mmol', bgTargetTop: 16.7 }, undefined, [{ field: f('bgTargetTop'), code: 'out_of_range' }]);
  await t('mmol bgTargetTop=180 → wrong_units', { units: 'mmol', bgTargetTop: 180 }, undefined, [{ field: f('bgTargetTop'), code: 'wrong_units' }]);
  await t('mmol bgHigh=50 → wrong_units (próg ≥ 50)', { units: 'mmol', bgHigh: 50 }, undefined, [{ field: f('bgHigh'), code: 'wrong_units' }]);
  await t('mg/dl bgLow=3.3 → wrong_units (< 20)', { bgLow: 3.3 }, 'mg/dl', [{ field: f('bgLow'), code: 'wrong_units' }]);
  await t('jednostka tylko w settings.units=mmol, bgHigh=260 → wrong_units', { bgHigh: 260 }, 'mmol', [{ field: f('bgHigh'), code: 'wrong_units' }]);
  await t('bgLow=90 > bgTargetBottom=80 → threshold_order (pole bgLow)', { bgLow: 90, bgTargetBottom: 80 }, 'mg/dl', [{ field: f('bgLow'), code: 'threshold_order' }]);
  await t('mmol bgTargetTop=16.6 bez bgHigh (299 ≥ domyślne 260) → threshold_order (pole bgLow)', { units: 'mmol', bgTargetTop: 16.6 }, undefined, [{ field: f('bgLow'), code: 'threshold_order' }]);
  await t('alarmTimeagoWarn=60 + alarmTimeagoUrgent=true → timeago_order', { alarmTimeagoWarn: 60, alarmTimeagoUrgent: true }, 'mg/dl', [{ field: f('alarmTimeagoWarn'), code: 'timeago_order' }]);
  await t('alarmTimeagoWarn=60, Urgent pominięte (domyślne 30) → timeago_order', { alarmTimeagoWarn: 60 }, 'mg/dl', [{ field: f('alarmTimeagoWarn'), code: 'timeago_order' }]);
  await t('Warn=30, Urgent=30 → timeago_order', { alarmTimeagoWarn: 30, alarmTimeagoUrgent: 30 }, 'mg/dl', [{ field: f('alarmTimeagoWarn'), code: 'timeago_order' }]);
  await t('dwa błędy naraz (bgHigh out_of_range + timeago_order)', { units: 'mmol', bgHigh: 40, alarmTimeagoWarn: 60 }, undefined, [{ field: f('bgHigh'), code: 'out_of_range' }, { field: f('alarmTimeagoWarn'), code: 'timeago_order' }]);

  const lo = await call('G alarmTimeagoWarn=4', 'POST', '/v1/checkout', { token: G.token, key: idem('co'), body: { planId: 'standard-month-pln', subdomain: gsub, apiSecret: 'abcdefghijklmnop', instanceSettings: { alarmTimeagoWarn: 4 } } });
  check('instanceSettings', 'alarmTimeagoWarn=4 (min. 5) → 422 validation_error (strukturalny, nie invalid_instance_settings)', isProblem(lo, 422, 'validation_error'), show(lo.body?.errors));
  const n = (await db.query('SELECT count(*)::int AS n FROM subscriptions WHERE account_id=$1', [G.accountId])).rows[0].n;
  check('instanceSettings', 'żaden z błędnych checkoutów nie zapisał subskrypcji („nic nie jest zapisywane”)', n === 0, `subskrypcji: ${n}`);
  const leak = recs.filter((r) => r.label.startsWith('G ') && r.status === 422).every((r) => !/(?<![\d.])(3\.3|4\.7|10\.3|14\.7)(?!\d)/.test(r.bodyText));
  check('dane zdrowotne', '422 invalid_instance_settings nie odsyła wartości progów z żądania', leak);

  const ok1 = await checkoutC('G poprawne timeago 60/90', G.token, 'standard-month-pln', 'card', gsub, { settings: { units: 'mg/dl' }, instanceSettings: { alarmTimeagoWarn: 60, alarmTimeagoUrgent: 90 } });
  check('instanceSettings', 'alarmTimeagoWarn=60 + Urgent=90 → 201', ok1.status === 201, show(ok1.body));
  const ok2 = await checkoutC('G poprawne timeago 60/false', G.token, 'standard-month-pln', 'card', gsub, { settings: { units: 'mg/dl' }, instanceSettings: { alarmTimeagoWarn: 60, alarmTimeagoUrgent: false } });
  check('instanceSettings', 'alarmTimeagoWarn=60 + Urgent=false (wyłączony → bez porównania) → 201', ok2.status === 201, show(ok2.body));
  const ok3 = await checkoutC('G poprawne granice mmol', G.token, 'standard-month-pln', 'card', gsub, { settings: { units: 'mmol' }, instanceSettings: { units: 'mmol', bgLow: 5.5, bgTargetBottom: 8.3, bgTargetTop: 16.6, bgHigh: 33.3 } });
  check('instanceSettings', 'granice mmol 5.5 / 8.3 / 16.6 / 33.3 → 201', ok3.status === 201, show(ok3.body));
  const inst = (await db.query('SELECT id FROM instances WHERE account_id=$1', [G.accountId])).rows[0]?.id;
  const ok4 = await checkoutC('G poprawne alarmUrgentLow=false', G.token, 'standard-month-pln', 'card', gsub, { settings: { units: 'mg/dl' }, instanceSettings: { alarmUrgentLow: false, bgLow: 61, bgHigh: 277 } });
  check('instanceSettings', 'alarmUrgentLow:false → 201 (backend nie blokuje)', ok4.status === 201, show(ok4.body));
  const ok5 = await checkoutC('G poprawne alarmHigh=false, alarmLow=true', G.token, 'standard-month-pln', 'card', gsub, { settings: { units: 'mg/dl' }, instanceSettings: { alarmHigh: false, alarmLow: true } });
  check('instanceSettings', 'alarmHigh:false + alarmLow:true → 201', ok5.status === 201, show(ok5.body));
  const rows = (await db.query(`SELECT meta FROM audit_log WHERE action='instance_settings.alarms_disabled' AND entity_id=$1 ORDER BY id`, [inst])).rows;
  check('audyt', 'G: jeden wpis alarms_disabled {"keys":["alarmUrgentLow"]}; alarmHigh:false i alarmLow:true nie tworzą wpisu', rows.length === 1 && eq(rows[0].meta, { keys: ['alarmUrgentLow'] }), show(rows.map((x: any) => x.meta)));
  const c = (await db.query(`SELECT count(*)::int n FROM subscriptions WHERE account_id=$1`, [G.accountId])).rows[0].n;
  check('checkout', 'wielokrotny checkout w stanie pending: nadal 1 subskrypcja (aktualizacja, nie duplikat)', c === 1, `subskrypcji: ${c}`);
  void HEALTH_NUMBERS;

  const E = await signup('E signup', 'e');
  const r = await checkoutC('E checkout trial (metoda blik)', E.token, 'trial-14d', 'blik', sub('e'));
  check('checkout', 'plan za 0 → 202, payment {method none, provider null, checkoutUrl null, blikMode null, amountMinor 0}; metoda/waluta niesprawdzane', r.status === 202 && r.body?.payment?.method === 'none' && r.body?.payment?.provider === null && r.body?.payment?.checkoutUrl === null && r.body?.payment?.blikMode === null && r.body?.payment?.amountMinor === 0, show(r.body));
  const rn = await call('E renew trial', 'POST', '/v1/me/renew', { token: E.token, key: idem('E-renew'), body: { method: 'blik' } });
  check('renew', 'renew planu darmowego → 409 free_plan (lub renewal_not_allowed)', isProblem(rn, 409, 'free_plan') || isProblem(rn, 409, 'renewal_not_allowed'), show(rn.body));
}
