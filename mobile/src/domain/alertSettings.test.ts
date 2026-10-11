import type { AlertPersonDto, AlertRuleDto } from '@/api/dto';
import { fmtThreshold, ruleUpdate, shiftTime, stepFallback, stepThreshold, thresholdSteps, withRule } from './alertSettings';

const rule = (o: Partial<AlertRuleDto> = {}): AlertRuleDto => ({
  rule: 'low', enabled: true, threshold: 70, telegram: true, email: false, sms: true, push: true, free: false, breaksQuiet: true, unit: 'mgdl', min: 55, max: 100, active: false, ...o,
});

describe('thresholds like the web panel', () => {
  it('mg/dL every 5 (every 10 above 200), with the current value even off the grid', () => {
    expect(thresholdSteps(rule())).toEqual([55, 60, 65, 70, 75, 80, 85, 90, 95, 100]);
    expect(thresholdSteps(rule({ rule: 'high', min: 140, max: 400, threshold: 250 })).slice(0, 4)).toEqual([140, 150, 160, 170]);
    expect(thresholdSteps(rule({ threshold: 72 }))).toContain(72);
    expect(thresholdSteps(rule({ rule: 'no_data', unit: 'min', min: 10, max: 120, threshold: 20 }))).toEqual([10, 15, 20, 30, 45, 60, 90, 120]);
  });

  it('steps up and down; the ends of the list give null', () => {
    expect(stepThreshold(rule(), 1)).toBe(75);
    expect(stepThreshold(rule(), -1)).toBe(65);
    expect(stepThreshold(rule({ threshold: 100 }), 1)).toBeNull();
    expect(stepThreshold(rule({ threshold: 55 }), -1)).toBeNull();
  });

  it('formats in the person’s unit', () => {
    expect(fmtThreshold({ unit: 'mgdl' }, 70, 'mg/dl', 'pl-PL')).toBe('70\u00a0mg/dl');
    expect(fmtThreshold({ unit: 'mgdl' }, 70, 'mmol', 'pl-PL')).toBe('3,9\u00a0mmol/l');
    expect(fmtThreshold({ unit: 'min' }, 20, 'mg/dl', 'pl-PL')).toBe('20\u00a0min');
    expect(fmtThreshold({ unit: 'pct' }, 20, 'mg/dl', 'pl-PL')).toBe('20%');
    expect(fmtThreshold({ unit: 'rate' }, 30, 'mg/dl', 'pl-PL')).toBe('3\u00a0mg/dl/min');
  });

  it('German: minutes as in the app texts, a space before the percent sign, a decimal comma', () => {
    expect(fmtThreshold({ unit: 'min' }, 20, 'mg/dl', 'de-DE')).toBe('20\u00a0Min.');
    expect(fmtThreshold({ unit: 'pct' }, 20, 'mg/dl', 'de-DE')).toBe('20\u00a0%');
    expect(fmtThreshold({ unit: 'mgdl' }, 70, 'mmol', 'de-DE')).toBe('3,9\u00a0mmol/l');
    expect(fmtThreshold({ unit: 'mgdl' }, 70, 'mmol', 'en-GB')).toBe('3.9\u00a0mmol/l');
  });
});

describe('saving', () => {
  it('one rule per PUT with its channels unchanged', () => {
    expect(ruleUpdate(rule({ email: true }), { threshold: 75 })).toEqual({ rules: [{ rule: 'low', enabled: true, threshold: 75, telegram: true, email: true }] });
    expect(ruleUpdate(rule(), { enabled: false })).toEqual({ rules: [{ rule: 'low', enabled: false, threshold: 70, telegram: true, email: false }] });
  });

  it('the screen shows the change at once', () => {
    const p: AlertPersonDto = { subscriptionId: 's', subdomain: 'zosia', units: 'mg/dl', quiet: { enabled: false, start: '22:00', end: '07:00', muteLow: false }, rules: [rule(), rule({ rule: 'high', threshold: 250 })] };
    const next = withRule(p, 'low', { threshold: 80 });
    expect(next.rules.map((r) => r.threshold)).toEqual([80, 250]);
    expect(p.rules[0]!.threshold).toBe(70);
  });

  it('backup SMS: 0 (at once), 2, 3, 5, 10, 15 min like the web panel; the ends give null', () => {
    expect(stepFallback(3, 1)).toBe(5);
    expect(stepFallback(3, -1)).toBe(2);
    expect(stepFallback(0, -1)).toBeNull();
    expect(stepFallback(15, 1)).toBeNull();
    expect(stepFallback(7, 1)).toBe(10);
  });

  it('quiet hours move by 30 min around midnight', () => {
    expect(shiftTime('22:00', 30)).toBe('22:30');
    expect(shiftTime('23:30', 30)).toBe('00:00');
    expect(shiftTime('00:00', -30)).toBe('23:30');
    expect(shiftTime('07:15', -30)).toBe('06:45');
  });
});
