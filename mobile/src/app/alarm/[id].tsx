import { View } from 'react-native';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Bell, Check, Clock } from 'lucide-react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useActiveAlarm, useNow, usePeople } from '@/data/hooks';
import { useFormat } from '@/i18n/format';
import { useSession } from '@/state/session';
import { actionable, muteAllowed } from '@/live/alarms';
import { useAlarmAction } from '@/live/useAlarmAction';
import { useReadingView } from '@/ui/glucose';
import { Button, Card, Txt } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';
import type { ActiveAlarm, Person } from '@/domain/people';

/** E07 Ekran alarmu: pełny ekran (na Androidzie także przy blokadzie), „Zajmuję się” / „Odłóż” / „Cofnij” */
export default function AlarmScreen() {
  const alarm = useActiveAlarm().data;
  const people = usePeople().data ?? [];
  const person = alarm ? people.find((p) => p.id === alarm.personId) : undefined;
  const now = useNow(15_000);
  const { alarm: state, source } = useSession();
  if (!alarm || !person) return null;
  // na żywo stan alarmu jest na serwerze: „Zajmuję się” / „Odłóż” zapisuje POST /v1/app/alerts/{id}/act (B7)
  return source === 'live' || state === 'open' ? <Ringing alarm={alarm} person={person} now={now} live={source === 'live'} /> : <Handled alarm={alarm} person={person} now={now} />;
}

function Ringing({ alarm, person, now, live }: { alarm: ActiveAlarm; person: Person; now: number; live: boolean }) {
  const { t: tr, time } = useFormat();
  const { ack, snooze } = useSession();
  const v = useReadingView(person, now);
  const act = useAlarmAction();
  const done = live && act.result?.ok && act.result.action !== 'undo';
  // „Wycisz ten alarm”: do końca epizodu, nie przy bardzo niskim cukrze i braku danych (serwer i tak odrzuca)
  const canMute = live && !done && actionable(alarm.id) && muteAllowed(alarm.rule) && !alarm.muted;
  const back = () => (router.canGoBack() ? router.back() : router.replace('/'));
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: '#9b1c1c' }}>
      <StatusBar style="light" />
      <View style={{ flex: 1, padding: 24, paddingTop: 16 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <Bell size={22} color="#ffffff" />
          <Txt size={14} weight="extrabold" color="#ffffff" style={{ letterSpacing: 1.2 }}>
            {tr('alarm.critical')}
          </Txt>
          <Txt size={14} weight="bold" color="#ffffff" style={{ marginLeft: 'auto' }}>
            {time(now)}
          </Txt>
        </View>
        <Txt size={22} weight="bold" color="#ffffff" style={{ marginTop: 32 }}>
          {person.name}
        </Txt>
        <Txt size={30} weight="extrabold" color="#ffffff" style={{ lineHeight: 36 }} accessibilityRole="header">
          {tr(`rule.${alarm.rule}`)}
        </Txt>
        <View accessible accessibilityLabel={v.spoken} style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 12, marginTop: 20 }}>
          <Txt size={104} weight="extrabold" color="#ffffff" style={{ lineHeight: 112, letterSpacing: -4 }} maxFontSizeMultiplier={1.1}>
            {v.value}
          </Txt>
          <Txt size={64} weight="bold" color="#ffffff" style={{ lineHeight: 100 }} maxFontSizeMultiplier={1.1}>
            {v.arrow}
          </Txt>
        </View>
        <Txt size={17} color="#ffffff">
          {[v.unit, v.delta ? tr('alarm.per5', { d: v.delta }) : null, v.ago].filter(Boolean).join(' · ')}
        </Txt>
        <View style={{ marginTop: 22, backgroundColor: 'rgba(255,255,255,0.14)', borderRadius: 18, padding: 14, gap: 8 }}>
          <Txt size={16} color="#ffffff">
            {live ? tr('today.alarmSince', { time: time(alarm.since) }) : tr('alarm.since', { time: time(alarm.since) })}
          </Txt>
          {alarm.muted ? (
            <Txt size={16} weight="bold" color="#ffffff">
              {tr('alarm.muted')}
            </Txt>
          ) : null}
          {alarm.ackedBy ? (
            <Txt size={16} color="#ffffff">
              {tr('alerts.liveAcked', { who: alarm.ackedBy })}
            </Txt>
          ) : alarm.dutyName ? (
            <Txt size={16} color="#ffffff">
              {tr('alarm.dutyNoReaction', { who: alarm.dutyName })}
            </Txt>
          ) : null}
          {alarm.alsoNotified.length ? (
            <Txt size={16} color="#ffffff">
              {tr('alarm.alsoGot', { who: alarm.alsoNotified.join(', ') })}
            </Txt>
          ) : null}
        </View>
        <View style={{ marginTop: 'auto', gap: 10 }}>
          {act.result ? (
            <Txt size={16} weight="bold" color="#ffffff" style={{ backgroundColor: 'rgba(255,255,255,0.14)', borderRadius: 14, padding: 12 }}>
              {act.result.ok ? `✓ ${act.result.text}` : act.result.text}
            </Txt>
          ) : null}
          {live ? (
            done ? (
              <Button label={tr('alarm.backToday')} variant="onAlarm" size="xl" onPress={back} />
            ) : actionable(alarm.id) && !alarm.ackedBy ? (
              <Button label={tr('alarm.ack')} variant="onAlarm" size="xl" disabled={act.busy} onPress={() => void act.run(alarm.id, 'ack')} />
            ) : null
          ) : (
            <Button label={tr('alarm.ack')} variant="onAlarm" size="xl" onPress={ack} />
          )}
          {canMute ? (
            <View style={{ gap: 4 }}>
              <Button label={tr('alarm.mute')} variant="onAlarmOutline" size="md" disabled={act.busy} onPress={() => void act.run(alarm.id, 'mute')} />
              <Txt size={13} color="#fde8e8">
                {tr('alarm.muteHint')}
              </Txt>
            </View>
          ) : null}
          <View style={{ flexDirection: 'row', gap: 10 }}>
            {live ? (
              done && (act.result?.action === 'ack' || act.result?.action === 'mute') ? (
                <Button label={tr('common.undo')} variant="onAlarmOutline" size="md" disabled={act.busy} onPress={() => void act.run(alarm.id, 'undo')} style={{ flex: 1 }} />
              ) : actionable(alarm.id) && !alarm.ackedBy && !done ? (
                <Button label={tr('alarm.snooze')} variant="onAlarmOutline" size="md" disabled={act.busy} onPress={() => void act.run(alarm.id, 'snooze')} style={{ flex: 1 }} />
              ) : (
                <Button label={tr('alarm.close')} variant="onAlarmOutline" size="md" onPress={back} style={{ flex: 1 }} />
              )
            ) : (
              <Button label={tr('alarm.snooze')} variant="onAlarmOutline" size="md" onPress={snooze} style={{ flex: 1 }} />
            )}
            <Button
              label={tr('alarm.chart')}
              variant="onAlarmOutline"
              size="md"
              onPress={() => router.push({ pathname: '/person/[id]', params: { id: person.id } })}
              style={{ flex: 1 }}
            />
          </View>
          <Txt size={13} color="#fde8e8" style={{ textAlign: 'center' }}>
            {`${tr('common.medNoticeShort')} ${tr('common.cgmNoticeShort')}`}
          </Txt>
        </View>
      </View>
    </SafeAreaView>
  );
}

function Handled({ alarm, person, now }: { alarm: ActiveAlarm; person: Person; now: number }) {
  const t = useTheme();
  const { t: tr, time } = useFormat();
  const { alarm: state, alarmActedAt, undo } = useSession();
  const v = useReadingView(person, now);
  const acked = state === 'acked';
  const until = time((alarmActedAt ?? now) + 15 * 60_000);
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: t.background }}>
      <View style={{ flex: 1, padding: 24, paddingTop: 48, gap: 12 }}>
        <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: acked ? t.successSoft : t.warningSoft, alignItems: 'center', justifyContent: 'center' }}>
          {acked ? <Check size={32} color={t.success} strokeWidth={2.6} /> : <Clock size={32} color={t.warning} />}
        </View>
        <Txt size={30} weight="extrabold" style={{ lineHeight: 36 }} accessibilityRole="header">
          {acked ? tr('alarm.ackedTitle') : tr('alarm.snoozedTitle', { time: until })}
        </Txt>
        <Txt size={17} color={t.muted}>
          {acked ? tr('alarm.ackedText') : tr('alarm.snoozedText', { time: until })}
        </Txt>
        <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 8 }}>
          <View style={{ flex: 1 }}>
            <Txt size={16} weight="bold">
              {person.name}
            </Txt>
            <Txt size={14} color={t.muted}>
              {`${tr(`rule.${alarm.rule}`)} · ${tr('alarm.sinceShort', { time: time(alarm.since) })}`}
            </Txt>
          </View>
          <Txt size={34} weight="extrabold" color={t.scheme === 'dark' ? t.danger : t.alarm}>
            {`${v.value} ${v.arrow}`}
          </Txt>
        </Card>
        <View style={{ marginTop: 'auto', gap: 8 }}>
          <Button label={tr('alarm.backToday')} onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />
          <Button label={tr('common.undo')} variant="ghost" size="md" onPress={undo} />
        </View>
      </View>
    </SafeAreaView>
  );
}
