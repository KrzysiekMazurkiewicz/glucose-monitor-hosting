import { describe, expect, it } from 'vitest';
import type { AdminLimitsPreviewDto } from '@/api/types';
import i18n from '@/i18n';
import { setupI18n } from '@/test/render';
import { fitSentence, impactSentence, limitsSummary, minutesSpan } from './model';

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
