import { loadConfig } from './config.js';
import { checkProductionConfig } from './production-config.js';

/**
 * Sprawdzenie na sucho, czy proces wystartuje z danym env (reguły production-config), bez łączenia się z czymkolwiek. Krok 05 wydania podaje tu
 * env DZIAŁAJĄCEGO kontenera i ocenia go kodem nowego obrazu, zanim odtworzy api i orchestrator (wdrożenie 8.10.2026: nowe API odmówiło startu,
 * bo reguła wymagała zmiennej, której compose mu nie daje, i strona przez 7 minut zwracała 502). Wynik podaje tylko nazwy zmiennych, nigdy wartości.
 * Kod: 0 – proces wystartuje, 1 – odmówi startu, 2 – env nie do oceny (pusty, nie produkcyjny albo nie do wczytania).
 */
export function checkStartEnv(env: Record<string, string>, role: 'api' | 'orchestrator'): { code: 0 | 1 | 2; lines: string[] } {
  let config;
  try {
    config = loadConfig(env, () => {}, () => {});
  } catch (e) {
    // błąd walidacji zod potrafi zawierać wartość pola: tylko ścieżki
    const issues = (e as { issues?: { path: (string | number)[] }[] }).issues;
    return { code: 2, lines: [`config cannot be loaded: ${issues?.length ? issues.map((i) => i.path.join('.')).join(', ') : 'unknown error'}`] };
  }
  // pusty env (np. nieudany docker exec) dałby „brak błędów”, bo reguły obowiązują tylko przy NODE_ENV=production
  if (config.env !== 'production') return { code: 2, lines: ['NODE_ENV is not production in the given env (empty input?): nothing to check'] };
  // jak przy starcie: API na fake'ach składa dev-runtime (fakes: true), orchestrator zawsze runtime (fakes: false)
  const fakes = role === 'api' && config.devFakes;
  const { errors, warnings } = checkProductionConfig(config, { fakes, role });
  return {
    code: errors.length ? 1 : 0,
    lines: [...errors.map((e) => `refuse: ${e}`), ...warnings.map((w) => `warning: ${w}`), errors.length ? `${role}: would refuse to start` : `${role}: start rules OK`],
  };
}

/** `KEY=VALUE` po jednej w linii (wyjście `env`); wartość może zawierać `=`. */
export function parseEnvLines(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) env[line.slice(0, i)] = line.slice(i + 1);
  }
  return env;
}
