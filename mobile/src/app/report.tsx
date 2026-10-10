import { useState } from 'react';
import { Linking, View } from 'react-native';
import Svg, { Line, Path, Rect } from 'react-native-svg';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '@/api/client';
import type { ReportDto } from '@/api/dto';
import { useNow, usePeople } from '@/data/hooks';
import { fmtValue, unitLabel, type Units } from '@/domain/glucose';
import { agpPaths, tirChange } from '@/domain/report';
import { PersonPicker, pick } from '@/features/cardParts';
import { useFormat } from '@/i18n/format';
import { sampleReport } from '@/mock/sample';
import { useSession } from '@/state/session';
import { Screen, ScreenTitle, TopBar } from '@/ui/layout';
import { Button, Card, Notice, SectionLabel, Segmented, Txt } from '@/ui/primitives';
import { radius, useTheme, type Theme } from '@/ui/theme';

const PANEL_REPORTS = 'https://app.glucarehub.com/dashboard/reports';
const PERIODS = [14, 30, 90] as const;

/**
 * E21 Raport (polecenie właściciela 10.10.2026): GET /v1/me/reports – czas w zakresach, średnia, GMI, zmienność, niedocukrzenia, profil doby (AGP), dni
 * i wnioski (reguły, nie diagnoza). Pełny raport do druku i pytania do lekarza zostają w panelu WWW.
 */
export default function ReportScreen() {
  const t = useTheme();
  const { t: tr, date, locale } = useFormat();
  const now = useNow(5 * 60_000);
  const live = useSession().source === 'live';
  const people = usePeople().data ?? [];
  const persons = people.map((p) => ({ subscriptionId: p.id, name: p.name }));
  const [chosen, setChosen] = useState<string | null>(null);
  const [days, setDays] = useState<(typeof PERIODS)[number]>(14);
  const person = pick(persons, chosen);
  const q = useQuery({
    queryKey: ['live', 'report', person?.subscriptionId, days],
    queryFn: () => api<ReportDto>('GET', `/v1/me/reports?subscriptionId=${encodeURIComponent(person!.subscriptionId)}&days=${days}`),
    enabled: live && !!person,
    staleTime: 10 * 60_000,
    retry: false,
  });
  const rep = live ? q.data : person ? sampleReport(person.subscriptionId, days, now) : undefined;
  const units: Units = rep?.units ?? 'mg/dl';
  const glu = (v: number) => `${fmtValue(v, units, locale)} ${unitLabel(units)}`;
  const code = q.error instanceof ApiError ? q.error.code : q.error ? 'error' : null;
  const s = rep?.stats;
  const empty = !!s && s.readings === 0;
  const change = rep ? tirChange(rep.stats.bands, rep.previous?.bands) : null;

  return (
    <Screen>
      <TopBar title={tr('more.title')} fallback="/more" />
      <ScreenTitle sub={tr('report.sub')}>{tr('report.title')}</ScreenTitle>
      <PersonPicker items={persons} value={person?.subscriptionId} onChange={setChosen} nameOf={(p) => p.name} label={tr('report.title')} />
      <Segmented label={tr('report.title')} options={PERIODS.map((n) => ({ value: String(n), label: tr('report.days', { n }) }))} value={String(days)} onChange={(v) => setDays(Number(v) as 14 | 30 | 90)} />
      {live && q.isLoading ? (
        <Txt size={15} color={t.muted}>
          {tr('cards.loading')}
        </Txt>
      ) : null}
      {code ? <Notice tone="warning">{code === 'screen_not_entitled' ? tr('report.noPlan') : tr('cards.failed', { code })}</Notice> : null}
      {empty ? <Notice tone="info">{tr('report.noData')}</Notice> : null}
      {rep && s && !empty ? (
        <>
          <Card style={{ gap: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 10 }}>
              <Txt size={44} weight="extrabold" color={t.success} style={{ lineHeight: 50 }}>
                {`${Math.round(s.bands[2] ?? 0)}%`}
              </Txt>
              <Txt size={15} color={t.muted} style={{ marginBottom: 8, flex: 1 }}>
                {tr('report.tir')}
              </Txt>
            </View>
            {change !== null ? (
              <Txt size={14} weight="bold" color={change >= 0 ? t.success : t.warning}>
                {tr('report.tirVs', { d: `${change > 0 ? '+' : change < 0 ? '−' : ''}${Math.abs(change)}`, n: days })}
              </Txt>
            ) : null}
            <Bands bands={s.bands} t={t} />
            <View style={{ gap: 4 }}>
              {[4, 3, 2, 1, 0].map((i) => (
                <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <View style={{ width: 12, height: 12, borderRadius: 3, backgroundColor: bandColor(t, i) }} />
                  <Txt size={14} style={{ flex: 1 }}>
                    {tr(`report.bands.${i}`)}
                  </Txt>
                  <Txt size={14} weight="bold">{`${Math.round(s.bands[i] ?? 0)}%`}</Txt>
                </View>
              ))}
            </View>
          </Card>
          <Card style={{ gap: 10 }}>
            <Stat label={tr('report.mean')} value={s.mean != null ? glu(s.mean) : '–'} />
            <Stat label={tr('report.gmi')} value={s.gmi != null ? `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(s.gmi)}%` : '–'} />
            <Stat label={tr('report.cv')} value={s.cv != null ? `${Math.round(s.cv)}%` : '–'} />
            <Stat label={tr('report.sensor')} value={`${Math.round(s.activePct)}%`} />
            <Stat label={tr('report.hypos')} value={tr('report.hyposLine', { n: s.hypos.count, night: s.hypos.night, severe: s.hypos.severe })} />
            <Txt size={13} color={t.muted}>
              {tr('report.hyposHint')}
            </Txt>
            {rep.hba1c ? (
              <Txt size={14} color={t.muted}>
                {tr('report.hba1c', { v: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(rep.hba1c.value), date: date(Date.parse(rep.hba1c.at)) })}
              </Txt>
            ) : null}
          </Card>

          <SectionLabel>{tr('report.agpH')}</SectionLabel>
          <Card style={{ gap: 8 }}>
            <Txt size={13} color={t.muted}>
              {tr('report.agpP')}
            </Txt>
            <Agp agp={rep.agp} t={t} label={tr('report.agpAlt')} />
            <View style={{ flexDirection: 'row', gap: 14, flexWrap: 'wrap' }}>
              <Legend color={t.primary} label={tr('report.median')} />
              <Legend color={t.primary} soft={0.35} label={tr('report.iqr')} />
              <Legend color={t.primary} soft={0.15} label={tr('report.p95')} />
            </View>
          </Card>

          <SectionLabel>{tr('report.insightsH')}</SectionLabel>
          <Card style={{ gap: 10 }}>
            <Txt size={13} color={t.muted}>
              {tr('report.insightsP')}
            </Txt>
            {rep.insights.length ? (
              rep.insights.map((i) => (
                <View key={i.code} style={{ borderRadius: radius.md, padding: 12, backgroundColor: i.tone === 'good' ? t.successSoft : i.tone === 'warn' ? t.warningSoft : t.surface2 }}>
                  <Txt size={15}>{insightText(i, tr, glu)}</Txt>
                </View>
              ))
            ) : (
              <Txt size={15} color={t.muted}>
                {tr('report.insightsNone')}
              </Txt>
            )}
          </Card>

          <SectionLabel>{tr('report.dailyH')}</SectionLabel>
          <Card style={{ paddingVertical: 2 }}>
            {/* najnowszy dzień na górze; dni bez odczytów jedną linią pod listą (sensor nie działał – liczba jest też w „Sensor działał”) */}
            {[...rep.daily].reverse().filter((d) => d.tir != null).map((d, i) => (
              <View key={d.date} style={{ paddingVertical: 10, gap: 6, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: t.divider }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Txt size={15} weight="bold">
                    {date(Date.parse(`${d.date}T12:00:00`))}
                  </Txt>
                  <Txt size={15} weight="bold" color={d.tir != null && d.tir >= 70 ? t.success : t.text}>
                    {d.tir != null ? `${d.tir}%` : '–'}
                  </Txt>
                </View>
                <Txt size={13} color={t.muted}>
                  {d.mean != null && d.min != null && d.max != null
                    ? tr('report.dailyLine', { tir: d.tir ?? 0, mean: fmtValue(d.mean, units, locale), min: fmtValue(d.min, units, locale), max: fmtValue(d.max, units, locale) })
                    : tr('report.noReadings')}
                </Txt>
                {d.tir != null ? (
                  <View style={{ height: 6, borderRadius: 3, backgroundColor: t.surface2, overflow: 'hidden' }}>
                    <View style={{ width: `${Math.max(0, Math.min(100, d.tir))}%`, height: 6, backgroundColor: t.success }} />
                  </View>
                ) : null}
              </View>
            ))}
            {rep.daily.some((d) => d.tir == null) ? (
              <Txt size={14} color={t.muted} style={{ paddingVertical: 12, borderTopWidth: rep.daily.some((d) => d.tir != null) ? 1 : 0, borderTopColor: t.divider }}>
                {tr('report.emptyDays', { n: rep.daily.filter((d) => d.tir == null).length })}
              </Txt>
            ) : null}
          </Card>
        </>
      ) : null}
      <Button label={tr('report.openPanel')} variant="secondary" size="md" onPress={() => void Linking.openURL(PANEL_REPORTS)} />
      <Txt size={13} color={t.muted} style={{ marginHorizontal: 4 }}>
        {tr('common.medNotice')}
      </Txt>
    </Screen>
  );
}

function bandColor(t: Theme, i: number): string {
  return [t.alarm, t.lineLow, t.success, t.lineHigh, t.warning][i] ?? t.muted;
}

function Bands({ bands, t }: { bands: number[]; t: Theme }) {
  return (
    <View style={{ flexDirection: 'row', height: 18, borderRadius: 9, overflow: 'hidden', backgroundColor: t.surface2 }} importantForAccessibility="no-hide-descendants">
      {bands.map((b, i) => (b > 0 ? <View key={i} style={{ flex: b, backgroundColor: bandColor(t, i) }} /> : null))}
    </View>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
      <Txt size={15} color={t.muted}>
        {label}
      </Txt>
      <Txt size={15} weight="bold" style={{ flexShrink: 1, textAlign: 'right' }}>
        {value}
      </Txt>
    </View>
  );
}

function Legend({ color, soft, label }: { color: string; soft?: number; label: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <View style={{ width: 14, height: soft ? 10 : 3, borderRadius: 2, backgroundColor: color, opacity: soft ?? 1 }} />
      <Txt size={13}>{label}</Txt>
    </View>
  );
}

/** profil doby: pasma 5–95% i 25–75%, mediana, linie 70 i 180; podpisy godzin co 6 h */
function Agp({ agp, t, label }: { agp: (number[] | null)[]; t: Theme; label: string }) {
  const [width, setWidth] = useState(300);
  const height = 170;
  const p = agpPaths(agp, width, height);
  const y = (v: number) => height - ((v - 40) / 260) * height;
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label}>
      <View onLayout={(e) => setWidth(Math.max(1, Math.round(e.nativeEvent.layout.width)))} style={{ height }}>
        <Svg width={width} height={height}>
          <Rect x={0} y={y(180)} width={width} height={y(70) - y(180)} fill={t.chartBand} />
          <Line x1={0} y1={y(180)} x2={width} y2={y(180)} stroke={t.chartGrid} />
          <Line x1={0} y1={y(70)} x2={width} y2={y(70)} stroke={t.chartGrid} />
          <Path d={p.outer} fill={t.primary} fillOpacity={0.15} />
          <Path d={p.inner} fill={t.primary} fillOpacity={0.35} />
          <Path d={p.median} fill="none" stroke={t.primary} strokeWidth={2.5} strokeLinejoin="round" />
        </Svg>
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 }}>
        {['00:00', '06:00', '12:00', '18:00', '24:00'].map((h) => (
          <Txt key={h} size={12} color={t.muted}>
            {h}
          </Txt>
        ))}
      </View>
    </View>
  );
}

function insightText(i: ReportDto['insights'][number], tr: (k: string, o?: Record<string, unknown>) => string, glu: (v: number) => string): string {
  const p: Record<string, unknown> = { ...i.params };
  if (i.code === 'low_time' || i.code === 'high_time') p.value = glu(Number(p.value));
  if (i.code === 'meal_rise') {
    p.part = tr(`report.parts.${String(p.part)}`);
    p.rise = glu(Number(p.rise));
  }
  const key = `report.insight.${i.code}`;
  const text = tr(key, p);
  return text === key ? i.code : text;
}
