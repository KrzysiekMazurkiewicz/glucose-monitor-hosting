import { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { TriangleAlert } from 'lucide-react-native';
import { usePeople, usePhones, useNow } from '@/data/hooks';
import { AlarmsCard } from '@/features/AlarmsCard';
import { LiveViewCard } from '@/features/LiveViewCard';
import { AppearancePicker, LanguagePicker, SwitchRow, VersionLine } from '@/features/settingsParts';
import { liveSupported } from '@/live/live';
import { useFormat } from '@/i18n/format';
import { useAppLock } from '@/state/appLock';
import { useSession } from '@/state/session';
import { Field } from '@/ui/field';
import { BottomSheet, Screen, ScreenTitle, TopBar } from '@/ui/layout';
import { Button, Card, Notice, SectionLabel, Txt } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';

/** E13 Ustawienia właściciela: język, wygląd, blokada, alarmy na tym telefonie, cukier na blokadzie, telefony konta, wyloguj, usuń konto */
export default function Settings() {
  const t = useTheme();
  const { t: tr, ago } = useFormat();
  const now = useNow();
  const { signOut, source } = useSession();
  const live = source === 'live';
  const phones = usePhones().data ?? [];
  const people = usePeople().data ?? [];
  const appLock = useAppLock();
  const [lockNote, setLockNote] = useState<string | null>(null);
  const [lockScreen, setLockScreen] = useState(true);
  const [revoked, setRevoked] = useState<string[]>([]);
  const [sheet, setSheet] = useState<'logout' | 'delete' | null>(null);
  const [confirmWord, setConfirmWord] = useState('');
  const [deleteDemo, setDeleteDemo] = useState(false);

  return (
    <Screen>
      <TopBar title={tr('more.title')} fallback="/more" />
      <ScreenTitle>{tr('settings.title')}</ScreenTitle>
      <Card style={{ paddingVertical: 4 }}>
        <LanguagePicker label={tr('settings.language')} />
        <AppearancePicker />
        <SwitchRow
          title={tr('settings.lock')}
          hint={lockNote ?? tr('settings.lockHint')}
          value={appLock.enabled}
          onChange={(on) => {
            setLockNote(null);
            void appLock.setEnabled(on).then((r) => {
              if (r === 'no_hardware') setLockNote(tr('settings.lockNoHardware'));
              else if (r === 'not_enrolled') setLockNote(tr('settings.lockNotEnrolled'));
              else if (r === 'cancelled') setLockNote(tr('settings.lockCancelled'));
            });
          }}
        />
        {!(live && liveSupported()) ? <SwitchRow title={tr('settings.liveLock')} hint={tr('settings.liveLockHint')} value={lockScreen} onChange={setLockScreen} /> : null}
      </Card>

      {live && liveSupported() ? (
        <>
          <SectionLabel>{tr('alarms.section')}</SectionLabel>
          <AlarmsCard />
          <SectionLabel>{tr('liveView.section')}</SectionLabel>
          <LiveViewCard />
        </>
      ) : null}

      <SectionLabel>{tr('settings.phones')}</SectionLabel>
      <Card style={{ paddingVertical: 2 }}>
        {phones
          .filter((p) => !revoked.includes(p.id))
          .map((p, i) => (
            <View key={p.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 64, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: t.divider }}>
              <View style={{ flex: 1 }}>
                <Txt size={15} weight="bold">
                  {p.thisPhone ? `${p.name} ${tr('settings.thisPhone')}` : p.name}
                </Txt>
                <Txt size={13} color={t.muted}>
                  {`${p.role === 'caregiver' ? tr('settings.caregiver') : tr('settings.owner')} · ${p.thisPhone ? tr('settings.activeNow') : ago(p.lastSeen, now)}`}
                </Txt>
              </View>
              {!p.thisPhone && !live ? <Button label={tr('settings.revoke')} variant="secondary" size="sm" onPress={() => setRevoked((r) => [...r, p.id])} /> : null}
            </View>
          ))}
      </Card>

      <Button label={tr('settings.logout')} variant="secondary" onPress={() => setSheet('logout')} style={{ marginTop: 8 }} />
      <Button label={tr('settings.delete')} variant="ghost" size="md" onPress={() => setSheet('delete')} />
      <VersionLine />

      <BottomSheet visible={sheet === 'logout'} onClose={() => setSheet(null)} title={tr('settings.logoutTitle')}>
        <Notice tone="danger" icon={<TriangleAlert size={20} color={t.dangerText} />}>
          {tr('settings.logoutWarn')}
        </Notice>
        <Button
          label={tr('settings.logoutConfirm')}
          variant="danger"
          onPress={() => {
            setSheet(null);
            void signOut().then(() => router.replace('/'));
          }}
        />
        <Button label={tr('settings.stay')} variant="ghost" size="md" onPress={() => setSheet(null)} />
      </BottomSheet>

      <BottomSheet
        visible={sheet === 'delete'}
        onClose={() => {
          setSheet(null);
          setDeleteDemo(false);
          setConfirmWord('');
        }}
        title={tr('settings.deleteTitle')}
      >
        <Txt size={15}>{tr('settings.deleteText', { persons: people.map((p) => p.name).join(', ') })}</Txt>
        {live ? (
          <Notice tone="info">{tr('live.deleteWeb')}</Notice>
        ) : (
          <>
            <Field label={tr('settings.deleteConfirmLabel')} value={confirmWord} onChangeText={setConfirmWord} autoCapitalize="characters" />
            {deleteDemo ? <Notice tone="info">{tr('demo.deleteNote')}</Notice> : null}
            <Button label={tr('settings.deleteButton')} variant="danger" disabled={confirmWord.trim() !== tr('settings.deleteWord')} onPress={() => setDeleteDemo(true)} />
          </>
        )}
      </BottomSheet>
    </Screen>
  );
}
