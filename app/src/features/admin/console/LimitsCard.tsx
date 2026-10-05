import type { TFunction } from 'i18next';
import { AlertTriangle, Check, CircleHelp, XCircle } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi, useApiMode } from '@/api/context';
import { isAbort, toProblem } from '@/api/problem';
import type { AdminLimitField, AdminLimitValues, AdminLimitsPreviewDto, AdminLimitsPreviewRequest, AdminLimitsState, AdminSettingsDto, CapacityStatus, ProblemDetails } from '@/api/types';
import { ADMIN_LIMIT_FIELDS } from '@/api/types';
import { Field, FieldError } from '@/components/Field';
import { useLive } from '@/components/Live';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/features/auth/AuthContext';
import { ConfirmDialog } from '@/features/dashboard/dialogs';
import {
  accountsIssue,
  accountsServerIssue,
  builderFillPct,
  changedFields,
  diskFillPct,
  durationPhrase,
  impactSentence,
  limitIssue,
  limitsReady,
  limitsSummary,
  overallStatus,
  parseWhole,
  suggestRelief,
  valuesOf,
  worsensCapacity,
  type LimitIssue,
} from '@/features/admin/limits/model';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import { tl } from '@/lib/i18nHelpers';
import { btnGhost, btnPrimary, card, mb, useConsole } from './shared';

/* Settings › Limits: a local draft, a debounced capacity preview, and an atomic save. */

type Scenario = 'today' | 'seats' | 'custom';
type AccountsFault = { key: string; issue: LimitIssue; max: number };

/** Finite numbers stay as text. NaN, Infinity and null are an em dash (the sr-only table included). */
function finiteText(n: number | null | undefined): string {
  return typeof n === 'number' && Number.isFinite(n) ? String(n) : '—';
}

const TONE: Record<CapacityStatus, string> = {
  ok: 'border-ok bg-ok-bg text-ok',
  warn: 'border-warn bg-warn-bg text-warn',
  over: 'border-bad bg-bad-bg text-bad',
  unknown: 'border-border bg-surface2 text-foreground',
};

const BAR: Record<CapacityStatus, string> = {
  ok: 'bg-ok',
  warn: 'bg-warn',
  over: 'bg-bad',
  unknown: 'bg-muted',
};

function StatusIcon({ status }: { status: CapacityStatus }) {
  const Icon = status === 'ok' ? Check : status === 'warn' ? AlertTriangle : status === 'over' ? XCircle : CircleHelp;
  return <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />;
}

/** `mb` is for a non-negative size. A negative remainder (over capacity) keeps the unit of its magnitude. */
function signedMb(v: number | null, lang: string): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return v < 0 ? `−${mb(-v, lang)}` : mb(v, lang);
}

function issueText(t: TFunction, issue: LimitIssue, min: number, max: number): string {
  if (issue === 'min') return tl(t, 'lim_err_min', { min });
  if (issue === 'max') return tl(t, 'lim_err_max', { max });
  return tl(t, 'lim_err_type');
}

/** `seatsDraft`: the unsaved number from the seats card; the preview evaluates memory (and the “all seats” scenario) for it. */
export function LimitsCard({ settings, onReload, seatsDraft }: { settings: AdminSettingsDto; onReload: () => void; seatsDraft?: number }) {
  if (!limitsReady(settings.limits)) return <LegacyLimits settings={settings} />;
  return <LimitsEditor settings={{ ...settings, limits: settings.limits }} onReload={onReload} seatsDraft={seatsDraft} />;
}

function LegacyLimits({ settings }: { settings: AdminSettingsDto }) {
  const { T } = useConsole();
  const { t } = useTranslation();
  const l = settings.limits;
  const rows = [
    [T.lim.builds, l.buildsPerDay],
    [T.lim.files, l.apkFiles],
    [T.lim.storage, l.apkStorageMb],
    [T.lim.keep, l.fileDays],
    [T.lim.after, l.dataAfterSuspendDays],
  ] as const;
  return (
    <section className={cn(card, 'col-span-full gap-3 px-[22px] py-5')} aria-labelledby="adm-limits-h" data-testid="admin-settings-limits">
      <h2 id="adm-limits-h" className="m-0 text-[1rem] font-extrabold">{T.limitsH}</h2>
      <p className="m-0 text-[0.8rem] leading-relaxed text-muted" data-testid="lim-legacy">{t('lim_legacy')}</p>
      <dl className="m-0">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-3 border-b border-border py-2 text-[0.875rem] last:border-b-0">
            <dt>{label}</dt>
            <dd className="m-0 font-bold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function LimitsEditor({ settings, onReload, seatsDraft }: { settings: AdminSettingsDto & { limits: AdminLimitsState }; onReload: () => void; seatsDraft?: number }) {
  const { T } = useConsole();
  const { t } = useTranslation();
  const api = useApi();
  const mode = useApiMode();
  const { session } = useAuth();
  const { toast } = useLive();
  const staff = settings.admins.find((a) => a.email === session?.email)?.role;
  const [forcedReadOnly, setForcedReadOnly] = useState(false);
  const readOnly = forcedReadOnly || staff === 'support' || staff === 'finance';
  const [text, setText] = useState<Record<AdminLimitField, string> | null>(null);
  const [boundExtra, setBoundExtra] = useState<Partial<AdminLimitsState['bounds']>>({});
  const [serverErr, setServerErr] = useState<Partial<Record<AdminLimitField, LimitIssue>>>({});
  const [serverBound, setServerBound] = useState<Partial<AdminLimitsState['bounds']>>({});
  const [stale, setStale] = useState(false);
  const [versionOverride, setVersionOverride] = useState<number | null>(null);
  const [applied, setApplied] = useState<AdminLimitsState | null>(null);
  const [seenVersion, setSeenVersion] = useState(settings.limits.version);
  const [preview, setPreview] = useState<AdminLimitsPreviewDto | null>(null);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<ProblemDetails | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [accountsFault, setAccountsFault] = useState<AccountsFault | null>(null);
  const [deniedKey, setDeniedKey] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<ProblemDetails | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [scenario, setScenario] = useState<Scenario>('today');
  const [customText, setCustomText] = useState('50');
  const [retry, setRetry] = useState(0);
  if (settings.limits.version !== seenVersion) {
    setSeenVersion(settings.limits.version);
    setVersionOverride(null);
    if (applied && settings.limits.version >= applied.version) setApplied(null);
  }
  const limits = applied ?? settings.limits;
  const saved = valuesOf(limits);

  const bounds = { ...limits.bounds, ...boundExtra };
  const shown: Record<AdminLimitField, string> = text ?? {
    buildsPerDay: String(saved.buildsPerDay),
    apkFiles: String(saved.apkFiles),
    apkStorageMb: String(saved.apkStorageMb),
    fileDays: String(saved.fileDays),
    dataAfterSuspendDays: String(saved.dataAfterSuspendDays),
  };
  const shownKey = ADMIN_LIMIT_FIELDS.map((f) => shown[f]).join(',');
  const issues = Object.fromEntries(ADMIN_LIMIT_FIELDS.map((f) => [f, limitIssue(shown[f], bounds[f])])) as Record<AdminLimitField, LimitIssue | null>;
  const draftOk = ADMIN_LIMIT_FIELDS.every((f) => issues[f] === null);
  const draft: AdminLimitValues | null = draftOk
    ? {
        buildsPerDay: parseWhole(shown.buildsPerDay)!,
        apkFiles: parseWhole(shown.apkFiles)!,
        apkStorageMb: parseWhole(shown.apkStorageMb)!,
        fileDays: parseWhole(shown.fileDays)!,
        dataAfterSuspendDays: parseWhole(shown.dataAfterSuspendDays)!,
      }
    : null;
  const dirty = draft ? Object.keys(changedFields(saved, draft)).length : ADMIN_LIMIT_FIELDS.filter((f) => shown[f] !== String(saved[f])).length;
  const customIssue = scenario === 'custom' ? accountsIssue(customText) : null;
  const customN = customIssue === null && scenario === 'custom' ? parseWhole(customText) : null;
  // the unsaved seat count (when it differs from the saved one) goes to the preview: memory and the “all seats” scenario are evaluated for it
  const requestSeats = seatsDraft !== undefined && seatsDraft !== settings.seats.total ? seatsDraft : null;
  const requestAccounts = scenario === 'seats' ? (requestSeats ?? settings.seats.total) : scenario === 'custom' ? customN : null;
  const requestKey = draft && customIssue === null ? JSON.stringify({ limits: valuesOf(draft), accounts: requestAccounts, seats: requestSeats }) : null;

  useEffect(() => {
    if (!draft || customIssue !== null || !requestKey) return;
    const ac = new AbortController();
    const key = requestKey;
    const body: AdminLimitsPreviewRequest = {
      limits: valuesOf(draft),
      ...(requestAccounts === null ? {} : { accounts: requestAccounts }),
      ...(requestSeats === null ? {} : { seats: requestSeats }),
    };
    const timer = window.setTimeout(() => {
      api.previewAdminLimits(body, { signal: ac.signal }).then(
        (p) => {
          if (ac.signal.aborted) return;
          setPreview(p);
          setPreviewKey(key);
          setPreviewError(null);
          setErrorKey(null);
          setAccountsFault((cur) => (cur?.key === key ? null : cur));
          setDeniedKey((cur) => (cur === key ? null : cur));
        },
        (e: unknown) => {
          if (ac.signal.aborted || isAbort(e)) return;
          const p = toProblem(e);
          if (p.status === 403 && p.code === 'forbidden') {
            setForcedReadOnly(true);
            setPreviewError(null);
            setErrorKey(null);
            setAccountsFault(null);
            setDeniedKey(key);
            return;
          }
          const accounts = accountsServerIssue(p);
          if (accounts) {
            setAccountsFault({ key, ...accounts });
            setPreviewError(null);
            setErrorKey(null);
            setDeniedKey((cur) => (cur === key ? null : cur));
            return;
          }
          setAccountsFault((cur) => (cur?.key === key ? null : cur));
          setDeniedKey((cur) => (cur === key ? null : cur));
          setPreviewError(p);
          setErrorKey(key);
        },
      );
    }, 400);
    return () => {
      window.clearTimeout(timer);
      ac.abort();
    };
    // shownKey stands in for the draft digits; requestKey is derived from them
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, shownKey, scenario, customText, settings.seats.total, requestSeats, retry]);

  const version = versionOverride != null && versionOverride > limits.version ? versionOverride : limits.version;
  const accountsFaultNow = accountsFault?.key === requestKey ? accountsFault : null;
  const denied = deniedKey === requestKey;
  const fresh = preview && previewKey === requestKey ? preview : null;
  const failed = previewError && errorKey === requestKey ? previewError : null;
  const previewBusy = requestKey != null && !fresh && !failed && !accountsFaultNow && !denied;
  const status = fresh ? overallStatus(fresh) : null;
  // Przy „nie mieści się” blokujemy tylko zmianę, która pogarsza najgorszy przypadek (podnosi buildy na dobę, liczbę plików albo miejsce na pliki).
  // Obniżenie limitu albo zmiana pola, które do tych liczb nie wchodzi, jest dozwolone: inaczej przy dzisiejszym przekroczeniu nie da się zapisać nic.
  const worse = draft ? worsensCapacity(saved, draft) : false;
  const blocked = status === 'over' && worse;
  const relief = fresh && blocked && draft ? suggestRelief(fresh, draft, bounds) : null;
  const canSave = !readOnly && !busy && dirty > 0 && !!draft && !!fresh && !previewBusy && !blocked && status !== null;

  function edit(field: AdminLimitField, raw: string) {
    setText((prev) => ({ ...(prev ?? shown), [field]: raw }));
    setServerErr((e) => ({ ...e, [field]: undefined }));
    setSaveError(null);
  }

  function labelOf(field: AdminLimitField): string {
    if (field === 'buildsPerDay') return T.lim.builds;
    if (field === 'apkFiles') return T.lim.files;
    if (field === 'apkStorageMb') return T.lim.storage;
    if (field === 'fileDays') return T.lim.keep;
    return T.lim.after;
  }
  function descOf(field: AdminLimitField): string {
    if (field === 'buildsPerDay') return T.lim.buildsD;
    if (field === 'apkFiles') return T.lim.filesD;
    if (field === 'apkStorageMb') return T.lim.storageD;
    if (field === 'fileDays') return T.lim.keepD;
    return T.lim.afterD;
  }
  function unitOf(field: AdminLimitField): string {
    if (field === 'buildsPerDay') return t('lim_unit_per_day');
    if (field === 'apkFiles') return t('lim_unit_files');
    if (field === 'apkStorageMb') return t('lim_unit_mb');
    return t('lim_unit_day');
  }

  async function doSave() {
    if (!draft) return;
    setConfirm(false);
    setBusy(true);
    setSaveError(null);
    try {
      const res = await api.updateAdminLimits({ version, ...changedFields(saved, draft) });
      setApplied({ ...res.value, bounds: limits.bounds, defaults: limits.defaults, version: res.version });
      setText(null);
      setStale(false);
      setServerErr({});
      setVersionOverride(null);
      toast(t('lim_saved'));
      onReload();
    } catch (e) {
      const p = toProblem(e);
      if (p.status === 409 && p.code === 'stale_version') {
        setStale(true);
        if (typeof p.version === 'number') setVersionOverride(p.version);
        onReload();
      } else if (p.status === 422 && p.code === 'validation_failed') {
        const next: Partial<Record<AdminLimitField, LimitIssue>> = {};
        for (const err of p.errors ?? []) {
          if (!ADMIN_LIMIT_FIELDS.includes(err.field as AdminLimitField)) continue;
          const code = err.code === 'min' || err.code === 'max' || err.code === 'type' ? err.code : 'type';
          next[err.field as AdminLimitField] = code;
        }
        setServerErr(next);
        if (p.bounds) {
          setServerBound((b) => ({ ...b, ...p.bounds }));
          setBoundExtra((b) => ({ ...b, ...p.bounds }));
        }
      } else if (p.status === 403) {
        setForcedReadOnly(true);
      } else {
        setSaveError(p);
      }
    } finally {
      setBusy(false);
    }
  }

  function onSave() {
    if (!canSave || !status) return;
    if (status === 'warn') setConfirm(true);
    else void doSave();
  }

  const meta = (field: AdminLimitField) => ({ label: labelOf(field), desc: descOf(field), unit: unitOf(field) });

  return (
    <section className={cn(card, 'col-span-full gap-4 px-[22px] py-5')} aria-labelledby="adm-limits-h" data-testid="admin-settings-limits">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="adm-limits-h" className="m-0 text-[1rem] font-extrabold">{T.limitsH}</h2>
        <span className="text-[0.75rem] text-muted tabular-nums" data-testid="lim-version">{t('lim_version', { n: version })}</span>
      </div>
      {mode === 'mock' ? <p className="m-0 text-[0.75rem] text-muted" data-testid="lim-mock">{t('lim_mock')}</p> : null}
      {readOnly ? <p id="lim-readonly" role="status" className="m-0 text-[0.8rem] leading-relaxed text-muted" data-testid="lim-readonly">{t('lim_readonly')}</p> : null}

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <div>
          <Group id="adm-lim-server" title={T.lim.serverH} intro={T.lim.serverP}>
            <LimitField field="buildsPerDay" meta={meta('buildsPerDay')} shown={shown.buildsPerDay} bound={bounds.buildsPerDay} defaults={limits.defaults.buildsPerDay} issue={issues.buildsPerDay} server={serverErr.buildsPerDay} serverBound={serverBound.buildsPerDay} readOnly={readOnly} onEdit={edit} />
          </Group>
          <Group id="adm-lim-client" title={T.lim.clientH} intro={T.lim.clientP}>
            {(['apkFiles', 'apkStorageMb', 'fileDays', 'dataAfterSuspendDays'] as const).map((field) => (
              <LimitField
                key={field}
                field={field}
                meta={meta(field)}
                shown={shown[field]}
                bound={bounds[field]}
                defaults={limits.defaults[field]}
                issue={issues[field]}
                server={serverErr[field]}
                serverBound={serverBound[field]}
                gdpr={field === 'dataAfterSuspendDays'}
                readOnly={readOnly}
                onEdit={edit}
              />
            ))}
          </Group>
          <p className="m-0 mt-3 text-[0.75rem] leading-relaxed text-muted" data-testid="lim-keep">{t('lim_keep')}</p>
          {stale ? (
            <div role="alert" data-testid="lim-stale" className="mt-3 rounded-lg border border-warn bg-warn-bg px-3 py-2 text-[0.8rem] text-warn">
              <p className="m-0 font-semibold">{t('lim_stale')}</p>
              <ul className="m-0 mt-1 list-disc pl-5">
                {ADMIN_LIMIT_FIELDS.filter((f) => shown[f] !== String(saved[f])).map((f) => (
                  <li key={f}>{labelOf(f)}: {t('lim_stale_row', { saved: saved[f], draft: shown[f] })}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {!readOnly && dirty > 0 ? (
            <div className="mt-4 flex flex-wrap items-center gap-2" data-testid="lim-unsaved">
              <p className="m-0 text-[0.85rem] font-semibold" role="status" aria-live="polite">{t('lim_unsaved', { n: dirty })}</p>
              <button type="button" className={cn(btnGhost, 'h-11')} onClick={() => { setText(null); setServerErr({}); setStale(false); setSaveError(null); }}>{t('lim_discard')}</button>
              <button
                type="button"
                className={cn(btnPrimary, 'h-11')}
                disabled={!canSave}
                aria-disabled={!canSave}
                aria-describedby={blocked ? 'lim-over' : undefined}
                data-testid="lim-save"
                onClick={onSave}
              >
                {t('lim_save')}
              </button>
            </div>
          ) : null}
          {status === 'over' && !worse && dirty > 0 && !readOnly ? (
            <p role="status" data-testid="lim-over-existing" className="m-0 mt-3 text-[0.8rem] leading-relaxed text-muted">{t('lim_over_existing')}</p>
          ) : null}
          {blocked ? (
            <div id="lim-over" role="alert" data-testid="lim-over" className="mt-3 rounded-lg border border-bad bg-bad-bg px-3 py-2 text-[0.8rem] text-bad">
              <p className="m-0 font-semibold">{t('lim_over_block')}</p>
              <p className="m-0 mt-1">{relief?.field ? t('lim_over_down', { field: labelOf(relief.field) }) : t('lim_over_generic')}</p>
              {relief?.value != null && relief.field ? (
                <p className="m-0 mt-2 flex flex-wrap items-center gap-2">
                  <span>{t('lim_suggest', { field: labelOf(relief.field), n: relief.value })}</span>
                  <button
                    type="button"
                    className={cn(btnGhost, 'h-11')}
                    data-testid="lim-apply"
                    onClick={() => edit(relief.field!, String(relief.value))}
                  >
                    {t('lim_apply')}
                  </button>
                </p>
              ) : null}
            </div>
          ) : null}
          {status === 'unknown' ? <p className="m-0 mt-3 text-[0.8rem] leading-relaxed text-muted" data-testid="lim-unknown">{t('lim_unknown_warn')}</p> : null}
          {!draftOk ? <p className="m-0 mt-3 text-[0.8rem] text-muted" data-testid="lim-wait">{t('lim_wait')}</p> : null}
          {saveError ? <ProblemAlert problem={saveError} className="mb-0! mt-3" /> : null}
        </div>

        <PreviewPanel
          labelOf={labelOf}
          scenario={scenario}
          setScenario={setScenario}
          customText={customText}
          setCustomText={setCustomText}
          customIssue={customIssue}
          accountsFault={scenario === 'custom' ? accountsFaultNow : null}
          preview={fresh}
          seatsTaken={settings.seats.taken}
          seatsDraft={requestSeats}
          busy={previewBusy && !fresh}
          error={failed}
          onRetry={() => { setPreviewError(null); setRetry((n) => n + 1); }}
        />
      </div>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t('lim_confirm_h')}
        body={<p className="m-0 text-[0.9rem] leading-relaxed">{t('lim_confirm_p')}</p>}
        confirmLabel={t('lim_confirm')}
        busy={busy}
        onConfirm={() => void doSave()}
        testId="lim-confirm"
      />
    </section>
  );
}

function Group({ id, title, intro, children }: { id: string; title: string; intro: string; children: ReactNode }) {
  return (
    <div className="mt-4">
      <h3 id={id} className="m-0 text-[0.85rem] font-bold">{title}</h3>
      <p className="m-0 text-[0.75rem] leading-relaxed text-muted">{intro}</p>
      <div className="mt-3 flex flex-col gap-4">{children}</div>
    </div>
  );
}

function LimitField({
  field, meta, shown, bound, defaults, issue, server, serverBound, gdpr, readOnly, onEdit,
}: {
  field: AdminLimitField;
  meta: { label: string; desc: string; unit: string };
  shown: string;
  bound: { min: number; max: number };
  defaults: number;
  issue: LimitIssue | null;
  server?: LimitIssue;
  serverBound?: { min: number; max: number };
  gdpr?: boolean;
  readOnly: boolean;
  onEdit: (field: AdminLimitField, raw: string) => void;
}) {
  const { t } = useTranslation();
  const show = issue ?? server ?? null;
  const msgBound = server && !issue && serverBound ? serverBound : bound;
  const msg = show ? issueText(t, show, msgBound.min, msgBound.max) : null;
  const n = parseWhole(shown);
  const atMin = n != null && n <= bound.min;
  const atMax = n != null && n >= bound.max;
  const errId = msg ? `lim-${field}-alert` : undefined;
  return (
    <div data-testid={`lim-field-${field}`}>
      <Field
        id={`lim-${field}`}
        label={meta.label}
        hint={
          <>
            {meta.desc} {t('lim_range', { min: bound.min, max: bound.max })} ({meta.unit}). {t('lim_default', { n: defaults })}
            {gdpr ? ` ${t('lim_gdpr')}` : ''}
          </>
        }
        error={undefined}
      >
        {(p) => (
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" aria-label={t('lim_dec', { field: meta.label })} disabled={readOnly || atMin} onClick={() => onEdit(field, String(Math.max(bound.min, (n ?? bound.min) - 1)))} className={cn(btnGhost, 'h-11 w-11 px-0 text-[1.1rem]')}>−</button>
            <Input
              {...p}
              aria-describedby={[p['aria-describedby'], errId].filter(Boolean).join(' ') || undefined}
              aria-invalid={msg ? true : undefined}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              disabled={readOnly}
              value={shown}
              onChange={(e) => onEdit(field, e.target.value)}
              className="w-28 text-center tabular-nums"
              data-testid={`lim-input-${field}`}
            />
            <button type="button" aria-label={t('lim_inc', { field: meta.label })} disabled={readOnly || atMax} onClick={() => onEdit(field, String(Math.min(bound.max, (n ?? bound.min) + 1)))} className={cn(btnGhost, 'h-11 w-11 px-0 text-[1.1rem]')}>+</button>
            <span className="text-[0.8rem] text-muted">{meta.unit}</span>
            <button
              type="button"
              className={cn(btnGhost, 'h-11')}
              disabled={readOnly || n === defaults}
              aria-label={t('lim_reset_field', { field: meta.label })}
              onClick={() => onEdit(field, String(defaults))}
            >
              {t('lim_reset')}
            </button>
          </div>
        )}
      </Field>
      {msg ? (
        <div id={errId} role="alert" data-testid={`lim-error-${field}`} className="mt-1">
          <FieldError>{msg}</FieldError>
        </div>
      ) : null}
    </div>
  );
}

function accountsErrorText(t: TFunction, lang: string, local: LimitIssue | null, server: AccountsFault | null): string | null {
  if (local === 'type' || local === 'min') return issueText(t, local, 0, 0);
  if (!server) return null;
  if (server.issue === 'max') return tl(t, 'lim_err_max', { max: formatNumber(server.max, lang, 0) });
  if (server.issue === 'min') return tl(t, 'lim_err_min', { min: 0 });
  return tl(t, 'lim_err_type');
}

function PreviewPanel({
  labelOf, scenario, setScenario, customText, setCustomText, customIssue, accountsFault, preview, seatsTaken, seatsDraft, busy, error, onRetry,
}: {
  labelOf: (f: AdminLimitField) => string;
  scenario: Scenario;
  setScenario: (s: Scenario) => void;
  customText: string;
  setCustomText: (s: string) => void;
  customIssue: LimitIssue | null;
  accountsFault: AccountsFault | null;
  preview: AdminLimitsPreviewDto | null;
  /** seats taken now (instances); the calculator counts accounts, so the two can differ */
  seatsTaken: number;
  /** the unsaved seat count the preview was evaluated for, or null when it is the saved one */
  seatsDraft: number | null;
  busy: boolean;
  error: ProblemDetails | null;
  onRetry: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const accountsError = accountsErrorText(t, lang, customIssue, accountsFault);
  const status = preview ? overallStatus(preview) : null;
  const disk = preview ? diskFillPct(preview) : null;
  const builders = preview ? builderFillPct(preview) : null;
  return (
    <div className="relative flex flex-col gap-3 rounded-xl border border-border bg-surface2/40 p-4" aria-labelledby="lim-panel-h" data-testid="lim-panel">
      <h3 id="lim-panel-h" className="m-0 text-[1rem] font-extrabold">{t('lim_panel')}</h3>
      <fieldset className="m-0 border-0 p-0">
        <legend className="mb-1 text-[0.8rem] font-semibold">{t('lim_scenario')}</legend>
        <div className="flex flex-col gap-1.5">
          {(['today', 'seats', 'custom'] as const).map((id) => (
            <label key={id} className="flex items-start gap-2 text-[0.85rem] leading-snug">
              <input
                type="radio"
                name="lim-scenario"
                value={id}
                checked={scenario === id}
                onChange={() => setScenario(id)}
                data-testid={`lim-scenario-${id}`}
                className="mt-1"
              />
              <span>{id === 'today' ? t('lim_today') : id === 'seats' ? t('lim_seats') : t('lim_custom')}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {seatsDraft !== null ? <p className="m-0 text-[0.8rem] leading-relaxed text-muted" data-testid="lim-seats-draft">{t('lim_seats_draft', { n: formatNumber(seatsDraft, lang, 0) })}</p> : null}
      {scenario === 'custom' ? (
        <div>
          <Field id="lim-custom" label={t('lim_custom_h')} error={undefined}>
            {(p) => (
              <Input
                {...p}
                aria-describedby={[p['aria-describedby'], accountsError ? 'lim-accounts-alert' : null].filter(Boolean).join(' ') || undefined}
                aria-invalid={accountsError ? true : undefined}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                value={customText}
                onChange={(e) => setCustomText(e.target.value)}
                className="w-32 tabular-nums"
                data-testid="lim-custom-accounts"
              />
            )}
          </Field>
          {accountsError ? (
            <div id="lim-accounts-alert" role="alert" data-testid="lim-error-accounts" className="mt-1">
              <FieldError>{accountsError}</FieldError>
            </div>
          ) : null}
        </div>
      ) : null}
      {busy ? (
        <p className="m-0 text-[0.85rem] text-muted" role="status" data-testid="lim-loading">{t('lim_loading')}</p>
      ) : null}
      {error ? (
        <div className="flex flex-col items-start gap-2" data-testid="lim-preview-error">
          <ProblemAlert problem={error} className="mb-0!" />
          <button type="button" className={cn(btnGhost, 'h-11')} onClick={onRetry}>{t('lim_retry')}</button>
        </div>
      ) : null}
      {preview && status ? (
        <>
          <p role="status" className={cn('m-0 flex items-center gap-2 rounded-lg border px-3 py-2 text-[0.85rem] font-semibold', TONE[status])} data-testid="lim-status" aria-live="polite">
            <StatusIcon status={status} />
            <span>{tl(t, `lim_status_${status}`)}</span>
          </p>
          <p className="m-0 text-[0.85rem] leading-relaxed" data-testid="lim-summary">{limitsSummary(t, lang, preview)}</p>
          {preview.assumptions.accounts === 0 ? <p className="m-0 text-[0.8rem] text-muted">{t('lim_empty')}</p> : null}
          {scenario === 'today' && preview.assumptions.accounts !== seatsTaken ? (
            <p className="m-0 text-[0.75rem] leading-relaxed text-muted" data-testid="lim-accounts-note">{t('lim_accounts_note')}</p>
          ) : null}
          <p className="m-0 text-[0.75rem] leading-relaxed text-muted">
            {t('lim_avg_apk', { mb: formatNumber(preview.assumptions.avgApkMb.value, lang, 1) })}
            {preview.assumptions.avgApkMb.source === 'assumed' ? <span data-testid="lim-assumed-apk"> — {t('lim_assumed')}</span> : null}
            {'. '}
            {t('lim_avg_build', { min: formatNumber(preview.assumptions.avgBuildMinutes.value, lang, 1) })}
            {preview.assumptions.avgBuildMinutes.source === 'assumed' ? <span data-testid="lim-assumed-build"> — {t('lim_assumed')}</span> : null}
            {'. '}
            {t('lim_concurrency', { n: formatNumber(preview.assumptions.builderConcurrency, lang, 0) })}
            {'. '}
            {t('lim_window', { start: preview.assumptions.buildWindow.start, end: preview.assumptions.buildWindow.end, tz: preview.assumptions.buildWindow.tz })}
          </p>

          <h4 className="m-0 text-[0.85rem] font-bold">{t('lim_disk')}</h4>
          {preview.disk.status === 'unknown' ? (
            <p className="m-0 text-[0.8rem] text-muted">{t('lim_status_unknown')}</p>
          ) : (
            <>
              {disk ? <Meter label={t('lim_disk')} now={disk.now} worst={disk.worst} status={preview.disk.status} /> : null}
              <p className="m-0 text-[0.8rem] text-muted">
                {t('lim_disk_now', { now: mb(preview.disk.currentUsedMb, lang) })}
                {' · '}
                {t('lim_disk_worst', { worst: mb(preview.disk.worstCaseMb, lang) })}
                {' · '}
                {t('lim_disk_free', { free: signedMb(preview.disk.freeAfterWorstCaseMb, lang) })}
              </p>
            </>
          )}

          <h4 className="m-0 text-[0.85rem] font-bold">{t('lim_builders')}</h4>
          {builders != null ? <Meter label={t('lim_builders')} now={null} worst={builders} status={preview.builders.status} /> : null}
          <p className="m-0 text-[0.8rem] leading-relaxed text-muted">
            {t('lim_build_line', { used: formatNumber(preview.builders.worstCaseMinutes, lang, 1), window: formatNumber(preview.builders.windowMinutes, lang, 0) })}
          </p>
          {Number.isFinite(preview.builders.worstCaseMinutes) && preview.builders.worstCaseMinutes > preview.builders.windowMinutes ? (
            <p className="m-0 text-[0.8rem] leading-relaxed">{t('lim_hours', { duration: durationPhrase(t, lang, preview.builders.worstCaseMinutes) })}</p>
          ) : null}

          {preview.memory ? (
            <div data-testid="lim-memory">
              <h4 className="m-0 text-[0.85rem] font-bold">{t('lim_memory')}: {tl(t, `lim_status_${preview.memory.status}`)}</h4>
              <div className="mt-2">
                <Meter
                  label={t('lim_memory')}
                  now={preview.memory.budgetMb > 0 ? (preview.memory.usedMb / preview.memory.budgetMb) * 100 : null}
                  worst={preview.memory.budgetMb > 0 ? (preview.memory.worstCaseMb / preview.memory.budgetMb) * 100 : preview.memory.worstCaseMb > 0 ? 100 : 0}
                  status={preview.memory.status}
                />
              </div>
              <p className="m-0 mt-2 text-[0.8rem] leading-relaxed text-muted">
                {t('lim_memory_line', {
                  seats: formatNumber(preview.memory.seats, lang, 0),
                  worst: mb(preview.memory.worstCaseMb, lang),
                  budget: mb(preview.memory.budgetMb, lang),
                  each: formatNumber(preview.memory.perInstanceMb, lang, 0),
                })}
              </p>
              <p className="m-0 text-[0.8rem] text-muted">{t('lim_memory_now', { n: formatNumber(preview.memory.instancesNow, lang, 0), used: mb(preview.memory.usedMb, lang) })}</p>
            </div>
          ) : null}

          <h4 className="m-0 text-[0.85rem] font-bold">{t('lim_data')}</h4>
          <p className="m-0 text-[0.8rem] text-muted">
            {t('lim_disk_now', { now: mb(preview.dataAfterSuspend.currentMb, lang) })}
            {' · '}
            {t('lim_disk_worst', { worst: mb(preview.dataAfterSuspend.worstCaseMb, lang) })}
          </p>
          <p className="m-0 text-[0.75rem] leading-relaxed text-muted">{t('lim_keep')}</p>

          <h4 className="m-0 text-[0.85rem] font-bold">{t('lim_impact_h')}</h4>
          <p className="m-0 text-[0.85rem]" data-testid="lim-impact">{impactSentence(t, lang, preview.impacted.accountsOverNewLimits)}</p>
          {ADMIN_LIMIT_FIELDS.some((f) => preview.impacted.byLimit[f] > 0) ? (
            <ul className="m-0 list-disc pl-5 text-[0.8rem]">
              {ADMIN_LIMIT_FIELDS.filter((f) => preview.impacted.byLimit[f] > 0).map((f) => (
                <li key={f}>{t('lim_by', { label: labelOf(f), n: preview.impacted.byLimit[f] })}</li>
              ))}
            </ul>
          ) : null}

          <div className="sr-clip" data-testid="lim-figures">
            <table>
              <caption>{t('lim_table')}</caption>
              <thead>
                <tr>
                  <th>{t('lim_th_measure')}</th>
                  <th>{t('lim_th_now')}</th>
                  <th>{t('lim_th_worst')}</th>
                  <th>{t('lim_th_status')}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th>{t('lim_disk')}</th>
                  <td>{finiteText(preview.disk.currentUsedMb)}</td>
                  <td>{finiteText(preview.disk.worstCaseMb)}</td>
                  <td>{tl(t, `lim_status_${preview.disk.status}`)}</td>
                </tr>
                <tr>
                  <th>{t('lim_builders')}</th>
                  <td>—</td>
                  <td>{finiteText(preview.builders.worstCaseMinutes)}</td>
                  <td>{tl(t, `lim_status_${preview.builders.status}`)}</td>
                </tr>
                {preview.memory ? (
                  <tr>
                    <th>{t('lim_memory')}</th>
                    <td>{finiteText(preview.memory.usedMb)}</td>
                    <td>{finiteText(preview.memory.worstCaseMb)}</td>
                    <td>{tl(t, `lim_status_${preview.memory.status}`)}</td>
                  </tr>
                ) : null}
                <tr>
                  <th>{t('lim_data')}</th>
                  <td>{finiteText(preview.dataAfterSuspend.currentMb)}</td>
                  <td>{finiteText(preview.dataAfterSuspend.worstCaseMb)}</td>
                  <td>—</td>
                </tr>
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </div>
  );
}

function Meter({ label, now, worst, status }: { label: string; now: number | null; worst: number; status: CapacityStatus }) {
  const safeWorst = Number.isFinite(worst) ? worst : 0;
  const width = Math.max(0, Math.min(100, safeWorst));
  const mark = now == null || !Number.isFinite(now) ? null : Math.max(0, Math.min(100, now));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(width)}
      aria-valuetext={`${label}: ${Math.round(safeWorst)}%`}
      className="relative h-3 overflow-hidden rounded-lg border border-border bg-surface"
    >
      <div className={cn('h-full', BAR[status])} style={{ width: `${width}%` }} />
      {mark != null ? <div aria-hidden="true" className="absolute inset-y-0 w-0.5 bg-foreground" style={{ left: `${mark}%` }} /> : null}
    </div>
  );
}
