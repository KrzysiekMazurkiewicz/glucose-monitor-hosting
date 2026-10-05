import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import { splitLangPrefix } from '@/seo/publicRoutes';
import { marketFor, resolveCountry, type Market } from './market';
import { setCountryOverride, useCountryOverride, useSuggestedCountry } from './marketStore';

/**
 * Market of the visitor, the same everywhere in the app shell (landing page, migration page, footer disclaimer): an explicit choice first,
 * then the market of a one-region language address (`/pl` → PL, `/de` → DE), then the API hint (`suggestedCountry` of GET /v1/plans, kept
 * in the market store by `<MarketHint />`), then the UI language, then the browser languages (see `resolveCountry`).
 */
export function useMarket(): { market: Market; chosen: boolean; setCountry: (cc: string | null) => void } {
  const { i18n } = useTranslation();
  const { pathname } = useLocation();
  const override = useCountryOverride();
  const suggested = useSuggestedCountry();
  const browserLanguages = typeof navigator === 'undefined' ? [] : navigator.languages?.length ? navigator.languages : [navigator.language];
  const country = resolveCountry({ override, addressLang: splitLangPrefix(pathname).lang, suggested, browserLanguages, uiLang: i18n.language });
  return { market: marketFor(country), chosen: override !== null, setCountry: setCountryOverride };
}
