import { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { TriangleAlert } from 'lucide-react-native';
import { usePeople } from '@/data/hooks';
import { LanguagePicker, SwitchRow, VersionLine } from '@/features/settingsParts';
import { useFormat } from '@/i18n/format';
import { SAMPLE_FAMILY } from '@/mock/sample';
import { useSession } from '@/state/session';
import { BottomSheet, Screen, ScreenTitle } from '@/ui/layout';
import { Button, Card, ListRow, Notice, Segmented, Txt } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';

/** Ustawienia opiekuna: z kim połączony, język alarmów, jednostka, cukier na blokadzie, odłącz telefon */
export default function CaregiverSettings() {
  const t = useTheme();
  const { t: tr } = useFormat();
  const { signOut } = useSession();
  const people = usePeople().data ?? [];
  const [unit, setUnit] = useState<'mg/dl' | 'mmol'>('mg/dl');
  const [live, setLive] = useState(true);
  const [sheet, setSheet] = useState(false);
  return (
    <Screen edges={['top']}>
      <ScreenTitle>{tr('settings.title')}</ScreenTitle>
      <Card style={{ gap: 10 }}>
        <Txt size={15}>
          <Txt size={15} color={t.muted}>
            {tr('care.connected')}
          </Txt>{' '}
          <Txt size={15} weight="bold">
            {SAMPLE_FAMILY.owner}
          </Txt>
        </Txt>
        <Txt size={15}>
          <Txt size={15} color={t.muted}>
            {tr('care.alarmsFor')}
          </Txt>{' '}
          <Txt size={15} weight="bold">
            {people.map((p) => p.name).join(', ')}
          </Txt>{' '}
          {tr('care.allPersons')}
        </Txt>
        <Txt size={15}>
          <Txt size={15} color={t.muted}>
            {tr('care.listedAs')}
          </Txt>{' '}
          <Txt size={15} weight="bold">
            {SAMPLE_FAMILY.caregiverName}
          </Txt>
        </Txt>
      </Card>
      <Card style={{ paddingVertical: 4 }}>
        <LanguagePicker label={tr('care.alarmLanguage')} />
        <View style={{ gap: 10, paddingVertical: 10, borderTopWidth: 1, borderTopColor: t.divider }}>
          <Txt size={16} weight="bold">
            {tr('settings.unitsLabel')}
          </Txt>
          <Segmented<'mg/dl' | 'mmol'>
            label={tr('settings.unitsLabel')}
            value={unit}
            onChange={setUnit}
            options={[
              { value: 'mg/dl', label: 'mg/dl' },
              { value: 'mmol', label: 'mmol/l' },
            ]}
          />
        </View>
        <SwitchRow title={tr('settings.liveLock')} hint={tr('settings.liveLockHint')} value={live} onChange={setLive} />
        <ListRow title={tr('check.title')} onPress={() => router.push('/device-check')} />
      </Card>
      <Button label={tr('care.unpair')} variant="secondary" onPress={() => setSheet(true)} style={{ marginTop: 8 }} />
      <VersionLine />

      <BottomSheet visible={sheet} onClose={() => setSheet(false)} title={tr('care.unpairTitle')}>
        <Notice tone="danger" icon={<TriangleAlert size={20} color={t.dangerText} />}>
          {tr('care.unpairWarn')}
        </Notice>
        <Button
          label={tr('care.unpairConfirm')}
          variant="danger"
          onPress={() => {
            setSheet(false);
            void signOut();
            router.replace('/');
          }}
        />
        <Button label={tr('common.cancel')} variant="ghost" size="md" onPress={() => setSheet(false)} />
      </BottomSheet>
    </Screen>
  );
}
