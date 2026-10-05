import { describe, expect, it } from 'vitest';
import { PUSH_ENDPOINT_MAX_LENGTH, pushEndpointProblem } from '../../src/domain/push-endpoint.js';

/*
 * Web Push endpoint policy (QA F3): the server POSTs to the stored endpoint, so only the hosts of the browsers' push services are accepted;
 * anything else (IP literals, localhost, private names, user info, other ports, other hosts) is refused when it is saved and again before every send.
 */

describe('pushEndpointProblem', () => {
  it('accepts the endpoints the browsers really produce (FCM, Mozilla autopush, Apple, WNS), also with the default port written out', () => {
    for (const ok of [
      'https://fcm.googleapis.com/fcm/send/dQw4w9WgXcQ:APA91bH',
      'https://fcm.googleapis.com/wp/dQw4w9WgXcQ',
      'https://updates.push.services.mozilla.com/wpush/v2/gAAAAABk',
      'https://autopush.push.services.mozilla.com/wpush/v2/x',
      'https://web.push.apple.com/QCm1B_NzX3A',
      'https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB%2f',
      'https://FCM.GoogleAPIs.com:443/fcm/send/x', // the URL parser lower-cases the host and drops :443
    ]) expect(pushEndpointProblem(ok), ok).toBeNull();
  });

  it('refuses addresses the server must never call: IPs, localhost, private names, user info, other ports, other hosts, look-alike hosts', () => {
    const cases: Record<string, string> = {
      'https://127.0.0.1:8443/x': 'port',
      'https://127.0.0.1/x': 'host',
      'https://192.168.68.140:8080/x': 'port',
      'https://10.0.0.5/x': 'host',
      'https://169.254.169.254/latest/meta-data': 'host',
      'https://[::1]/x': 'host',
      'https://2130706433/x': 'host', // decimal 127.0.0.1
      'https://localhost/x': 'host',
      'https://nas.local/x': 'host',
      'https://user:pass@fcm.googleapis.com/x': 'credentials',
      'https://user@fcm.googleapis.com/x': 'credentials',
      'https://fcm.googleapis.com:8443/x': 'port',
      'https://fcm.googleapis.com.evil.example/x': 'host',
      'https://evil.example/fcm.googleapis.com': 'host',
      'https://evilfcm.googleapis.com/x': 'host',
      'https://fcm.googleapis.com./x': 'host', // trailing dot is a different name for the list
      'https://push.services.mozilla.com/x': 'host', // the bare suffix is not an autopush host
      'https://notify.windows.com/x': 'host',
      'https://evilnotify.windows.com/x': 'host',
      'https://api.example.test/send/abc': 'host',
      'http://fcm.googleapis.com/fcm/send/x': 'not_https',
      'ftp://fcm.googleapis.com/x': 'not_https',
      'fcm.googleapis.com/fcm/send/x': 'not_url',
      'not a url': 'not_ascii',
      '': 'not_ascii',
    };
    for (const [endpoint, problem] of Object.entries(cases)) expect(pushEndpointProblem(endpoint), endpoint).toBe(problem);
  });

  it('printable ASCII only and a bounded length (2048 non-ASCII characters used to overflow the UNIQUE index and give a 500)', () => {
    expect(pushEndpointProblem(`https://fcm.googleapis.com/${'ą'.repeat(2000)}`)).toBe('not_ascii');
    expect(pushEndpointProblem('https://fcm.googleapis.com/a b')).toBe('not_ascii');
    expect(pushEndpointProblem('https://fcm.googleapis.com/a\nb')).toBe('not_ascii');
    const base = 'https://fcm.googleapis.com/';
    expect(pushEndpointProblem(base + 'a'.repeat(PUSH_ENDPOINT_MAX_LENGTH - base.length))).toBeNull();
    expect(pushEndpointProblem(base + 'a'.repeat(PUSH_ENDPOINT_MAX_LENGTH - base.length + 1))).toBe('too_long');
  });
});
