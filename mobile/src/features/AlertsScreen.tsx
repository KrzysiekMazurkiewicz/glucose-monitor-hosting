import { Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { Smartphone } from 'lucide-react-native';
import { useActiveAlarm, useAlarmHistory, useNow, usePeople } from '@/data/hooks';
import { fmtValue, unitLabel } from '@/domain/glucose';
import type { AlarmHistoryItem, Person } from '@/domain/people';
import { useFormat } from '@/i18n/format';
import { useSession } from '@/state/session';
import { actionable, muteAllowed } from '@/live/alarms';
import { useAlarmAction } from '@/live/useAlarmAction';
import { useReadingView } from '@/ui/glucose';
import { Screen, ScreenTitle } from '@/ui/layout';
import { Button, Card, ListRow, Notice, SectionLabel, Txt } from '@/ui/primitives';
import { radius, useTheme } from '@/ui/theme';

/** E08 Alarmy: trwający alarm z akcjami, historia (właściciel 7 dni, opiekun 24 h) */
export function AlertsScreen() {
  const t = useTheme();
  const { t: tr, time } = useFormat();
  const now = useNow();
  const alarm = useActiveAlarm().data;
  const people = usePeople().data ?? [];
  const history = useAlarmHistory().data;
  const { alarm: state, alarmActedAt, ack, snooze, undo, source } = useSession();
  const live = source === 'live';
  const person = alarm ? people.find((p) => p.id === alarm.personId) : undefined;
  const act = useAlarmAction();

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
          <Card style={{ borderWidth: 2, borderColor: live || state === 'open' ? t.alarm : t.border, gap: 10 }}>
            <ActiveHeader personName={person.name} rule={tr(`rule.${alarm.rule}`)} />
            <ActiveValue person={person} now={now} since={time(alarm.since)} />
            <Txt size={15} color={t.textSoft}>
              {live
                ? alarm.muted
                  ? tr('alerts.liveMuted')
                  : alarm.ackedBy
                    ? tr('alerts.liveAcked', { who: alarm.ackedBy })
                    : tr('alerts.liveOpen')
                : state === 'open'
                  ? tr('alerts.statusOpen', { who: alarm.dutyName })
                  : state === 'acked'
                    ? tr('alerts.statusAcked', { time: time(alarmActedAt ?? now) })
                    : tr('alerts.statusSnoozed', { time: time((alarmActedAt ?? now) + 15 * 60_000) })}
            </Txt>
            {live ? (
              // na żywo stan jest na serwerze: „Zajmuję się” / „Odłóż” zapisuje POST /v1/app/alerts/{id}/act (jak przycisk w powiadomieniu)
              actionable(alarm.id) ? (
                <View style={{ gap: 8 }}>
                  {alarm.muted || (act.result?.ok && act.result.action === 'mute') ? (
                    <Button label={tr('common.undo')} variant="secondary" size="md" disabled={act.busy} onPress={() => void act.run(alarm.id, 'undo')} />
                  ) : !alarm.ackedBy ? (
                    <>
                      <View style={{ flexDirection: 'row', gap: 8 }}>
                        <Button label={tr('alerts.ack')} variant="danger" size="md" disabled={act.busy} onPress={() => void act.run(alarm.id, 'ack')} style={{ flex: 1 }} />
                        <Button label={tr('alarm.snooze')} variant="secondary" size="md" disabled={act.busy} onPress={() => void act.run(alarm.id, 'snooze')} style={{ flex: 1 }} />
                      </View>
                      {muteAllowed(alarm.rule) ? (
                        <Button label={tr('alarm.mute')} variant="secondary" size="md" disabled={act.busy} onPress={() => void act.run(alarm.id, 'mute')} />
                      ) : null}
                    </>
                  ) : act.result?.ok && act.result.action === 'ack' ? (
                    <Button label={tr('common.undo')} variant="secondary" size="md" disabled={act.busy} onPress={() => void act.run(alarm.id, 'undo')} />
                  ) : null}
                  {act.result ? <Notice tone={act.result.ok ? 'info' : 'danger'}>{act.result.text}</Notice> : null}
                </View>
              ) : null
            ) : state === 'open' ? (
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
          <HistoryCard items={history.today} people={people} />
          <SectionLabel>{tr('alerts.yesterday')}</SectionLabel>
          <HistoryCard items={history.yesterday} people={people} />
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

function HistoryCard({ items, people }: { items: AlarmHistoryItem[]; people: Person[] }) {
  const t = useTheme();
  const { t: tr, time, locale } = useFormat();
  // live rows: value at the start (in the person's unit) and who pressed "On it"; sample rows carry a ready line
  const subtitleOf = (h: AlarmHistoryItem) => {
    if (h.outcome) return h.outcome;
    const units = people.find((p) => p.id === h.personId)?.units ?? 'mg/dl';
    const parts = [
      h.value != null ? tr('alerts.valueAt', { v: `${fmtValue(h.value, units, locale)} ${unitLabel(units)}` }) : null,
      h.ackedBy ? tr('alerts.ackedBy', { who: h.ackedBy }) : null,
    ];
    return parts.filter(Boolean).join(' · ') || undefined;
  };
  if (items.length === 0) {
    return (
      <Txt size={14} color={t.muted} style={{ marginHorizontal: 4 }}>
        {tr('alerts.none')}
      </Txt>
    );
  }
  return (
    <Card style={{ paddingVertical: 2 }}>
      {items.map((h, i) => (
        <ListRow
          key={h.id}
          first={i === 0}
          title={`${time(h.at)}  ${h.personName} · ${tr(`rule.${h.rule}`)}`}
          subtitle={subtitleOf(h)}
          onPress={() => router.push({ pathname: '/timeline/[id]', params: { id: h.id } })}
        />
      ))}
    </Card>
  );
}
