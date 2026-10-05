import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';
import { clearCountryHint } from '@/features/landing/countryHint';
import { clearCachedPlans } from '@/features/pricing/plansCache';

// the catalogue and the country hint are cached in module state (a visit within 5 minutes needs no request): every test starts from nothing, as every page load does
afterEach(() => {
  cleanup();
  clearCachedPlans();
  clearCountryHint();
});

// findBy/waitFor wait up to 5 s instead of the 1 s default: on a loaded machine (CI runner, a laptop with several test runs) a correct test failed with
// "Unable to find ..." after ~1.5 s. A test that passes is not slower; only a failing one takes longer to fail. Explicit `timeout` options are unchanged.
configure({ asyncUtilTimeout: 5000 });

// jsdom gaps
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
}
Element.prototype.scrollIntoView = function scrollIntoView() {};
window.scrollTo = (() => undefined) as typeof window.scrollTo;
class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
if (!('hasPointerCapture' in Element.prototype)) {
  Object.assign(Element.prototype, { hasPointerCapture: () => false, setPointerCapture() {}, releasePointerCapture() {} });
}
