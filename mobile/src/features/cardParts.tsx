import type { ReactNode } from 'react';
import { Linking, Pressable, Share, View } from 'react-native';
import { Phone } from 'lucide-react-native';
import { ApiError } from '@/api/client';
import { useFormat } from '@/i18n/format';
import { Button, Card, Notice, SectionLabel, Segmented, Txt } from '@/ui/primitives';
import { Qr } from '@/ui/qr';
import { radius, useTheme } from '@/ui/theme';

/* Części ekranów Karta ICE i Pakiet szkolny (E17): wybór osoby, bloki tekstu, telefony z przyciskiem „Zadzwoń”, link z kodem QR. */

/** osoba na ekranie: wybrana albo pierwsza */
export function pick<T extends { subscriptionId: string }>(items: T[], chosen: string | null): T | undefined {
  return items.find((i) => i.subscriptionId === chosen) ?? items[0];
}

/** przełącznik osób – tylko przy kilku */
export function PersonPicker<T extends { subscriptionId: string }>({ items, value, onChange, nameOf, label }: { items: T[]; value: string | undefined; onChange: (id: string) => void; nameOf: (i: T) => string; label: string }) {
  if (items.length < 2) return null;
  return <Segmented label={label} options={items.map((i) => ({ value: i.subscriptionId, label: nameOf(i) }))} value={value ?? ''} onChange={onChange} />;
}

/** nagłówek i tekst; pusty tekst = nic */
export function InfoBlock({ title, text }: { title: string; text: string | null | undefined }) {
  const t = useTheme();
  if (!text?.trim()) return null;
  return (
    <View style={{ gap: 2 }}>
      <Txt size={14} weight="bold" color={t.muted}>
        {title}
      </Txt>
      <Txt size={16}>{text}</Txt>
    </View>
  );
}

export function PhoneRow({ name, sub, phone, first }: { name: string; sub?: string; phone: string; first?: boolean }) {
  const t = useTheme();
  const { t: tr } = useFormat();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, borderTopWidth: first ? 0 : 1, borderTopColor: t.divider }}>
      <View style={{ flex: 1 }}>
        <Txt size={16} weight="bold">
          {name}
        </Txt>
        <Txt size={14} color={t.muted}>
          {[sub, phone].filter(Boolean).join(' · ')}
        </Txt>
      </View>
      {phone ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tr('cards.call', { who: name })}
          onPress={() => void Linking.openURL(`tel:${phone}`)}
          style={({ pressed }) => ({ width: 48, height: 48, borderRadius: radius.md, backgroundColor: pressed ? t.primarySoft : t.surface2, alignItems: 'center', justifyContent: 'center' })}
        >
          <Phone size={22} color={t.primary} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** link z kodem QR do pokazania na ekranie; „Udostępnij” (SMS, komunikator, kopiowanie) i „Otwórz”; `children` – dalsze akcje (druk, nowy link, wyłączenie) */
export function LinkCard({ title, hint, url, qrLabel, lines, children }: { title: string; hint: string; url: string; qrLabel: string; lines: string[]; children?: ReactNode }) {
  const t = useTheme();
  const { t: tr } = useFormat();
  return (
    <>
      <SectionLabel>{title}</SectionLabel>
      <Card style={{ gap: 12 }}>
        <Txt size={14} color={t.muted}>
          {hint}
        </Txt>
        <Qr text={url} label={qrLabel} />
        <Txt size={13} color={t.muted} selectable style={{ textAlign: 'center' }}>
          {url}
        </Txt>
        {lines.map((l) => (
          <Txt key={l} size={14} color={t.muted} style={{ textAlign: 'center' }}>
            {l}
          </Txt>
        ))}
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Button label={tr('cards.share')} variant="secondary" size="md" style={{ flex: 1 }} onPress={() => void Share.share({ message: url })} />
          <Button label={tr('cards.open')} variant="secondary" size="md" style={{ flex: 1 }} onPress={() => void Linking.openURL(url)} />
        </View>
        {children}
      </Card>
    </>
  );
}

/** wczytywanie, błąd albo brak w planie (403 screen_not_entitled) – jedna linia zamiast ekranu */
export function LoadState({ loading, error, noPlan }: { loading: boolean; error: unknown; noPlan: string }) {
  const t = useTheme();
  const { t: tr } = useFormat();
  if (loading) {
    return (
      <Txt size={15} color={t.muted} style={{ marginHorizontal: 4 }}>
        {tr('cards.loading')}
      </Txt>
    );
  }
  if (!error) return null;
  const code = error instanceof ApiError ? error.code : 'error';
  return <Notice tone={code === 'screen_not_entitled' ? 'info' : 'warning'}>{code === 'screen_not_entitled' ? noPlan : tr('cards.failed', { code })}</Notice>;
}
