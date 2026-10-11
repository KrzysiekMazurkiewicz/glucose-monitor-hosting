import { useState } from 'react';
import { View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { ApiError } from '@/api/client';
import type { SchoolCardDto, SchoolCardInput } from '@/api/dto';
import { useSchoolCards } from '@/data/cards';
import { fmtThreshold } from '@/domain/alertSettings';
import { SCHOOL_HIGHS, SCHOOL_LIMITS, SCHOOL_LOWS, schoolPayload, thresholdChoices } from '@/domain/school';
import { LoadState } from '@/features/cardParts';
import { Choice, FormGroup, OptionCard, RemoveButton, useLeaveGuard } from '@/features/formParts';
import { useFormat } from '@/i18n/format';
import { setFlash } from '@/state/flash';
import { Field } from '@/ui/field';
import { Screen, ScreenTitle, TopBar } from '@/ui/layout';
import { Button, Notice, Txt } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';

const area = { minHeight: 104, textAlignVertical: 'top' as const, paddingTop: 14, paddingBottom: 14 };

/**
 * Edycja Pakietu szkolnego (polecenie właściciela 11.10.2026: „w całości tak samo jak strona WWW”): imię, klasa, choroba, co robić przy niskim i wysokim
 * cukrze, glukagon, do 4 telefonów, progi koloru karty (w jednostce osoby, zapis w mg/dL) i to, czy nauczycielka widzi liczbę. PUT /v1/me/school;
 * po zapisie powrót do karty, wyjście z niezapisanymi zmianami pyta.
 */
export default function SchoolEdit() {
  const { t: tr } = useFormat();
  const { sub } = useLocalSearchParams<{ sub?: string }>();
  const cards = useSchoolCards();
  const item = cards.items.find((i) => i.subscriptionId === sub) ?? cards.items[0];
  if (!item) {
    return (
      <Screen>
        <TopBar title={tr('school.title')} fallback="/school" />
        <ScreenTitle>{tr('school.form.title')}</ScreenTitle>
        {cards.live ? <LoadState loading={cards.loading} error={cards.error} noPlan={tr('school.noPlan')} /> : null}
      </Screen>
    );
  }
  return <SchoolFormScreen key={item.subscriptionId} item={item} save={cards.save} />;
}

function SchoolFormScreen({ item, save }: { item: SchoolCardDto; save: (subscriptionId: string, card: SchoolCardInput) => Promise<SchoolCardDto> }) {
  const t = useTheme();
  const { t: tr, locale } = useFormat();
  const [f, setF] = useState<SchoolCardInput>(() => ({ ...item.card, contacts: item.card.contacts.map((c) => ({ ...c })) }));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const guard = useLeaveGuard(JSON.stringify(f) !== JSON.stringify(item.card));
  const set = <K extends keyof SchoolCardInput>(k: K, v: SchoolCardInput[K]) => setF((x) => ({ ...x, [k]: v }));
  const setPhone = (i: number, k: 'name' | 'phone', v: string) => setF((x) => ({ ...x, contacts: x.contacts.map((c, j) => (j === i ? { ...c, [k]: v } : c)) }));
  const g = (v: number) => fmtThreshold({ unit: 'mgdl' }, v, item.units, locale);

  const submit = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await save(item.subscriptionId, schoolPayload(f));
      setFlash('school', tr('school.saved'));
      guard.allow();
      if (router.canGoBack()) router.back();
      else router.replace('/school');
    } catch (x) {
      const code = x instanceof ApiError ? x.code : 'error';
      setProblem(code === 'validation_error' ? tr('school.form.serverInvalid') : code === 'screen_not_entitled' ? tr('school.noPlan') : tr('cards.saveFailed', { code }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <TopBar title={tr('school.title')} fallback="/school" />
      <ScreenTitle sub={tr('school.form.lead')}>{tr('school.form.title')}</ScreenTitle>
      <FormGroup title={tr('school.form.child')}>
        <Field label={tr('school.form.childName')} value={f.childName} maxLength={SCHOOL_LIMITS.childName} onChangeText={(v) => set('childName', v)} />
        <Field label={tr('school.form.className')} value={f.className} maxLength={SCHOOL_LIMITS.className} onChangeText={(v) => set('className', v)} />
        <Field label={tr('school.form.condition')} value={f.condition} placeholder={tr('school.form.conditionPh')} maxLength={SCHOOL_LIMITS.condition} onChangeText={(v) => set('condition', v)} />
      </FormGroup>
      <FormGroup title={tr('school.form.whatToDo')}>
        <Field label={tr('school.form.lowText')} value={f.lowText} placeholder={tr('school.form.lowPh')} maxLength={SCHOOL_LIMITS.lowText} multiline style={area} onChangeText={(v) => set('lowText', v)} />
        <Field label={tr('school.form.highText')} value={f.highText} placeholder={tr('school.form.highPh')} maxLength={SCHOOL_LIMITS.highText} multiline style={area} onChangeText={(v) => set('highText', v)} />
        <Field label={tr('school.form.glucagon')} value={f.glucagon} placeholder={tr('school.form.glucagonPh')} maxLength={SCHOOL_LIMITS.glucagon} onChangeText={(v) => set('glucagon', v)} />
      </FormGroup>
      <FormGroup title={tr('school.form.phones')}>
        {f.contacts.map((c, i) => (
          <View key={i} style={{ gap: 10, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: t.divider }}>
            <Field label={tr('school.form.phoneName', { n: i + 1 })} value={c.name} placeholder={tr('school.form.phoneNamePh')} maxLength={SCHOOL_LIMITS.contactName} onChangeText={(v) => setPhone(i, 'name', v)} />
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <Field label={tr('school.form.phoneNo')} value={c.phone} keyboardType="phone-pad" maxLength={SCHOOL_LIMITS.phone} onChangeText={(v) => setPhone(i, 'phone', v)} />
              </View>
              <View style={{ paddingTop: 30 }}>
                <RemoveButton label={tr('school.form.removePhone', { n: i + 1 })} onPress={() => setF((x) => ({ ...x, contacts: x.contacts.filter((_, j) => j !== i) }))} />
              </View>
            </View>
          </View>
        ))}
        {f.contacts.length < SCHOOL_LIMITS.contacts ? (
          <Button label={tr('school.form.addPhone')} variant="ghost" size="md" onPress={() => setF((x) => ({ ...x, contacts: [...x.contacts, { name: '', phone: '' }] }))} />
        ) : (
          <Txt size={14} color={t.muted}>
            {tr('school.form.phonesMax')}
          </Txt>
        )}
      </FormGroup>
      <FormGroup title={tr('school.form.thresholds')}>
        <Choice label={tr('school.form.lowBelow')} options={thresholdChoices(SCHOOL_LOWS, f.lowThreshold).map((v) => ({ value: v, label: g(v) }))} value={f.lowThreshold} onChange={(v) => set('lowThreshold', v)} />
        <Choice label={tr('school.form.highAbove')} options={thresholdChoices(SCHOOL_HIGHS, f.highThreshold).map((v) => ({ value: v, label: g(v) }))} value={f.highThreshold} onChange={(v) => set('highThreshold', v)} />
      </FormGroup>
      <FormGroup title={tr('school.form.showH')}>
        <View accessibilityRole="radiogroup" accessibilityLabel={tr('school.form.showH')} style={{ gap: 10 }}>
          <OptionCard title={tr('school.form.showValue')} hint={tr('school.form.showValueHint')} selected={f.showValue} onPress={() => set('showValue', true)} />
          <OptionCard title={tr('school.form.showStatus')} hint={tr('school.form.showStatusHint')} selected={!f.showValue} onPress={() => set('showValue', false)} />
        </View>
      </FormGroup>
      <Txt size={14} color={t.muted}>
        {tr('school.form.ownWords')}
      </Txt>
      {problem ? <Notice tone="danger">{problem}</Notice> : null}
      <Button label={busy ? tr('school.form.saving') : tr('school.form.save')} disabled={busy} onPress={() => void submit()} />
    </Screen>
  );
}
