import { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Check } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { apiConfigured } from '@/api/client';
import { formatPairCode, isCompletePairCode } from '@/domain/pairing';
import { SAMPLE_FAMILY } from '@/mock/sample';
import { usePeople } from '@/data/hooks';
import { useSession } from '@/state/session';
import { Field } from '@/ui/field';
import { Screen, ScreenTitle, TopBar } from '@/ui/layout';
import { Button, Card, Chip, Notice, Txt } from '@/ui/primitives';
import { radius, useTheme } from '@/ui/theme';

/** E03 Opiekun: kod albo QR od właściciela; potwierdzenie rodziny i osób przed połączeniem */
export default function Pair() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const { pairCaregiver } = useSession();
  const people = usePeople().data ?? [];
  const [step, setStep] = useState<'code' | 'confirm'>('code');
  const [code, setCode] = useState('K7XR-48PD-Q2');
  const complete = isCompletePairCode(code);

  if (step === 'confirm') {
    return (
      <Screen contentStyle={{ flexGrow: 1 }}>
        <TopBar fallback="/" />
        <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: t.successSoft, alignItems: 'center', justifyContent: 'center' }}>
          <Check size={28} color={t.success} strokeWidth={2.5} />
        </View>
        <ScreenTitle sub={tr('pair.matchLead')}>{tr('pair.matchTitle')}</ScreenTitle>
        <Card style={{ gap: 14 }}>
          <View>
            <Txt size={13} weight="bold" color={t.muted} style={{ letterSpacing: 1 }}>
              {tr('pair.family')}
            </Txt>
            <Txt size={19} weight="bold">
              {SAMPLE_FAMILY.owner}
            </Txt>
          </View>
          <View style={{ gap: 8 }}>
            <Txt size={13} weight="bold" color={t.muted} style={{ letterSpacing: 1 }}>
              {tr('pair.alarmsFor')}
            </Txt>
            <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
              {people.map((p) => (
                <Chip key={p.id} label={p.name} bg={t.primarySoft} fg={t.scheme === 'dark' ? t.textSoft : '#0a5a4f'} />
              ))}
            </View>
          </View>
          <View>
            <Txt size={13} weight="bold" color={t.muted} style={{ letterSpacing: 1 }}>
              {tr('pair.listedAs')}
            </Txt>
            <Txt size={19} weight="bold">
              {SAMPLE_FAMILY.caregiverName}
            </Txt>
          </View>
        </Card>
        <Txt size={15} color={t.muted}>
          {tr('pair.emailNote')}
        </Txt>
        <View style={{ marginTop: 'auto', gap: 8 }}>
          <Button
            label={tr('pair.connect')}
            onPress={() => {
              pairCaregiver();
              router.replace({ pathname: '/device-check', params: { onboarding: '1' } });
            }}
          />
          <Button label={tr('pair.notMine')} variant="ghost" size="md" onPress={() => setStep('code')} />
        </View>
      </Screen>
    );
  }

  return (
    <Screen contentStyle={{ flexGrow: 1 }}>
      <TopBar fallback="/" />
      <ScreenTitle sub={tr('pair.lead')}>{tr('pair.title')}</ScreenTitle>
      {apiConfigured ? <Notice tone="info">{tr('live.pairDemo')}</Notice> : null}
      <View
        accessible
        accessibilityLabel={tr('pair.cameraSoon')}
        style={{ height: 220, borderRadius: radius.xl, backgroundColor: '#14201e', alignItems: 'center', justifyContent: 'center' }}
      >
        <View style={{ width: 150, height: 150, borderWidth: 4, borderColor: '#7fe2d8', borderRadius: 18, opacity: 0.9 }} />
        <Txt size={14} color="#eaf3f2" style={{ position: 'absolute', bottom: 12 }}>
          {tr('pair.cameraSoon')}
        </Txt>
      </View>
      <Field
        label={tr('pair.orType')}
        value={code}
        onChangeText={(v) => setCode(formatPairCode(v))}
        autoCapitalize="characters"
        autoCorrect={false}
        placeholder="XXXX-XXXX-XX"
        maxLength={12}
        big
      />
      <View style={{ marginTop: 'auto' }}>
        <Button label={tr('common.next')} onPress={() => setStep('confirm')} disabled={!complete} />
      </View>
    </Screen>
  );
}
