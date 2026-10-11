import { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react-native';
import { api, ApiError } from '@/api/client';
import type { CaregiverMeDto } from '@/api/dto';
import { useCareMe, usePeople } from '@/data/hooks';
import { AlarmsCard } from '@/features/AlarmsCard';
import { LiveViewCard } from '@/features/LiveViewCard';
import { LanguagePicker, SwitchRow, VersionLine } from '@/features/settingsParts';
import { useFormat } from '@/i18n/format';
import { liveSupported } from '@/live/live';
import { useSession } from '@/state/session';
import { BottomSheet, Screen, ScreenTitle } from '@/ui/layout';
import { Button, Card, ListRow, Notice, Segmented, SectionLabel, Txt } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';

type Units = 'mg/dl' | 'mmol';

/**
 * Ustawienia opiekuna: z kim połączony i jako kto, alarmy na tym telefonie i cukier na blokadzie (jak u właściciela), język i jednostka własnych alarmów
 * (z serwerem: PATCH /v1/care/me – tak przychodzą też SMS i Telegram tej osoby), „Czy ten telefon Cię obudzi?”, odłącz telefon.
 */
export default function CaregiverSettings() {
  const t = useTheme();
  const { t: tr } = useFormat();
  const qc = useQueryClient();
  const { signOut, source } = useSession();
  const live = source === 'live';
  const me = useCareMe().data;
  const people = usePeople().data ?? [];
  const [demoUnit, setDemoUnit] = useState<Units>('mg/dl');
  const [demoLive, setDemoLive] = useState(true);
  const [sheet, setSheet] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const unit: Units = live ? (me?.units ?? 'mg/dl') : demoUnit;

  /** język albo jednostka alarmów tej osoby na serwerze; ekran od razu, po błędzie wraca z serwera */
  const save = async (patch: { locale?: string; units?: Units }) => {
    if (!live) return;
    setSaveError(null);
    qc.setQueryData<CaregiverMeDto>(['live', 'care-me'], (old) => (old ? { ...old, recipient: { ...old.recipient, ...patch } } : old));
    try {
      qc.setQueryData(['live', 'care-me'], await api<CaregiverMeDto>('PATCH', '/v1/care/me', patch));
    } catch (e) {
      setSaveError(tr('care.saveError', { code: e instanceof ApiError ? e.code : 'error' }));
      void qc.invalidateQueries({ queryKey: ['live', 'care-me'] });
    }
  };

  return (
    <Screen edges={['top']}>
      <ScreenTitle>{tr('settings.title')}</ScreenTitle>
      <Card style={{ gap: 10 }}>
        <Txt size={15}>
          <Txt size={15} color={t.muted}>
            {tr('care.connected')}
          </Txt>{' '}
          <Txt size={15} weight="bold">
            {me?.family ?? '…'}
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
            {me?.name ?? '…'}
          </Txt>
        </Txt>
      </Card>

      {live && liveSupported() ? (
        <>
          <SectionLabel>{tr('alarms.section')}</SectionLabel>
          <AlarmsCard />
          <SectionLabel>{tr('liveView.section')}</SectionLabel>
          <LiveViewCard />
        </>
      ) : null}

      <Card style={{ paddingVertical: 4 }}>
        <LanguagePicker label={tr('care.alarmLanguage')} onChange={(l) => void save({ locale: l })} />
        <View style={{ gap: 10, paddingVertical: 10, borderTopWidth: 1, borderTopColor: t.divider }}>
          <Txt size={16} weight="bold">
            {tr('care.unitsLabel')}
          </Txt>
          <Txt size={13} color={t.muted}>
            {tr('care.unitsHint')}
          </Txt>
          <Segmented<Units>
            label={tr('care.unitsLabel')}
            value={unit}
            onChange={(u) => (live ? void save({ units: u }) : setDemoUnit(u))}
            options={[
              { value: 'mg/dl', label: 'mg/dl' },
              { value: 'mmol', label: 'mmol/l' },
            ]}
          />
        </View>
        {!(live && liveSupported()) ? <SwitchRow title={tr('settings.liveLock')} hint={tr('settings.liveLockHint')} value={demoLive} onChange={setDemoLive} /> : null}
        <ListRow title={tr('check.title')} onPress={() => router.push('/device-check')} />
      </Card>
      {saveError ? <Notice tone="danger">{saveError}</Notice> : null}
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
