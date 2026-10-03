import { check, show, recs, spec } from '../common.ts';
export const name = 'openapi po poprawkach: zadeklarowane 403/422, pola Problem, brak uwag walidatora';
export async function run() {
  const declared = (m: string, p: string, s: number) => !!spec.paths?.[p]?.[m]?.responses?.[String(s)];
  const decl: Array<[string, string, number]> = [
    ['get', '/v1/me/subscription', 403], ['post', '/v1/checkout', 403],
    ['post', '/v1/admin/subscriptions/{id}/suspend', 422], ['post', '/v1/admin/payments/{id}/mark-refunded', 422],
    ['get', '/v1/admin/webhooks', 422],
  ];
  for (const [m, p, s] of decl) check('openapi', `openapi deklaruje ${s} dla ${m.toUpperCase()} ${p}`, declared(m, p, s));
  const props = spec.components.schemas.Problem.properties ?? {};
  for (const f of ['method', 'currency', 'allowedCurrencies', 'reason']) check('openapi', `schemat Problem ma pole ${f}`, f in props, show(Object.keys(props)));
  check('openapi', 'Problem.reason ma enum zgodny z GET /subdomain/{name}/available (too_short,too_long,invalid_chars,invalid_edges,reserved)', JSON.stringify(props.reason?.enum) === JSON.stringify(['too_short', 'too_long', 'invalid_chars', 'invalid_edges', 'reserved']), show(props.reason?.enum));
  check('openapi', 'Problem.method ma enum card|blik|paypal|p24|sepa_debit', JSON.stringify(props.method?.enum) === JSON.stringify(['card', 'blik', 'paypal', 'p24', 'sepa_debit']), show(props.method?.enum));
  // status w GET /admin/webhooks nadal enum w parametrze
  const st = (spec.paths['/v1/admin/webhooks'].get.parameters ?? []).find((x: any) => x.name === 'status');
  check('openapi', 'GET /admin/webhooks: parametr status jest enumem', Array.isArray(st?.schema?.enum), show(st?.schema));
  // wszystkie nagrane odpowiedzi do tej pory: brak uwag walidatora (niezadeklarowany status, pola spoza schematu)
  const bad = recs.filter((r) => r.validation.issues.length || r.validation.notes.length || r.reqIssues.length);
  check('openapi', 'żadna z nagranych odpowiedzi nie ma uwag walidatora (status niezadeklarowany / pole spoza schematu)', bad.length === 0, show(bad.map((r) => `${r.method} ${r.path} ${r.status}: ${[...r.validation.issues, ...r.validation.notes, ...r.reqIssues].join('; ')}`)));
}
