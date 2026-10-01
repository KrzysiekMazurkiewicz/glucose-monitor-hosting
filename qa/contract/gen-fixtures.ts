// Generuje fixtures.generated.ts: odpowiedzi z partial/results.json przypisane do interfejsów z app/src/api/types.ts.
// `tsc -p tsconfig.fixtures.json` wtedy sprawdza: brakujące pola wymagane, złe typy/nullowalność, nadmiarowe pola (excess property), literały enum/ProblemCode.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const DIR = dirname(fileURLToPath(import.meta.url));
const r = JSON.parse(readFileSync(join(DIR, 'partial/results.json'), 'utf8'));
const map: Array<[RegExp, number[], string, (b: any) => any]> = [
  [/^GET \/v1\/plans$/, [200], '{ items: PlanDto[] }', (b) => b],
  [/^GET \/v1\/billing\/capabilities$/, [200], 'PaymentCapabilitiesDto', (b) => b],
  [/^GET \/v1\/status$/, [200], 'StatusDto', (b) => b],
  [/^GET \/v1\/subdomain\/\{name\}\/available$/, [200], 'SubdomainCheckDto', (b) => b],
  [/^POST \/v1\/waitlist$/, [202], 'WaitlistResultDto', (b) => b],
  [/^POST \/v1\/signup$/, [201], 'SignupResultDto', (b) => b],
  [/^POST \/v1\/(auth\/login|auth\/magic-link\/verify|admin\/login)$/, [200], '{ session: SessionTokenDto }', (b) => b],
  [/^POST \/v1\/checkout$/, [201, 202], 'CheckoutResponseDto', (b) => b],
  [/^GET \/v1\/me$/, [200], 'MeDto', (b) => b],
  [/^(GET \/v1\/me\/subscription|POST \/v1\/me\/(cancel|resume))$/, [200], 'SubscriptionDto', (b) => b],
  [/^POST \/v1\/me\/renew$/, [201], 'RenewResponseDto', (b) => b],
  [/^GET \/v1\/me\/backups$/, [200], 'BackupsDto', (b) => b],
  [/^POST \/v1\/me\/instance\/restart$/, [202], 'RestartResultDto', (b) => b],
  [/^GET \/v1\/admin\/accounts$/, [200], '{ items: AdminAccountWire[] }', (b) => b],
  [/^POST \/v1\/admin\/payments\/\{id\}\/mark-refunded$/, [200], 'MarkRefundedResultDto', (b) => b],
];
const seen = new Set<string>();
let out = `// GENEROWANE przez gen-fixtures.ts – nie edytować. Źródło: partial/results.json (odpowiedzi prawdziwego backendu, tokeny/e-maile zredagowane)\n/* eslint-disable */\nimport type { PlanDto, PaymentCapabilitiesDto, StatusDto, SubdomainCheckDto, WaitlistResultDto, SignupResultDto, SessionTokenDto, CheckoutResponseDto, MeDto, SubscriptionDto, RenewResponseDto, BackupsDto, RestartResultDto, MarkRefundedResultDto, ProblemDetails, UnrefundedPaymentDto, AccountStatus } from '../../app/src/api/types';\n\n`;
out += `// Kopia lokalnego (nieeksportowanego) interfejsu AdminAccountWire z app/src/api/http.ts (linie ~158-171) – http.ts go nie eksportuje, więc nie da się go zaimportować.\ninterface AdminAccountWire { id: string; email: string; subdomain: string | null; subscription: null | { id: string; clientStatus: SubscriptionDto['status']; billingMode: 'recurring' | 'manual_renewal'; planId: string; suspendedByAdmin: boolean; unrefundedPayments?: UnrefundedPaymentDto[]; paidWhileAdminSuspended?: boolean } }\n\n`;
out += `type Sub = NonNullable<AdminAccountWire['subscription']>;\ntype AdminAccountLoose = Omit<AdminAccountWire, 'subscription'> & { [k: string]: unknown; subscription: null | (Sub & { [k: string]: unknown }) };\n\n`;
let n = 0;
const meta: Array<{ id: string; op: string; status: number; type: string; label: string }> = [];
for (const x of r.responses) {
  if (x.status === 204 || x.body === undefined) continue;
  let type: string | undefined;
  if (x.status >= 400) type = 'ProblemDetails';
  else for (const [re, st, t] of map) if (re.test(x.op) && st.includes(x.status)) type = t;
  if (!type) continue;
  const key = `${type}|${x.status}|${JSON.stringify(x.body)}`;
  if (seen.has(key)) continue;
  seen.add(key);
  const id = `f${++n}`;
  meta.push({ id, op: x.op, status: x.status, type, label: x.label });
  // AdminAccountWire to częściowy, lokalny widok frontu (czyta podzbiór pól) – nadmiarowe pola backendu są zamierzone, więc przypisanie przez zmienną (bez excess-property check; wymagane pola i typy nadal sprawdzane)
  const lit = type.includes('AdminAccountWire') ? `(${JSON.stringify(x.body)} as const) as unknown as never; export const ${id}_chk: ${type} = ${id}_raw` : JSON.stringify(x.body);
  if (type.includes('AdminAccountWire')) out += `export const ${id}: { items: AdminAccountLoose[] } = ${JSON.stringify(x.body)}; // ${x.op} ${x.status} – ${x.label.replace(/[\r\n]/g, ' ')}\n`;
  else out += `export const ${id}: ${type} = ${lit}; // ${x.op} ${x.status} – ${x.label.replace(/[\r\n]/g, ' ')}\n`;
}
writeFileSync(join(DIR, 'fixtures.generated.ts'), out);
writeFileSync(join(DIR, 'fixtures.meta.json'), JSON.stringify(meta, null, 1));
console.log(`fixtures: ${n}`);
