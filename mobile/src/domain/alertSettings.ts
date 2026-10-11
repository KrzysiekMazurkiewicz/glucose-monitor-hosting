import type { AlertPersonDto, AlertRule, AlertRuleDto, AlertsUpdateDto } from '@/api/dto';
import { minuteUnit, percentText } from '@/i18n/languages';
import { MGDL_PER_MMOL, type Units } from './glucose';

/*
 * Ustawienia alarmów w aplikacji (E14; polecenie właściciela 10.10.2026: „czy na swoim telefonie mogę ustawić, kiedy alarm ma dzwonić”). Te same reguły
 * i kroki progów co panel WWW (AlertsPage › options), zapis PUT /v1/me/alerts osoby. Progi dotyczą osoby (cała rodzina), nie tego telefonu.
 */

/** kolejność na ekranie: bezpieczeństwo, cukier, pętla i sprzęt (jak panel) */
export const RULE_ORDER: AlertRule[] = ['no_data', 'urgent_low', 'low', 'high', 'fast_drop', 'loop_stale', 'sensor_ending', 'phone_battery'];

function range(a: number, b: number, step: number): number[] {
  const out: number[] = [];
  for (let x = a; x <= b; x += step) out.push(x);
  return out;
}

/** progi do wyboru (jak lista w panelu): mg/dL co 5 (co 10 przy zakresie powyżej 200), minuty, godziny, procenty, mg/dL/min × 10; zawsze z bieżącym */
export function thresholdSteps(r: Pick<AlertRuleDto, 'unit' | 'min' | 'max' | 'threshold'>): number[] {
  const steps: Record<AlertRuleDto['unit'], number[]> = {
    mgdl: range(r.min, r.max, r.max > 200 ? 10 : 5),
    min: [10, 15, 20, 30, 45, 60, 90, 120, 180],
    h: [2, 6, 12, 24, 36, 48, 72],
    pct: [5, 10, 15, 20, 25, 30, 40, 50],
    rate: [15, 20, 25, 30, 40, 50, 60],
  };
  return [...new Set([...steps[r.unit].filter((x) => x >= r.min && x <= r.max), r.threshold])].sort((a, b) => a - b);
}

/** następny (+1) albo poprzedni (−1) próg z listy; na końcu listy – null (przycisk wyłączony) */
export function stepThreshold(r: Pick<AlertRuleDto, 'unit' | 'min' | 'max' | 'threshold'>, dir: 1 | -1): number | null {
  const list = thresholdSteps(r);
  const i = list.indexOf(r.threshold);
  return list[i + dir] ?? null;
}

/** próg w jednostce osoby: „70 mg/dl”, „3,9 mmol/l”, „20 min”, „24 h”, „20%”, „3 mg/dl/min” */
export function fmtThreshold(r: Pick<AlertRuleDto, 'unit'>, v: number, units: Units, locale: string): string {
  // liczba i jednostka zawsze w jednej linii (spacja nierozdzielająca); minuty i procent w zwyczaju języka („20 Min.”, „20 %” po niemiecku)
  const language = locale.slice(0, 2);
  switch (r.unit) {
    case 'mgdl':
      return units === 'mmol'
        ? `${new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(v / MGDL_PER_MMOL)}\u00a0mmol/l`
        : `${v}\u00a0mg/dl`;
    case 'min':
      return `${v}\u00a0${minuteUnit(language)}`;
    case 'h':
      return `${v}\u00a0h`;
    case 'pct':
      return percentText(v, language);
    case 'rate':
      return units === 'mmol'
        ? `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(v / 10 / MGDL_PER_MMOL)}\u00a0mmol/l/min`
        : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(v / 10)}\u00a0mg/dl/min`;
  }
}

/** treść PUT dla jednej reguły: kanały bez zmian (serwer wymaga `telegram` i `email` w każdej regule) */
export function ruleUpdate(r: AlertRuleDto, patch: { enabled?: boolean; threshold?: number }): AlertsUpdateDto {
  return { rules: [{ rule: r.rule, enabled: patch.enabled ?? r.enabled, threshold: patch.threshold ?? r.threshold, telegram: r.telegram, email: r.email }] };
}

/** ta sama osoba z regułą po zmianie (natychmiast na ekranie, zanim odpowie serwer) */
export function withRule(p: AlertPersonDto, rule: AlertRule, patch: { enabled?: boolean; threshold?: number }): AlertPersonDto {
  return { ...p, rules: p.rules.map((r) => (r.rule === rule ? { ...r, ...patch } : r)) };
}

/** SMS zapasowy (B11): wybory jak w panelu WWW; 0 = SMS od razu */
export const SMS_FALLBACK_CHOICES = [0, 2, 3, 5, 10, 15] as const;

/** następny (+1) albo poprzedni (−1) wybór czasu SMS-a zapasowego; na końcu listy – null */
export function stepFallback(min: number, dir: 1 | -1): number | null {
  const list: number[] = [...new Set([...SMS_FALLBACK_CHOICES, min])].sort((a, b) => a - b);
  return list[list.indexOf(min) + dir] ?? null;
}

/** HH:MM ± minuty, zawsze w obrębie doby (godziny ciszy co 30 min) */
export function shiftTime(hhmm: string, deltaMin: number): string {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  const total = (((h * 60 + m + deltaMin) % 1440) + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}
