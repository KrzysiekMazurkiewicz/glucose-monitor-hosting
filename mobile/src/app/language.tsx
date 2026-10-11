import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react-native';
import { api, ApiError } from '@/api/client';
import type { CaregiverMeDto } from '@/api/dto';
import { chooseLanguage, chosenLanguage, LANGUAGES, phoneLanguage, type Language } from '@/i18n';
import { useFormat } from '@/i18n/format';
import { useSession } from '@/state/session';
import { Screen, ScreenTitle, TopBar } from '@/ui/layout';
import { Card, Notice, Txt } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';

/**
 * Język aplikacji (polecenie właściciela 11.10.2026: „wszystkie języki i przełączanie – profesjonalnie, jak w profesjonalnych aplikacjach”): „Język
 * telefonu” albo jeden z języków (nazwa własna i nazwa w bieżącym języku), zmiana od razu i zapamiętana; na Androidzie 13+ to ten sam wybór co
 * Ustawienia › Aplikacje › GlucareHub › Język. Telefon opiekuna dostaje w tym języku także swoje alarmy (PATCH /v1/care/me, jak dotąd w Ustawieniach).
 * Otwierany z Ustawień i z ekranu powitalnego (przed zalogowaniem – wtedy bez uwag o alarmach).
 */
export default function LanguageScreen() {
  const t = useTheme();
  const { t: tr } = useFormat();
  const qc = useQueryClient();
  const { source, mode } = useSession();
  const [choice, setChoice] = useState<Language | null>(() => chosenLanguage());
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const phone = LANGUAGES.find((l) => l.code === phoneLanguage());
  const caregiverLive = source === 'live' && mode === 'caregiver';
  const signedIn = mode !== 'none';

  const pick = async (next: Language | null) => {
    if (busy) return;
    setChoice(next);
    setNote(null);
    setBusy(true);
    try {
      const language = await chooseLanguage(next);
      if (caregiverLive) {
        try {
          qc.setQueryData(['live', 'care-me'], await api<CaregiverMeDto>('PATCH', '/v1/care/me', { locale: language }));
        } catch (e) {
          setNote(tr('language.alarmsNotSaved', { code: e instanceof ApiError ? e.code : 'error' }));
        }
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <TopBar title={signedIn ? tr('settings.title') : undefined} fallback={mode === 'caregiver' ? '/caregiver/settings' : signedIn ? '/settings' : '/'} />
      <ScreenTitle sub={tr('language.lead')}>{tr('language.title')}</ScreenTitle>
      <Card style={{ paddingVertical: 2 }}>
        <View accessibilityRole="radiogroup" accessibilityLabel={tr('language.title')}>
          <LanguageRow
            first
            title={tr('language.phone')}
            sub={phone ? tr('language.phoneSub', { name: phone.label }) : tr('language.phoneOther')}
            selected={choice === null}
            onPress={() => void pick(null)}
          />
          {LANGUAGES.map((l) => {
            const name = tr(`language.names.${l.code}`);
            // pod nazwą własną nazwa w bieżącym języku – bez powtórzenia przy języku, którym aplikacja właśnie mówi („Deutsch / Deutsch”)
            const sub = name.toLowerCase() === l.label.toLowerCase() ? undefined : name;
            return <LanguageRow key={l.code} lang={l.code} title={l.label} sub={sub} selected={choice === l.code} onPress={() => void pick(l.code)} />;
          })}
        </View>
      </Card>
      {note ? <Notice tone="warning">{note}</Notice> : null}
      <Txt size={14} color={t.muted}>
        {tr('language.systemHint')}
      </Txt>
      {signedIn ? (
        <Txt size={14} color={t.muted}>
          {caregiverLive ? tr('language.caregiverAlarms') : tr('language.ownerAlarms')}
        </Txt>
      ) : null}
    </Screen>
  );
}

/** wiersz wyboru: nazwa języka (w nim samym, z `lang` dla czytnika ekranu), pod nią nazwa w bieżącym języku, znacznik przy wybranym */
function LanguageRow({ title, sub, selected, onPress, first, lang }: { title: string; sub?: string; selected: boolean; onPress: () => void; first?: boolean; lang?: string }) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      accessibilityLabel={sub ? `${title}, ${sub}` : title}
      accessibilityLanguage={lang}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        minHeight: 64,
        paddingVertical: 10,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: t.divider,
        backgroundColor: pressed ? t.surface2 : 'transparent',
      })}
    >
      <View style={{ flex: 1 }}>
        <Txt size={17} weight="bold">
          {title}
        </Txt>
        {sub ? (
          <Txt size={14} color={t.muted}>
            {sub}
          </Txt>
        ) : null}
      </View>
      {selected ? <Check size={24} color={t.primary} /> : null}
    </Pressable>
  );
}
