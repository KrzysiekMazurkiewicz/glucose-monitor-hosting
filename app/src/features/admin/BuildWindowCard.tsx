import { CalendarClock } from 'lucide-react';
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { AapsBuildWindowAdminDto, AapsBuildWindowDto, ProblemDetails } from '@/api/types';
import { FieldError } from '@/components/Field';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { Input, Select } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useAsync } from '@/lib/async';
import { ALL_DAYS, crossesMidnight, fromFieldProblems, sameWindow, timezoneOptions, validateWindow, type WindowErrorCode, type WindowErrors, type WindowField } from '@/lib/buildWindow';
import { cn } from '@/lib/utils';

type Save = { s: 'idle' } | { s: 'saving' } | { s: 'saved' } | { s: 'error'; problem: ProblemDetails };

const ERR_KEY = {
  start: { required: 'bw_err_time_required', format: 'bw_err_time_format', same: 'bw_err_same', invalid: 'bw_err_time_format', empty: 'bw_err_time_required' },
  end: { required: 'bw_err_time_required', format: 'bw_err_time_format', same: 'bw_err_same', invalid: 'bw_err_time_format', empty: 'bw_err_time_required' },
  timezone: { required: 'bw_err_tz', format: 'bw_err_tz', same: 'bw_err_tz', invalid: 'bw_err_tz', empty: 'bw_err_tz' },
  days: { required: 'bw_err_days_empty', format: 'bw_err_days_invalid', same: 'bw_err_days_invalid', invalid: 'bw_err_days_invalid', empty: 'bw_err_days_empty' },
} as const satisfies Record<WindowField, Record<WindowErrorCode, string>>;

/** weekday names from the browser (Mon = 1 … Sun = 7); the short label has no trailing dot so the full name still contains it */
function weekdayNames(lang: string): { short: string; long: string }[] {
  const short = new Intl.DateTimeFormat(lang, { weekday: 'short', timeZone: 'UTC' });
  const long = new Intl.DateTimeFormat(lang, { weekday: 'long', timeZone: 'UTC' });
  return ALL_DAYS.map((d) => {
    const at = new Date(Date.UTC(2024, 0, d)); // 2024-01-01 is a Monday
    return { short: short.format(at).replace(/\.$/, ''), long: long.format(at) };
  });
}

/** native checkbox with role=switch; track and thumb are drawn from theme tokens (AA in both themes) and the whole row is the label */
function Switch({ id, checked, onChange, label, hint, hintId }: { id: string; checked: boolean; onChange: (v: boolean) => void; label: string; hint: string; hintId: string }) {
  return (
    <div className="grid gap-1">
      <label htmlFor={id} className="flex cursor-pointer items-center gap-3 font-bold">
        <input id={id} type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-describedby={hintId} className="peer sr-only" data-testid="bw-allday" />
        <span aria-hidden="true" className="relative block h-7 w-12 shrink-0 rounded-full peer-focus-visible:outline-solid peer-focus-visible:outline-[3px] peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary">
          <span className={cn('absolute inset-0 rounded-full border-2 transition-colors', checked ? 'border-primary bg-primary' : 'border-input-border bg-surface2')} />
          <span className={cn('absolute left-1 top-1 h-5 w-5 rounded-full transition-transform', checked ? 'translate-x-5 bg-primary-foreground' : 'bg-muted')} />
        </span>
        <span>{label}</span>
      </label>
      <span id={hintId} className="pl-[60px] text-[0.92rem] text-muted">{hint}</span>
    </div>
  );
}

function TimeField({ id, label, hint, value, error, disabled, onChange, inputRef, testId }: { id: string; label: string; hint: string; value: string; error: string | null; disabled: boolean; onChange: (v: string) => void; inputRef: (el: HTMLInputElement | null) => void; testId: string }) {
  const hintId = `${id}-hint`;
  const errId = `${id}-err`;
  return (
    <div className="grid min-w-0 gap-1.5">
      <label htmlFor={id} className="font-bold">{label}</label>
      <Input
        id={id}
        ref={inputRef}
        type="time"
        step={60}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
       
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${hintId} ${errId}` : hintId}
        className="tabular-nums"
        data-testid={testId}
      />
      <span id={hintId} className="text-[0.92rem] text-muted">{hint}</span>
      {error ? <div role="alert"><FieldError id={errId}>{error}</FieldError></div> : null}
    </div>
  );
}

function WindowForm({ initial, onLoaded }: { initial: AapsBuildWindowAdminDto; onLoaded: (w: AapsBuildWindowAdminDto) => void }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const api = useApi();
  const uid = useId();
  const [saved, setSaved] = useState<AapsBuildWindowAdminDto>(initial);
  const [draft, setDraft] = useState<AapsBuildWindowDto>({ enabled: initial.enabled, start: initial.start, end: initial.end, timezone: initial.timezone, days: [...initial.days] });
  const [serverErrors, setServerErrors] = useState<WindowErrors>({});
  const [showAll, setShowAll] = useState(false);
  const [save, setSave] = useState<Save>({ s: 'idle' });
  const refs = useRef<Partial<Record<WindowField, HTMLElement | null>>>({});

  const names = weekdayNames(lang);
  const local = validateWindow(draft);
  const errors: WindowErrors = {};
  if (draft.enabled) {
    for (const f of ['start', 'end', 'timezone', 'days'] as const) {
      const code = serverErrors[f] ?? (showAll ? local[f] : undefined);
      if (code) errors[f] = code;
    }
  }
  const msg = (f: WindowField): string | null => (errors[f] ? t(ERR_KEY[f][errors[f]!]) : null);
  const dirty = !sameWindow(draft, saved);
  const busy = save.s === 'saving';
  const off = !draft.enabled;
  const tz = timezoneOptions(draft.timezone);

  const edit = (patch: Partial<AapsBuildWindowDto>, field?: WindowField) => {
    setDraft((d) => ({ ...d, ...patch }));
    if (save.s !== 'saving') setSave({ s: 'idle' });
    if (field) setServerErrors((e) => ({ ...e, [field]: undefined }));
    // the two times are checked together (start ≠ end)
    if (field === 'start' || field === 'end') setServerErrors((e) => ({ ...e, start: undefined, end: undefined }));
  };

  const toggleAllDay = (allDay: boolean) => {
    if (save.s !== 'saving') setSave({ s: 'idle' });
    setServerErrors({});
    // switching to "around the clock" must never send half-typed, invalid window values: those fall back to the saved ones
    setDraft((d) => {
      if (!allDay) return { ...d, enabled: true };
      const base = Object.keys(validateWindow(d)).length ? saved : d;
      return { enabled: false, start: base.start, end: base.end, timezone: base.timezone, days: [...base.days] };
    });
  };

  const toggleDay = (n: number) => {
    edit({ days: draft.days.includes(n) ? draft.days.filter((x) => x !== n) : [...draft.days, n].sort((a, b) => a - b) }, 'days');
  };

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (busy) return;
    if (draft.enabled) {
      const bad = validateWindow(draft);
      const first = (['start', 'end', 'days', 'timezone'] as const).find((f) => bad[f]);
      if (first) {
        setShowAll(true);
        refs.current[first]?.focus();
        return;
      }
    }
    setSave({ s: 'saving' });
    try {
      const out = await api.updateAapsBuildWindow({ ...draft, days: [...draft.days].sort((a, b) => a - b) });
      setSaved(out);
      setDraft({ enabled: out.enabled, start: out.start, end: out.end, timezone: out.timezone, days: [...out.days] });
      setServerErrors({});
      setShowAll(false);
      setSave({ s: 'saved' });
      onLoaded(out);
    } catch (e) {
      const problem = toProblem(e);
      if (problem.code === 'aaps_window_invalid' && problem.errors?.length) {
        const fe = fromFieldProblems(problem.errors);
        setServerErrors(fe);
        const first = (['start', 'end', 'days', 'timezone'] as const).find((f) => fe[f]);
        if (first) window.setTimeout(() => refs.current[first]?.focus(), 0);
      }
      setSave({ s: 'error', problem });
    }
  };

  // "Nearest start" comes from the backend (`next_window_start`) – the UI never works it out itself
  let next: ReactNode = <span data-testid="bw-next-value">{t('bw_next_unknown')}</span>;
  if (!saved.enabled) next = <span data-testid="bw-next-value">{t('bw_next_now')}</span>;
  else if (saved.next_window_start && !Number.isNaN(Date.parse(saved.next_window_start))) {
    const at = Date.parse(saved.next_window_start);
    const text = new Intl.DateTimeFormat(lang, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: saved.timezone }).format(at);
    next = <time dateTime={saved.next_window_start} data-testid="bw-next-value">{text} ({saved.timezone})</time>;
  }

  const dayErr = msg('days');
  const dayErrId = `${uid}-days-err`;
  const tzErr = msg('timezone');
  return (
    <form onSubmit={(e) => void submit(e)} noValidate data-testid="bw-form" aria-busy={busy}>
      <p className="mt-0 text-[0.95rem] text-muted">{t('bw_intro')}</p>
      <div className="grid gap-5">
        <Switch id={`${uid}-allday`} checked={off} onChange={toggleAllDay} label={t('bw_allday')} hint={t('bw_allday_hint')} hintId={`${uid}-allday-hint`} />

        <div className="grid gap-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <TimeField
              id={`${uid}-start`}
              label={t('bw_from')}
              hint={t('bw_time_hint')}
              value={draft.start}
              error={msg('start')}
              disabled={off || busy}
              onChange={(v) => edit({ start: v }, 'start')}
              inputRef={(el) => { refs.current.start = el; }}
              testId="bw-start"
            />
            <TimeField
              id={`${uid}-end`}
              label={t('bw_to')}
              hint={t('bw_time_hint')}
              value={draft.end}
              error={msg('end')}
              disabled={off || busy}
              onChange={(v) => edit({ end: v }, 'end')}
              inputRef={(el) => { refs.current.end = el; }}
              testId="bw-end"
            />
          </div>
          {!off && crossesMidnight(draft) ? <p className="m-0 text-[0.92rem] text-muted" data-testid="bw-overnight">{t('bw_overnight', { start: draft.start, end: draft.end })}</p> : null}

          <fieldset className="m-0 min-w-0 border-0 p-0" aria-describedby={dayErr ? `${uid}-days-hint ${dayErrId}` : `${uid}-days-hint`} disabled={off || busy}>
            <legend className="mb-1.5 p-0 font-bold">{t('bw_days')}</legend>
            <div className="flex flex-wrap gap-2" data-testid="bw-days">
              {names.map((d, i) => {
                const n = i + 1;
                const on = draft.days.includes(n);
                return (
                  <button
                    key={n}
                    type="button"
                    ref={i === 0 ? (el) => { refs.current.days = el; } : undefined}
                    aria-pressed={on}
                    aria-label={d.long}
                    onClick={() => toggleDay(n)}
                    data-testid={`bw-day-${n}`}
                    className={cn(
                      'inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-[10px] border-2 px-2.5 font-bold disabled:cursor-not-allowed disabled:opacity-60',
                      on ? 'border-primary bg-primary text-primary-foreground' : 'border-input-border bg-surface text-foreground hover:bg-surface2',
                    )}
                  >
                    <span aria-hidden="true">{d.short}</span>
                  </button>
                );
              })}
            </div>
            <span id={`${uid}-days-hint`} className="mt-1.5 block text-[0.92rem] text-muted">{t('bw_days_hint')}</span>
            {dayErr ? <div role="alert" className="mt-1.5"><FieldError id={dayErrId}>{dayErr}</FieldError></div> : null}
          </fieldset>

          <div className="grid min-w-0 gap-1.5 sm:max-w-sm">
            <label htmlFor={`${uid}-tz`} className="font-bold">{t('bw_tz')}</label>
            <Select
              id={`${uid}-tz`}
              ref={(el) => { refs.current.timezone = el; }}
              value={draft.timezone}
              disabled={off || busy}
              onChange={(e) => edit({ timezone: e.target.value }, 'timezone')}
              aria-invalid={tzErr ? true : undefined}
              aria-describedby={tzErr ? `${uid}-tz-err` : undefined}
              data-testid="bw-tz"
            >
              <optgroup label={t('bw_tz_common')}>{tz.common.map((z) => <option key={z} value={z}>{z}</option>)}</optgroup>
              {tz.europe.length ? <optgroup label={t('bw_tz_europe')}>{tz.europe.map((z) => <option key={z} value={z}>{z}</option>)}</optgroup> : null}
            </Select>
            {tzErr ? <div role="alert"><FieldError id={`${uid}-tz-err`}>{tzErr}</FieldError></div> : null}
          </div>
        </div>

        <div className="rounded-xl border border-border bg-surface2 px-4 py-3" data-testid="bw-next">
          <div className="text-[0.88rem] font-bold uppercase tracking-[0.04em] text-muted">{t('bw_next')}</div>
          <div className="mt-0.5 text-[1.1rem] font-bold" aria-live="polite">{next}</div>
          {dirty ? <div className="mt-0.5 text-[0.88rem] text-muted" data-testid="bw-next-pending">{t('bw_next_pending')}</div> : null}
        </div>

        <p className="m-0 rounded-xl border border-info bg-info-bg px-4 py-3 text-[0.92rem]" data-testid="bw-note">{t('bw_not_interrupt')}</p>

        {save.s === 'error' ? <ProblemAlert problem={save.problem} title={t('bw_save_failed')} className="mb-0" /> : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={busy || !dirty} data-testid="bw-save">{busy ? t('bw_saving') : t('bw_save')}</Button>
          <p role="status" aria-live="polite" className="m-0 font-semibold text-ok" data-testid="bw-status">{save.s === 'saved' ? t('bw_saved') : ''}</p>
        </div>
      </div>
    </form>
  );
}

/** Admin card "Okno budowania APK" – GET/PUT /v1/admin/aaps/build-window */
export function BuildWindowCard() {
  const { t } = useTranslation();
  const api = useApi();
  const win = useAsync((s) => api.getAapsBuildWindow({ signal: s }), [api]);
  return (
    <Card className="mb-5" role="region" aria-labelledby="adm-bw-h" data-testid="build-window">
      <CardTitle><span id="adm-bw-h" className="inline-flex items-center gap-2"><CalendarClock aria-hidden="true" className="h-5 w-5" />{t('bw_h')}</span></CardTitle>
      {win.status === 'error' ? <ProblemAlert problem={win.error} onRetry={win.reload} /> : null}
      {win.data ? <WindowForm key="form" initial={win.data} onLoaded={win.setData} /> : win.status === 'loading' ? <Skeleton className="h-40" /> : null}
    </Card>
  );
}
