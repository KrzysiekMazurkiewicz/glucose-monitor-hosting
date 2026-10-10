import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { ApiError } from '@/api/client';
import { useNow, useShifts } from '@/data/hooks';
import { weekdayIndex } from '@/domain/shifts';
import { useFormat } from '@/i18n/format';
import { useSession } from '@/state/session';
import { BottomSheet, Screen, ScreenTitle } from '@/ui/layout';
import { Button, Card, Chip, Notice, Txt } from '@/ui/primitives';
import { radius, useTheme, type Theme } from '@/ui/theme';

const PALETTE = [
  { bg: '#e3f0ec', fg: '#0a5a4f' },
  { bg: '#e5ecf8', fg: '#2f4f8f' },
  { bg: '#f3e8f6', fg: '#6b3b7a' },
  { bg: '#fbefdc', fg: '#7a4a10' },
];

/** one colour per person, in the order they first appear on the grid */
function personColors(t: Theme, names: string[], who: string | null): { bg: string; fg: string } {
  if (!who) return { bg: 'transparent', fg: t.muted };
  if (t.scheme === 'dark') return { bg: t.surface2, fg: t.text };
  return PALETTE[names.indexOf(who) % PALETTE.length] ?? { bg: t.surface2, fg: t.muted };
}

/** E10 Dyżury: teraz/potem, tydzień dzień/noc, zamiana na jeden dyżur (właściciel, dane przykładowe); opiekun tylko podgląd */
export function ShiftsScreen({ readOnly }: { readOnly?: boolean }) {
  const t = useTheme();
  const { t: tr, time } = useFormat();
  const now = useNow();
  const live = useSession().source === 'live';
  const q = useShifts();
  const [swapWho, setSwapWho] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const [pick, setPick] = useState<string | null>(null);
  const v = q.data;

  if (!v) {
    const locked = q.error instanceof ApiError && q.error.code === 'screen_not_entitled';
    return (
      <Screen edges={['top']}>
        <ScreenTitle>{tr('shifts.title')}</ScreenTitle>
        {locked ? (
          <Notice tone="info">{tr('shifts.notInPlan')}</Notice>
        ) : q.error ? (
          <Notice tone="warning">{tr('live.loadError')}</Notice>
        ) : (
          <Txt size={15} color={t.muted} style={{ marginHorizontal: 4 }}>
            {tr('live.loading')}
          </Txt>
        )}
      </Screen>
    );
  }

  const today = weekdayIndex(new Date(now));
  const names = [...new Set(v.week.flat().filter((n): n is string => !!n))];
  const nobody = tr('shifts.nobody');
  // a swap made here (sample data) or one the server holds for the running slot
  const override = swapWho ?? (v.now.overridden ? v.now.who : null);
  const nowWho = swapWho ?? v.now.who;
  const cell = (i: number, slot: 'day' | 'night', who: string | null) =>
    override != null && i === v.nowDay && v.now.slot === slot ? { who: override, swapped: true } : { who, swapped: false };
  const dayLabel = tr('shifts.day', { from: v.dayStart, to: v.nightStart });
  const nightLabel = tr('shifts.night', { from: v.nightStart, to: v.dayStart });
  const choices = names.filter((n) => n !== v.now.who);

  return (
    <Screen edges={['top']}>
      <ScreenTitle>{tr('shifts.title')}</ScreenTitle>
      {!v.enabled ? (
        <Notice tone="info">{tr('shifts.off')}</Notice>
      ) : (
        <View style={{ backgroundColor: t.primarySoft, borderRadius: radius.xl, padding: 16, gap: 6 }}>
          <Txt size={13} weight="extrabold" color={t.scheme === 'dark' ? t.textSoft : '#0a5a4f'} style={{ letterSpacing: 1 }}>
            {tr('shifts.now')}
          </Txt>
          <Txt size={19} weight="extrabold">
            {tr(override != null ? 'shifts.nowSwapped' : 'shifts.nowLine', { who: nowWho ?? nobody, time: time(v.now.until) })}
          </Txt>
          <Txt size={15} color={t.textSoft}>
            {tr('shifts.next', { who: v.next.who ?? nobody, from: time(v.next.from), to: time(v.next.until) })}
          </Txt>
          {readOnly ? null : live ? (
            <Txt size={14} color={t.muted}>
              {tr('live.swapWeb')}
            </Txt>
          ) : swapWho ? (
            <Button label={tr('shifts.undoSwap')} variant="secondary" size="md" onPress={() => setSwapWho(null)} style={{ alignSelf: 'flex-start', marginTop: 6 }} />
          ) : (
            <Button
              label={tr('shifts.swap')}
              size="md"
              onPress={() => {
                setPick(choices[0] ?? null);
                setSheet(true);
              }}
              style={{ alignSelf: 'flex-start', marginTop: 6 }}
            />
          )}
        </View>
      )}

      <Card style={{ paddingVertical: 8 }}>
        <View style={{ flexDirection: 'row', paddingVertical: 8 }}>
          <View style={{ width: 64 }} />
          <Txt size={13} weight="bold" color={t.muted} style={{ flex: 1 }}>
            {dayLabel}
          </Txt>
          <Txt size={13} weight="bold" color={t.muted} style={{ flex: 1 }}>
            {nightLabel}
          </Txt>
        </View>
        {v.week.map(([day, night], i) => {
          const d = cell(i, 'day', day);
          const n = cell(i, 'night', night);
          return (
            <View
              key={i}
              accessible
              accessibilityLabel={`${tr(`days.${i}`)}: ${dayLabel} ${d.who ?? nobody}, ${nightLabel} ${n.who ?? nobody}`}
              style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 8, paddingHorizontal: 6, marginHorizontal: -6, borderRadius: 12, backgroundColor: i === today ? t.surface2 : 'transparent' }}
            >
              <Txt size={14} weight="bold" style={{ width: 64 }}>
                {tr(`days.${i}`)}
              </Txt>
              {[d, n].map((c, k) => (
                <View key={k} style={{ flex: 1 }}>
                  <Chip label={c.swapped ? `${c.who ?? nobody} ${tr('shifts.swappedMark')}` : (c.who ?? nobody)} {...personColors(t, names, c.who)} />
                </View>
              ))}
            </View>
          );
        })}
      </Card>

      <Card style={{ gap: 8 }}>
        <Txt size={14}>{tr('shifts.escalation', { n: v.escalateMin })}</Txt>
        {v.urgentAll ? <Txt size={14}>{tr('shifts.always')}</Txt> : null}
        {v.nightReport ? <Txt size={14}>{tr('shifts.report', { time: v.dayStart })}</Txt> : null}
        <Txt size={14} color={t.muted}>
          {tr('shifts.editWeb')}
        </Txt>
      </Card>

      <BottomSheet visible={sheet} onClose={() => setSheet(false)} title={tr('shifts.sheetTitle')}>
        <Txt size={14} weight="bold" color={t.muted}>
          {tr('shifts.thisSlot', { from: v.now.slot === 'day' ? v.dayStart : v.nightStart, to: time(v.now.until) })}
        </Txt>
        <Txt size={14} weight="bold" color={t.muted} style={{ marginTop: 4 }}>
          {tr('shifts.who')}
        </Txt>
        <View accessibilityRole="radiogroup" style={{ gap: 4 }}>
          {choices.map((p) => (
            <Pressable
              key={p}
              accessibilityRole="radio"
              accessibilityState={{ selected: pick === p }}
              onPress={() => setPick(p)}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 }}
            >
              <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: t.primary, alignItems: 'center', justifyContent: 'center' }}>
                {pick === p ? <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: t.primary }} /> : null}
              </View>
              <Txt size={16}>{p}</Txt>
            </Pressable>
          ))}
        </View>
        <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
          <Button label={tr('common.cancel')} variant="secondary" size="md" onPress={() => setSheet(false)} style={{ flex: 1 }} />
          <Button
            label={tr('shifts.doSwap')}
            size="md"
            disabled={!pick}
            onPress={() => {
              setSwapWho(pick);
              setSheet(false);
            }}
            style={{ flex: 1 }}
          />
        </View>
      </BottomSheet>
    </Screen>
  );
}
