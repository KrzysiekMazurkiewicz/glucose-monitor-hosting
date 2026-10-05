import { useLocation } from 'react-router';
import { splitLangPrefix } from '@/seo/publicRoutes';
import { marketFor, resolveCountry, type Market } from './market';
import { setCountryOverride, useCountryOverride, useSuggestedCountry } from './marketStore';

/**
 * Market of the visitor, the same everywhere in the app shell (landing page, migration page, footer disclaimer): an explicit choice first,
 * then the market of a one-region language address (`/pl` → PL, `/de` → DE), then the API hint (`GET /v1/country/hint`, kept in the
 * market store by `<MarketHint />`), else the generic EU market (see `resolveCountry`). The language of the UI or the browser is no source.
 */
export function useMarket(): { market: Market; chosen: boolean; setCountry: (cc: string | null) => void } {
  const { pathname } = useLocation();
  const override = useCountryOverride();
  const suggested = useSuggestedCountry();
  const country = resolveCountry({ override, addressLang: splitLangPrefix(pathname).lang, suggested });
  return { market: marketFor(country), chosen: override !== null, setCountry: setCountryOverride };
}
