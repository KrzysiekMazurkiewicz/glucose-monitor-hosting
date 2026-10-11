import { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Check } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { ApiError, apiConfigured, checkPairCode } from '@/api/client';
import type { PairingPreviewDto } from '@/api/dto';
import { personName } from '@/api/map';
import { formatPairCode, isCompletePairCode } from '@/domain/pairing';
import { SAMPLE_FAMILY } from '@/mock/sample';
import { usePeople } from '@/data/hooks';
import { useSession } from '@/state/session';
import { Field } from '@/ui/field';
import { Screen, ScreenTitle, TopBar } from '@/ui/layout';
import { Button, Card, Chip, Notice, Txt } from '@/ui/primitives';
import { radius, useTheme } from '@/ui/theme';

/** what the family and the phone are called on the confirmation: from the server (B8) or the sample family */
interface Match {
  family: string;
  people: string[];
  listedAs: string;
}

/**
 * E03 Opiekun: kod od właściciela (panel WWW › Powiadomienia › „Telefon z aplikacją” przy osobie, albo Więcej › Odbiorcy i telefony w jego aplikacji).
 * Z serwerem (B8): POST /v1/app/pair/check pokazuje rodzinę, osoby i imię z listy, dopiero „Połącz telefon” łączy (POST /v1/app/pair) – telefon staje się
 * telefonem tej osoby i przechodzi do „Czy ten telefon Cię obudzi?”. Bez serwera kod otwiera wersję pokazową opiekuna.
 */
export default function Pair() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const { pairCaregiver, pairLive } = useSession();
  const people = usePeople().data ?? [];
  const [step, setStep] = useState<'code' | 'confirm'>('code');
  const [code, setCode] = useState(apiConfigured ? '' : 'K7XR-48PD-Q2');
  const [match, setMatch] = useState<Match | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const complete = isCompletePairCode(code);

  const errorText = (e: unknown) => {
    const c = e instanceof ApiError ? e.code : 'error';
    if (c === 'pairing_code_invalid') return tr('pair.errInvalid');
    if (c === 'caregiver_phone_limit') return tr('pair.errLimit');
    if (c === 'network') return tr('pair.errNetwork');
    if (e instanceof ApiError && e.status === 429) return tr('pair.errTooMany');
    return tr('pair.errOther', { code: c });
  };

  const next = async () => {
    setError(null);
    if (!apiConfigured) {
      setMatch({ family: SAMPLE_FAMILY.owner, people: people.map((p) => p.name), listedAs: SAMPLE_FAMILY.caregiverName });
      setStep('confirm');
      return;
    }
    setBusy(true);
    try {
      const p: PairingPreviewDto = await checkPairCode(code);
      setMatch({ family: p.family, people: p.people.map((x) => personName(x.subdomain)), listedAs: p.recipientName });
      setStep('confirm');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const connect = async () => {
    setError(null);
    if (!apiConfigured) {
      pairCaregiver();
      router.replace({ pathname: '/device-check', params: { onboarding: '1' } });
      return;
    }
    setBusy(true);
    try {
      await pairLive(code);
      router.replace({ pathname: '/device-check', params: { onboarding: '1' } });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (step === 'confirm' && match) {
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
            <Txt size={19} weight="bold" testID="pair-family">
              {match.family}
            </Txt>
          </View>
          <View style={{ gap: 8 }}>
            <Txt size={13} weight="bold" color={t.muted} style={{ letterSpacing: 1 }}>
              {tr('pair.alarmsFor')}
            </Txt>
            <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
              {match.people.map((name) => (
                <Chip key={name} label={name} bg={t.primarySoft} fg={t.scheme === 'dark' ? t.textSoft : '#0a5a4f'} />
              ))}
            </View>
          </View>
          <View>
            <Txt size={13} weight="bold" color={t.muted} style={{ letterSpacing: 1 }}>
              {tr('pair.listedAs')}
            </Txt>
            <Txt size={19} weight="bold" testID="pair-listed-as">
              {match.listedAs}
            </Txt>
          </View>
        </Card>
        <Txt size={15} color={t.muted}>
          {tr('pair.emailNote')}
        </Txt>
        {error ? <Notice tone="danger">{error}</Notice> : null}
        <View style={{ marginTop: 'auto', gap: 8 }}>
          <Button label={tr('pair.connect')} onPress={() => void connect()} disabled={busy} />
          <Button
            label={tr('pair.notMine')}
            variant="ghost"
            size="md"
            onPress={() => {
              setError(null);
              setStep('code');
            }}
          />
        </View>
      </Screen>
    );
  }

  return (
    <Screen contentStyle={{ flexGrow: 1 }}>
      <TopBar fallback="/" />
      <ScreenTitle sub={apiConfigured ? tr('pair.leadLive') : tr('pair.lead')}>{tr('pair.title')}</ScreenTitle>
      {!apiConfigured ? (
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
      ) : null}
      <Field
        label={tr('pair.orType')}
        value={code}
        onChangeText={(v) => {
          setError(null);
          setCode(formatPairCode(v));
        }}
        autoCapitalize="characters"
        autoCorrect={false}
        placeholder="XXXX-XXXX-XX"
        maxLength={12}
        big
        testID="pair-code"
      />
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <View style={{ marginTop: 'auto' }}>
        <Button label={busy ? tr('pair.checking') : tr('common.next')} onPress={() => void next()} disabled={!complete || busy} />
      </View>
    </Screen>
  );
}
