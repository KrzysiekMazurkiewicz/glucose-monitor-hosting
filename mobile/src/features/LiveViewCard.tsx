import { useState } from 'react';
import { View } from 'react-native';
import * as Device from 'expo-device';
import { useTranslation } from 'react-i18next';
import { ApiError } from '@/api/client';
import { useFormat } from '@/i18n/format';
import { disableLive, enableLive, ensureNotificationPermission } from '@/live/live';
import { useKeepAlive } from '@/live/useKeepAlive';
import { SwitchRow } from '@/features/settingsParts';
import { Button, Card, Notice, Txt } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';
import { liveNative } from '../../modules/glucose-live';

/**
 * Ustawienia: cukier na blokadzie i widżet (A9, Android). Przełącznik, zgoda na powiadomienia, oszczędzanie baterii (systemowe pytanie
 * „Zezwolić na stałe działanie w tle?”), sposób odświeżania (push z Firebase albo zapasowo co minutę), ostatnie odświeżenie i widżet.
 */
export function LiveViewCard() {
  const t = useTheme();
  const { t: tr, i18n } = useTranslation();
  const { time } = useFormat();
  // stan zmienia się poza aplikacją (okna systemowe, push w tle): po powrocie do aplikacji i co kilka sekund
  const { status: st, unused, reload } = useKeepAlive();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [widgetHint, setWidgetHint] = useState(false);
  const [unusedHint, setUnusedHint] = useState(false);
  const samsung = (Device.manufacturer ?? '').toLowerCase().includes('samsung');

  if (!st || !liveNative) return null;
  const native = liveNative;

  const toggle = async (on: boolean) => {
    setBusy(true);
    setError(null);
    try {
      if (on) {
        await enableLive(tr, i18n.language);
        native.requestBatteryExemption();
      } else {
        await disableLive();
      }
    } catch (e) {
      setError(tr('liveView.enableFailed', { code: e instanceof ApiError ? e.code : 'error' }));
    } finally {
      setBusy(false);
      reload();
    }
  };

  const row = (label: string, ok: boolean, text: string, action?: { label: string; onPress: () => void }) => (
    <View style={{ borderTopWidth: 1, borderTopColor: t.divider, paddingVertical: 10, gap: 6 }}>
      <Txt size={15} weight="bold">
        {label}
      </Txt>
      <Txt size={14} color={ok ? t.success : t.warning}>
        {`${ok ? '✓' : '!'} ${text}`}
      </Txt>
      {action ? <Button label={action.label} variant="secondary" size="sm" onPress={action.onPress} style={{ alignSelf: 'flex-start' }} /> : null}
    </View>
  );

  return (
    <Card style={{ paddingVertical: 4 }}>
      <SwitchRow first title={tr('settings.liveLock')} hint={tr('settings.liveLockHint')} value={st.enabled || busy} onChange={(v) => void toggle(v)} />
      {st.enabled
        ? row(
            tr('liveView.notifications'),
            st.notificationsAllowed,
            st.notificationsAllowed ? tr('liveView.notificationsOn') : tr('liveView.notificationsOff'),
            st.notificationsAllowed
              ? undefined
              : {
                  label: tr('liveView.allow'),
                  onPress: () => {
                    void ensureNotificationPermission().then((ok) => {
                      if (!ok) native.openAppSettings();
                      void native.refresh();
                      reload();
                    });
                  },
                },
          )
        : null}
      {row(
        tr('liveView.battery'),
        st.batteryUnrestricted,
        st.batteryUnrestricted ? tr('liveView.batteryOff') : tr('liveView.batteryOn'),
        st.batteryUnrestricted ? undefined : { label: tr('liveView.batteryFix'), onPress: () => native.requestBatteryExemption() },
      )}
      {unused !== 'unavailable'
        ? row(
            tr('liveView.unused'),
            unused === 'disabled',
            unused === 'disabled' ? tr('liveView.unusedOff') : tr('liveView.unusedOn'),
            unused === 'disabled'
              ? undefined
              : {
                  label: tr('liveView.unusedFix'),
                  onPress: () => {
                    setUnusedHint(true);
                    if (!native.openUnusedAppSettings()) native.openAppSettings();
                  },
                },
          )
        : null}
      {unusedHint && unused !== 'disabled' ? (
        <Txt size={13} color={t.muted}>
          {tr('liveView.unusedHint')}
        </Txt>
      ) : null}
      {samsung ? (
        <View style={{ borderTopWidth: 1, borderTopColor: t.divider, paddingVertical: 10, gap: 6 }}>
          <Txt size={14} color={t.textSoft}>
            {tr('liveView.samsungSleep')}
          </Txt>
          <Button label={tr('liveView.openAppSettings')} variant="secondary" size="sm" onPress={() => native.openAppSettings()} style={{ alignSelf: 'flex-start' }} />
        </View>
      ) : null}
      {st.enabled ? (
        <View style={{ borderTopWidth: 1, borderTopColor: t.divider, paddingVertical: 10, gap: 6 }}>
          <Txt size={14} color={t.muted}>
            {st.pushAvailable && st.pushAt > 0 ? tr('liveView.pushOn') : tr('liveView.pushOff')}
          </Txt>
          {st.fetchedAt > 0 ? (
            <Txt size={14} color={t.muted}>
              {tr('liveView.lastRefresh', { time: time(st.fetchedAt) })}
            </Txt>
          ) : null}
          {st.lastError === 'offline' ? (
            <Txt size={14} color={t.warning}>
              {tr('liveView.errorOffline')}
            </Txt>
          ) : null}
          <Button
            label={tr('liveView.widget')}
            variant="secondary"
            size="sm"
            onPress={() => setWidgetHint(!native.requestPinWidget())}
            style={{ alignSelf: 'flex-start' }}
          />
          {widgetHint ? (
            <Txt size={13} color={t.muted}>
              {tr('liveView.widgetHint')}
            </Txt>
          ) : null}
        </View>
      ) : null}
      {!st.enabled && st.lastError === 'signed_out' ? <Notice tone="warning">{tr('liveView.errorSignedOut')}</Notice> : null}
      {error ? <Notice tone="danger">{error}</Notice> : null}
    </Card>
  );
}
