import { useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useNow, usePerson } from '@/data/hooks';
import { deltaPer5, fmtDelta } from '@/domain/glucose';
import { MlPreviewCard } from '@/features/MlPreviewCard';
import { useFormat } from '@/i18n/format';
import { useSession } from '@/state/session';
import { GlucoseChart, LevelChip, MedicalNotice, useReadingView } from '@/ui/glucose';
import { Screen, TopBar } from '@/ui/layout';
import { Card, Segmented, Txt } from '@/ui/primitives';
import { levelColors, useTheme } from '@/ui/theme';
import type { Person } from '@/domain/people';

type Hours = 3 | 6 | 12 | 24;

/** E06 Osoba: wartość, wykres 3/6/12/24 h; właściciel widzi też pętlę, prognozę AI (eksperyment, konta z listy serwera), sprzęt i 14 dni */
export default function PersonScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const person = usePerson(id).data;
  const now = useNow();
  if (!person) return <Screen><TopBar fallback="/" /></Screen>;
  return <PersonBody person={person} now={now} />;
}

function PersonBody({ person, now }: { person: Person; now: number }) {
  const t = useTheme();
  const { t: tr, locale, ago } = useFormat();
  const { mode } = useSession();
  const owner = mode === 'owner';
  const [hours, setHours] = useState<Hours>(6);
  const v = useReadingView(person, now);
  const c = levelColors(t, v.level);
  const d = deltaPer5(person.readings);
  const num = (n: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(n);

  return (
    <Screen>
      <TopBar title={person.name} fallback="/" />
      <View accessible accessibilityLabel={v.spoken} style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
        <Txt size={56} weight="extrabold" color={c.value} style={{ lineHeight: 62, letterSpacing: -1.5 }} maxFontSizeMultiplier={1.3}>
          {v.value}
        </Txt>
        <Txt size={36} weight="bold" color={c.value} style={{ lineHeight: 54 }} maxFontSizeMultiplier={1.3}>
          {v.arrow}
        </Txt>
        <View style={{ marginLeft: 4, marginBottom: 6 }}>
          {d != null && !v.stale ? (
            <Txt size={15} color={t.muted}>
              {tr('person.per5', { d: fmtDelta(d, person.units, locale), unit: v.unit })}
            </Txt>
          ) : null}
          <Txt size={15} color={t.muted}>
            {v.ago}
          </Txt>
        </View>
        <View style={{ marginLeft: 'auto', marginBottom: 12 }}>
          <LevelChip level={v.level} label={v.levelLabel} />
        </View>
      </View>

      <Card style={{ paddingHorizontal: 12 }}>
        <GlucoseChart person={person} now={now} hours={hours} />
        <View style={{ flexDirection: 'row', gap: 14, marginTop: 10, flexWrap: 'wrap' }}>
          <Legend color={t.meal} label={tr('person.legendMeal')} />
          <Legend color={t.insulin} label={tr('person.legendInsulin')} />
          <Txt size={13} color={t.muted} style={{ marginLeft: 'auto' }}>
            {tr('person.legendRange')}
          </Txt>
        </View>
      </Card>
      <Segmented<`${Hours}`>
        label={tr('person.range')}
        value={`${hours}`}
        onChange={(h) => setHours(Number(h) as Hours)}
        options={(['3', '6', '12', '24'] as const).map((h) => ({ value: h, label: tr('person.hours', { n: h }) }))}
      />

      {owner && person.loop ? (
        <Card style={{ gap: 10 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Txt size={15} weight="bold">
              {tr('person.loopTitle', { app: person.loop.app })}
            </Txt>
            <Txt size={15} color={t.muted}>
              {ago(person.loop.at, now)}
            </Txt>
          </View>
          <View style={{ flexDirection: 'row' }}>
            <Stat label="IOB" value={tr('units.insulin', { v: num(person.loop.iob) })} />
            <Stat label="COB" value={tr('units.carbs', { v: person.loop.cob })} />
            <Stat label={tr('person.basal')} value={tr('units.basal', { v: new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(person.loop.basalRate) })} />
          </View>
          {person.loop.basalRate === 0 && person.loop.forecast30 != null ? (
            <Txt size={14} color={t.muted}>
              {tr('person.loopNote', { v: person.loop.forecast30 })}
            </Txt>
          ) : null}
        </Card>
      ) : null}

      {owner ? <MlPreviewCard person={person} now={now} /> : null}

      {owner && person.device ? (
        <Card style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 12 }}>
          {person.device.sensorDay != null ? (
            <Stat
              label={tr('person.sensor')}
              value={
                person.device.sensorDays != null
                  ? tr('person.sensorDay', { n: person.device.sensorDay, of: person.device.sensorDays })
                  : tr('person.sensorDayOnly', { n: person.device.sensorDay })
              }
              half
            />
          ) : null}
          {person.device.siteDay != null && person.device.siteDay > 0 ? <Stat label={tr('person.site')} value={tr('person.siteDay', { n: person.device.siteDay })} half /> : null}
          {person.device.pumpBattery != null && person.device.pumpBattery > 0 ? <Stat label={tr('person.pump')} value={tr('person.battery', { n: person.device.pumpBattery })} half /> : null}
          {person.device.phoneBattery != null ? <Stat label={tr('person.phone')} value={tr('person.battery', { n: person.device.phoneBattery })} half /> : null}
        </Card>
      ) : null}

      {owner && person.stats14 ? (
        <Txt size={14} color={t.muted} style={{ marginHorizontal: 4 }}>
          {tr('person.tir', { tir: person.stats14.tir, gmi: num(person.stats14.gmi), low: person.stats14.below70 })}
        </Txt>
      ) : null}
      <MedicalNotice />
    </Screen>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: color }} />
      <Txt size={13} color={t.muted}>
        {label}
      </Txt>
    </View>
  );
}

function Stat({ label, value, half }: { label: string; value: string; half?: boolean }) {
  const t = useTheme();
  return (
    <View style={{ width: half ? '50%' : undefined, flex: half ? undefined : 1 }}>
      <Txt size={13} color={t.muted}>
        {label}
      </Txt>
      <Txt size={18} weight="extrabold">
        {value}
      </Txt>
    </View>
  );
}
