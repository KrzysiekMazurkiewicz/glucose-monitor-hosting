import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useActiveAlarm, useAlarmHistory, useNow, usePeople } from '@/data/hooks';
import { arrowOf } from '@/domain/glucose';
import { activeTimeline, pastTimeline, type TimelineEvent } from '@/domain/timeline';
import { useFormat } from '@/i18n/format';
import { SAMPLE_DEVICES } from '@/mock/sample';
import { useSession } from '@/state/session';
import { Screen, ScreenTitle, TopBar } from '@/ui/layout';
import { Card, Chip, Txt } from '@/ui/primitives';
import { useTheme, type Theme } from '@/ui/theme';

/** E09 Oś czasu alarmu: kto dostał alarm, na jaki telefon, czy doręczony, kto kliknął, SMS awaryjny */
export default function TimelineScreen() {
  const t = useTheme();
  const { t: tr, time } = useFormat();
  const { id } = useLocalSearchParams<{ id: string }>();
  const now = useNow(15_000);
  const alarm = useActiveAlarm().data;
  const people = usePeople().data ?? [];
  const history = useAlarmHistory().data;
  const { alarm: state, alarmActedAt } = useSession();

  let title = '';
  let events: TimelineEvent[] = [];
  if (alarm && id === alarm.id) {
    const person = people.find((p) => p.id === alarm.personId);
    const last = person?.readings[person.readings.length - 1];
    title = `${person?.name ?? ''} · ${tr(`rule.${alarm.rule}`)}`;
    const action = state === 'open' || alarmActedAt == null ? null : { kind: state === 'acked' ? ('ack' as const) : ('snooze' as const), at: alarmActedAt };
    events = activeTimeline(alarm, last?.[1] ?? 0, person ? arrowOf(person.readings) : '', now, { name: 'Anna', device: SAMPLE_DEVICES.Anna! }, action, SAMPLE_DEVICES);
  } else {
    const item = [...(history?.today ?? []), ...(history?.yesterday ?? [])].find((h) => h.id === id);
    if (item) {
      title = `${item.personName} · ${tr(`rule.${item.rule}`)}`;
      events = pastTimeline(item);
    }
  }

  return (
    <Screen>
      <TopBar title={tr('alerts.title')} fallback="/alerts" />
      <ScreenTitle>{title}</ScreenTitle>
      <Card style={{ paddingBottom: 4 }}>
        {events.map((e, i) => (
          <Row key={`${e.kind}-${i}`} event={e} last={i === events.length - 1} label={describe(e, tr)} t={t} time={time(e.at)} />
        ))}
      </Card>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginHorizontal: 4 }}>
        <Legend color={t.success} label={tr('timeline.legendDelivered')} />
        <Legend color={t.warning} label={tr('timeline.legendFallback')} />
      </View>
    </Screen>
  );
}

type Tr = (key: string, opts?: Record<string, unknown>) => string;

function describe(e: TimelineEvent, tr: Tr): { title: string; sub: string; pill?: { text: string; ok: boolean } } {
  switch (e.kind) {
    case 'start':
      return { title: tr('timeline.start', { v: e.value, arrow: e.arrow }), sub: tr('timeline.startSub') };
    case 'push':
      return {
        title: tr('timeline.push', { who: e.who + (e.duty ? tr('timeline.dutySuffix') : '') }),
        sub: e.device,
        pill: e.delivered ? { text: tr('timeline.delivered'), ok: true } : { text: tr('timeline.noConfirm'), ok: false },
      };
    case 'smsPlanned':
      return { title: tr('timeline.smsPlanned', { who: e.who }), sub: tr('timeline.smsPlannedSub') };
    case 'sms':
      return { title: tr('timeline.sms', { who: e.who }), sub: tr('timeline.smsSub', { phone: e.phone }), pill: { text: tr('timeline.sent'), ok: true } };
    case 'ack':
      return { title: tr('timeline.ack', { who: e.who }), sub: tr('timeline.ackSub', { device: e.device }) };
    case 'snooze':
      return { title: tr('timeline.snooze', { who: e.who }), sub: tr('timeline.snoozeSub', { device: e.device }) };
    case 'end':
      return { title: tr('timeline.end', { v: e.value, arrow: e.arrow }), sub: tr('timeline.endSub') };
  }
}

function Row({ event, last, label, t, time }: { event: TimelineEvent; last: boolean; label: ReturnType<typeof describe>; t: Theme; time: string }) {
  const dot = { start: t.alarm, push: t.primary, smsPlanned: t.warning, sms: t.warning, ack: t.success, snooze: t.warning, end: t.success }[event.kind];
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
        <Txt size={13} color={t.muted}>
          {label.sub}
        </Txt>
        {label.pill ? (
          <Chip
            label={label.pill.text}
            bg={label.pill.ok ? t.successSoft : t.warningSoft}
            fg={label.pill.ok ? t.success : t.warning}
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
