import { View } from 'react-native';
import type { IcePublicCardDto } from '@/api/dto';
import { ARROW } from '@/domain/glucose';
import { fmtThreshold } from '@/domain/alertSettings';
import { formatIcePhone, iceHasContent } from '@/domain/ice';
import type { TeacherPreview } from '@/domain/school';
import i18n from '@/i18n';
import { useFormat } from '@/i18n/format';
import { Txt } from '@/ui/primitives';
import { radius, useTheme } from '@/ui/theme';

/*
 * Podglądy jak w panelu WWW: karta ICE tak, jak zobaczy ją obca osoba po linku (projekcja serwera, w JĘZYKU KARTY; telefony bez dzwonienia, jak
 * podgląd w panelu), i widok nauczycielki po linku szkolnym (w porządku / niski z instrukcją rodzica; bez liczby, gdy rodzic ją ukrył).
 */

export function IcePublicView({ v }: { v: IcePublicCardDto }) {
  const t = useTheme();
  const P = (key: string, o: Record<string, string> = {}) => i18n.t(`ice.pub.${key}`, { lng: v.lang, ...o });
  const row = (label: string, value: string | null) =>
    value ? (
      <View key={label} style={{ gap: 2 }}>
        <Txt size={12} weight="bold" color={t.muted} style={{ letterSpacing: 0.6 }}>
          {label.toUpperCase()}
        </Txt>
        <Txt size={16}>{value}</Txt>
      </View>
    ) : null;
  const birth = v.birthDate ? v.birthDate.split('-').reverse().join(v.lang === 'pl' ? '.' : '/') : null;
  return (
    <View style={{ borderRadius: radius.xl, overflow: 'hidden', borderWidth: 1, borderColor: t.borderStrong, backgroundColor: t.surface }}>
      <View style={{ backgroundColor: '#B42A2A', paddingHorizontal: 18, paddingVertical: 14, gap: 2 }}>
        <Txt size={12} weight="bold" color="#ffffff" style={{ letterSpacing: 1.4, opacity: 0.9 }}>
          {P('tag').toUpperCase()}
        </Txt>
        {v.name ? (
          <Txt size={24} weight="extrabold" color="#ffffff">
            {v.name}
          </Txt>
        ) : null}
        {v.diabetesType ? (
          <Txt size={16} weight="semibold" color="#ffffff">
            {`${P('diabetes')}: ${P(`types.${v.diabetesType}`)}`}
          </Txt>
        ) : null}
      </View>
      <View style={{ padding: 16, gap: 14 }}>
        {!iceHasContent(v) ? <Txt color={t.muted}>{P('empty')}</Txt> : null}
        {v.helps ? (
          <View style={{ backgroundColor: t.warningSoft, borderRadius: radius.lg, padding: 14, gap: 4 }}>
            <Txt size={12} weight="bold" style={{ letterSpacing: 0.8 }}>
              {P('helps').toUpperCase()}
            </Txt>
            <Txt size={17}>{v.helps}</Txt>
          </View>
        ) : null}
        {v.contacts.length ? (
          <View style={{ gap: 6 }}>
            <Txt size={12} weight="bold" color={t.muted} style={{ letterSpacing: 0.6 }}>
              {P('contacts').toUpperCase()}
            </Txt>
            {v.contacts.map((c, i) => (
              <View key={`${c.name}${c.phone}${i}`} style={{ borderRadius: radius.lg, borderWidth: 1, borderColor: t.divider, paddingHorizontal: 14, paddingVertical: 10 }}>
                <Txt size={16} weight="bold">
                  {c.relation ? `${c.name} · ${c.relation}` : c.name}
                </Txt>
                <Txt size={16}>{formatIcePhone(c.phone)}</Txt>
              </View>
            ))}
          </View>
        ) : null}
        {row(P('allergies'), v.allergies)}
        {row(P('medications'), v.medications)}
        {row(P('equipment'), v.equipment)}
        {row(P('birth'), birth)}
        {row(P('notes'), v.notes)}
        {v.doctor ? row(P('doctor'), [v.doctor.name, v.doctor.phone ? formatIcePhone(v.doctor.phone) : ''].filter(Boolean).join(' · ')) : null}
        <Txt size={13} color={t.muted}>
          {P('foot')}
        </Txt>
      </View>
    </View>
  );
}

export function TeacherPreviewCard({ p, now }: { p: TeacherPreview; now: number }) {
  const t = useTheme();
  const { t: tr, ago, locale } = useFormat();
  const low = p.status === 'low';
  const bg = low ? t.dangerSoft : t.successSoft;
  const fg = low ? t.dangerText : t.success;
  const value = p.value !== null ? `${fmtThreshold({ unit: 'mgdl' }, p.value, p.units, locale)} ${ARROW[p.direction]}` : null;
  return (
    <View accessibilityRole="summary" style={{ backgroundColor: bg, borderRadius: radius.xl, padding: 16, gap: 6, alignItems: 'center' }}>
      <Txt size={14} weight="semibold" color={fg}>
        {p.className ? `${p.childName} · ${p.className}` : p.childName}
      </Txt>
      {value ? (
        <Txt size={32} weight="extrabold" color={fg}>
          {value}
        </Txt>
      ) : (
        <Txt size={18} weight="bold" color={fg}>
          {`${ARROW[p.direction]} ${tr(`school.t.trend.${p.direction}`)}`}
        </Txt>
      )}
      <Txt size={17} weight="bold" color={fg}>
        {low ? tr('school.t.low') : tr('school.t.ok')}
      </Txt>
      <Txt size={13} color={fg}>
        {tr('school.t.reading', { ago: ago(p.at, now) })}
      </Txt>
      {p.instruction ? (
        <View style={{ alignSelf: 'stretch', backgroundColor: '#ffffff', borderRadius: radius.lg, padding: 12, gap: 4 }}>
          <Txt size={12} weight="bold" color="#14201E" style={{ letterSpacing: 0.6 }}>
            {tr('school.t.whatToDo').toUpperCase()}
          </Txt>
          <Txt size={15} color="#14201E">
            {p.instruction}
          </Txt>
          {low && p.glucagon ? (
            <Txt size={14} color="#14201E">
              {`${tr('school.glucagon')}: ${p.glucagon}`}
            </Txt>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
