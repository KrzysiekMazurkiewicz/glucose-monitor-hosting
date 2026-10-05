import { useTranslation } from 'react-i18next';
import { marketFor, resolveCountry, type Market } from './market';
import { setCountryOverride, useCountryOverride } from './marketStore';

/**
 * Market of the visitor: an explicit choice first, then the API hint (`suggestedCountry` of GET /v1/plans, passed in by the
 * caller that already loaded the catalogue), then the browser languages, then the UI language.
 */
export function useMarket(suggested?: string | null): { market: Market; chosen: boolean; setCountry: (cc: string | null) => void } {
  const { i18n } = useTranslation();
  const override = useCountryOverride();
  const browserLanguages = typeof navigator === 'undefined' ? [] : navigator.languages?.length ? navigator.languages : [navigator.language];
  const country = resolveCountry({ override, suggested, browserLanguages, uiLang: i18n.language });
  return { market: marketFor(country), chosen: override !== null, setCountry: setCountryOverride };
}
