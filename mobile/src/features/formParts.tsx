import { useEffect, useRef, type ReactNode } from 'react';
import { Alert, Pressable, Switch, View } from 'react-native';
import { useNavigation } from 'expo-router';
import { Trash2 } from 'lucide-react-native';
import { Card, SectionLabel, Txt } from '@/ui/primitives';
import { useFormat } from '@/i18n/format';
import { radius, useTheme } from '@/ui/theme';

/* Części formularzy kart (Karta ICE, Pakiet szkolny): grupa pól, przełącznik „widoczne po linku”, wybór jednej z kilku opcji, usuwanie wiersza. */

/** grupa pól pod nagłówkiem sekcji */
export function FormGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <SectionLabel>{title}</SectionLabel>
      <Card style={{ gap: 14 }}>{children}</Card>
    </>
  );
}

/** „pokazuj na karcie publicznej” pod grupą pól; `what` – nazwa grupy dla czytnika ekranu */
export function PublicSwitch({ label, what, value, onChange }: { label: string; what: string; value: boolean; onChange: (v: boolean) => void }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, borderTopWidth: 1, borderTopColor: t.divider, paddingTop: 6 }}>
      <Txt size={14} color={value ? t.text : t.muted} style={{ flex: 1 }}>
        {label}
      </Txt>
      <Switch accessibilityLabel={`${label}: ${what}`} value={value} onValueChange={onChange} trackColor={{ false: t.borderStrong, true: t.primary }} thumbColor="#ffffff" />
    </View>
  );
}

/** jedna z kilku opcji jako przyciski w wierszu (zawijane) */
export function Choice<T extends string | number>({ label, options, value, onChange }: { label: string; options: { value: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  const t = useTheme();
  return (
    <View style={{ gap: 8 }}>
      <Txt size={15} weight="semibold">
        {label}
      </Txt>
      <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {options.map((o) => {
          const on = o.value === value;
          return (
            <Pressable
              key={String(o.value)}
              accessibilityRole="radio"
              accessibilityState={{ selected: on }}
              accessibilityLabel={`${label}: ${o.label}`}
              onPress={() => onChange(o.value)}
              style={({ pressed }) => ({
                minHeight: 44,
                paddingHorizontal: 14,
                borderRadius: radius.md,
                borderWidth: on ? 2 : 1,
                borderColor: on ? t.primary : t.borderStrong,
                backgroundColor: on ? t.primarySoft : pressed ? t.surface2 : t.surface,
                alignItems: 'center',
                justifyContent: 'center',
              })}
            >
              <Txt size={15} weight={on ? 'extrabold' : 'semibold'} color={on ? t.text : t.muted}>
                {o.label}
              </Txt>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** wybór z opisem (np. co widzi nauczycielka): tytuł, podpowiedź, zaznaczenie ramką */
export function OptionCard({ title, hint, selected, onPress }: { title: string; hint: string; selected: boolean; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      accessibilityLabel={`${title}. ${hint}`}
      onPress={onPress}
      style={({ pressed }) => ({
        borderRadius: radius.lg,
        borderWidth: 2,
        borderColor: selected ? t.primary : t.borderStrong,
        backgroundColor: selected ? t.primarySoft : pressed ? t.surface2 : t.surface,
        padding: 14,
        gap: 2,
      })}
    >
      <Txt size={16} weight="bold">
        {title}
      </Txt>
      <Txt size={14} color={t.muted}>
        {hint}
      </Txt>
    </Pressable>
  );
}

/** usuń wiersz (kontakt, telefon) */
export function RemoveButton({ label, onPress }: { label: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => ({ width: 48, height: 48, borderRadius: radius.md, borderWidth: 1, borderColor: t.borderStrong, backgroundColor: pressed ? t.surface2 : t.surface, alignItems: 'center', justifyContent: 'center' })}
    >
      <Trash2 size={20} color={t.muted} />
    </Pressable>
  );
}

/**
 * Wyjście z edycji z niezapisanymi zmianami (strzałka, gest, przycisk Wstecz) pyta, czy porzucić zmiany. Zwraca `allow()`: wywołane tuż przed
 * przejściem po udanym zapisie, żeby pytanie nie wyskoczyło.
 */
export function useLeaveGuard(dirty: boolean): { allow: () => void } {
  const navigation = useNavigation();
  const { t: tr } = useFormat();
  const state = useRef({ dirty, allowed: false });
  useEffect(() => {
    state.current.dirty = dirty;
  }, [dirty]);
  useEffect(
    () =>
      navigation.addListener('beforeRemove', (e) => {
        if (!state.current.dirty || state.current.allowed) return;
        e.preventDefault();
        Alert.alert(tr('cards.leaveH'), tr('cards.leaveP'), [
          { text: tr('cards.stay'), style: 'cancel' },
          { text: tr('cards.leave'), style: 'destructive', onPress: () => navigation.dispatch(e.data.action) },
        ]);
      }),
    [navigation, tr],
  );
  return { allow: () => { state.current.allowed = true; } };
}
