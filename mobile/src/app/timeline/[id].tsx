import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { isRule, personName, timelineFrom } from '@/api/map';
import { useActiveAlarm, useAlarmHistory, useAlertHistoryItem, useNow, usePeople } from '@/data/hooks';
import { arrowOf, fmtValue, unitLabel, type Units } from '@/domain/glucose';
import { activeTimeline, pastTimeline, type TimelineEvent } from '@/domain/timeline';
import { useFormat } from '@/i18n/format';
import { SAMPLE_DEVICES } from '@/mock/sample';
import { useSession } from '@/state/session';
import { Screen, ScreenTitle, TopBar } from '@/ui/layout';
import { Card, Chip, Notice, Txt } from '@/ui/primitives';
import { useTheme, type Theme } from '@/ui/theme';

/** E09 Oś czasu alarmu: kto dostał alarm, na jaki telefon, czy doręczony, kto kliknął, SMS awaryjny */
export default function TimelineScreen() {
  const t = useTheme();
  const { t: tr, time, locale } = useFormat();
  const { id } = useLocalSearchParams<{ id: string }>();
  const now = useNow(15_000);
  const alarm = useActiveAlarm().data;
  const people = usePeople().data ?? [];
  const history = useAlarmHistory().data;
  const liveItem = useAlertHistoryItem(id);
  const { alarm: state, alarmActedAt, source } = useSession();
  const live = source === 'live';

  let title = '';
  let events: TimelineEvent[] = [];
  let units: Units = 'mg/dl';
  let urgent = false;
  if (live) {
    // live: the episode from GET /v1/me/alerts – start, every delivery (recipient × channel) and every click
    const item = liveItem.data;
    if (item) {
      const person = people.find((p) => p.id === item.subscriptionId);
      units = person?.units ?? 'mg/dl';
      urgent = item.rule === 'urgent_low';
      title = `${person?.name ?? personName(item.subdomain)} · ${isRule(item.rule) ? tr(`rule.${item.rule}`) : ''}`;
      events = timelineFrom(item);
    }
  } else if (alarm && id === alarm.id) {
    const person = people.find((p) => p.id === alarm.personId);
    const last = person?.readings[person.readings.length - 1];
    units = person?.units ?? 'mg/dl';
    urgent = alarm.rule === 'urgent_low';
    title = `${person?.name ?? ''} · ${tr(`rule.${alarm.rule}`)}`;
    const action = state === 'open' || alarmActedAt == null ? null : { kind: state === 'acked' ? ('ack' as const) : ('snooze' as const), at: alarmActedAt };
    events = activeTimeline(alarm, last?.[1] ?? 0, person ? arrowOf(person.readings) : '', now, { name: 'Anna', device: SAMPLE_DEVICES.Anna! }, action, SAMPLE_DEVICES);
  } else {
    const item = [...(history?.today ?? []), ...(history?.yesterday ?? [])].find((h) => h.id === id);
    if (item) {
      urgent = item.rule === 'urgent_low';
      title = `${item.personName} · ${tr(`rule.${item.rule}`)}`;
      events = pastTimeline(item);
    }
  }
  const fmt = (mgdl: number) => `${fmtValue(mgdl, units, locale)} ${unitLabel(units)}`;
  const wentNowhere = live && liveItem.data?.status === 'skipped' && !liveItem.data.deliveries?.length;
  const startSub = urgent ? tr('timeline.startSub') : '';

  return (
    <Screen>
      <TopBar title={tr('alerts.title')} fallback="/alerts" />
      <ScreenTitle>{title}</ScreenTitle>
      {live && !liveItem.data ? (
        <Txt size={15} color={t.muted} style={{ marginHorizontal: 4 }}>
          {liveItem.isLoading ? tr('live.loading') : tr('live.loadError')}
        </Txt>
      ) : (
        <Card style={{ paddingBottom: 4 }}>
          {events.map((e, i) => (
            <Row key={`${e.kind}-${i}`} event={e} last={i === events.length - 1} label={describe(e, tr, fmt, startSub, time)} t={t} time={time(e.at)} />
          ))}
        </Card>
      )}
      {wentNowhere ? <Notice tone="warning">{tr('timeline.notSent')}</Notice> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginHorizontal: 4 }}>
        <Legend color={t.success} label={tr('timeline.legendDelivered')} />
        {live ? <Legend color={t.danger} label={tr('timeline.legendFailed')} /> : <Legend color={t.warning} label={tr('timeline.legendFallback')} />}
      </View>
    </Screen>
  );
}

type Tr = (key: string, opts?: Record<string, unknown>) => string;

function describe(e: TimelineEvent, tr: Tr, fmt: (mgdl: number) => string, startSub: string, time: (at: number) => string): { title: string; sub: string; pill?: { text: string; tone: 'ok' | 'warn' | 'bad' } } {
  switch (e.kind) {
    case 'start':
      return { title: e.value == null ? tr('timeline.startNoValue') : tr('timeline.start', { v: fmt(e.value), arrow: e.arrow }).trim(), sub: startSub };
    case 'push':
      return {
        title: tr('timeline.push', { who: e.who + (e.duty ? tr('timeline.dutySuffix') : '') }),
        sub: e.device,
        pill: e.delivered ? { text: tr('timeline.delivered'), tone: 'ok' } : { text: tr('timeline.noConfirm'), tone: 'warn' },
      };
    case 'smsPlanned':
      return { title: tr('timeline.smsPlanned', { who: e.who }), sub: tr('timeline.smsPlannedSub') };
    case 'sms':
      return { title: tr('timeline.sms', { who: e.who }), sub: tr('timeline.smsSub', { phone: e.phone }), pill: { text: tr('timeline.sent'), tone: 'ok' } };
    case 'ack':
      return { title: tr('timeline.ack', { who: e.who }), sub: tr('timeline.ackSub', { device: e.device }) };
    case 'snooze':
      return { title: tr('timeline.snooze', { who: e.who }), sub: tr('timeline.snoozeSub', { device: e.device }) };
    case 'mute':
      return { title: tr('timeline.mute', { who: e.who }), sub: tr('timeline.muteSub', { device: e.device }) };
    case 'end':
      return { title: tr('timeline.end', { v: fmt(e.value), arrow: e.arrow }), sub: tr('timeline.endSub') };
    case 'delivery':
      if (e.fallback) {
        // zapas za telefonem (B11: Telegram, SMS): czeka na potwierdzenie z telefonu, wyszedł albo nie był potrzebny
        return {
          title: tr('timeline.fallback.title', { who: e.who, channel: tr(`channel.${e.channel}`) }),
          sub:
            e.state === 'waiting'
              ? tr('timeline.fallback.waiting', { time: time(e.fallback.dueAt) })
              : e.state === 'skipped'
                ? tr(`timeline.fallback.skipped.${e.error ?? 'other'}`, { defaultValue: tr('timeline.fallback.skipped.other') })
                : e.state === 'failed'
                  ? tr('timeline.state.failed')
                  : tr('timeline.fallback.sent'),
          pill: e.state === 'waiting' ? { text: tr('timeline.fallback.pill'), tone: 'warn' } : e.state === 'failed' ? { text: tr('timeline.failed'), tone: 'bad' } : undefined,
        };
      }
      return {
        title: tr('timeline.delivery', { channel: tr(`channel.${e.channel}`), who: e.who }),
        sub: e.error === 'notifications_off' ? tr('timeline.notificationsOff') : tr(`timeline.state.${e.state}`),
        pill: e.state === 'delivered' ? { text: tr('timeline.delivered'), tone: 'ok' } : e.state === 'failed' ? { text: tr('timeline.failed'), tone: 'bad' } : undefined,
      };
  }
}

function dotOf(e: TimelineEvent, t: Theme): string {
  if (e.kind === 'delivery') return e.state === 'delivered' ? t.success : e.state === 'failed' ? t.danger : e.state === 'skipped' ? t.muted : e.state === 'waiting' ? t.warning : t.primary;
  return { start: t.alarm, push: t.primary, smsPlanned: t.warning, sms: t.warning, ack: t.success, snooze: t.warning, mute: t.warning, end: t.success }[e.kind];
}

function Row({ event, last, label, t, time }: { event: TimelineEvent; last: boolean; label: ReturnType<typeof describe>; t: Theme; time: string }) {
  const dot = dotOf(event, t);
  return (
    <View style={{ flexDirection: 'row', gap: 10 }} accessible>
      <Txt size={14} weight="bold" color={t.muted} style={{ width: 46 }}>
        {time}
      </Txt>
      <View style={{ width: 14, alignItems: 'center' }}>
        <View style={{ width: 12, height: 12, borderRadius: 6, marginTop: 4, backgroundColor: dot }} />
        {!last ? <View style={{ flex: 1, width: 2, backgroundColor: t.border, marginTop: 2 }} /> : null}
      </View>
      <View style={{ flex: 1, paddingBottom: 14, gap: 2 }}>
        <Txt size={15} weight="bold">
          {label.title}
        </Txt>
        {label.sub ? (
          <Txt size={13} color={t.muted}>
            {label.sub}
          </Txt>
        ) : null}
        {label.pill ? (
          <Chip
            label={label.pill.text}
            bg={{ ok: t.successSoft, warn: t.warningSoft, bad: t.dangerSoft }[label.pill.tone]}
            fg={{ ok: t.success, warn: t.warning, bad: t.dangerText }[label.pill.tone]}
            style={{ marginTop: 6 }}
          />
        ) : null}
      </View>
    </View>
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
