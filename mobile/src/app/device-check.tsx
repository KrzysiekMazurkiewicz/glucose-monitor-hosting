import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { Check, Clock, X } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { ApiError } from '@/api/client';
import { useNow } from '@/data/hooks';
import { SAMPLE_FAMILY } from '@/mock/sample';
import { useFormat } from '@/i18n/format';
import { sendTestAlarm, setPhoneAlarms, testState, type ReadinessItem } from '@/live/alarms';
import { ensureNotificationPermission, liveSupported } from '@/live/live';
import { useAlarmSetup } from '@/live/useAlarmSetup';
import { useSession } from '@/state/session';
import { Screen, ScreenTitle, TopBar } from '@/ui/layout';
import { Button, Card, Notice, Txt } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';
import { liveNative } from '../../modules/glucose-live';

type Status = 'ok' | 'bad' | 'warn';

interface Item {
  key: string;
  status: Status;
  title: string;
  desc: string;
  action?: { label: string; run: () => void };
}

/*
 * E04/E12 „Czy ten telefon Cię obudzi?”. Na żywo (A5): prawdziwy stan – alarmy włączone na serwerze, token Firebase, zgoda na powiadomienia, kanały alarmów,
 * pełny ekran na blokadzie, „Nie przeszkadzać”, bateria – z przyciskiem naprawy i alarmem testowym tylko na telefony właściciela. Wersja pokazowa: stany przykładowe.
 */
export default function DeviceCheck() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const { time } = useFormat();
  const qc = useQueryClient();
  const { mode, source } = useSession();
  const live = source === 'live' && liveSupported();
  const setup = useAlarmSetup();
  const { onboarding } = useLocalSearchParams<{ onboarding?: string }>();
  const [batteryFixed, setBatteryFixed] = useState(false);
  const [testSentAt, setTestSentAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const native = liveNative;
  const now = useNow(5_000);
  // wynik ostatniego testu z serwera (zostaje po wyjściu z ekranu); w drodze – odpytywanie co 3 s, aż telefon potwierdzi odbiór
  const last = live ? testState(setup.device.data?.lastTest, now) : null;
  const { refetch } = setup.device;
  const pending = !!last?.pending;
  useEffect(() => {
    if (!pending) return;
    const id = setInterval(() => void refetch(), 3_000);
    return () => clearInterval(id);
  }, [pending, refetch]);

  const liveItem = (i: ReadinessItem): Item => {
    const status: Status = i.ok ? 'ok' : i.blocking ? 'bad' : 'warn';
    switch (i.key) {
      case 'alarms':
        return {
          key: i.key, status, title: tr('check.alarms.title'), desc: i.ok ? tr('check.alarms.ok') : tr('check.alarms.bad'),
          action: i.ok ? undefined : { label: tr('check.alarms.fix'), run: () => void setPhoneAlarms(true).then((d) => qc.setQueryData(['live', 'app-device'], d)).catch(() => undefined) },
        };
      case 'push':
        return { key: i.key, status, title: tr('check.push.title'), desc: i.ok ? tr('check.push.ok') : tr('check.push.bad') };
      case 'notif':
        return {
          key: i.key, status, title: tr('check.notif.title'), desc: i.ok ? tr('check.notif.ok') : tr('check.notif.bad'),
          action: i.ok ? undefined : { label: tr('check.notif.fix'), run: () => void ensureNotificationPermission().then((ok) => { if (!ok) native?.openAppSettings(); setup.reload(); }) },
        };
      case 'channel':
        return {
          key: i.key, status, title: tr('alarms.channel'), desc: i.ok ? tr('alarms.channelOn') : tr('alarms.channelOff'),
          action: i.ok ? undefined : { label: tr('alarms.channelFix'), run: () => native?.openAlarmChannelSettings() },
        };
      case 'fsi':
        return {
          key: i.key, status, title: tr('check.fsi.title'), desc: i.ok ? tr('check.fsi.ok') : tr('check.fsi.bad'),
          action: i.ok ? undefined : { label: tr('alarms.fullScreenFix'), run: () => native?.openFullScreenSettings() },
        };
      case 'dnd':
        return {
          key: i.key, status, title: tr('check.dnd.title'), desc: i.ok ? tr('check.dnd.ok') : `${tr('check.dnd.bad')} ${tr('alarms.dndHint')}`,
          action: i.ok ? undefined : { label: tr('alarms.dndFix'), run: () => native?.openAlarmChannelSettings() },
        };
      case 'battery':
        return {
          key: i.key, status, title: tr('check.battery.title'), desc: i.ok ? tr('check.battery.okAny') : tr('check.battery.badAny'),
          action: i.ok ? undefined : { label: tr('liveView.batteryFix'), run: () => native?.requestBatteryExemption() },
        };
    }
  };

  const testItem: Item = live
    ? {
        key: 'test',
        status: last?.tone ?? 'warn',
        title: tr('check.test.title'),
        desc: last ? tr(last.key, { time: time(last.at), done: time(last.doneAt) }) : tr('check.test.never'),
      }
    : { key: 'test', status: 'warn', title: tr('check.test.title'), desc: testSentAt ? tr('check.test.sent', { time: time(testSentAt) }) : tr('check.test.never') };
  const items: Item[] = live
    ? [...setup.items.map(liveItem), testItem]
    : [
        { key: 'notif', status: 'ok', title: tr('check.notif.title'), desc: tr('check.notif.ok') },
        { key: 'dnd', status: 'ok', title: tr('check.dnd.title'), desc: tr('check.dnd.ok') },
        { key: 'fsi', status: 'ok', title: tr('check.fsi.title'), desc: tr('check.fsi.ok') },
        batteryFixed
          ? { key: 'battery', status: 'ok', title: tr('check.battery.title'), desc: tr('check.battery.ok') }
          : { key: 'battery', status: 'bad', title: tr('check.battery.title'), desc: tr('check.battery.bad'), action: { label: tr('check.battery.fix'), run: () => setBatteryFixed(true) } },
        { key: 'sms', status: 'ok', title: tr('check.sms.title'), desc: tr('check.sms.ok', { phone: SAMPLE_FAMILY.smsPhone }) },
        testItem,
      ];
  const ready = items.filter((i) => i.status === 'ok').length;

  const sendTest = () => {
    setError(null);
    if (!live) {
      setTestSentAt(Date.now());
      return;
    }
    void sendTestAlarm()
      .then(() => {
        setTestSentAt(Date.now());
        return qc.invalidateQueries({ queryKey: ['live', 'app-device'] });
      })
      .catch((e: unknown) => {
        const code = e instanceof ApiError ? e.code : 'error';
        setError(code === 'test_throttled' ? tr('alarms.testThrottled') : tr('alarms.testFailed', { code }));
      });
  };

  return (
    <Screen>
      {onboarding ? <View style={{ height: 8 }} /> : <TopBar fallback="/more" />}
      <ScreenTitle sub={tr('check.ready', { ready, total: items.length })}>{tr('check.title')}</ScreenTitle>
      <Card style={{ paddingVertical: 4 }}>
        {items.map((it, i) => (
          <View
            key={it.key}
            accessible={!it.action}
            style={{ flexDirection: 'row', gap: 12, paddingVertical: 14, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: t.divider }}
          >
            <StatusIcon status={it.status} />
            <View style={{ flex: 1, gap: 2 }}>
              <Txt size={16} weight="bold">
                {it.title}
              </Txt>
              <Txt size={14} color={t.muted}>
                {it.desc}
              </Txt>
              {it.action ? (
                <Button label={it.action.label} variant="secondary" size="sm" onPress={it.action.run} style={{ alignSelf: 'flex-start', marginTop: 8 }} />
              ) : null}
            </View>
          </View>
        ))}
      </Card>
      {testSentAt ? (
        <Notice tone="info" icon={<Clock size={20} color={t.scheme === 'dark' ? t.textSoft : '#0a5a4f'} />}>
          {tr('check.sentInfo')}
        </Notice>
      ) : null}
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <View style={{ gap: 10, marginTop: 8 }}>
        <Button label={tr('check.sendTest')} onPress={sendTest} disabled={live && !setup.device.data?.alarmsEnabled} />
        {onboarding ? <Button label={tr('common.next')} variant="ghost" size="md" onPress={() => router.replace(mode === 'caregiver' ? '/caregiver' : '/today')} /> : null}
        <Txt size={13} color={t.muted} style={{ textAlign: 'center' }}>
          {tr('common.cgmNotice')}
        </Txt>
      </View>
    </Screen>
  );
}

function StatusIcon({ status }: { status: Status }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const c = {
    ok: { bg: t.successSoft, fg: t.success, label: tr('check.statusOk') },
    bad: { bg: t.dangerSoft, fg: t.danger, label: tr('check.statusBad') },
    warn: { bg: t.warningSoft, fg: t.warning, label: tr('check.statusWarn') },
  }[status];
  return (
    <View accessibilityLabel={c.label} style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: c.bg, alignItems: 'center', justifyContent: 'center' }}>
      {status === 'ok' ? <Check size={18} color={c.fg} strokeWidth={2.6} /> : null}
      {status === 'bad' ? <X size={18} color={c.fg} strokeWidth={2.6} /> : null}
      {status === 'warn' ? (
        <Txt size={18} weight="extrabold" color={c.fg} style={{ lineHeight: 22 }}>
          !
        </Txt>
      ) : null}
    </View>
  );
}
