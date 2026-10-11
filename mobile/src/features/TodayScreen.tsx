import { Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { Check, Clock, SlidersHorizontal, TriangleAlert } from 'lucide-react-native';
import { useActiveAlarm, useCareMe, useNow, usePeople, useShifts, useThisDevice } from '@/data/hooks';
import { currentShifts, nextShiftOf } from '@/domain/shifts';
import { midSentence } from '@/i18n';
import { useFormat } from '@/i18n/format';
import { SAMPLE_FAMILY, sampleWeek } from '@/mock/sample';
import { useSession } from '@/state/session';
import { sleepRisk, useKeepAlive } from '@/live/useKeepAlive';
import { liveSupported } from '@/live/live';
import { MedicalNotice, PersonCard } from '@/ui/glucose';
import { Screen } from '@/ui/layout';
import { Chip, Notice, Txt } from '@/ui/primitives';
import { radius, useTheme } from '@/ui/theme';

/** E05 Dziś (właściciel) i Dziś opiekuna: baner alarmu, karty osób, dyżur (opiekun z serwerem: imię i rodzina z /v1/care/me, dyżur z /v1/care/shifts) */
export function TodayScreen({ caregiver }: { caregiver?: boolean }) {
  const t = useTheme();
  const { t: tr, language, time, ago } = useFormat();
  const now = useNow();
  const peopleQ = usePeople();
  const people = peopleQ.data ?? [];
  const alarm = useActiveAlarm().data;
  const { alarm: alarmState, alarmActedAt, source } = useSession();
  const live = source === 'live';
  const keepAlive = useKeepAlive(15_000);
  const device = useThisDevice();
  const alarmsOff = live && liveSupported() && device.data !== undefined && !device.data.alarmsEnabled;
  const settingsPath = caregiver ? '/caregiver/settings' : '/settings';
  const me = useCareMe().data;
  const rota = useShifts();
  const shifts = currentShifts(now, sampleWeek);
  const myNext = caregiver && !live ? nextShiftOf(SAMPLE_FAMILY.caregiverName, now, sampleWeek) : null;
  const alarmPerson = alarm ? people.find((p) => p.id === alarm.personId) : undefined;

  return (
    <Screen edges={['top']}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <View style={{ marginLeft: 4 }}>
          <Txt size={30} weight="extrabold" style={{ lineHeight: 36 }} accessibilityRole="header">
            {tr('today.title')}
          </Txt>
          {caregiver && me ? (
            <Txt size={14} color={t.muted}>
              {tr('today.caregiverSub', { name: me.name, owner: me.family })}
            </Txt>
          ) : null}
        </View>
        {!caregiver ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr('today.settings')}
            onPress={() => router.push('/settings')}
            style={({ pressed }) => ({ width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 12, opacity: pressed ? 0.5 : 1 })}
          >
            <SlidersHorizontal size={22} color={t.text} />
          </Pressable>
        ) : null}
      </View>
      {!live ? <Chip label={tr('demo.badge')} bg={t.surface2} fg={t.muted} style={{ marginLeft: 4 }} /> : null}
      {alarmsOff ? (
        <Pressable accessibilityRole="button" onPress={() => router.push(settingsPath)}>
          <Notice tone="warning">{tr('alarms.offNotice')}</Notice>
        </Pressable>
      ) : null}
      {live && sleepRisk(keepAlive) ? (
        <Pressable accessibilityRole="button" onPress={() => router.push(settingsPath)}>
          <Notice tone="danger">{tr('today.keepAlive')}</Notice>
        </Pressable>
      ) : null}
      {live && peopleQ.isLoading ? (
        <Txt size={15} color={t.muted} style={{ marginHorizontal: 4 }}>
          {tr('live.loading')}
        </Txt>
      ) : null}
      {live && peopleQ.error ? <Notice tone="warning">{tr('live.loadError')}</Notice> : null}
      {live && !peopleQ.isLoading && !peopleQ.error && people.length === 0 ? (
        <Txt size={15} color={t.muted} style={{ marginHorizontal: 4 }}>
          {tr('live.noPeople')}
        </Txt>
      ) : null}

      {alarm && alarmPerson ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push({ pathname: '/alarm/[id]', params: { id: alarm.id } })}
          style={({ pressed }) => ({
            flexDirection: 'row',
            gap: 12,
            alignItems: 'center',
            borderRadius: radius.lg,
            padding: 14,
            backgroundColor: live || alarmState === 'open' ? t.alarm : t.surface2,
            opacity: pressed ? 0.85 : 1,
          })}
        >
          {live || alarmState === 'open' ? <TriangleAlert size={24} color="#ffffff" /> : alarmState === 'acked' ? <Check size={24} color={t.success} /> : <Clock size={24} color={t.warning} />}
          <View style={{ flex: 1 }}>
            <Txt size={16} weight="extrabold" color={live || alarmState === 'open' ? '#ffffff' : t.text}>
              {tr('today.alarmTitle', { person: alarmPerson.name, rule: midSentence(tr(`rule.${alarm.rule}`), language) })}
            </Txt>
            <Txt size={14} color={live || alarmState === 'open' ? '#ffffff' : t.muted}>
              {live
                ? alarm.ackedBy
                  ? tr('today.alarmAckedBy', { time: time(alarm.since), who: alarm.ackedBy })
                  : alarm.dutyName
                    ? tr('today.alarmOpen', { time: time(alarm.since), who: alarm.dutyName })
                    : tr('today.alarmSince', { time: time(alarm.since) })
                : alarmState === 'open'
                ? tr('today.alarmOpen', { time: time(alarm.since), who: alarm.dutyName })
                : alarmState === 'acked'
                  ? tr('today.alarmAcked', { ago: ago(alarmActedAt ?? now, now) })
                  : tr('today.alarmSnoozed', { time: time((alarmActedAt ?? now) + 15 * 60_000) })}
            </Txt>
          </View>
          {live || alarmState === 'open' ? (
            <View style={{ backgroundColor: '#ffffff', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8 }}>
              <Txt size={14} weight="extrabold" color={t.alarm}>
                {tr('today.open')}
              </Txt>
            </View>
          ) : null}
        </Pressable>
      ) : null}

      {people.map((p) => (
        <PersonCard key={p.id} person={p} now={now} showLoop={!caregiver} onPress={() => router.push({ pathname: '/person/[id]', params: { id: p.id } })} />
      ))}

      {caregiver && live ? <CareDuty name={me?.name ?? null} rota={rota.data} /> : null}
      {caregiver && !live ? (
        <View style={{ backgroundColor: t.primarySoft, borderRadius: radius.xl, padding: 16, gap: 4 }}>
          <Txt size={15}>
            <Txt size={15} weight="bold">
              {tr('care.dutyNow')}
            </Txt>{' '}
            {tr('shifts.nowLine', { who: shifts.current.who, time: time(shifts.current.end) })}
          </Txt>
          {myNext ? (
            <Txt size={15}>
              <Txt size={15} weight="bold">
                {tr('care.yourDuty')}
              </Txt>{' '}
              {`${tr(`days.${myNext.day}`)} ${time(myNext.start)}–${time(myNext.end)}`}
            </Txt>
          ) : null}
        </View>
      ) : null}
      <MedicalNotice />
    </Screen>
  );
}

/** dyżur na żywo (opiekun): kto teraz i do kiedy, kto potem; „masz teraz dyżur” / „Twój dyżur od …”, gdy grafik ma to imię; dyżury wyłączone – zdanie o tym */
function CareDuty({ name, rota }: { name: string | null; rota: ReturnType<typeof useShifts>['data'] }) {
  const t = useTheme();
  const { t: tr, time } = useFormat();
  if (!rota) return null;
  const mine = (who: string | null) => !!name && who === name;
  return (
    <View style={{ backgroundColor: t.primarySoft, borderRadius: radius.xl, padding: 16, gap: 4 }}>
      {!rota.enabled ? (
        <Txt size={15}>{tr('care.noRota')}</Txt>
      ) : (
        <>
          <Txt size={15}>
            <Txt size={15} weight="bold">
              {tr('care.dutyNow')}
            </Txt>{' '}
            {mine(rota.now.who) ? tr('care.youNow', { time: time(rota.now.until) }) : tr('shifts.nowLine', { who: rota.now.who ?? tr('care.nobody'), time: time(rota.now.until) })}
          </Txt>
          <Txt size={15}>
            <Txt size={15} weight="bold">
              {tr('care.dutyNext')}
            </Txt>{' '}
            {mine(rota.next.who) ? tr('care.youFrom', { time: time(rota.next.from) }) : tr('care.nextLine', { who: rota.next.who ?? tr('care.nobody'), time: time(rota.next.from) })}
          </Txt>
        </>
      )}
    </View>
  );
}
