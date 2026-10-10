import { Tabs } from 'expo-router';
import { Bell, CalendarDays, Droplet, Ellipsis, SlidersHorizontal } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { useActiveAlarm } from '@/data/hooks';
import { useSession } from '@/state/session';
import { font, useTheme } from '@/ui/theme';

/** bottom tabs of both modes: owner (Dziś · Alarmy · Dyżury · Więcej) and caregiver (… · Ustawienia) */
export function AppTabs({ caregiver }: { caregiver?: boolean }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const { alarm, source } = useSession();
  const active = useActiveAlarm().data;
  const badge = source === 'live' ? !!active && !active.ackedBy : alarm === 'open';
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: t.primary,
        tabBarInactiveTintColor: t.muted,
        tabBarStyle: { backgroundColor: t.surface, borderTopColor: t.border },
        tabBarLabelStyle: { fontFamily: font.bold, fontSize: 12 },
        sceneStyle: { backgroundColor: t.background },
      }}
    >
      <Tabs.Screen
        name={caregiver ? 'index' : 'today'}
        options={{ title: tr('tabs.today'), tabBarIcon: ({ color, size }) => <Droplet color={color} size={size} /> }}
      />
      <Tabs.Screen
        name="alerts"
        options={{
          title: tr('tabs.alerts'),
          tabBarIcon: ({ color, size }) => <Bell color={color} size={size} />,
          tabBarBadge: badge ? 1 : undefined,
          tabBarBadgeStyle: { backgroundColor: t.alarm, color: '#ffffff', fontFamily: font.extrabold },
        }}
      />
      <Tabs.Screen name="shifts" options={{ title: tr('tabs.shifts'), tabBarIcon: ({ color, size }) => <CalendarDays color={color} size={size} /> }} />
      {caregiver ? (
        <Tabs.Screen name="settings" options={{ title: tr('tabs.settings'), tabBarIcon: ({ color, size }) => <SlidersHorizontal color={color} size={size} /> }} />
      ) : (
        <Tabs.Screen name="more" options={{ title: tr('tabs.more'), tabBarIcon: ({ color, size }) => <Ellipsis color={color} size={size} /> }} />
      )}
    </Tabs>
  );
}
