import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { useNow } from '@/data/hooks';
import { currentShifts, weekdayIndex } from '@/domain/shifts';
import { useFormat } from '@/i18n/format';
import { sampleWeek } from '@/mock/sample';
import { BottomSheet, Screen, ScreenTitle } from '@/ui/layout';
import { Button, Card, Chip, Txt } from '@/ui/primitives';
import { radius, useTheme, type Theme } from '@/ui/theme';

const PEOPLE = ['Anna', 'Tomek', 'Babcia Ela'];

function personColors(t: Theme, who: string): { bg: string; fg: string } {
  if (t.scheme === 'dark') return { bg: t.surface2, fg: t.text };
  return ({ Anna: { bg: '#e3f0ec', fg: '#0a5a4f' }, Tomek: { bg: '#e5ecf8', fg: '#2f4f8f' }, 'Babcia Ela': { bg: '#f3e8f6', fg: '#6b3b7a' } } as Record<string, { bg: string; fg: string }>)[who] ?? { bg: t.surface2, fg: t.muted };
}

/** E10 Dyżury: teraz/potem, tydzień dzień/noc, zamiana na jeden dyżur (właściciel); opiekun tylko podgląd */
export function ShiftsScreen({ readOnly }: { readOnly?: boolean }) {
  const t = useTheme();
  const { t: tr, time } = useFormat();
  const now = useNow();
  const [swapWho, setSwapWho] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const [pick, setPick] = useState<string>('Anna');
  const { current, next } = currentShifts(now, sampleWeek);
  const nowWho = swapWho ?? current.who;
  const today = weekdayIndex(new Date(now));

  return (
    <Screen edges={['top']}>
      <ScreenTitle>{tr('shifts.title')}</ScreenTitle>
      <View style={{ backgroundColor: t.primarySoft, borderRadius: radius.xl, padding: 16, gap: 6 }}>
        <Txt size={13} weight="extrabold" color={t.scheme === 'dark' ? t.textSoft : '#0a5a4f'} style={{ letterSpacing: 1 }}>
          {tr('shifts.now')}
        </Txt>
        <Txt size={19} weight="extrabold">
          {tr(swapWho ? 'shifts.nowSwapped' : 'shifts.nowLine', { who: nowWho, time: time(current.end) })}
        </Txt>
        <Txt size={15} color={t.textSoft}>
          {tr('shifts.next', { who: next.who, from: time(next.start), to: time(next.end) })}
        </Txt>
        {!readOnly ? (
          swapWho ? (
            <Button label={tr('shifts.undoSwap')} variant="secondary" size="md" onPress={() => setSwapWho(null)} style={{ alignSelf: 'flex-start', marginTop: 6 }} />
          ) : (
            <Button label={tr('shifts.swap')} size="md" onPress={() => setSheet(true)} style={{ alignSelf: 'flex-start', marginTop: 6 }} />
          )
        ) : null}
      </View>

      <Card style={{ paddingVertical: 8 }}>
        <View style={{ flexDirection: 'row', paddingVertical: 8 }}>
          <View style={{ width: 64 }} />
          <Txt size={13} weight="bold" color={t.muted} style={{ flex: 1 }}>
            {tr('shifts.day')}
          </Txt>
          <Txt size={13} weight="bold" color={t.muted} style={{ flex: 1 }}>
            {tr('shifts.night')}
          </Txt>
        </View>
        {sampleWeek.map(([day, night], i) => {
          const swappedNight = swapWho && i === current.day && current.kind === 'night';
          const nightWho = swappedNight ? swapWho : night;
          return (
            <View
              key={i}
              accessible
              accessibilityLabel={`${tr(`days.${i}`)}: ${tr('shifts.day')} ${day}, ${tr('shifts.night')} ${nightWho}`}
              style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 8, paddingHorizontal: 6, marginHorizontal: -6, borderRadius: 12, backgroundColor: i === today ? t.surface2 : 'transparent' }}
            >
              <Txt size={14} weight="bold" style={{ width: 64 }}>
                {tr(`days.${i}`)}
              </Txt>
              <View style={{ flex: 1 }}>
                <Chip label={day} {...personColors(t, day)} />
              </View>
              <View style={{ flex: 1 }}>
                <Chip label={swappedNight ? `${nightWho} ${tr('shifts.swappedMark')}` : nightWho} {...personColors(t, nightWho)} />
              </View>
            </View>
          );
        })}
      </Card>

      <Card style={{ gap: 8 }}>
        <Txt size={14}>{tr('shifts.escalation', { n: 10 })}</Txt>
        <Txt size={14}>{tr('shifts.always')}</Txt>
        <Txt size={14}>{tr('shifts.report')}</Txt>
        <Txt size={14} color={t.muted}>
          {tr('shifts.editWeb')}
        </Txt>
      </Card>

      <BottomSheet visible={sheet} onClose={() => setSheet(false)} title={tr('shifts.sheetTitle')}>
        <Txt size={14} weight="bold" color={t.muted}>
          {tr('shifts.thisSlot', { from: time(current.start), to: time(current.end) })}
        </Txt>
        <Txt size={14} weight="bold" color={t.muted} style={{ marginTop: 4 }}>
          {tr('shifts.who')}
        </Txt>
        <View accessibilityRole="radiogroup" style={{ gap: 4 }}>
          {PEOPLE.filter((p) => p !== current.who).map((p) => (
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
            onPress={() => {
              setSwapWho(pick === current.who ? null : pick);
              setSheet(false);
            }}
            style={{ flex: 1 }}
          />
        </View>
      </BottomSheet>
    </Screen>
  );
}
