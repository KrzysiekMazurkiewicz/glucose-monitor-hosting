import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '@/api/context';
import { isSessionLost, toProblem } from '@/api/problem';
import type { ProblemDetails } from '@/api/types';
import { Field } from '@/components/Field';
import { useLive } from '@/components/Live';
import { Select } from '@/components/ui/input';
import { countryOptions } from '@/lib/countries';
import { problemMessage } from '@/lib/i18nHelpers';
import { useCountryNeed } from './country';
import { F } from './validate';
import { useWizard } from './WizardContext';

/**
 * "Country" of step 1. Pre-filled from GET /v1/country/hint (the connection, then the language of the browser) and always changeable: the country is
 * what the customer declares, the suggestion only saves a click. Once the wizard has created the account (the country went with the sign-up) a change is a
 * correction of the account: PUT /v1/me/country, which the server allows until the first person exists (then 409 `country_locked`: support changes it).
 */
export function CountryField() {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const { announce } = useLive();
  const { draft, update, suggestedCountry, countryError, setCountryError, dropSession, refuseCountry } = useWizard();
  const created = useCountryNeed() === 'created';
  const options = useMemo(() => countryOptions(i18n.language), [i18n.language]);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);

  async function change(next: string) {
    setCountryError(false);
    setProblem(null);
    if (!created) {
      update({ country: next });
      return;
    }
    if (!next || next === draft.country) return; // the account has a country; there is no way back to none
    setSaving(true);
    try {
      await api.setCountry(next);
      update({ country: next });
      announce(t('country_saved'));
    } catch (e) {
      const p = toProblem(e);
      if (isSessionLost(p)) {
        // the account is gone with the session: the sign-up that follows carries the new country
        dropSession();
        update({ country: next });
      } else if (p.code === 'region_not_open') {
        // not served there yet: the waiting-list notice takes over, the account keeps the country it has
        const refused = p.country ?? next;
        refuseCountry(refused);
        update({ country: refused });
      } else {
        // `country_locked` (a person exists: support changes it), a validation or a network problem: said at the field; the select keeps what the account has
        setProblem(p);
        announce(problemMessage(t, p, { lang: i18n.language }));
      }
    } finally {
      setSaving(false);
    }
  }

  const suggested = !created && !!draft.country && draft.country === suggestedCountry;
  return (
    <Field
      label={t('country_label')}
      id={F.country}
      hint={created ? t('country_created') : suggested ? t('country_suggested') : t('country_hint')}
      error={problem ? problemMessage(t, problem, { lang: i18n.language }) : countryError && !draft.country ? t('e_country') : undefined}
    >
      {(p) => (
        <Select
          {...p}
          value={draft.country}
          disabled={saving}
          aria-busy={saving || undefined}
          autoComplete="country"
          data-testid="country-select"
          onChange={(e) => void change(e.target.value)}
        >
          <option value="" disabled={created}>{t('country_placeholder')}</option>
          {options.map((o) => (
            <option key={o.code} value={o.code}>{o.name}</option>
          ))}
        </Select>
      )}
    </Field>
  );
}
