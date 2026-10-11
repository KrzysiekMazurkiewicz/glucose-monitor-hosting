import { useState } from 'react';
import { View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { ApiError } from '@/api/client';
import type { IceCardDto, IceCardInput, IceDiabetesType } from '@/api/dto';
import { useIceCards } from '@/data/cards';
import { checkIce, emptyIceContact, ICE_LIMITS, iceFormOf, icePayload, typeBirthDate, type IceErrors, type IceForm, type IcePublicKey } from '@/domain/ice';
import { LoadState } from '@/features/cardParts';
import { Choice, FormGroup, PublicSwitch, RemoveButton, useLeaveGuard } from '@/features/formParts';
import { useFormat } from '@/i18n/format';
import { setFlash } from '@/state/flash';
import { Field } from '@/ui/field';
import { Screen, ScreenTitle, TopBar } from '@/ui/layout';
import { Button, Notice, Segmented, Txt } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';

const DIABETES: IceDiabetesType[] = ['type1', 'type2', 'other', 'unspecified'];
const area = { minHeight: 104, textAlignVertical: 'top' as const, paddingTop: 14, paddingBottom: 14 };

/**
 * Edycja Karty ICE (polecenie właściciela 11.10.2026: „w całości tak samo jak strona WWW”): wszystkie pola panelu z przełącznikiem „pokazuj po linku”
 * przy każdej grupie, do 5 kontaktów, lekarz, język karty publicznej. Sprawdzenie jak w panelu przed wysłaniem (PUT /v1/me/ice; serwer rozstrzyga),
 * po zapisie powrót do karty z komunikatem; wyjście z niezapisanymi zmianami pyta.
 */
export default function IceEdit() {
  const { t: tr } = useFormat();
  const { sub } = useLocalSearchParams<{ sub?: string }>();
  const cards = useIceCards();
  const item = cards.items.find((i) => i.subscriptionId === sub) ?? cards.items[0];
  if (!item) {
    return (
      <Screen>
        <TopBar title={tr('ice.title')} fallback="/ice" />
        <ScreenTitle>{tr('ice.form.title')}</ScreenTitle>
        {cards.live ? <LoadState loading={cards.loading} error={cards.error} noPlan={tr('ice.noPlan')} /> : null}
      </Screen>
    );
  }
  return <IceFormScreen key={item.subscriptionId} item={item} save={cards.save} />;
}

function IceFormScreen({ item, save }: { item: IceCardDto; save: (subscriptionId: string, card: IceCardInput) => Promise<IceCardDto> }) {
  const t = useTheme();
  const { t: tr } = useFormat();
  const [f, setF] = useState<IceForm>(() => iceFormOf(item.card));
  const [errs, setErrs] = useState<IceErrors | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const guard = useLeaveGuard(JSON.stringify(f) !== JSON.stringify(iceFormOf(item.card)));
  const set = <K extends keyof IceForm>(k: K, v: IceForm[K]) => setF((x) => ({ ...x, [k]: v }));
  const setContact = (i: number, k: 'name' | 'relation' | 'phone', v: string) => setF((x) => ({ ...x, contacts: x.contacts.map((c, j) => (j === i ? { ...c, [k]: v } : c)) }));
  const pub = (k: IcePublicKey, what: string) => (
    <PublicSwitch label={tr('ice.form.public')} what={what} value={f.publicFields[k]} onChange={(on) => setF((x) => ({ ...x, publicFields: { ...x.publicFields, [k]: on } }))} />
  );
  const phoneBad = tr('ice.form.phoneBad');

  const submit = async () => {
    const e = checkIce(f, Date.now());
    setErrs(e);
    if (e.any) return;
    setBusy(true);
    setProblem(null);
    try {
      await save(item.subscriptionId, icePayload(f));
      setFlash('ice', tr('ice.saved'));
      guard.allow();
      if (router.canGoBack()) router.back();
      else router.replace('/ice');
    } catch (x) {
      const code = x instanceof ApiError ? x.code : 'error';
      setProblem(code === 'validation_error' ? tr('ice.form.serverInvalid') : code === 'screen_not_entitled' ? tr('ice.noPlan') : tr('cards.saveFailed', { code }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <TopBar title={tr('ice.title')} fallback="/ice" />
      <ScreenTitle sub={tr('ice.form.lead')}>{tr('ice.form.title')}</ScreenTitle>
      <FormGroup title={tr('ice.form.person')}>
        <Field
          label={tr('ice.form.fullName')}
          value={f.fullName}
          placeholder={tr('ice.form.fullNamePh')}
          maxLength={ICE_LIMITS.fullName}
          error={errs?.fullName ? tr('ice.form.nameRequired') : null}
          onChangeText={(v) => set('fullName', v)}
        />
        {pub('name', tr('ice.form.fullName'))}
        <Field
          label={tr('ice.form.birthDate')}
          value={f.birthDate}
          placeholder={tr('ice.form.datePh')}
          keyboardType="numbers-and-punctuation"
          maxLength={10}
          error={errs?.birthDate ? tr('ice.form.dateBad') : null}
          onChangeText={(v) => set('birthDate', typeBirthDate(v))}
        />
        {pub('birthDate', tr('ice.form.birthDate'))}
        <Choice label={tr('ice.form.diabetesType')} options={DIABETES.map((k) => ({ value: k, label: tr(`ice.form.types.${k}`) }))} value={f.diabetesType} onChange={(v) => set('diabetesType', v)} />
        {pub('diabetesType', tr('ice.form.diabetesType'))}
      </FormGroup>
      <FormGroup title={tr('ice.helps')}>
        <Field label={tr('ice.helps')} value={f.helps} placeholder={tr('ice.form.helpsPh')} maxLength={ICE_LIMITS.helps} multiline style={area} onChangeText={(v) => set('helps', v)} />
        {pub('helps', tr('ice.helps'))}
      </FormGroup>
      <FormGroup title={tr('ice.form.medical')}>
        <Field label={tr('ice.form.equipment')} value={f.equipment} placeholder={tr('ice.form.equipmentPh')} maxLength={ICE_LIMITS.equipment} onChangeText={(v) => set('equipment', v)} />
        {pub('equipment', tr('ice.form.equipment'))}
        <Field label={tr('ice.allergies')} value={f.allergies} maxLength={ICE_LIMITS.allergies} onChangeText={(v) => set('allergies', v)} />
        {pub('allergies', tr('ice.allergies'))}
        <Field label={tr('ice.form.medications')} value={f.medications} placeholder={tr('ice.form.medicationsPh')} maxLength={ICE_LIMITS.medications} multiline style={area} onChangeText={(v) => set('medications', v)} />
        {pub('medications', tr('ice.form.medications'))}
      </FormGroup>
      <FormGroup title={tr('ice.form.contacts')}>
        {f.contacts.map((c, i) => (
          <View key={i} style={{ gap: 10, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: t.divider }}>
            <Field
              label={tr('ice.form.contactName', { n: i + 1 })}
              value={c.name}
              maxLength={ICE_LIMITS.contactName}
              error={errs?.contacts[i]?.name ? tr('ice.form.contactNameRequired') : null}
              onChangeText={(v) => setContact(i, 'name', v)}
            />
            <Field label={tr('ice.form.relation')} value={c.relation} placeholder={tr('ice.form.relationPh')} maxLength={ICE_LIMITS.relation} onChangeText={(v) => setContact(i, 'relation', v)} />
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <Field label={tr('ice.form.phone')} value={c.phone} keyboardType="phone-pad" maxLength={ICE_LIMITS.phone} error={errs?.contacts[i]?.phone ? phoneBad : null} onChangeText={(v) => setContact(i, 'phone', v)} />
              </View>
              <View style={{ paddingTop: 30 }}>
                <RemoveButton label={tr('ice.form.removeContact', { n: i + 1 })} onPress={() => setF((x) => ({ ...x, contacts: x.contacts.filter((_, j) => j !== i) }))} />
              </View>
            </View>
          </View>
        ))}
        {f.contacts.length < ICE_LIMITS.contacts ? (
          <Button label={tr('ice.form.addContact')} variant="ghost" size="md" onPress={() => setF((x) => ({ ...x, contacts: [...x.contacts, emptyIceContact()] }))} />
        ) : (
          <Txt size={14} color={t.muted}>
            {tr('ice.form.contactsMax')}
          </Txt>
        )}
        {pub('contacts', tr('ice.form.contacts'))}
      </FormGroup>
      <FormGroup title={tr('ice.form.doctor')}>
        <Field label={tr('ice.form.doctorName')} value={f.doctorName} maxLength={ICE_LIMITS.doctorName} onChangeText={(v) => set('doctorName', v)} />
        <Field label={tr('ice.form.doctorPhone')} value={f.doctorPhone} keyboardType="phone-pad" maxLength={ICE_LIMITS.phone} error={errs?.doctorPhone ? phoneBad : null} onChangeText={(v) => set('doctorPhone', v)} />
        {pub('doctor', tr('ice.form.doctor'))}
      </FormGroup>
      <FormGroup title={tr('ice.notes')}>
        <Field label={tr('ice.notes')} value={f.notes} maxLength={ICE_LIMITS.notes} multiline style={area} onChangeText={(v) => set('notes', v)} />
        {pub('notes', tr('ice.notes'))}
      </FormGroup>
      <FormGroup title={tr('ice.form.lang')}>
        <Segmented label={tr('ice.form.lang')} options={[{ value: 'pl', label: 'Polski' }, { value: 'en', label: 'English' }]} value={f.lang} onChange={(v) => set('lang', v)} />
        <Txt size={14} color={t.muted}>
          {tr('ice.form.langHint')}
        </Txt>
      </FormGroup>
      <Txt size={14} color={t.muted}>
        {tr('ice.form.ownWords')}
      </Txt>
      {errs?.any ? <Notice tone="danger">{tr('ice.form.fixErrors')}</Notice> : null}
      {problem ? <Notice tone="danger">{problem}</Notice> : null}
      <Button label={busy ? tr('ice.form.saving') : tr('ice.form.save')} disabled={busy} onPress={() => void submit()} />
    </Screen>
  );
}
