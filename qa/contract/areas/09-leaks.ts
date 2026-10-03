import { readFileSync, writeFileSync } from 'node:fs';
import { check, show, db, ctrl, recs, emails, magicTokens, jwts, secretsApi, ADMIN, HEALTH_NUMBERS, DIR } from '../common.ts';
export const name = 'logi launchera i audyt: e-mail, progi glikemii, tokeny';
export async function run() {
  // logi bieżącego launchera (stdout/stderr, gdy działa przez run.sh); launcher ma log {info(){},…} wyciszony, więc to głównie stdout procesu
  const logTxt = readFileSync(`${DIR}/launcher.out.log`, 'utf8');
  const audit = (await db.query('SELECT id, actor_type, actor_id, action, entity_type, entity_id, meta FROM audit_log ORDER BY id')).rows;
  const auditTxt = JSON.stringify(audit);
  const metaTxt = JSON.stringify(audit.map((r: any) => r.meta));
  const allEmails = [...emails, ADMIN.email];
  const localEmails = emails; // lokalna część adresu admina („admin”) jest zwykłym słowem (admin.login, actor_type) – pomijamy ją
  const emailHits = (t: string) => allEmails.filter((e) => t.includes(e));
  // lokalna część adresu może się zbiegać z subdomeną (qa-a-<RUN>); sprawdzamy ją osobno i opisujemy, gdzie padło
  const localHits = (rows: any[]) => rows.filter((r) => localEmails.some((e) => JSON.stringify(r).includes(e.split('@')[0]!))).map((r) => ({ action: r.action ?? r.endpoint ?? r.id, entity_type: r.entity_type, where: Object.entries(r).filter(([, v]) => localEmails.some((e) => JSON.stringify(v).includes(e.split('@')[0]!))).map(([k]) => k) }));
  const num = (n: string) => new RegExp(`(?<![\\d.])${n.replace('.', '\\.')}(?![\\d])`);
  const numHits = (t: string) => HEALTH_NUMBERS.filter((n) => num(n).test(t));
  const keyRe = /bg(Low|High|TargetTop|TargetBottom)|alarmTimeago|dataSource|apiSecret|api_secret/i;
  const toks = [...magicTokens, ...jwts].filter(Boolean);
  const tokHits = (t: string) => toks.filter((x) => t.includes(x)).length;
  const lines = logTxt.split('\n').filter(Boolean).length;
  // access-log zapisuje responseTimeMs (czas odpowiedzi). 3.3/10.3/14.7 bywają czasem, nie progiem glikemii.
  const logGlucose = logTxt.replace(/"responseTimeMs":\d+(?:\.\d+)?/g, '"responseTimeMs":0');
  check('logi', `launcher.out.log (${lines} linii): brak adresów e-mail testu i admina`, emailHits(logTxt).length === 0, show(emailHits(logTxt).length));
  check('logi', 'launcher.out.log: brak progów glikemii (3.3/4.7/10.3/14.7), nazw pól progów i API_SECRET', numHits(logGlucose).length === 0 && !keyRe.test(logTxt) && !secretsApi.some((s) => logTxt.includes(s)), show(numHits(logGlucose)));
  check('logi', `launcher.out.log: brak tokenów magic-link (${magicTokens.length}) i JWT (${jwts.length})`, tokHits(logTxt) === 0, `trafień: ${tokHits(logTxt)}`);
  check('audyt', `audit_log (${audit.length} wierszy): brak pełnych adresów e-mail`, emailHits(auditTxt).length === 0, show(emailHits(auditTxt).length));
  const lh = localHits(audit);
  check('audyt', 'audit_log: brak lokalnej części adresu e-mail (informacyjnie: zbieżność z nazwą subdomeny)', lh.length === 0, show(lh));
  check('audyt', 'audit_log: brak wartości progów (3.3/4.7/10.3/14.7) i nazw pól bgLow/bgHigh/…/dataSource/apiSecret', numHits(metaTxt).length === 0 && !keyRe.test(auditTxt), show({ n: numHits(metaTxt), k: keyRe.exec(auditTxt)?.[0] }));
  check('audyt', 'audit_log: brak tokenów magic-link, JWT i API_SECRET', tokHits(auditTxt) === 0 && !secretsApi.some((s) => auditTxt.includes(s)));
  const actions = [...new Set(audit.map((r: any) => r.action))].sort();
  const metaKeys = new Set<string>();
  for (const r of audit) for (const k of Object.keys(r.meta ?? {})) metaKeys.add(`${r.action}:${k}`);
  const where: Record<string, any> = {};
  for (const t of ['webhook_events', 'idempotency_keys', 'magic_links', 'email_outbox', 'instances', 'payments', 'subscriptions']) {
    const txt = JSON.stringify((await db.query(`SELECT * FROM ${t}`)).rows);
    where[t] = { email: emailHits(txt).length > 0, thresholds: numHits(txt).length > 0, tokens: tokHits(txt) > 0, apiSecret: secretsApi.some((s) => txt.includes(s)) };
  }
  writeFileSync(`${DIR}/partial/audit-scan.json`, JSON.stringify({ actions, metaKeys: [...metaKeys].sort(), tableScan: where }, null, 1));
  const idemRows = (await db.query('SELECT * FROM idempotency_keys')).rows;
  const idemEmailRows = idemRows.filter((r: any) => allEmails.some((e) => JSON.stringify(r).includes(e)));
  const idemEmailWhere = [...new Set(idemEmailRows.flatMap((r: any) => Object.entries(r).filter(([, v]) => allEmails.some((e) => JSON.stringify(v).includes(e))).map(([k]) => `${r.endpoint}:${k}`)))];
  check('dane zdrowotne', 'webhook_events: bez adresów e-mail i bez progów glikemii', !where.webhook_events.email && !where.webhook_events.thresholds, show(where.webhook_events));
  check('dane zdrowotne', 'idempotency_keys (response_body zapisany z odpowiedzią): bez adresów e-mail i bez progów glikemii', idemEmailRows.length === 0 && !where.idempotency_keys.thresholds, `wiersze z e-mailem: ${idemEmailRows.length}, kolumny: ${show(idemEmailWhere)}`);
  writeFileSync(`${DIR}/partial/idem-scan.json`, JSON.stringify({ idemEmailWhere }, null, 1));
  check('dane zdrowotne', 'API_SECRET nie występuje jawnie w żadnej tabeli (instances.api_secret_enc zaszyfrowane)', Object.values(where).every((w: any) => !w.apiSecret), show(where));
  check('dane zdrowotne', 'magic_links bez surowych tokenów', !where.magic_links.tokens);
  const err = recs.filter((r) => r.status >= 400);
  const leaky = err.filter((r) => emails.some((e) => r.bodyText.includes(e)) || HEALTH_NUMBERS.some((n) => num(n).test(r.bodyText)) || secretsApi.some((s) => r.bodyText.includes(s)) || toks.some((t) => r.bodyText.includes(t)));
  check('dane zdrowotne', `żadna z ${err.length} odpowiedzi 4xx nie odsyła e-maila, progów, API_SECRET ani tokenu z żądania`, leaky.length === 0, show(leaky.map((r) => r.label)));
  // informacyjnie: gdzie e-mail faktycznie leży (outbox/ konta – oczekiwane)
  void ctrl;
}
