/*
 * The language and the formats of an account (`accounts.locale`, `locale_format`, `locale_source`, migration 041): what the owner reads their panel,
 * e-mails and alarms in, and what a recipient that has no locale of its own follows.
 * `locale_source` says who chose: `default` is the copy of the browser language taken at sign-up (it must not win over the device the owner is
 * using), `user` is a choice made on the settings screen. Only PUT /v1/me/locale writes `user`.
 *
 * Changing the LANGUAGE of an account changes the language of every recipient that follows it, so with such recipients the change asks first:
 * 409 `recipients_follow_account` with how many there are, and the answer comes back as `followers`: `keep` pins their language to what it is now,
 * `follow` lets them change with the account. Nothing is written before the answer. A new region or a new override on the same language is not
 * asked about (it changes how a time or a number is written, not what language an alarm is in).
 */
import type { Ctx } from '../ctx.js';
import { withTx, type Queryable } from '../db.js';
import { listLanguages } from '../i18n/languages.js';
import { accountPrefsOf, overridesOf, storedLocale, type AccountLocalePrefs } from '../i18n/locale-prefs.js';
import { parseLocaleFormat, resolveLocale, type DecimalStyle, type HourCycle, type LocaleFormat, type WeekStart } from '../i18n/locale.js';
import { audit } from './audit.js';
import { ProblemError } from './errors.js';

export interface LocaleUpdate {
  localePrefs: { language: string; region?: string | undefined; hourCycle?: HourCycle | null | undefined; decimal?: DecimalStyle | null | undefined; weekStart?: WeekStart | null | undefined };
  timeZone?: string | undefined;
  followers?: 'keep' | 'follow' | undefined;
}

export interface LocaleResource {
  localePrefs: AccountLocalePrefs;
  /** the zone of the account (`accounts.timezone`); `UTC` is what an account has until somebody sets it */
  timeZone: string;
  /** every language of the registry with its regions (the default first) and whether its alarms, bot and e-mails are fully translated */
  languages: { lang: string; regions: string[]; complete: boolean }[];
}

interface LocaleRow {
  locale: string;
  locale_format: unknown;
  locale_source: string;
  timezone: string;
}

const resourceOf = (row: LocaleRow): LocaleResource => ({ localePrefs: accountPrefsOf(row), timeZone: row.timezone, languages: listLanguages() });

const SELECT = 'SELECT locale, locale_format, locale_source, timezone FROM accounts WHERE id=$1';

export async function getOwnLocale(ctx: Pick<Ctx, 'db'>, accountId: string): Promise<LocaleResource> {
  return resourceOf((await ctx.db.query(SELECT, [accountId])).rows[0] as LocaleRow);
}

/**
 * Enabled recipients that have no locale of their own, so follow the account. The owner's own recipient (alert channels, P15: the account owner with the push channel)
 * is not "somebody else": it is the person who changes the language, so it always follows the account and is neither counted nor pinned (QA R2: an account with a single
 * push device got 409 `recipients_follow_account` about itself).
 */
async function followersOf(q: Queryable, accountId: string): Promise<number> {
  return Number((await q.query('SELECT count(*)::int AS n FROM alert_recipients WHERE account_id=$1 AND enabled AND locale IS NULL AND NOT is_owner', [accountId])).rows[0].n);
}

/** Pins every recipient that follows the account (enabled or not: one that is switched on later must not change language) to the locale the account has now; not the owner's own recipient. */
async function pinFollowers(q: Queryable, accountId: string, locale: string, format: LocaleFormat): Promise<number> {
  const r = await q.query('UPDATE alert_recipients SET locale=$2, locale_format=$3::jsonb WHERE account_id=$1 AND locale IS NULL AND NOT is_owner', [accountId, locale, Object.keys(format).length ? JSON.stringify(format) : null]);
  return r.rowCount ?? 0;
}

/**
 * `PUT /v1/me/locale`. The language, the region and the overrides replace the ones of the account as a whole; the zone only when it is sent. The same
 * values again are not a change (no write, no audit), except that the first save of an account whose locale was a default makes it the owner's choice.
 */
export async function setOwnLocale(ctx: Ctx, accountId: string, body: LocaleUpdate): Promise<LocaleResource> {
  return withTx(ctx.db, async (tx) => {
    const row = (await tx.query(`${SELECT} FOR UPDATE`, [accountId])).rows[0] as LocaleRow;
    const { language, region } = body.localePrefs;
    const next = { locale: storedLocale(language, region), format: overridesOf(body.localePrefs), source: 'user', timeZone: body.timeZone ?? row.timezone };
    const before = { locale: row.locale, format: parseLocaleFormat(row.locale_format), source: row.locale_source, timeZone: row.timezone };

    let following = 0;
    let pinned = 0;
    if (resolveLocale([{ locale: row.locale }]).lang !== language) {
      following = await followersOf(tx, accountId);
      if (following > 0 && !body.followers) {
        throw new ProblemError(
          409, 'recipients_follow_account',
          `${following} ${following === 1 ? 'person gets' : 'people get'} the alarms in the language of this account: say whether they keep their language (followers: keep) or change with it (followers: follow)`,
          { recipientsFollowing: following },
        );
      }
      if (following > 0 && body.followers === 'keep') pinned = await pinFollowers(tx, accountId, row.locale, before.format);
    }

    const changed = next.locale !== before.locale || JSON.stringify(next.format) !== JSON.stringify(before.format) || before.source !== 'user' || next.timeZone !== before.timeZone;
    if (!changed) return resourceOf(row);
    await tx.query('UPDATE accounts SET locale=$2, locale_format=$3::jsonb, locale_source=$4, timezone=$5 WHERE id=$1', [accountId, next.locale, JSON.stringify(next.format), next.source, next.timeZone]);
    await audit(tx, ctx.clock.now(), {
      actorType: 'customer', actorId: accountId, action: 'account.locale_changed', entityType: 'account', entityId: accountId,
      meta: {
        from: { locale: before.locale, format: before.format, source: before.source },
        to: { locale: next.locale, format: next.format, source: next.source },
        ...(next.timeZone !== before.timeZone ? { timeZone: { from: before.timeZone, to: next.timeZone } } : {}),
        ...(following > 0 ? { followers: body.followers, recipients: following, pinned } : {}),
      },
    });
    return resourceOf({ locale: next.locale, locale_format: next.format, locale_source: next.source, timezone: next.timeZone });
  });
}
