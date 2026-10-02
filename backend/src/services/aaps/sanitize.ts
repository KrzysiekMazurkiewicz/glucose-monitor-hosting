/** Oczyszczanie linii logu pokazywanych użytkownikowi: bez haseł, materiału klucza, ścieżek plików klucza i znaków sterujących. */
export const MAX_LOG_LINE = 240;
export const MAX_LOG_LINES = 300;

export function sanitizeLogLine(input: string, secrets: readonly string[] = [], hidePaths: readonly string[] = []): string {
  let s = String(input)
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ');
  for (const secret of secrets) if (secret.length >= 4) s = s.split(secret).join('***');
  for (const p of hidePaths) if (p.length >= 3) s = s.split(p).join('<hidden>');
  s = s
    .replace(/-----BEGIN [A-Z0-9 ]+-----[\s\S]*/g, '[key material removed]')
    .replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{4,}/gi, '$1 ***') // sam token po „Bearer”/„Basic” (też po `Authorization:`)
    .replace(/((?:store|key)?pass(?:word|phrase)?|secret|token|api[_-]?key|authorization)(\s*[=:]\s*|\s+)(\S+)/gi, '$1$2***')
    .replace(/(^|[\s'"=(])\/[^\s'"]*\/(keystore\.(?:p12|jks)|storepass|keypass|alias|READY)\b/g, '$1<key file>')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > MAX_LOG_LINE ? `${s.slice(0, MAX_LOG_LINE)}…` : s;
}
