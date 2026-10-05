/*
 * Time zones: which one a time is shown in, and the one zone to fall back to.
 *
 * The alarm engine (quiet hours, "is it the child's night") counts in the zone of the PERSON; the time written into a message is shown in
 * the zone of the RECIPIENT when it has one, else in the zone of the person; the duty roster stays in the zone of the account.
 * Each rule is a few lines over pickZone(): the candidates in priority order, the first one the runtime accepts.
 *
 * Zones are stored as the client sent them and never rewritten: Intl accepts `Europe/Kyiv` and `Europe/Kiev`, any case, and offsets.
 */

/** Where an unknown zone goes: the zone of the first market. One constant instead of a copy of it in every service that picks a zone. */
export const FALLBACK_ZONE = 'Europe/Warsaw';

const verdicts = new Map<string, boolean>();

/**
 * Whether the runtime knows the zone. The constructor is the test, not Intl.supportedValuesOf('timeZone'): that list holds the canonical
 * names only and has no `Europe/Kyiv`. A zone is a short name, so a long string is refused before it reaches Intl.
 */
export function isValidZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || zone.length === 0 || zone.length > 64) return false;
  const known = verdicts.get(zone);
  if (known !== undefined) return known;
  let valid = true;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
  } catch {
    valid = false; // RangeError: not a zone
  }
  if (verdicts.size >= 512) verdicts.clear(); // user-supplied strings: a flood of garbage only costs a reset
  verdicts.set(zone, valid);
  return valid;
}

/**
 * The first usable zone of the candidates, else FALLBACK_ZONE. Usable = a zone the runtime accepts, and not `UTC` unless `allowUtc`:
 * `accounts.timezone` is `UTC` until somebody sets it, so there `UTC` means "nobody said", not "Greenwich".
 */
export function pickZone(candidates: readonly unknown[], opts: { allowUtc?: boolean } = {}): string {
  for (const candidate of candidates) {
    if (isValidZone(candidate) && (opts.allowUtc || candidate !== 'UTC')) return candidate;
  }
  return FALLBACK_ZONE;
}

/** The zone of a person: the one in their Nightscout settings, else the one of the account, else FALLBACK_ZONE. */
export function personZone(settings: { timezone?: unknown } | null | undefined, accountZone: unknown): string {
  return pickZone([settings?.timezone, accountZone]);
}

/** The zone times are shown in for a recipient: its own when it has one (`UTC` included, it was chosen), else the zone of the person. */
export function displayZone(recipientZone: unknown, person: string): string {
  return isValidZone(recipientZone) ? recipientZone : isValidZone(person) ? person : FALLBACK_ZONE;
}
