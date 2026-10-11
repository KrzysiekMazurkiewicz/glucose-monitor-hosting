import { Linking, Pressable, View } from 'react-native';
import { Redirect, router } from 'expo-router';
import { Droplet, Globe, QrCode, TriangleAlert } from 'lucide-react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import { useTranslation } from 'react-i18next';
import { LANGUAGES } from '@/i18n';
import { useSession } from '@/state/session';
import { Screen } from '@/ui/layout';
import { Button, Card, Chip, Notice, Txt } from '@/ui/primitives';
import { radius, useTheme } from '@/ui/theme';

/** E01 Powitanie: konto właściciela albo kod od rodziny (opiekun). Bez zakładania konta i bez cennika. Język można zmienić już tutaj, przed zalogowaniem. */
export default function Welcome() {
  const t = useTheme();
  const { t: tr, i18n } = useTranslation();
  const language = LANGUAGES.find((l) => l.code === i18n.language)?.label ?? i18n.language;
  const { mode, ready, sessionLost } = useSession();
  if (!ready) return null;
  if (mode === 'owner') return <Redirect href="/today" />;
  if (mode === 'caregiver') return <Redirect href="/caregiver" />;
  return (
    <Screen contentStyle={{ flexGrow: 1, paddingTop: 40 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ width: 48, height: 48, borderRadius: 14, backgroundColor: '#0e6b5e', alignItems: 'center', justifyContent: 'center' }}>
          <Droplet size={26} color="#ffffff" />
        </View>
        <Txt size={22} weight="extrabold">
          GlucareHub
        </Txt>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${tr('language.title')}: ${language}`}
          onPress={() => router.push('/language')}
          style={({ pressed }) => ({ marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 48, paddingHorizontal: 10, borderRadius: radius.sm, opacity: pressed ? 0.6 : 1 })}
        >
          <Globe size={18} color={t.primary} />
          <Txt size={15} weight="semibold" color={t.primary}>
            {language}
          </Txt>
        </Pressable>
      </View>

      {sessionLost ? (
        <View style={{ marginTop: 20 }}>
          <Notice tone="danger" icon={<TriangleAlert size={20} color={t.dangerText} />}>
            {tr('welcome.sessionLost')}
          </Notice>
        </View>
      ) : null}
      <Txt size={32} weight="extrabold" style={{ lineHeight: 38, marginTop: 28, letterSpacing: -0.5 }} accessibilityRole="header">
        {tr('welcome.title')}
      </Txt>
      <Txt size={17} color={t.muted}>
        {tr('welcome.lead')}
      </Txt>

      <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <Card style={{ marginTop: 16, gap: 8 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Txt size={16} weight="bold">
              Zosia
            </Txt>
            <Txt size={14} color={t.muted}>
              {tr('common.minAgo', { n: 3 })}
            </Txt>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 10 }}>
            <Txt size={44} weight="extrabold" style={{ lineHeight: 50 }}>
              124
            </Txt>
            <Txt size={30} weight="bold" style={{ lineHeight: 44 }}>
              →
            </Txt>
            <Txt size={15} color={t.muted} style={{ marginBottom: 8 }}>
              mg/dl
            </Txt>
            <View style={{ marginLeft: 'auto', marginBottom: 10 }}>
              <Chip label={tr('level.inRange')} bg={t.successSoft} fg={t.success} />
            </View>
          </View>
          <Svg width="100%" height={40} viewBox="0 0 300 40" preserveAspectRatio="none">
            <Rect x={0} y={8} width={300} height={24} fill={t.chartBand} />
            <Path d="M0 26 C 30 24, 50 14, 80 16 S 140 30, 170 26 S 230 10, 260 14 S 290 20, 300 19" fill="none" stroke={t.primary} strokeWidth={2.5} strokeLinecap="round" />
          </Svg>
        </Card>
      </View>

      <View style={{ marginTop: 'auto', gap: 12, paddingTop: 24 }}>
        <Button label={tr('welcome.haveAccount')} onPress={() => router.push('/login')} />
        <Button label={tr('welcome.haveCode')} variant="secondary" icon={<QrCode size={20} color={t.primary} />} onPress={() => router.push('/pair')} />
        <Txt size={13} color={t.muted} style={{ textAlign: 'center', marginTop: 8 }}>
          {`${tr('welcome.forUsers')} ${tr('common.medNotice')}`}
        </Txt>
        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 20 }}>
          <Pressable accessibilityRole="link" onPress={() => void Linking.openURL('https://glucarehub.com/terms')} style={{ padding: 8, borderRadius: radius.sm }}>
            <Txt size={14} weight="semibold" color={t.primary}>
              {tr('welcome.terms')}
            </Txt>
          </Pressable>
          <Pressable accessibilityRole="link" onPress={() => void Linking.openURL('https://glucarehub.com/privacy')} style={{ padding: 8, borderRadius: radius.sm }}>
            <Txt size={14} weight="semibold" color={t.primary}>
              {tr('welcome.privacy')}
            </Txt>
          </Pressable>
        </View>
      </View>
    </Screen>
  );
}
