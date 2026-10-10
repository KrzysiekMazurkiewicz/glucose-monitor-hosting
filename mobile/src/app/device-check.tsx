import { useState } from 'react';
import { View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Check, Clock, X } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { SAMPLE_FAMILY } from '@/mock/sample';
import { useFormat } from '@/i18n/format';
import { useSession } from '@/state/session';
import { Screen, ScreenTitle, TopBar } from '@/ui/layout';
import { Button, Card, Notice, Txt } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';

type Status = 'ok' | 'bad' | 'warn';

interface Item {
  key: string;
  status: Status;
  title: string;
  desc: string;
  action?: string;
}

/*
 * E04/E12 „Czy ten telefon Cię obudzi?” – lista dla Samsunga (One UI). A1 pokazuje stany przykładowe;
 * prawdziwe sprawdzanie uprawnień i kanałów przychodzi z powiadomieniami (A4/A5).
 */
export default function DeviceCheck() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const { time } = useFormat();
  const { mode, source } = useSession();
  const { onboarding } = useLocalSearchParams<{ onboarding?: string }>();
  const [batteryFixed, setBatteryFixed] = useState(false);
  const [testSentAt, setTestSentAt] = useState<number | null>(null);

  const items: Item[] = [
    { key: 'notif', status: 'ok', title: tr('check.notif.title'), desc: tr('check.notif.ok') },
    { key: 'dnd', status: 'ok', title: tr('check.dnd.title'), desc: tr('check.dnd.ok') },
    { key: 'fsi', status: 'ok', title: tr('check.fsi.title'), desc: tr('check.fsi.ok') },
    batteryFixed
      ? { key: 'battery', status: 'ok', title: tr('check.battery.title'), desc: tr('check.battery.ok') }
      : { key: 'battery', status: 'bad', title: tr('check.battery.title'), desc: tr('check.battery.bad'), action: tr('check.battery.fix') },
    { key: 'sms', status: 'ok', title: tr('check.sms.title'), desc: tr('check.sms.ok', { phone: SAMPLE_FAMILY.smsPhone }) },
    {
      key: 'test',
      status: 'warn',
      title: tr('check.test.title'),
      desc: testSentAt ? tr('check.test.sent', { time: time(testSentAt) }) : tr('check.test.never'),
    },
  ];
  const ready = items.filter((i) => i.status === 'ok').length;

  return (
    <Screen>
      {onboarding ? <View style={{ height: 8 }} /> : <TopBar fallback="/more" />}
      <ScreenTitle sub={tr('check.ready', { ready, total: items.length })}>{tr('check.title')}</ScreenTitle>
      {source === 'live' ? <Notice tone="warning">{tr('live.noAlarmsYet')}</Notice> : null}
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
                <Button label={it.action} variant="secondary" size="sm" onPress={() => setBatteryFixed(true)} style={{ alignSelf: 'flex-start', marginTop: 8 }} />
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
      <View style={{ gap: 10, marginTop: 8 }}>
        <Button label={tr('check.sendTest')} onPress={() => setTestSentAt(Date.now())} />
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
