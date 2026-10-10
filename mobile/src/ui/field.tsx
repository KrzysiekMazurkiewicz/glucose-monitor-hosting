import { forwardRef, type ReactNode } from 'react';
import { TextInput, View, type TextInputProps } from 'react-native';
import { Txt } from './primitives';
import { font, radius, useTheme } from './theme';

/** labelled text field; `right` sits inside the field (e.g. show password) */
export const Field = forwardRef<TextInput, TextInputProps & { label: string; right?: ReactNode; big?: boolean }>(function Field(
  { label, right, big, style, ...rest },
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
          placeholderTextColor={t.muted}
          {...rest}
          style={[
            {
              minHeight: 52,
              borderRadius: radius.md,
              borderWidth: 1,
              borderColor: t.borderStrong,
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
    </View>
  );
});
