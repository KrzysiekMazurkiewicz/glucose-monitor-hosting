import { session } from './storage';

const KEY = 'gh-chunk-reload-at';
/** After an automatic reload, a chunk failure within this window shows the error screen instead of reloading again. */
export const CHUNK_RELOAD_WINDOW_MS = 5 * 60_000;

// Chrome/Edge, Firefox, Safari, Vite's CSS preload helper
const CHUNK_ERROR = /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS/i;

export function isChunkLoadError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const message = (error as { message?: unknown }).message;
  return typeof message === 'string' && CHUNK_ERROR.test(message);
}

/** Indirection so tests can observe reloads (jsdom's location.reload cannot be stubbed). */
export const page = { reload: () => window.location.reload() };

/**
 * A deploy removes the old hashed chunks, so a tab opened before it fails on the next lazy page. One automatic reload fetches the new
 * index.html. The time stamp in sessionStorage stops a reload loop when the files are really missing; no sessionStorage = no automatic reload.
 */
export function reloadOnceForNewVersion(store: Storage | null = session() ?? null, now = Date.now()): boolean {
  if (!store) return false;
  try {
    const last = Number(store.getItem(KEY));
    if (last > 0 && Math.abs(now - last) < CHUNK_RELOAD_WINDOW_MS) return false;
    store.setItem(KEY, String(now));
  } catch {
    return false;
  }
  page.reload();
  return true;
}
