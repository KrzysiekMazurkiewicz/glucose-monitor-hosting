import type { ReactNode } from 'react';
import { Pressable, Text, View, type PressableProps, type StyleProp, type TextProps, type TextStyle, type ViewStyle } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import { font, radius, useTheme, type FontWeight } from './theme';

type TxtProps = TextProps & { size?: number; weight?: FontWeight; color?: string; style?: StyleProp<TextStyle> };

/** text in the brand font; weight picks the font file (Android does not synthesise weights of custom fonts) */
export function Txt({ size = 16, weight = 'regular', color, style, ...rest }: TxtProps) {
  const t = useTheme();
  return (
    <Text
      {...rest}
      style={[{ fontFamily: font[weight], fontSize: size, lineHeight: Math.round(size * 1.4), color: color ?? t.text }, style]}
    />
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  return (
    <View style={[{ backgroundColor: t.surface, borderColor: t.border, borderWidth: 1, borderRadius: radius.xl, padding: 16 }, style]}>
      {children}
    </View>
  );
}

type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost' | 'onAlarm' | 'onAlarmOutline';

export function Button({
  label,
  onPress,
  variant = 'primary',
  size = 'lg',
  icon,
  style,
  accessibilityLabel,
  disabled,
}: {
  label: string;
  onPress?: PressableProps['onPress'];
  variant?: ButtonVariant;
  size?: 'xl' | 'lg' | 'md' | 'sm';
  icon?: ReactNode;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
  disabled?: boolean;
}) {
  const t = useTheme();
  const height = { xl: 64, lg: 56, md: 48, sm: 40 }[size];
  const fontSize = { xl: 20, lg: 17, md: 16, sm: 14 }[size];
  const palette: Record<ButtonVariant, { bg: string; fg: string; border?: string; pressed: string }> = {
    primary: { bg: t.primary, fg: t.onPrimary, pressed: t.primaryPressed },
    secondary: { bg: t.surface, fg: t.primary, border: t.primary, pressed: t.primarySoft },
    danger: { bg: t.danger, fg: t.scheme === 'dark' ? '#3d1820' : '#ffffff', pressed: t.dangerText },
    ghost: { bg: 'transparent', fg: t.primary, pressed: t.primarySoft },
    onAlarm: { bg: '#ffffff', fg: t.alarm, pressed: '#fde8e8' },
    onAlarmOutline: { bg: 'transparent', fg: '#ffffff', border: 'rgba(255,255,255,0.85)', pressed: 'rgba(255,255,255,0.15)' },
  };
  const p = palette[variant];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        {
          minHeight: height,
          borderRadius: size === 'xl' ? radius.lg : radius.md + 2,
          backgroundColor: pressed ? p.pressed : p.bg,
          borderWidth: p.border ? 1.5 : 0,
          borderColor: p.border,
          paddingHorizontal: 16,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          opacity: disabled ? 0.5 : 1,
        },
        style,
      ]}
    >
      {icon}
      <Txt size={fontSize} weight={size === 'xl' ? 'extrabold' : 'bold'} color={p.fg} style={{ textAlign: 'center' }}>
        {label}
      </Txt>
    </Pressable>
  );
}

export function Chip({ label, bg, fg, style }: { label: string; bg: string; fg: string; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ backgroundColor: bg, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 5, alignSelf: 'flex-start' }, style]}>
      <Txt size={12} weight="extrabold" color={fg} style={{ letterSpacing: 0.5 }}>
        {label}
      </Txt>
    </View>
  );
}

export function SectionLabel({ children }: { children: string }) {
  const t = useTheme();
  return (
    <Txt size={13} weight="extrabold" color={t.muted} style={{ letterSpacing: 1, marginTop: 8, marginHorizontal: 4 }} accessibilityRole="header">
      {children}
    </Txt>
  );
}

export function ListRow({
  title,
  subtitle,
  icon,
  right,
  onPress,
  first,
  muted,
}: {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  right?: ReactNode;
  onPress?: () => void;
  first?: boolean;
  muted?: boolean;
}) {
  const t = useTheme();
  const body = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 8, borderTopWidth: first ? 0 : 1, borderTopColor: t.divider }}>
      {icon}
      <View style={{ flex: 1 }}>
        <Txt size={16} weight={muted ? 'semibold' : 'bold'} color={muted ? t.muted : t.text}>
          {title}
        </Txt>
        {subtitle ? (
          <Txt size={13} color={t.muted}>
            {subtitle}
          </Txt>
        ) : null}
      </View>
      {right ?? (onPress ? <ChevronRight size={18} color={t.muted} /> : null)}
    </View>
  );
  if (!onPress) return body;
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}>
      {body}
    </Pressable>
  );
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  const t = useTheme();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: 'row', gap: 4, backgroundColor: t.surface2, borderRadius: radius.md, padding: 4 }}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="radio"
            accessibilityState={{ selected: on }}
            onPress={() => onChange(o.value)}
            style={{
              flex: 1,
              minHeight: 40,
              borderRadius: radius.sm + 1,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: on ? t.surface : 'transparent',
              elevation: on ? 1 : 0,
            }}
          >
            <Txt size={14} weight={on ? 'extrabold' : 'semibold'} color={on ? t.text : t.muted}>
              {o.label}
            </Txt>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Notice({ tone, icon, children }: { tone: 'info' | 'danger' | 'warning'; icon?: ReactNode; children: string }) {
  const t = useTheme();
  const c = {
    info: { bg: t.primarySoft, fg: t.scheme === 'dark' ? t.textSoft : '#0a5a4f' },
    danger: { bg: t.dangerSoft, fg: t.dangerText },
    warning: { bg: t.warningSoft, fg: t.warning },
  }[tone];
  return (
    <View accessibilityRole="alert" style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start', backgroundColor: c.bg, borderRadius: radius.md, padding: 12 }}>
      {icon}
      <Txt size={15} color={c.fg} style={{ flex: 1 }}>
        {children}
      </Txt>
    </View>
  );
}
