import { useState } from 'react';
import { View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '@/api/client';
import type { MlPreviewDto, MlPreviewItemDto, MlPreviewRangeDto, MlPreviewsDto } from '@/api/dto';
import { useMlPreview } from '@/data/hooks';
import { fmtValue, unitLabel } from '@/domain/glucose';
import type { Person } from '@/domain/people';
import { SwitchRow } from '@/features/settingsParts';
import { useFormat } from '@/i18n/format';
import { Card, Notice, Txt } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';

/** older than this, the server has stopped refreshing the forecast (it computes one every ~5 min) */
export const ML_STALE_MS = 15 * 60_000;

/**
 * Prognoza AI (eksperyment, polecenie właściciela 11.10.2026): cukier za 30 i 60 min z modelu A na serwerze, „model ostrzegłby teraz” i przełącznik
 * dla osoby. Tylko właściciel konta z listy serwera (`available`); bez alarmów i powiadomień – sama karta na ekranie osoby.
 */
export function MlPreviewCard({ person, now }: { person: Person; now: number }) {
  const q = useMlPreview();
  const item = q.data?.available ? q.data.items.find((i) => i.subscriptionId === person.id) : undefined;
  if (!item) return null;
  return <MlPreviewView person={person} item={item} now={now} />;
}

export function MlPreviewView({ person, item, now }: { person: Person; item: MlPreviewItemDto; now: number }) {
  const t = useTheme();
  const { t: tr, locale, time, ago } = useFormat();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unit = unitLabel(person.units);
  const v = (mgdl: number) => fmtValue(mgdl, person.units, locale);

  const toggle = async (on: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const next = await api<MlPreviewItemDto>('PUT', `/v1/me/ml-preview/${person.id}`, { enabled: on });
      qc.setQueryData<MlPreviewsDto>(['live', 'ml-preview'], (old) =>
        old ? { ...old, items: old.items.map((i) => (i.subscriptionId === next.subscriptionId ? next : i)) } : old,
      );
    } catch (e) {
      setError(tr('mlPreview.toggleFailed', { code: e instanceof ApiError ? e.code : 'error' }));
    } finally {
      setBusy(false);
    }
  };

  const reason = (p: MlPreviewDto) => {
    if (p.powod === 'brak świeżego odczytu CGM') return tr('mlPreview.reasonNoCgm');
    if (p.powod === 'Nightscout niedostępny') return tr('mlPreview.reasonNightscout');
    if (p.powod && /serwis(u)? modelu/.test(p.powod)) return tr('mlPreview.reasonModel');
    return tr('mlPreview.reasonOther');
  };

  const row = (when: string, r: MlPreviewRangeDto) => (
    <View
      accessible
      accessibilityLabel={tr('mlPreview.rowLabel', { when, v: v(r.p50), unit, lo: v(r.p10), hi: v(r.p90) })}
      style={{ flexDirection: 'row', alignItems: 'baseline', gap: 10 }}
    >
      <Txt size={15} color={t.muted} style={{ width: 92 }}>
        {when}
      </Txt>
      <Txt size={26} weight="extrabold" maxFontSizeMultiplier={1.3}>
        {v(r.p50)}
      </Txt>
      <Txt size={15} color={t.muted}>
        {tr('mlPreview.range', { lo: v(r.p10), hi: v(r.p90) })}
      </Txt>
    </View>
  );

  const p = item.enabled ? item.preview : null;
  const at = item.enabled && item.at ? Date.parse(item.at) : null;
  const stale = at != null && now - at > ML_STALE_MS;

  return (
    <Card style={{ gap: 10 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Txt size={15} weight="bold">
          {tr('mlPreview.title')}
        </Txt>
        <Txt size={13} color={t.muted}>
          {tr('mlPreview.badge')}
        </Txt>
      </View>
      {item.enabled && !p ? (
        <Txt size={14} color={t.muted}>
          {tr('mlPreview.pending')}
        </Txt>
      ) : null}
      {p && !p.ok ? (
        <Txt size={14} color={t.muted}>
          {tr('mlPreview.none', { reason: reason(p) })}
        </Txt>
      ) : null}
      {p?.ok && p.prognoza && p.cgm != null && p.t != null ? (
        <View style={{ gap: 8 }}>
          {row(tr('mlPreview.in30'), p.prognoza['30'])}
          {row(tr('mlPreview.in60'), p.prognoza['60'])}
          <Txt size={14} color={t.muted}>
            {tr('mlPreview.base', { v: v(p.cgm), unit, time: time(p.t) })}
          </Txt>
          {p.prog != null ? (
            p.ponizej_progu ? (
              <Notice tone="warning">{tr('mlPreview.warn', { v: v(p.prog), unit })}</Notice>
            ) : (
              <Txt size={14} color={t.muted}>
                {tr('mlPreview.noWarn', { v: v(p.prog), unit })}
              </Txt>
            )
          ) : null}
          <Txt size={13} color={t.muted}>
            {tr('mlPreview.legend')}
          </Txt>
        </View>
      ) : null}
      {stale && at != null ? (
        <Txt size={14} color={t.warning}>
          {tr('mlPreview.stale', { ago: ago(at, now) })}
        </Txt>
      ) : null}
      <Txt size={13} color={t.muted}>
        {tr('mlPreview.disclaimer')}
      </Txt>
      <SwitchRow title={tr('mlPreview.switch')} hint={tr('mlPreview.switchHint')} value={item.enabled} disabled={busy} onChange={(on) => void toggle(on)} />
      {error ? <Notice tone="danger">{error}</Notice> : null}
    </Card>
  );
}
