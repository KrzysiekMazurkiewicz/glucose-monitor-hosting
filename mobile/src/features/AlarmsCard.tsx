import { useState } from 'react';
import { View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ApiError } from '@/api/client';
import { SwitchRow } from '@/features/settingsParts';
import { sendTestAlarm, setPhoneAlarms, type ReadinessKey } from '@/live/alarms';
import { ensureNotificationPermission } from '@/live/live';
import { useAlarmSetup } from '@/live/useAlarmSetup';
import { Button, Card, Notice, Txt } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';
import { liveNative } from '../../modules/glucose-live';

/**
 * Ustawienia › Alarmy na tym telefonie (A4/A5): przełącznik (PUT /v1/app/device), to, co może przeszkodzić w dzwonieniu – z przyciskiem naprawy –
 * i alarm testowy tylko na telefony właściciela. Alarm dzwoni jak budzik, także przy zamkniętej aplikacji (moduł natywny).
 */
export function AlarmsCard() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const qc = useQueryClient();
  const { device, items, reload } = useAlarmSetup();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'info' | 'danger'; text: string } | null>(null);
  const [dndHint, setDndHint] = useState(false);
  const on = !!device.data?.alarmsEnabled;
  const native = liveNative;

  const toggle = async (v: boolean) => {
    setBusy(true);
    setNote(null);
    try {
      const d = await setPhoneAlarms(v);
      qc.setQueryData(['live', 'app-device'], d);
    } catch (e) {
      setNote({ tone: 'danger', text: tr('alarms.enableFailed', { code: e instanceof ApiError ? e.code : 'error' }) });
    } finally {
      setBusy(false);
      reload();
    }
  };

  const test = async () => {
    setBusy(true);
    setNote(null);
    try {
      await sendTestAlarm();
      setNote({ tone: 'info', text: tr('alarms.testSent') });
    } catch (e) {
      const code = e instanceof ApiError ? e.code : 'error';
      setNote({ tone: 'danger', text: code === 'test_throttled' ? tr('alarms.testThrottled') : tr('alarms.testFailed', { code }) });
    } finally {
      setBusy(false);
    }
  };

  const fix: Partial<Record<ReadinessKey, { label: string; run: () => void }>> = {
    notif: { label: tr('liveView.allow'), run: () => void ensureNotificationPermission().then((ok) => { if (!ok) native?.openAppSettings(); reload(); }) },
    channel: { label: tr('alarms.channelFix'), run: () => native?.openAlarmChannelSettings() },
    fsi: { label: tr('alarms.fullScreenFix'), run: () => native?.openFullScreenSettings() },
    dnd: { label: tr('alarms.dndFix'), run: () => { setDndHint(true); native?.openAlarmChannelSettings(); } },
    battery: { label: tr('liveView.batteryFix'), run: () => native?.requestBatteryExemption() },
  };
  const label: Record<Exclude<ReadinessKey, 'alarms'>, { title: string; ok: string; bad: string }> = {
    push: { title: tr('alarms.push'), ok: tr('alarms.pushOn'), bad: tr('alarms.pushOff') },
    notif: { title: tr('liveView.notifications'), ok: tr('liveView.notificationsOn'), bad: tr('check.notif.bad') },
    channel: { title: tr('alarms.channel'), ok: tr('alarms.channelOn'), bad: tr('alarms.channelOff') },
    fsi: { title: tr('alarms.fullScreen'), ok: tr('alarms.fullScreenOn'), bad: tr('alarms.fullScreenOff') },
    dnd: { title: tr('alarms.dnd'), ok: tr('alarms.dndOn'), bad: tr('alarms.dndOff') },
    battery: { title: tr('liveView.battery'), ok: tr('liveView.batteryOff'), bad: tr('liveView.batteryOn') },
  };

  return (
    <Card style={{ paddingVertical: 4 }}>
      <SwitchRow first title={tr('alarms.switch')} hint={tr('alarms.switchHint')} value={on || busy} onChange={(v) => void toggle(v)} />
      {on
        ? items
            .filter((i) => i.key !== 'alarms')
            .map((i) => {
              const l = label[i.key as Exclude<ReadinessKey, 'alarms'>];
              const f = fix[i.key];
              return (
                <View key={i.key} style={{ borderTopWidth: 1, borderTopColor: t.divider, paddingVertical: 10, gap: 6 }}>
                  <Txt size={15} weight="bold">
                    {l.title}
                  </Txt>
                  <Txt size={14} color={i.ok ? t.success : t.warning}>
                    {`${i.ok ? '✓' : '!'} ${i.ok ? l.ok : l.bad}`}
                  </Txt>
                  {!i.ok && f ? <Button label={f.label} variant="secondary" size="sm" onPress={f.run} style={{ alignSelf: 'flex-start' }} /> : null}
                  {i.key === 'dnd' && !i.ok && dndHint ? (
                    <Txt size={13} color={t.muted}>
                      {tr('alarms.dndHint')}
                    </Txt>
                  ) : null}
                </View>
              );
            })
        : null}
      {on ? (
        <View style={{ borderTopWidth: 1, borderTopColor: t.divider, paddingVertical: 10 }}>
          <Button label={tr('alarms.test')} variant="secondary" size="sm" disabled={busy} onPress={() => void test()} style={{ alignSelf: 'flex-start' }} />
        </View>
      ) : null}
      {note ? <Notice tone={note.tone}>{note.text}</Notice> : null}
    </Card>
  );
}
