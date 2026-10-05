/*
 * Which URLs may be a Web Push endpoint. The endpoint comes from the browser (PUT /v1/me/push-subscriptions) and the server later POSTs to it
 * (infra/web-push.ts), so an unchecked URL lets any signed-in user make the server call 127.0.0.1, a LAN address or a host of their choice
 * (request forgery from the sending side). A hostname that merely "looks public" is not enough either (it can resolve to a private address),
 * so only the hosts of the push services that browsers use are accepted:
 *   fcm.googleapis.com              Chrome, Chromium family, Samsung Internet, Opera, Brave, Edge on Android
 *   *.push.services.mozilla.com     Firefox (autopush)
 *   web.push.apple.com              Safari and web apps added to the iPhone / Mac home screen
 *   *.notify.windows.com            Edge on Windows (WNS)
 * The same check runs when the subscription is saved and again right before every send, so a row that predates the check is never called.
 */

/** hard limit on the URL length: an index entry of the UNIQUE endpoint column must stay far below the btree limit */
export const PUSH_ENDPOINT_MAX_LENGTH = 2048;

const EXACT_HOSTS = new Set(['fcm.googleapis.com', 'web.push.apple.com']);
const HOST_SUFFIXES = ['.push.services.mozilla.com', '.notify.windows.com'];

export type PushEndpointProblem = 'too_long' | 'not_ascii' | 'not_url' | 'not_https' | 'credentials' | 'port' | 'host';

/** null = the endpoint may be stored and called; otherwise why not */
export function pushEndpointProblem(endpoint: string): PushEndpointProblem | null {
  if (endpoint.length > PUSH_ENDPOINT_MAX_LENGTH) return 'too_long';
  if (!/^[\x21-\x7e]+$/.test(endpoint)) return 'not_ascii'; // printable ASCII only: no spaces, control or non-ASCII characters (they also overflow the index)
  let url: URL;
  try { url = new URL(endpoint); } catch { return 'not_url'; }
  if (url.protocol !== 'https:') return 'not_https';
  if (url.username || url.password) return 'credentials';
  if (url.port !== '') return 'port'; // `:443` is dropped by the URL parser, so any remaining port is a different one
  const host = url.hostname; // lower case; an IP literal, `localhost` or a trailing-dot name never matches the list below
  if (EXACT_HOSTS.has(host) || HOST_SUFFIXES.some((s) => host.length > s.length && host.endsWith(s))) return null;
  return 'host';
}

/** the message of a 422 for each problem (English: it goes to API clients and logs) */
export const PUSH_ENDPOINT_MESSAGES: Record<PushEndpointProblem, string> = {
  too_long: `endpoint is longer than ${PUSH_ENDPOINT_MAX_LENGTH} characters`,
  not_ascii: 'endpoint must be printable ASCII without spaces',
  not_url: 'endpoint must be a URL',
  not_https: 'endpoint must be https',
  credentials: 'endpoint must not contain a user name or password',
  port: 'endpoint must use the default https port',
  host: 'endpoint must be an address of a browser push service (fcm.googleapis.com, *.push.services.mozilla.com, web.push.apple.com, *.notify.windows.com)',
};
