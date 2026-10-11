import { useCallback, useState } from 'react';
import { Switch, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import Constants from 'expo-constants';
import { useTranslation } from 'react-i18next';
import { API_URL } from '@/api/client';
import { chosenLanguage, LANGUAGES } from '@/i18n';
import { useAppearance, type Appearance } from '@/state/appearance';
import { useSession } from '@/state/session';
import { ListRow, Segmented, Txt } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';

export function SwitchRow({ title, hint, value, onChange, first, disabled }: { title: string; hint?: string; value: boolean; onChange: (v: boolean) => void; first?: boolean; disabled?: boolean }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, paddingVertical: 8, borderTopWidth: first ? 0 : 1, borderTopColor: t.divider }}>
      <View style={{ flex: 1 }}>
        <Txt size={16} weight="bold">
          {title}
        </Txt>
        {hint ? (
          <Txt size={13} color={t.muted}>
            {hint}
          </Txt>
        ) : null}
      </View>
      <Switch
        accessibilityLabel={title}
        value={value}
        disabled={disabled}
        onValueChange={onChange}
        trackColor={{ false: t.borderStrong, true: t.primary }}
        thumbColor="#ffffff"
      />
    </View>
  );
}

/** „Język ›” w Ustawieniach: bieżący język (albo „jak telefon”), dotknięcie otwiera ekran Język */
export function LanguageSetting({ title }: { title: string }) {
  const { t, i18n } = useTranslation();
  const [choice, setChoice] = useState(() => chosenLanguage());
  useFocusEffect(useCallback(() => setChoice(chosenLanguage()), []));
  const name = LANGUAGES.find((l) => l.code === i18n.language)?.label ?? i18n.language;
  return <ListRow first title={title} subtitle={choice ? name : t('language.phoneShort', { name })} onPress={() => router.push('/language')} />;
}

export function AppearancePicker() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const { appearance, setAppearance } = useAppearance();
  return (
    <View style={{ gap: 10, paddingVertical: 10, borderTopWidth: 1, borderTopColor: t.divider }}>
      <Txt size={16} weight="bold">
        {tr('settings.appearance')}
      </Txt>
      <Segmented<Appearance>
        label={tr('settings.appearance')}
        value={appearance}
        onChange={setAppearance}
        options={[
          { value: 'light', label: tr('settings.light') },
          { value: 'dark', label: tr('settings.dark') },
          { value: 'system', label: tr('settings.system') },
        ]}
      />
    </View>
  );
}

export function VersionLine() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const { source } = useSession();
  return (
    <Txt size={13} color={t.muted} style={{ textAlign: 'center' }}>
      {source === 'live'
        ? tr('settings.versionLive', { v: Constants.expoConfig?.version ?? '0.1.0', server: API_URL })
        : tr('settings.version', { v: Constants.expoConfig?.version ?? '0.1.0' })}
    </Txt>
  );
}
