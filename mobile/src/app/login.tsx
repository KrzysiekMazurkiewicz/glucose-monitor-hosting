import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { Eye, EyeOff, Info, Mail } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { useSession } from '@/state/session';
import { Field } from '@/ui/field';
import { Screen, ScreenTitle, TopBar } from '@/ui/layout';
import { Button, Notice, Segmented, Txt } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';

/** E02 Logowanie: hasło albo 6-cyfrowy kod z e-maila (link z e-maila otwiera panel WWW, więc w aplikacji kod). */
export default function Login() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const { signInOwner } = useSession();
  const [mode, setMode] = useState<'password' | 'code'>('password');
  const [email, setEmail] = useState('anna@example.com');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [codeSent, setCodeSent] = useState(false);
  const [code, setCode] = useState('');

  const signIn = () => {
    signInOwner();
    router.replace({ pathname: '/device-check', params: { onboarding: '1' } });
  };

  return (
    <Screen>
      <TopBar fallback="/" />
      <ScreenTitle sub={tr('login.lead')}>{tr('login.title')}</ScreenTitle>
      <Notice tone="info" icon={<Info size={20} color={t.scheme === 'dark' ? t.textSoft : '#0a5a4f'} />}>
        {tr('demo.loginNote')}
      </Notice>
      <Segmented
        label={tr('login.method')}
        value={mode}
        onChange={setMode}
        options={[
          { value: 'password', label: tr('login.tabPassword') },
          { value: 'code', label: tr('login.tabCode') },
        ]}
      />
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
          <Button label={tr('login.submit')} onPress={signIn} style={{ marginTop: 8 }} />
          <Txt size={15} color={t.muted}>
            {tr('login.forgot')}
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
          <Button label={tr('login.submit')} onPress={signIn} disabled={code.length !== 6} />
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
      <View style={{ marginTop: 16 }}>
        <Txt size={13} color={t.muted} style={{ textAlign: 'center' }}>
          {tr('login.noAccount')}
        </Txt>
      </View>
    </Screen>
  );
}
