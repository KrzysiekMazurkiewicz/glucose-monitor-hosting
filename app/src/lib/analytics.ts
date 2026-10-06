/**
 * Self-hosted Umami (no cookies, no third party): the tracker script and the collect endpoint are served from OUR origin
 * (/gh-stats.js and /gh-stats/collect, proxied by nginx to the Umami container), so the CSP stays `'self'`.
 * Health-data service: only a sanitized path (no query, no hash – magic-link tokens and Stripe session ids live there) and a few named events are sent.
 * Off unless VITE_UMAMI_WEBSITE_ID is set (dev, mock mode, tests, builds without Umami) and when the browser sends Do Not Track.
 */
interface UmamiTracker {
  track: (arg: string | ((props: Record<string, unknown>) => Record<string, unknown>), data?: Record<string, unknown>) => void;
}

const SCRIPT_SRC = '/gh-stats.js';
/** admin console and the one-time-token pages are not interesting for the funnel (and never sent) */
const SKIP = /^\/(admin(\/|$)|auth\/)/;

let started = false;
let ready = false;
const queue: Array<() => void> = [];

function tracker(): UmamiTracker | undefined {
  return (window as unknown as { umami?: UmamiTracker }).umami;
}

function enabled(): boolean {
  const id = import.meta.env.VITE_UMAMI_WEBSITE_ID;
  if (!id || typeof document === 'undefined') return false;
  return navigator.doNotTrack !== '1';
}

function start(): void {
  if (started || !enabled()) return;
  started = true;
  const s = document.createElement('script');
  s.defer = true;
  s.src = SCRIPT_SRC;
  s.dataset.websiteId = import.meta.env.VITE_UMAMI_WEBSITE_ID;
  s.dataset.autoTrack = 'false'; // we send page views ourselves with a sanitized path
  s.dataset.doNotTrack = 'true';
  s.onload = () => {
    ready = true;
    queue.splice(0).forEach((f) => f());
  };
  s.onerror = () => queue.splice(0); // Umami down / blocked: stay silent
  document.head.appendChild(s);
}

function run(f: () => void): void {
  start();
  if (!started) return;
  if (ready) f();
  else queue.push(f);
}

/** path only, without query/hash; `/provision/<id>` keeps its shape */
export function sanitizePath(pathname: string): string {
  return pathname.replace(/\/provision\/[^/]+/, '/provision/:id') || '/';
}

export function trackPageView(pathname: string): void {
  if (SKIP.test(pathname)) return;
  const url = sanitizePath(pathname);
  run(() => tracker()?.track((props) => ({ ...props, url })));
}

/** named event, e.g. trackEvent('cta_click', { place: 'hero', variant: 'film' }) – values must be non-personal */
export function trackEvent(name: string, data?: Record<string, string | number | boolean>): void {
  run(() => tracker()?.track(name, data));
}
