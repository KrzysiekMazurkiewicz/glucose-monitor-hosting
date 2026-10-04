/** Błąd HTTP w formacie RFC 7807 (application/problem+json). */
export class ProblemError extends Error {
  constructor(
    public status: number,
    public code: string,
    public detail?: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(detail ?? code);
  }
}
const titles: Record<number, string> = {
  400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict', 413: 'Payload Too Large',
  415: 'Unsupported Media Type', 422: 'Unprocessable Entity', 429: 'Too Many Requests', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable',
};
export const problemTitle = (status: number) => titles[status] ?? 'Error';

/** URI typu problemu: `{baseUrl}{code}`. `baseUrl` pochodzi z `ERROR_TYPE_BASE_URL` (config). */
export function problemType(code: string, baseUrl: string): string {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return `${base}${code}`;
}
