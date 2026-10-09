import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

/**
 * Motion of the landing page (hero loop, device marquee, scroll reveal). Three switches, all of them off-by-default safe:
 *  - the system setting "reduce motion": no loops, no reveal, everything in its final state;
 *  - the visitor's own pause (WCAG 2.2.2: anything that moves longer than 5 s next to other content can be stopped), kept in localStorage;
 *  - no IntersectionObserver (old browsers, jsdom): nothing is hidden, so content never depends on the animation.
 * The page root carries `data-motion="on" | "paused" | "reduced"`; landing.css keys every animation to it.
 */

const STORE_KEY = 'gh-motion';
const REDUCE_QUERY = '(prefers-reduced-motion: reduce)';

function subscribeReduced(cb: () => void): () => void {
  if (typeof window === 'undefined' || !window.matchMedia) return () => undefined;
  const mq = window.matchMedia(REDUCE_QUERY);
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
}

function reducedNow(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia(REDUCE_QUERY).matches;
}

export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReduced, reducedNow, () => false);
}

function readPaused(): boolean {
  try {
    return window.localStorage.getItem(STORE_KEY) === 'paused';
  } catch {
    return false;
  }
}

function writePaused(paused: boolean): void {
  try {
    if (paused) window.localStorage.setItem(STORE_KEY, 'paused');
    else window.localStorage.removeItem(STORE_KEY);
  } catch {
    /* private mode or blocked storage: the choice lasts until the page is left */
  }
}

export type MotionState = 'on' | 'paused' | 'reduced';

export function useLandingMotion() {
  const reduced = usePrefersReducedMotion();
  const [paused, setPaused] = useState(readPaused);
  const root = useRef<HTMLDivElement>(null);
  const state: MotionState = reduced ? 'reduced' : paused ? 'paused' : 'on';

  const toggle = useCallback(() => {
    setPaused((p) => {
      writePaused(!p);
      return !p;
    });
  }, []);

  // Scroll reveal. Only elements this observer has armed are hidden (data-reveal="armed"), so a block rendered later
  // (prices from the API, another market) is visible until it is armed – never stuck invisible.
  useEffect(() => {
    const el = root.current;
    if (!el || reduced || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          e.target.setAttribute('data-reveal', 'in');
          io.unobserve(e.target);
        }
      },
      { rootMargin: '0px 0px -6% 0px', threshold: 0.08 },
    );
    const arm = (node: Element) => {
      if (node.getAttribute('data-reveal') !== '') return;
      const r = node.getBoundingClientRect();
      // already on screen (reload half-way down, deep link to /pricing): show at once, no flash
      if (r.top < window.innerHeight && r.bottom > 0) node.setAttribute('data-reveal', 'in');
      else {
        node.setAttribute('data-reveal', 'armed');
        io.observe(node);
      }
    };
    el.querySelectorAll('[data-reveal=""]').forEach(arm);
    const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => el.querySelectorAll('[data-reveal=""]').forEach(arm));
    mo?.observe(el, { childList: true, subtree: true });
    return () => {
      io.disconnect();
      mo?.disconnect();
      // back to the neutral, visible state (e.g. the visitor switched "reduce motion" on)
      el.querySelectorAll('[data-reveal="armed"]').forEach((n) => n.setAttribute('data-reveal', 'in'));
    };
  }, [reduced]);

  // Loops run only while the hero is on screen and the tab is visible (no work in the background).
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const el = root.current?.querySelector('[data-motion-scope]');
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => setVisible(!!e?.isIntersecting), { threshold: 0 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return { root, state, visible, toggle, reduced };
}
