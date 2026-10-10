import { useEffect, useState, type ReactNode } from 'react';
import { Dimensions, Keyboard, Modal, Pressable, ScrollView, View, type StyleProp, type ViewStyle } from 'react-native';
import { SafeAreaView, type Edge } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { ArrowLeft } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { Txt } from './primitives';
import { radius, useTheme } from './theme';

export function Screen({
  children,
  scroll = true,
  edges = ['top', 'bottom'],
  background,
  contentStyle,
}: {
  children: ReactNode;
  scroll?: boolean;
  edges?: Edge[];
  background?: string;
  contentStyle?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  const inner = [{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 24, gap: 12 }, contentStyle];
  return (
    <SafeAreaView edges={edges} style={{ flex: 1, backgroundColor: background ?? t.background }}>
      {scroll ? (
        <ScrollView contentContainerStyle={inner} keyboardShouldPersistTaps="handled">
          {children}
        </ScrollView>
      ) : (
        <View style={[{ flex: 1 }, inner]}>{children}</View>
      )}
    </SafeAreaView>
  );
}

/** back arrow + optional title; the arrow goes back, or to `fallback` when there is no history */
export function TopBar({ title, right, fallback = '/' }: { title?: string; right?: ReactNode; fallback?: string }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48, marginHorizontal: -10 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={tr('common.back')}
        onPress={() => (router.canGoBack() ? router.back() : router.replace(fallback as never))}
        style={({ pressed }) => ({ width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 12, opacity: pressed ? 0.5 : 1 })}
      >
        <ArrowLeft size={24} color={t.text} />
      </Pressable>
      <View style={{ flex: 1 }}>
        {title ? (
          <Txt size={16} weight="bold" color={t.muted}>
            {title}
          </Txt>
        ) : null}
      </View>
      {right}
    </View>
  );
}

export function ScreenTitle({ children, sub }: { children: string; sub?: string }) {
  const t = useTheme();
  return (
    <View style={{ marginHorizontal: 4 }}>
      <Txt size={30} weight="extrabold" style={{ lineHeight: 36, letterSpacing: -0.5 }} accessibilityRole="header">
        {children}
      </Txt>
      {sub ? (
        <Txt size={15} color={t.muted} style={{ marginTop: 4 }}>
          {sub}
        </Txt>
      ) : null}
    </View>
  );
}

/**
 * okienko od dołu; z polem tekstowym podnosi się nad klawiaturę (okno Modal na Androidzie nie zmienia rozmiaru, więc klawiatura zasłaniałaby pole –
 * test 0.4.0 na emulatorze, dziennik)
 */
export function BottomSheet({ visible, onClose, title, children }: { visible: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const t = useTheme();
  const [keyboard, setKeyboard] = useState(0);
  useEffect(() => {
    if (!visible) return;
    // od górnej krawędzi klawiatury do dołu ekranu: z paskiem systemu pod klawiaturą (sama wysokość klawiatury go pomija)
    const show = Keyboard.addListener('keyboardDidShow', (e) => setKeyboard(Math.max(e.endCoordinates.height, Dimensions.get('screen').height - e.endCoordinates.screenY)));
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboard(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, [visible]);
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <View style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Pressable accessibilityLabel={title} onPress={onClose} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: t.overlay }} />
        <SafeAreaView edges={['bottom']} style={{ backgroundColor: t.surface, borderTopLeftRadius: radius.xl + 2, borderTopRightRadius: radius.xl + 2, marginBottom: visible ? keyboard : 0 }}>
          <View accessibilityViewIsModal style={{ padding: 20, paddingBottom: 12, gap: 12 }}>
            <Txt size={20} weight="extrabold" accessibilityRole="header">
              {title}
            </Txt>
            {children}
          </View>
        </SafeAreaView>
      </View>
    </Modal>
  );
}
