import { WAITLIST_COUNTRIES } from '@/lib/countries';
import { useExistingAccount } from './useExistingAccount';
import { useWizard } from './WizardContext';

/**
 * Does this order have to name a country (step 1)?
 *  - `ask`: a new account, or a signed-in one that has none: the field is shown and must be filled; the sign-up / checkout saves it;
 *  - `created`: the account was created by this wizard, the country went with the sign-up: the field is shown, a change is a correction (PUT /v1/me/country);
 *  - `known`: a signed-in account that has a country: nothing to ask;
 *  - `loading`: the session is still loading.
 */
export type CountryNeed = 'ask' | 'created' | 'known' | 'loading';

export function useCountryNeed(): CountryNeed {
  const { draft } = useWizard();
  const existing = useExistingAccount();
  if (draft.accountCreated !== null) return 'created';
  if (existing === undefined) return 'loading';
  if (existing === null) return 'ask';
  return existing.country ? 'known' : 'ask';
}

/** a country the order cannot go on from: on the built-in waiting-list list (US, CA) or refused by the server in this session */
export function isClosedCountry(country: string, refused: readonly string[]): boolean {
  return country !== '' && (WAITLIST_COUNTRIES.includes(country) || refused.includes(country));
}

/** the chosen country when the order cannot go on from it (the waiting list is shown instead), otherwise null */
export function useClosedCountry(): string | null {
  const { draft, refusedCountries } = useWizard();
  const need = useCountryNeed();
  return (need === 'ask' || need === 'created') && isClosedCountry(draft.country, refusedCountries) ? draft.country : null;
}
