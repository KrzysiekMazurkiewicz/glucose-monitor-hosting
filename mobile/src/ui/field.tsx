import { forwardRef, type ReactNode } from 'react';
import { TextInput, View, type TextInputProps } from 'react-native';
import { Txt } from './primitives';
import { font, radius, useTheme } from './theme';

/** labelled text field; `right` sits inside the field (e.g. show password); `error` – red frame and the message under the field */
export const Field = forwardRef<TextInput, TextInputProps & { label: string; right?: ReactNode; big?: boolean; error?: string | null }>(function Field(
  { label, right, big, error, style, ...rest },
  ref,
) {
  const t = useTheme();
  return (
    <View style={{ gap: 8 }}>
      <Txt size={15} weight="semibold" nativeID={`label-${label}`}>
        {label}
      </Txt>
      <View style={{ justifyContent: 'center' }}>
        <TextInput
          ref={ref}
          accessibilityLabel={label}
          accessibilityHint={error ?? undefined}
          placeholderTextColor={t.muted}
          {...rest}
          style={[
            {
              minHeight: 52,
              borderRadius: radius.md,
              borderWidth: error ? 2 : 1,
              borderColor: error ? t.danger : t.borderStrong,
              backgroundColor: t.surface,
              paddingHorizontal: 16,
              paddingRight: right ? 52 : 16,
              fontFamily: big ? font.bold : font.regular,
              fontSize: big ? 22 : 17,
              letterSpacing: big ? 4 : 0,
              color: t.text,
            },
            style,
          ]}
        />
        {right ? <View style={{ position: 'absolute', right: 4 }}>{right}</View> : null}
      </View>
      {error ? (
        <Txt size={14} weight="semibold" color={t.dangerText} accessibilityRole="alert">
          {error}
        </Txt>
      ) : null}
    </View>
  );
});
