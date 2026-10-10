import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { Eye, EyeOff, Info, Mail, TriangleAlert } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { API_URL, ApiError, apiConfigured } from '@/api/client';
import { enableLive } from '@/live/live';
import { liveNative } from '../../modules/glucose-live';
import { useSession } from '@/state/session';
import { Field } from '@/ui/field';
import { Screen, ScreenTitle, TopBar } from '@/ui/layout';
import { Button, Notice, Segmented, Txt } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';

/**
 * E02 Logowanie. Z serwerem (A2): hasło → sesja telefonu (POST /v1/app/auth/login, B3a); kod z e-maila przyjdzie z B4. Bez serwera albo
 * przyciskiem „Wersja pokazowa”: dane przykładowe.
 */
export default function Login() {
  const t = useTheme();
  const { t: tr, i18n } = useTranslation();
  const { signInOwner, signInLive } = useSession();
  const [mode, setMode] = useState<'password' | 'code'>('password');
  const [email, setEmail] = useState(apiConfigured ? '' : 'anna@example.com');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [codeSent, setCodeSent] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const afterSignIn = () => router.replace({ pathname: '/device-check', params: { onboarding: '1' } });

  const demo = () => {
    signInOwner();
    afterSignIn();
  };

  const live = async () => {
    setError(null);
    setBusy(true);
    try {
      await signInLive(email, password);
      // cukier na blokadzie i widżet od razu (polecenie właściciela 10.10.2026): zgoda na powiadomienia, potem pytanie o pracę bez oszczędzania baterii
      const on = await enableLive(tr, i18n.language).catch(() => false);
      if (on) liveNative?.requestBatteryExemption();
      router.replace('/today');
    } catch (e) {
      const code = e instanceof ApiError ? e.code : 'generic';
      const known = ['invalid_credentials', 'email_not_verified', 'network', 'device_limit_reached', 'rate_limited', 'validation_error'];
      setError(known.includes(code) ? tr(`login.error.${code}`, { url: API_URL }) : tr('login.error.generic', { code }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <TopBar fallback="/" />
      <ScreenTitle sub={tr('login.lead')}>{tr('login.title')}</ScreenTitle>
      {!apiConfigured ? (
        <Notice tone="info" icon={<Info size={20} color={t.scheme === 'dark' ? t.textSoft : '#0a5a4f'} />}>
          {tr('demo.loginNote')}
        </Notice>
      ) : null}
      {!apiConfigured ? (
        <Segmented
          label={tr('login.method')}
          value={mode}
          onChange={setMode}
          options={[
            { value: 'password', label: tr('login.tabPassword') },
            { value: 'code', label: tr('login.tabCode') },
          ]}
        />
      ) : null}
      <Field label={tr('login.email')} value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoComplete="email" textContentType="emailAddress" />

      {mode === 'password' ? (
        <>
          <Field
            label={tr('login.password')}
            value={password}
            onChangeText={setPassword}
            secureTextEntry={!showPassword}
            autoComplete="current-password"
            textContentType="password"
            right={
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tr(showPassword ? 'login.hidePassword' : 'login.showPassword')}
                onPress={() => setShowPassword((s) => !s)}
                style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
              >
                {showPassword ? <EyeOff size={22} color={t.muted} /> : <Eye size={22} color={t.muted} />}
              </Pressable>
            }
          />
          {error ? (
            <Notice tone="danger" icon={<TriangleAlert size={20} color={t.dangerText} />}>
              {error}
            </Notice>
          ) : null}
          <Button
            label={busy ? tr('login.busy') : tr('login.submit')}
            disabled={busy || (apiConfigured && (!email.includes('@') || password.length === 0))}
            onPress={apiConfigured ? () => void live() : demo}
            style={{ marginTop: 8 }}
          />
          <Txt size={15} color={t.muted}>
            {apiConfigured ? tr('login.codeSoon') : tr('login.forgot')}
          </Txt>
        </>
      ) : codeSent ? (
        <>
          <Notice tone="info" icon={<Mail size={20} color={t.scheme === 'dark' ? t.textSoft : '#0a5a4f'} />}>
            {tr('login.codeSent', { email })}
          </Notice>
          <Field
            label={tr('login.code')}
            value={code}
            onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 6))}
            keyboardType="number-pad"
            autoComplete="one-time-code"
            textContentType="oneTimeCode"
            maxLength={6}
            placeholder="••••••"
            big
          />
          <Button label={tr('login.submit')} onPress={demo} disabled={code.length !== 6} />
          <Button label={tr('login.resend')} variant="ghost" size="md" onPress={() => setCode('')} />
        </>
      ) : (
        <>
          <Button label={tr('login.sendCode')} onPress={() => setCodeSent(true)} />
          <Txt size={15} color={t.muted}>
            {tr('login.codeHint')}
          </Txt>
        </>
      )}
      {apiConfigured ? (
        <View style={{ marginTop: 12, gap: 6 }}>
          <Button label={tr('login.demo')} variant="ghost" size="md" onPress={demo} />
          <Txt size={12} color={t.muted} style={{ textAlign: 'center' }}>
            {tr('login.server', { url: API_URL })}
          </Txt>
        </View>
      ) : null}
      <View style={{ marginTop: 8 }}>
        <Txt size={13} color={t.muted} style={{ textAlign: 'center' }}>
          {tr('login.noAccount')}
        </Txt>
      </View>
    </Screen>
  );
}
