import { useId, useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';
import Svg, { Circle, ClipPath, Defs, Line, Path, Rect } from 'react-native-svg';
import {
  arrowOf,
  chartGeometry,
  deltaPer5,
  fmtDelta,
  fmtValue,
  freshnessOf,
  levelOf,
  todayStats,
  unitLabel,
  type Level,
} from '@/domain/glucose';
import type { CareEvent, Person } from '@/domain/people';
import { useFormat } from '@/i18n/format';
import { Card, Chip, Txt } from './primitives';
import { levelColors, useTheme } from './theme';

/** what a person's latest reading looks like on screen */
export function useReadingView(person: Person, now: number) {
  const { t, locale, ago } = useFormat();
  const last = person.readings[person.readings.length - 1] ?? null;
  const freshness = freshnessOf(last ? last[0] : null, now);
  const stale = freshness === 'stale' || freshness === 'none';
  const level: Level | 'stale' = !last || stale ? 'stale' : levelOf(last[1]);
  const d = deltaPer5(person.readings);
  return {
    last,
    stale,
    freshness,
    level,
    value: last ? fmtValue(last[1], person.units, locale) : '–',
    arrow: stale ? '' : arrowOf(person.readings),
    delta: d == null || stale ? '' : fmtDelta(d, person.units, locale),
    unit: unitLabel(person.units),
    ago: last ? ago(last[0], now) : '',
    levelLabel: t(`level.${level}`),
    /** what a screen reader says: "53 mg/dl, falling, 1 min ago" */
    spoken: last ? `${person.name}: ${fmtValue(last[1], person.units, locale)} ${unitLabel(person.units)}, ${t(`level.${level}`)}, ${ago(last[0], now)}` : person.name,
  };
}

export function LevelChip({ level, label }: { level: Level | 'stale'; label: string }) {
  const t = useTheme();
  const c = levelColors(t, level);
  return <Chip label={label} bg={c.chipBg} fg={c.chipFg} />;
}

function useWidth(initial = 300) {
  const [width, setWidth] = useState(initial);
  return { width, onLayout: (e: { nativeEvent: { layout: { width: number } } }) => setWidth(Math.max(1, Math.round(e.nativeEvent.layout.width))) };
}

const HOURS_TICK: Record<number, number> = { 3: 1, 6: 2, 12: 3, 24: 6 };

/**
 * the person's chart: band 70–180, lines 70/180/250, colour by range, meal and insulin markers, hour ticks. `compact` (the Today card): no 250 line and the
 * markers along the top edge, so they never cover the 70 / 180 labels of a short chart
 */
export function GlucoseChart({ person, now, hours, height = 200, compact }: { person: Person; now: number; hours: 3 | 6 | 12 | 24; height?: number; compact?: boolean }) {
  const t = useTheme();
  const { t: tr } = useFormat();
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const { width, onLayout } = useWidth();
  const g = useMemo(() => chartGeometry(person.readings, now, hours, width, height), [person.readings, now, hours, width, height]);
  const span = hours * 3_600_000;
  const from = now - span;
  const xOf = (at: number) => ((at - from) / span) * width;
  const step = (HOURS_TICK[hours] ?? 1) * 3_600_000;
  const ticks: { x: number; label: string }[] = [];
  const firstHour = new Date(from);
  firstHour.setMinutes(0, 0, 0);
  for (let at = firstHour.getTime(); at <= now; at += 3_600_000) {
    const d = new Date(at);
    if (at < from || (d.getHours() * 3_600_000) % step !== 0) continue;
    const x = xOf(at);
    if (x < 16 || x > width - 22) continue;
    ticks.push({ x, label: `${String(d.getHours()).padStart(2, '0')}:00` });
  }
  const markers = person.events.filter((e: CareEvent) => e.at >= from && e.at <= now);
  const lastValue = person.readings[person.readings.length - 1]?.[1];
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={tr('person.chartLabel', { n: hours })}>
      <View onLayout={onLayout} style={{ height }}>
        <Svg width={width} height={height}>
          <Defs>
            <ClipPath id={`hi${uid}`}>
              <Rect x={0} y={0} width={width} height={g.y180} />
            </ClipPath>
            <ClipPath id={`mid${uid}`}>
              <Rect x={0} y={g.y180} width={width} height={g.y70 - g.y180} />
            </ClipPath>
            <ClipPath id={`lo${uid}`}>
              <Rect x={0} y={g.y70} width={width} height={height - g.y70} />
            </ClipPath>
          </Defs>
          <Rect x={0} y={g.y180} width={width} height={g.y70 - g.y180} fill={t.chartBand} />
          {!compact ? <Line x1={0} y1={g.y250} x2={width} y2={g.y250} stroke={t.border} strokeDasharray="4 4" /> : null}
          <Line x1={0} y1={g.y180} x2={width} y2={g.y180} stroke={t.chartGrid} />
          <Line x1={0} y1={g.y70} x2={width} y2={g.y70} stroke={t.chartGrid} />
          {g.segments.map((d, i) => (
            <Path key={`h${i}`} d={d} fill="none" stroke={t.lineHigh} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" clipPath={`url(#hi${uid})`} />
          ))}
          {g.segments.map((d, i) => (
            <Path key={`m${i}`} d={d} fill="none" stroke={t.primary} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" clipPath={`url(#mid${uid})`} />
          ))}
          {g.segments.map((d, i) => (
            <Path key={`l${i}`} d={d} fill="none" stroke={t.lineLow} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" clipPath={`url(#lo${uid})`} />
          ))}
          {g.last && lastValue != null ? <Circle cx={g.last.x - 3} cy={g.last.y} r={4.5} fill={levelColors(t, levelOf(lastValue)).value} /> : null}
          {markers.map((m, i) => (
            <Circle
              key={`e${i}`}
              cx={xOf(m.at)}
              cy={compact ? (m.kind === 'meal' ? 6 : 16) : m.kind === 'meal' ? height - 10 : height - 24}
              r={compact ? 4 : 5}
              fill={m.kind === 'meal' ? t.meal : t.insulin}
              stroke={t.surface}
              strokeWidth={2}
            />
          ))}
        </Svg>
        {!compact ? (
          <Txt size={11} color={t.muted} style={{ position: 'absolute', left: 4, top: g.y250 - 16 }}>
            250
          </Txt>
        ) : null}
        <Txt size={11} color={t.muted} style={{ position: 'absolute', left: 4, top: g.y180 - 16 }}>
          180
        </Txt>
        <Txt size={11} color={t.muted} style={{ position: 'absolute', left: 4, top: g.y70 - 16 }}>
          70
        </Txt>
      </View>
      <View style={{ height: 18, marginTop: 6 }}>
        {ticks.map((tk) => (
          <Txt key={tk.label} size={12} color={t.muted} style={{ position: 'absolute', left: tk.x - 20, width: 40, textAlign: 'center' }}>
            {tk.label}
          </Txt>
        ))}
      </View>
    </View>
  );
}

/** "To nie wyrób medyczny…" under every screen that shows glucose */
export function MedicalNotice() {
  const t = useTheme();
  const { t: tr } = useFormat();
  return (
    <Txt size={13} color={t.muted} style={{ marginHorizontal: 4 }}>
      {tr('common.medNotice')}
    </Txt>
  );
}

/** a person on the Today screen: value, arrow, change, age, chip, 3-hour chart with hours, today's numbers; loop and equipment lines for the owner */
export function PersonCard({ person, now, onPress, showLoop }: { person: Person; now: number; onPress?: () => void; showLoop?: boolean }) {
  const t = useTheme();
  const { t: tr, ago, locale } = useFormat();
  const v = useReadingView(person, now);
  const num = (n: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(n);
  const c = levelColors(t, v.level);
  const dot = v.freshness === 'fresh' ? t.success : v.freshness === 'aging' ? t.warning : t.muted;
  const today = todayStats(person.readings, now);
  const d = person.device;
  const gear = d
    ? [
        d.sensorDay != null ? tr('today.sensor', { n: d.sensorDay }) : null,
        d.pumpBattery != null ? tr('today.pump', { n: d.pumpBattery }) : null,
        d.phoneBattery != null ? tr('today.phone', { n: d.phoneBattery }) : null,
      ].filter(Boolean).join(' · ')
    : '';
  const body = (
    <Card style={{ gap: 6 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Txt size={17} weight="bold">
          {person.name}
        </Txt>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dot }} />
          <Txt size={14} color={t.muted}>
            {v.ago}
          </Txt>
        </View>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
        <Txt size={50} weight="extrabold" color={c.value} style={{ lineHeight: 56, letterSpacing: -1.5 }} maxFontSizeMultiplier={1.3}>
          {v.value}
        </Txt>
        <Txt size={32} weight="bold" color={c.value} style={{ lineHeight: 50 }} maxFontSizeMultiplier={1.3}>
          {v.arrow}
        </Txt>
        <Txt size={15} color={t.muted} style={{ marginBottom: 8 }}>
          {v.delta ? `${v.delta} · ${v.unit}` : v.unit}
        </Txt>
        <View style={{ marginLeft: 'auto', marginBottom: 10 }}>
          <LevelChip level={v.level} label={v.levelLabel} />
        </View>
      </View>
      {v.stale && v.last ? (
        <Txt size={14} weight="bold" color={t.muted}>
          {tr('glucose.noNewData', { ago: v.ago })}
        </Txt>
      ) : null}
      {person.unreachable ? (
        <Txt size={14} weight="bold" color={t.warning}>
          {tr('live.unreachable')}
        </Txt>
      ) : null}
      <GlucoseChart person={person} now={now} hours={3} height={96} compact />
      {today ? (
        <Txt size={14} color={t.muted}>
          {tr('today.stats', { tir: today.tir, min: fmtValue(today.min, person.units, locale), max: fmtValue(today.max, person.units, locale) })}
        </Txt>
      ) : null}
      {showLoop && gear ? (
        <Txt size={14} color={t.muted}>
          {gear}
        </Txt>
      ) : null}
      {showLoop && person.loop ? (
        <View style={{ flexDirection: 'row', gap: 14, flexWrap: 'wrap' }}>
          <Txt size={14} color={t.muted}>
            IOB{' '}
            <Txt size={14} weight="bold">
              {tr('units.insulin', { v: num(person.loop.iob) })}
            </Txt>
          </Txt>
          <Txt size={14} color={t.muted}>
            COB{' '}
            <Txt size={14} weight="bold">
              {tr('units.carbs', { v: person.loop.cob })}
            </Txt>
          </Txt>
          <Txt size={14} color={t.muted}>
            {tr('today.loop', { app: person.loop.app, ago: ago(person.loop.at, now) })}
          </Txt>
        </View>
      ) : null}
    </Card>
  );
  if (!onPress) return <View accessible accessibilityLabel={v.spoken}>{body}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={v.spoken} onPress={onPress} style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}>
      {body}
    </Pressable>
  );
}
