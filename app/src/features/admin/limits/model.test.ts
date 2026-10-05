import { describe, expect, it } from 'vitest';
import type { AdminLimitsPreviewDto } from '@/api/types';
import i18n from '@/i18n';
import { setupI18n } from '@/test/render';
import type { AdminLimitValues } from '@/api/types';
import { accountsIssue, durationPhrase, fitSentence, impactSentence, limitIssue, limitsSummary, minutesSpan, parseWhole, worsensCapacity } from './model';

function preview(partial: {
  accounts: number;
  worstMb: number;
  freeMb: number;
  minutes: number;
  window: number;
  impacted?: number;
  disk?: AdminLimitsPreviewDto['disk']['status'];
}): AdminLimitsPreviewDto {
  return {
    assumptions: {
      accounts: partial.accounts,
      avgApkMb: { value: 40, source: 'measured' },
      avgBuildMinutes: { value: 10, source: 'measured' },
      builderConcurrency: 20,
      buildWindow: { start: '02:00', end: '05:00', tz: 'Europe/Warsaw', minutes: partial.window },
      diskTotalMb: 40960,
      diskFreeMb: partial.freeMb,
    },
    disk: {
      currentUsedMb: 512,
      worstCaseMb: partial.worstMb,
      freeAfterWorstCaseMb: partial.freeMb,
      status: partial.disk ?? 'ok',
    },
    builders: {
      worstCaseBuildsPerDay: partial.accounts,
      worstCaseMinutes: partial.minutes,
      windowMinutes: partial.window,
      status: 'ok',
    },
    dataAfterSuspend: { currentMb: 640, worstCaseMb: 800 },
    impacted: {
      accountsOverNewLimits: partial.impacted ?? 0,
      byLimit: { buildsPerDay: 0, apkFiles: 0, apkStorageMb: 0, fileDays: 0, dataAfterSuspendDays: 0 },
    },
  };
}

describe('limits summary – Polish plurals', () => {
  it('builds the example sentence and inflects 1 / 2 / 5', async () => {
    await setupI18n('pl');
    const t = i18n.t.bind(i18n);
    const example = preview({ accounts: 50, worstMb: Math.round(8.2 * 1024), freeMb: 40 * 1024, minutes: 95, window: 180 });
    expect(limitsSummary(t, 'pl', example)).toBe(
      'Przy 50 kontach i tych limitach zajmiesz do 8,2 GB z 40 GB wolnych; budowanie potrwa najwyżej 95 z 180 minut okna nocnego.',
    );
    expect(limitsSummary(t, 'pl', preview({ accounts: 1, worstMb: 1024, freeMb: 40960, minutes: 1, window: 1 }))).toContain('Przy 1 koncie');
    expect(limitsSummary(t, 'pl', preview({ accounts: 2, worstMb: 1024, freeMb: 40960, minutes: 2, window: 2 }))).toContain('Przy 2 kontach');
    expect(limitsSummary(t, 'pl', preview({ accounts: 5, worstMb: 1024, freeMb: 40960, minutes: 5, window: 5 }))).toContain('Przy 5 kontach');
    expect(minutesSpan(t, 'pl', 1, 1)).toBe('1 z 1 minuty');
    expect(minutesSpan(t, 'pl', 2, 2)).toBe('2 z 2 minut');
    expect(minutesSpan(t, 'pl', 22, 22)).toBe('22 z 22 minut');
    expect(minutesSpan(t, 'pl', 5, 5)).toBe('5 z 5 minut');
    expect(fitSentence(t, 'pl', 1)).toBe('W oknie nocnym zmieści się 1 konto przy tych limitach.');
    expect(fitSentence(t, 'pl', 2)).toBe('W oknie nocnym zmieszczą się 2 konta przy tych limitach.');
    expect(fitSentence(t, 'pl', 5)).toBe('W oknie nocnym zmieści się 5 kont przy tych limitach.');
    expect(fitSentence(t, 'pl', 22)).toBe('W oknie nocnym zmieszczą się 22 konta przy tych limitach.');
    expect(impactSentence(t, 'pl', 1)).toBe('1 obecne konto przekroczy nowe limity.');
    expect(impactSentence(t, 'pl', 2)).toBe('2 obecne konta przekroczą nowe limity.');
    expect(impactSentence(t, 'pl', 5)).toBe('5 obecnych kont przekroczy nowe limity.');
    await setupI18n('en');
  });
});

describe('limits summary – decimal minutes follow the panel formatting', () => {
  it('prints 1507,8 (not 1507.8) in PL and 1,507.8 in EN, the same as the figures below the summary', async () => {
    await setupI18n('pl');
    const t = i18n.t.bind(i18n);
    expect(minutesSpan(t, 'pl', 1507.8, 180)).toBe('1507,8 z 180 minut');
    expect(limitsSummary(t, 'pl', preview({ accounts: 7, worstMb: 2970, freeMb: 6300000, minutes: 1507.8, window: 180 }))).toContain('najwyżej 1507,8 z 180 minut okna nocnego');
    await setupI18n('en');
    expect(minutesSpan(i18n.t.bind(i18n), 'en', 1507.8, 180)).toBe('1,507.8 of 180 minutes');
  });

  it('a duration with a fraction is rounded to whole minutes, so no floating-point noise reaches the sentence', async () => {
    await setupI18n('pl');
    const t = i18n.t.bind(i18n);
    expect(1507.8 % 60).not.toBe(7.8); // the raw remainder is 7.799999999999955
    expect(durationPhrase(t, 'pl', 1507.8)).toBe('25 godzin 8 minut');
    expect(durationPhrase(t, 'pl', 61)).toBe('1 godzina 1 minuta');
    expect(durationPhrase(t, 'pl', 59.4)).toBe('59 minut');
    expect(durationPhrase(t, 'pl', 120)).toBe('2 godziny');
    expect(durationPhrase(t, 'pl', Number.NaN)).toBe('—');
    expect(durationPhrase(t, 'pl', -1)).toBe('—');
    await setupI18n('en');
  });
});

describe('worsensCapacity – when a limit change can make the calculator result worse', () => {
  const saved: AdminLimitValues = { buildsPerDay: 3, apkFiles: 5, apkStorageMb: 500, fileDays: 30, dataAfterSuspendDays: 60 };
  it('only a higher buildsPerDay, apkFiles or apkStorageMb worsens it; lowering, equal and unrelated fields do not', () => {
    expect(worsensCapacity(saved, saved)).toBe(false);
    expect(worsensCapacity(saved, { ...saved, buildsPerDay: 4 })).toBe(true);
    expect(worsensCapacity(saved, { ...saved, apkFiles: 6 })).toBe(true);
    expect(worsensCapacity(saved, { ...saved, apkStorageMb: 501 })).toBe(true);
    expect(worsensCapacity(saved, { ...saved, buildsPerDay: 2, apkFiles: 4, apkStorageMb: 100 })).toBe(false);
    expect(worsensCapacity(saved, { ...saved, fileDays: 90, dataAfterSuspendDays: 90 })).toBe(false);
    expect(worsensCapacity(saved, { ...saved, fileDays: 1, dataAfterSuspendDays: 30 })).toBe(false);
    expect(worsensCapacity(saved, { ...saved, buildsPerDay: 1, apkFiles: 6 })).toBe(true); // one field up is enough
  });
});

describe('local validation – a negative whole number is “too low”, not “not a whole number”', () => {
  const bound = { min: 1, max: 20 };
  it('limitIssue and accountsIssue name the real problem for -1 and padded input; junk and decimals stay `type`', () => {
    expect(limitIssue('-1', bound)).toBe('min');
    expect(limitIssue(' -5 ', bound)).toBe('min');
    expect(limitIssue('0', bound)).toBe('min');
    expect(limitIssue('21', bound)).toBe('max');
    expect(limitIssue('20', bound)).toBeNull();
    for (const junk of ['', '  ', 'abc', '1.5', '1,5', '--1', '- 1', '1e3', '+3']) expect(limitIssue(junk, bound), JSON.stringify(junk)).toBe('type');
    expect(accountsIssue('-5')).toBe('min');
    expect(accountsIssue('0')).toBeNull();
    expect(accountsIssue('1000000')).toBeNull();
    for (const junk of ['', 'abc', '2.5', '1e3']) expect(accountsIssue(junk), JSON.stringify(junk)).toBe('type');
    expect(parseWhole('-1')).toBeNull(); // the parsed value itself is still only for non-negative whole numbers
  });
});
