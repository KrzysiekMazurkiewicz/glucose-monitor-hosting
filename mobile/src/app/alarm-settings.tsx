import { useState } from 'react';
import { Pressable, Switch, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '@/api/client';
import type { AlertPersonDto, AlertQuietDto, AlertRuleDto, AlertsDto, AlertsUpdateDto } from '@/api/dto';
import { useAlertSettings } from '@/data/hooks';
import { fmtThreshold, RULE_ORDER, ruleUpdate, shiftTime, stepFallback, stepThreshold, withRule } from '@/domain/alertSettings';
import { SwitchRow } from '@/features/settingsParts';
import { useFormat } from '@/i18n/format';
import { personName } from '@/api/map';
import { useSession } from '@/state/session';
import { Screen, ScreenTitle, TopBar } from '@/ui/layout';
import { Card, Notice, SectionLabel, Segmented, Txt } from '@/ui/primitives';
import { radius, useTheme } from '@/ui/theme';

/*
 * E14 Ustawienia alarmów (polecenie właściciela 10.10.2026): reguły, progi i godziny ciszy osoby, zapis od razu (PUT /v1/me/alerts, jak panel WWW).
 * Panel może zablokować zmiany z telefonów (`appEdit` = false): wtedy tylko podgląd. Bez ekranu Powiadomień w planie serwer przyjmuje tylko wyłączenie
 * alarmu i reguły bezpłatne (403 `screen_not_entitled` – komunikat pod listą).
 */
export default function AlarmSettings() {
  const t = useTheme();
  const { t: tr, locale } = useFormat();
  const qc = useQueryClient();
  const live = useSession().source === 'live';
  const settings = useAlertSettings();
  const [chosen, setChosen] = useState<string | null>(null);
  const [demo, setDemo] = useState<Record<string, AlertPersonDto>>({});
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'info' | 'danger'; text: string } | null>(null);

  const items = (settings.data?.items ?? []).map((p) => demo[p.subscriptionId] ?? p);
  const person = items.find((p) => p.subscriptionId === chosen) ?? items[0];
  const locked = !settings.data?.appEdit || busy;

  const replace = (next: AlertPersonDto) =>
    qc.setQueryData<AlertsDto>(['live', 'alerts'], (old) => (old ? { ...old, items: old.items.map((p) => (p.subscriptionId === next.subscriptionId ? next : p)) } : old));

  const save = async (optimistic: AlertPersonDto, body: AlertsUpdateDto) => {
    setNote(null);
    if (!live) {
      setDemo((d) => ({ ...d, [optimistic.subscriptionId]: optimistic }));
      return;
    }
    setBusy(true);
    replace(optimistic);
    try {
      const saved = await api<AlertPersonDto>('PUT', `/v1/me/alerts?subscriptionId=${encodeURIComponent(optimistic.subscriptionId)}`, body);
      replace(saved);
      setNote({ tone: 'info', text: tr('alertSettings.saved') });
    } catch (e) {
      const code = e instanceof ApiError ? e.code : 'error';
      setNote({
        tone: 'danger',
        text:
          code === 'app_edit_disabled'
            ? tr('alertSettings.blocked')
            : code === 'screen_not_entitled'
              ? tr('alertSettings.noPlan')
              : code === 'validation_error'
                ? tr('alertSettings.outOfRange')
                : tr('alertSettings.failed', { code }),
      });
      void settings.refetch();
    } finally {
      setBusy(false);
    }
  };
  const changeRule = (r: AlertRuleDto, patch: { enabled?: boolean; threshold?: number }) => person && void save(withRule(person, r.rule, patch), ruleUpdate(r, patch));
  const [demoFallback, setDemoFallback] = useState<number | null>(null);
  const fallback = demoFallback ?? settings.data?.smsFallbackMin ?? null;
  /** SMS zapasowy: ustawienie konta (PUT /v1/me/alerts/sms-fallback), od razu w pamięci ekranu, po błędzie wraca z serwera */
  const changeFallback = async (minutes: number) => {
    setNote(null);
    if (!live) {
      setDemoFallback(minutes);
      return;
    }
    setBusy(true);
    qc.setQueryData<AlertsDto>(['live', 'alerts'], (old) => (old ? { ...old, smsFallbackMin: minutes } : old));
    try {
      await api<{ smsFallbackMin: number }>('PUT', '/v1/me/alerts/sms-fallback', { minutes });
      setNote({ tone: 'info', text: tr('alertSettings.saved') });
    } catch (e) {
      const code = e instanceof ApiError ? e.code : 'error';
      setNote({ tone: 'danger', text: code === 'app_edit_disabled' ? tr('alertSettings.blocked') : tr('alertSettings.failed', { code }) });
      void settings.refetch();
    } finally {
      setBusy(false);
    }
  };
  const fallbackLabel = (n: number) => (n === 0 ? tr('alertSettings.fallbackNow') : tr('alertSettings.fallbackAfter', { n }));
  const changeQuiet = (q: AlertQuietDto) => person && void save({ ...person, quiet: q }, { quiet: q });

  return (
    <Screen>
      <TopBar title={tr('more.title')} fallback="/more" />
      <ScreenTitle sub={tr('alertSettings.sub')}>{tr('alertSettings.title')}</ScreenTitle>
      {!live ? <Notice tone="info">{tr('alertSettings.demo')}</Notice> : null}
      {settings.data && !settings.data.appEdit ? <Notice tone="warning">{tr('alertSettings.blocked')}</Notice> : null}
      {items.length > 1 ? (
        <Segmented
          label={tr('more.alarmSettings')}
          options={items.map((p) => ({ value: p.subscriptionId, label: personName(p.subdomain) }))}
          value={person?.subscriptionId ?? ''}
          onChange={(v) => {
            setNote(null);
            setChosen(v);
          }}
        />
      ) : null}
      {person ? (
        <>
          <SectionLabel>{tr('alertSettings.rulesH')}</SectionLabel>
          <Card style={{ paddingVertical: 4 }}>
            {RULE_ORDER.map((key) => person.rules.find((r) => r.rule === key))
              .filter((r): r is AlertRuleDto => !!r)
              .map((r, i) => {
                const value = fmtThreshold(r, r.threshold, person.units, locale);
                const name = tr(`rule.${r.rule}`);
                const down = stepThreshold(r, -1);
                const up = stepThreshold(r, 1);
                return (
                  <View key={r.rule} style={{ paddingVertical: 12, gap: 10, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: t.divider }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                      <View style={{ flex: 1 }}>
                        <Txt size={16} weight="bold">
                          {r.free ? `${name} · ${tr('alertSettings.free')}` : name}
                        </Txt>
                        <Txt size={13} color={t.muted}>
                          {r.enabled ? tr(`alertSettings.desc.${r.rule}`, { t: value }) : tr('alertSettings.off')}
                        </Txt>
                      </View>
                      <Switch
                        accessibilityLabel={name}
                        value={r.enabled}
                        disabled={locked}
                        onValueChange={(v) => changeRule(r, { enabled: v })}
                        trackColor={{ false: t.borderStrong, true: t.primary }}
                        thumbColor="#ffffff"
                      />
                    </View>
                    {r.enabled ? (
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                        <Step label="−" a11y={tr('alertSettings.lower', { rule: name })} disabled={locked || down === null} onPress={() => down !== null && changeRule(r, { threshold: down })} />
                        <Txt size={18} weight="extrabold" style={{ minWidth: 120, textAlign: 'center' }} accessibilityLiveRegion="polite">
                          {value}
                        </Txt>
                        <Step label="+" a11y={tr('alertSettings.higher', { rule: name })} disabled={locked || up === null} onPress={() => up !== null && changeRule(r, { threshold: up })} />
                      </View>
                    ) : null}
                  </View>
                );
              })}
          </Card>
          {fallback !== null ? (
            <>
              <SectionLabel>{tr('alertSettings.fallbackH')}</SectionLabel>
              <Card style={{ gap: 10 }}>
                <Txt size={16} weight="bold">
                  {tr('alertSettings.fallbackTitle')}
                </Txt>
                <Txt size={13} color={t.muted}>
                  {tr('alertSettings.fallbackHint')}
                </Txt>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                  <Step label="−" a11y={tr('alertSettings.fallbackEarlier')} disabled={locked || stepFallback(fallback, -1) === null} onPress={() => { const v = stepFallback(fallback, -1); if (v !== null) void changeFallback(v); }} />
                  <Txt size={18} weight="extrabold" style={{ minWidth: 120, textAlign: 'center' }} accessibilityLiveRegion="polite">
                    {fallbackLabel(fallback)}
                  </Txt>
                  <Step label="+" a11y={tr('alertSettings.fallbackLater')} disabled={locked || stepFallback(fallback, 1) === null} onPress={() => { const v = stepFallback(fallback, 1); if (v !== null) void changeFallback(v); }} />
                </View>
              </Card>
            </>
          ) : null}
          <SectionLabel>{tr('alertSettings.quietH')}</SectionLabel>
          <Card style={{ paddingVertical: 4 }}>
            <SwitchRow first title={tr('alertSettings.quiet')} hint={tr('alertSettings.quietHint')} value={person.quiet.enabled} disabled={locked} onChange={(v) => changeQuiet({ ...person.quiet, enabled: v })} />
            {person.quiet.enabled ? (
              <>
                <TimeRow label={tr('alertSettings.quietFrom')} value={person.quiet.start} disabled={locked} onChange={(v) => changeQuiet({ ...person.quiet, start: v })} />
                <TimeRow label={tr('alertSettings.quietTo')} value={person.quiet.end} disabled={locked} onChange={(v) => changeQuiet({ ...person.quiet, end: v })} />
                <SwitchRow title={tr('alertSettings.muteLow')} hint={tr('alertSettings.muteLowHint')} value={person.quiet.muteLow} disabled={locked} onChange={(v) => changeQuiet({ ...person.quiet, muteLow: v })} />
              </>
            ) : null}
          </Card>
        </>
      ) : null}
      {note ? <Notice tone={note.tone}>{note.text}</Notice> : null}
      <Txt size={13} color={t.muted} style={{ textAlign: 'center' }}>
        {tr('common.cgmNotice')}
      </Txt>
    </Screen>
  );
}

function Step({ label, a11y, disabled, onPress }: { label: string; a11y: string; disabled: boolean; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={a11y}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        width: 48,
        height: 48,
        borderRadius: radius.md,
        borderWidth: 1.5,
        borderColor: t.primary,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: pressed ? t.primarySoft : t.surface,
        opacity: disabled ? 0.4 : 1,
      })}
    >
      <Txt size={22} weight="extrabold" color={t.primary}>
        {label}
      </Txt>
    </Pressable>
  );
}

/** godzina co 30 min: [−] 22:00 [+] */
function TimeRow({ label, value, disabled, onChange }: { label: string; value: string; disabled: boolean; onChange: (v: string) => void }) {
  const t = useTheme();
  const { t: tr } = useFormat();
  const what = `${label} ${value}`;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, borderTopWidth: 1, borderTopColor: t.divider }}>
      <Txt size={16} weight="bold" style={{ flex: 1 }}>
        {label}
      </Txt>
      <Step label="−" a11y={tr('alertSettings.earlier', { what })} disabled={disabled} onPress={() => onChange(shiftTime(value, -30))} />
      <Txt size={18} weight="extrabold" style={{ minWidth: 64, textAlign: 'center' }}>
        {value}
      </Txt>
      <Step label="+" a11y={tr('alertSettings.later', { what })} disabled={disabled} onPress={() => onChange(shiftTime(value, 30))} />
    </View>
  );
}
