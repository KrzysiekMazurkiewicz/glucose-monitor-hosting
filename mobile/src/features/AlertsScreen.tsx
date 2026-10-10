import { Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { Smartphone } from 'lucide-react-native';
import { useActiveAlarm, useAlarmHistory, useNow, usePeople } from '@/data/hooks';
import type { AlarmHistoryItem, Person } from '@/domain/people';
import { useFormat } from '@/i18n/format';
import { useSession } from '@/state/session';
import { useReadingView } from '@/ui/glucose';
import { Screen, ScreenTitle } from '@/ui/layout';
import { Button, Card, ListRow, SectionLabel, Txt } from '@/ui/primitives';
import { radius, useTheme } from '@/ui/theme';

/** E08 Alarmy: trwający alarm z akcjami, historia (właściciel 7 dni, opiekun 24 h) */
export function AlertsScreen() {
  const t = useTheme();
  const { t: tr, time } = useFormat();
  const now = useNow();
  const alarm = useActiveAlarm().data;
  const people = usePeople().data ?? [];
  const history = useAlarmHistory().data;
  const { alarm: state, alarmActedAt, ack, snooze, undo } = useSession();
  const person = alarm ? people.find((p) => p.id === alarm.personId) : undefined;

  return (
    <Screen edges={['top']}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <ScreenTitle>{tr('alerts.title')}</ScreenTitle>
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push('/device-check')}
          style={({ pressed }) => ({
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            minHeight: 44,
            paddingHorizontal: 12,
            borderRadius: radius.md,
            borderWidth: 1.5,
            borderColor: t.primary,
            opacity: pressed ? 0.6 : 1,
          })}
        >
          <Smartphone size={18} color={t.primary} />
          <Txt size={14} weight="bold" color={t.primary}>
            {tr('alerts.thisPhone')}
          </Txt>
        </Pressable>
      </View>

      {alarm && person ? (
        <>
          <SectionLabel>{tr('alerts.now')}</SectionLabel>
          <Card style={{ borderWidth: 2, borderColor: state === 'open' ? t.alarm : t.border, gap: 10 }}>
            <ActiveHeader personName={person.name} rule={tr(`rule.${alarm.rule}`)} />
            <ActiveValue person={person} now={now} since={time(alarm.since)} />
            <Txt size={15} color={t.textSoft}>
              {state === 'open'
                ? tr('alerts.statusOpen', { who: alarm.dutyName })
                : state === 'acked'
                  ? tr('alerts.statusAcked', { time: time(alarmActedAt ?? now) })
                  : tr('alerts.statusSnoozed', { time: time((alarmActedAt ?? now) + 15 * 60_000) })}
            </Txt>
            {state === 'open' ? (
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Button label={tr('alerts.ack')} variant="danger" size="md" onPress={ack} style={{ flex: 1 }} />
                <Button label={tr('alarm.snooze')} variant="secondary" size="md" onPress={snooze} style={{ flex: 1 }} />
              </View>
            ) : (
              <Button label={tr('common.undo')} variant="secondary" size="md" onPress={undo} />
            )}
            <Pressable accessibilityRole="link" onPress={() => router.push({ pathname: '/timeline/[id]', params: { id: alarm.id } })}>
              <Txt size={14} weight="bold" color={t.primary}>
                {tr('alerts.timeline')}
              </Txt>
            </Pressable>
          </Card>
        </>
      ) : null}

      {history ? (
        <>
          <SectionLabel>{tr('alerts.today')}</SectionLabel>
          <HistoryCard items={history.today} />
          <SectionLabel>{tr('alerts.yesterday')}</SectionLabel>
          <HistoryCard items={history.yesterday} />
        </>
      ) : null}
    </Screen>
  );
}

function ActiveHeader({ personName, rule }: { personName: string; rule: string }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: t.alarm }} />
      <Txt size={17} weight="extrabold">
        {`${personName} · ${rule}`}
      </Txt>
    </View>
  );
}

function ActiveValue({ person, now, since }: { person: Person; now: number; since: string }) {
  const t = useTheme();
  const { t: tr } = useFormat();
  const v = useReadingView(person, now);
  const color = t.scheme === 'dark' ? t.danger : t.alarm;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
      <Txt size={40} weight="extrabold" color={color} style={{ lineHeight: 46 }}>
        {v.value}
      </Txt>
      <Txt size={28} weight="bold" color={color} style={{ lineHeight: 42 }}>
        {v.arrow}
      </Txt>
      <Txt size={14} color={t.muted} style={{ marginBottom: 6 }}>
        {`${v.unit} · ${tr('alarm.sinceShort', { time: since })}`}
      </Txt>
    </View>
  );
}

function HistoryCard({ items }: { items: AlarmHistoryItem[] }) {
  const { t: tr, time } = useFormat();
  return (
    <Card style={{ paddingVertical: 2 }}>
      {items.map((h, i) => (
        <ListRow
          key={h.id}
          first={i === 0}
          title={`${time(h.at)}  ${h.personName} · ${tr(`rule.${h.rule}`)}`}
          subtitle={h.outcome}
          onPress={() => router.push({ pathname: '/timeline/[id]', params: { id: h.id } })}
        />
      ))}
    </Card>
  );
}
