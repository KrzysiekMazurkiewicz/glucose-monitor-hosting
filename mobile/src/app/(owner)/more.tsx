import { Linking, Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { BellRing, ChartColumn, ExternalLink, FileText, Globe, GraduationCap, IdCard, SlidersHorizontal, Smartphone, Users } from 'lucide-react-native';
import { usePeople } from '@/data/hooks';
import { useFormat } from '@/i18n/format';
import { Screen, ScreenTitle } from '@/ui/layout';
import { Button, Card, Chip, ListRow, SectionLabel, Txt } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';

/** E20 Więcej. Plany tylko jako tekst – w aplikacji nie ma zakupów ani linków do płatności (Apple 3.1.3(f), Google Play). */
export default function More() {
  const t = useTheme();
  const { t: tr, date } = useFormat();
  const people = usePeople().data ?? [];
  const soon = (v: string) => <Chip label={v} bg={t.surface2} fg={t.muted} style={{ alignSelf: 'center' }} />;
  return (
    <Screen edges={['top']}>
      <ScreenTitle>{tr('more.title')}</ScreenTitle>
      <SectionLabel>{tr('more.care')}</SectionLabel>
      <Card style={{ paddingVertical: 2 }}>
        <ListRow first title={tr('more.alarmSettings')} icon={<BellRing size={22} color={t.primary} />} onPress={() => router.push('/alarm-settings')} />
        <ListRow title={tr('more.recipients')} icon={<Users size={22} color={t.primary} />} onPress={() => router.push('/recipients')} />
        <ListRow title={tr('more.ice')} icon={<IdCard size={22} color={t.primary} />} onPress={() => router.push('/ice')} />
        <ListRow title={tr('more.school')} icon={<GraduationCap size={22} color={t.primary} />} onPress={() => router.push('/school')} />
        <ListRow muted title={tr('more.modes')} icon={<SlidersHorizontal size={22} color={t.muted} />} right={soon('v1.1')} />
      </Card>
      <SectionLabel>{tr('more.health')}</SectionLabel>
      <Card style={{ paddingVertical: 2 }}>
        <ListRow first title={tr('more.journal')} icon={<FileText size={22} color={t.primary} />} onPress={() => router.push('/journal')} />
        <ListRow title={tr('more.report')} icon={<ChartColumn size={22} color={t.primary} />} onPress={() => router.push('/report')} />
      </Card>
      <SectionLabel>{tr('more.account')}</SectionLabel>
      <Card style={{ paddingVertical: 2 }}>
        <ListRow first title={tr('more.thisPhone')} icon={<Smartphone size={22} color={t.primary} />} onPress={() => router.push('/device-check')} />
        <ListRow title={tr('more.settings')} icon={<Globe size={22} color={t.primary} />} onPress={() => router.push('/settings')} />
        {people.some((p) => p.plan) ? (
          <View style={{ borderTopWidth: 1, borderTopColor: t.divider, paddingVertical: 12, gap: 2 }}>
            <Txt size={15} weight="bold">
              {tr('more.plans')}
            </Txt>
            {people.map((p) =>
              p.plan ? (
                <Txt key={p.id} size={14} color={t.muted}>
                  {tr('more.planLine', { person: p.name, plan: p.plan.name, date: date(p.plan.until) })}
                </Txt>
              ) : null,
            )}
          </View>
        ) : null}
      </Card>
      <Button
        label={tr('more.fullPanel')}
        variant="secondary"
        size="md"
        icon={<ExternalLink size={18} color={t.primary} />}
        onPress={() => void Linking.openURL('https://app.glucarehub.com/dashboard')}
        style={{ marginTop: 4 }}
      />
      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 18 }}>
        {[
          { label: tr('more.help'), url: 'mailto:support@glucarehub.com' },
          { label: tr('welcome.terms'), url: 'https://glucarehub.com/terms' },
          { label: tr('welcome.privacy'), url: 'https://glucarehub.com/privacy' },
        ].map((l) => (
          <Pressable key={l.url} accessibilityRole="link" onPress={() => void Linking.openURL(l.url)} style={{ padding: 8 }}>
            <Txt size={14} weight="semibold" color={t.primary}>
              {l.label}
            </Txt>
          </Pressable>
        ))}
      </View>
    </Screen>
  );
}
