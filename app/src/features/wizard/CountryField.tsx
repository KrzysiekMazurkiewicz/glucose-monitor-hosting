import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Field } from '@/components/Field';
import { Select } from '@/components/ui/input';
import { countryOptions } from '@/lib/countries';
import { useCountryNeed } from './country';
import { F } from './validate';
import { useWizard } from './WizardContext';

/**
 * "Country" of step 1. Pre-filled from GET /v1/country/hint (the connection, then the language of the browser) and always changeable: the country is
 * what the customer declares, the suggestion only saves a click. Locked once the wizard has created the account (the country went with the sign-up;
 * the server lets the owner change it only through support after the first person exists).
 */
export function CountryField() {
  const { t, i18n } = useTranslation();
  const { draft, update, suggestedCountry, countryError, setCountryError } = useWizard();
  const locked = useCountryNeed() === 'created';
  const options = useMemo(() => countryOptions(i18n.language), [i18n.language]);

  const suggested = !locked && !!draft.country && draft.country === suggestedCountry;
  return (
    <Field
      label={t('country_label')}
      id={F.country}
      hint={locked ? t('country_locked') : suggested ? t('country_suggested') : t('country_hint')}
      error={countryError && !draft.country ? t('e_country') : undefined}
    >
      {(p) => (
        <Select
          {...p}
          value={draft.country}
          disabled={locked}
          autoComplete="country"
          data-testid="country-select"
          onChange={(e) => {
            update({ country: e.target.value });
            setCountryError(false);
          }}
        >
          <option value="">{t('country_placeholder')}</option>
          {options.map((o) => (
            <option key={o.code} value={o.code}>{o.name}</option>
          ))}
        </Select>
      )}
    </Field>
  );
}
