import { z } from 'zod';
import type { Ctx } from '../ctx.js';
import { getAlerts } from './alerts.js';
import { familyName, peopleOf } from './app-pairing.js';
import { audit } from './audit.js';
import { ProblemError } from './errors.js';
import { getGlucoseView } from './glucose.js';
import { getShifts } from './shifts.js';

/*
 * Widoki telefonu opiekuna (plan-mobile.md B8, trasy /v1/care/*): te same kształty co ekrany właściciela (GET /v1/me/glucose, /v1/me/alerts, /v1/me/shifts),
 * więc aplikacja pokazuje je tymi samymi ekranami. Opiekun to odbiorca alarmów na całym koncie, więc widzi wszystkie osoby konta, ale bez tego, co należy
 * do ustawień właściciela: bez listy odbiorców z kanałami (numery, e-maile), bez dostępności kanałów i limitu SMS, bez profilu terapii (bazal, zmiany profilu)
 * i bez e-maila konta w historii alarmów. Zapis tylko dla siebie: język i jednostka własnych alarmów (PATCH /v1/care/me).
 */

/** odbiorca tego telefonu; odbiorca usunięty = telefon usunięty kaskadowo, więc tu już tylko wyścig – telefon jak odłączony */
async function recipientOf(ctx: Ctx, accountId: string, recipientId: string) {
  const r = (await ctx.db.query('SELECT id, name, locale, units, enabled FROM alert_recipients WHERE id=$1 AND account_id=$2', [recipientId, accountId])).rows[0] as
    { id: string; name: string; locale: string | null; units: 'mg/dl' | 'mmol' | null; enabled: boolean } | undefined;
  if (!r) throw new ProblemError(401, 'session_revoked', 'This phone is signed out: ask the family for a new code');
  return r;
}

/** GET /v1/care/me: kim jest ten telefon (odbiorca na liście rodziny), czyja rodzina i czyje alarmy */
export async function caregiverMe(ctx: Ctx, accountId: string, recipientId: string) {
  const r = await recipientOf(ctx, accountId, recipientId);
  return {
    recipient: { id: r.id, name: r.name, locale: r.locale, units: r.units, enabled: r.enabled },
    family: await familyName(ctx.db, accountId),
    people: await peopleOf(ctx.db, accountId),
  };
}

export const careMePatch = z.object({
  locale: z.enum(['pl', 'en', 'de', 'cs', 'uk']).nullable().optional(),
  units: z.enum(['mg/dl', 'mmol']).nullable().optional(),
}).strict().refine((b) => Object.keys(b).length > 0, { message: 'Nothing to change' });

/** PATCH /v1/care/me: język i jednostka alarmów tego odbiorcy (SMS, Telegram, telefon); null = jak osoba */
export async function updateCaregiverMe(ctx: Ctx, accountId: string, recipientId: string, b: z.infer<typeof careMePatch>) {
  await recipientOf(ctx, accountId, recipientId);
  await ctx.db.query(
    `UPDATE alert_recipients SET locale = CASE WHEN $3 THEN $4 ELSE locale END, units = CASE WHEN $5 THEN $6 ELSE units END WHERE id=$1 AND account_id=$2`,
    [recipientId, accountId, b.locale !== undefined, b.locale ?? null, b.units !== undefined, b.units ?? null],
  );
  await audit(ctx.db, ctx.clock.now(), { actorType: 'customer', actorId: accountId, action: 'alerts.caregiver_prefs', entityType: 'account', entityId: accountId });
  return caregiverMe(ctx, accountId, recipientId);
}

/**
 * GET /v1/care/glucose: jak GET /v1/me/glucose, bez profilu terapii – bazal i zmiany profilu zostają u właściciela (`basal` null, `events` puste, jak u osoby,
 * która wyłączyła pobieranie terapii); odczyty, posiłki i insulina z Nightscouta, pętla, sprzęt i statystyki – jak u właściciela.
 */
export async function careGlucose(ctx: Ctx, accountId: string) {
  const v = await getGlucoseView(ctx, accountId);
  return { items: v.items.map((i) => ({ ...i, basal: null, events: [] })) };
}

/**
 * GET /v1/care/alerts: reguły osób (co trwa, co wyciszone) i historia alarmów z doręczeniami, jak GET /v1/me/alerts; bez odbiorców z kanałami, dostępności
 * kanałów i ustawień konta. E-mail konta w starszej historii (doręczenie e-mailem właściciela) zastępuje imię właściciela.
 */
export async function careAlerts(ctx: Ctx, accountId: string) {
  const full = await getAlerts(ctx, accountId);
  const email = full.channels.email;
  const owner = email ? await familyName(ctx.db, accountId) : '';
  return {
    recipients: [] as never[],
    items: full.items,
    history: full.history.map((h) => ({ ...h, events: h.events.map((e) => (email && e.by === email ? { ...e, by: owner } : e)) })),
  };
}

/** GET /v1/care/shifts: grafik dyżurów do odczytu, jak GET /v1/me/shifts (imiona odbiorców bez kanałów) */
export async function careShifts(ctx: Ctx, accountId: string) {
  return getShifts(ctx, accountId);
}
