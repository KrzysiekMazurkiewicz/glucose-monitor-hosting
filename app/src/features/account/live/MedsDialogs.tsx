import { Loader2 } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApi } from '@/api/context';
import { READING_TYPES, MED_KINDS, MED_UNITS, GLUCOSE_UNITS } from '@/api/medsRules';
import { toProblem } from '@/api/problem';
import type { GlucoseUnit, MedicationDto, MedicationInput, MedKind, MedsIntakeItemDto, MedsReadingItemDto, MedUnit, ProblemDetails, ReadingType } from '@/api/types';
import { useLive } from '@/components/Live';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/input';
import { useIdempotencyKey } from '@/lib/idempotency';
import { cn } from '@/lib/utils';
import { validateIntake, validateMedication, validateReading, type FieldErrors } from './medsForms';
import { glucoseUnitLabel, nowMs, utcToZonedInput } from './medsModel';
import { medsText, type MedsText } from './medsText';
import { fill } from './text';

/*
 * Leki i pomiary: the three dialogs (medication, intake, reading). Each validates before the request with the backend's rules (medsForms),
 * keeps one Idempotency-Key per logical save (a double click or a retry after a network error is one entry), asks before it deletes,
 * and shows the server's problem when the request still fails. Times are typed on the person's wall clock, not the browser's.
 */

const field = 'flex min-w-0 flex-col gap-1.5';
const label = 'text-[0.85rem] font-semibold';

/** a number as it goes into an input: no grouping, the decimal sign of the language */
const inputNum = (v: number | null | undefined, lang: string): string => (v == null ? '' : String(v).replace('.', lang.startsWith('en') ? '.' : ','));

function Err({ id, msg }: { id: string; msg?: string | undefined }) {
  return msg ? <p id={id} className="m-0 text-[0.8rem] font-semibold text-bad" data-testid={id}>{msg}</p> : null;
}

/** the footer of a dialog: delete with a second click to confirm (edit only), cancel, save */
function Footer({ D, busy, saveLabel, canDelete, confirm, setConfirm, onDelete, extra }: {
  D: MedsText['dlg'];
  busy: boolean;
  saveLabel?: string;
  canDelete: boolean;
  confirm: boolean;
  setConfirm: (v: boolean) => void;
  onDelete: () => void;
  extra?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
      <span className="flex flex-wrap items-center gap-2">
        {canDelete ? (
          confirm ? (
            <>
              <span className="text-[0.85rem] font-semibold text-accent" role="alert">{D.confirmDelete}</span>
              <Button type="button" variant="outlineDanger" size="sm" disabled={busy} onClick={onDelete} data-testid="meds-delete-yes">{D.confirmYes}</Button>
            </>
          ) : (
            <Button type="button" variant="ghost" size="sm" onClick={() => setConfirm(true)} data-testid="meds-delete">{D.delete}</Button>
          )
        ) : null}
        {extra}
      </span>
      <span className="flex gap-2">
        <DialogClose asChild><Button type="button" variant="secondary" disabled={busy}>{D.cancel}</Button></DialogClose>
        <Button type="submit" disabled={busy} data-testid="meds-save">
          {busy ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
          {busy ? D.saving : saveLabel ?? D.save}
        </Button>
      </span>
    </div>
  );
}

function Segment<T extends string>({ name, items, value, onChange, format, testPrefix }: { name: string; items: readonly T[]; value: T; onChange: (v: T) => void; format: (v: T) => string; testPrefix: string }) {
  return (
    <div role="group" aria-label={name} className="flex flex-wrap gap-1.5">
      {items.map((v) => (
        <button
          key={v}
          type="button"
          aria-pressed={value === v}
          onClick={() => onChange(v)}
          data-testid={`${testPrefix}-${v}`}
          className={cn('flex min-h-11 items-center rounded-full border px-3.5 text-[0.85rem] font-semibold', value === v ? 'border-foreground bg-foreground text-background' : 'border-border bg-surface text-muted hover:text-foreground')}
        >
          {format(v)}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------- medication
export function MedicationDialog({ open, onOpenChange, med, hasHistory, subscriptionId, onDone }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** a medication to edit; absent = a new one */
  med?: MedicationDto | null;
  /** it has recorded intakes (it cannot be deleted, only archived) */
  hasHistory?: boolean;
  subscriptionId?: string | undefined;
  onDone: () => void;
}) {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const M = medsText(lang);
  const D = M.dlg;
  const api = useApi();
  const { toast } = useLive();
  const key = useIdempotencyKey();
  const uid = useId();
  const editing = !!med;
  const [name, setName] = useState(med?.name ?? '');
  const [kind, setKind] = useState<MedKind>(med?.kind ?? 'insulin_rapid');
  const [unit, setUnit] = useState<MedUnit>(med?.unit ?? 'u');
  const [dose, setDose] = useState(inputNum(med?.defaultDose, lang));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);

  async function run(job: () => Promise<void>, done: string) {
    setBusy(true);
    setProblem(null);
    try {
      await job();
      key.settle();
      toast(done);
      onDone();
      onOpenChange(false);
    } catch (e) {
      setProblem(toProblem(e));
    }
    setBusy(false);
  }

  function save() {
    const v = validateMedication({ name, kind, unit, defaultDose: dose }, M.err, lang, M.units);
    setErrors(v.errors);
    if (!v.body) return;
    const body: MedicationInput = v.body;
    void run(async () => {
      if (editing) await api.updateMedication(med!.id, body);
      else await api.createMedication(body, key.keyFor(JSON.stringify(body)), subscriptionId);
    }, D.savedMed);
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o); }}>
      <DialogContent title={editing ? D.medEdit : D.medNew} data-testid="med-dialog">
        <form className="flex flex-col gap-4" noValidate onSubmit={(e) => { e.preventDefault(); save(); }}>
          {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
          {Object.keys(errors).length ? <p className="m-0 text-[0.85rem] font-semibold text-bad" role="alert">{M.err.fix}</p> : null}
          <label className={field}>
            <span className={label}>{D.name}</span>
            <Input value={name} maxLength={80} placeholder={D.namePh} onChange={(e) => setName(e.target.value)} aria-invalid={!!errors.name} aria-describedby={errors.name ? `${uid}-name` : undefined} data-testid="med-name" />
            <Err id={`${uid}-name`} msg={errors.name} />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className={field}>
              <span className={label}>{D.kind}</span>
              <Select value={kind} onChange={(e) => setKind(e.target.value as MedKind)} data-testid="med-kind">
                {MED_KINDS.map((k) => <option key={k} value={k}>{M.kinds[k]}</option>)}
              </Select>
            </label>
            <label className={field}>
              <span className={label}>{D.unit}</span>
              <Select value={unit} onChange={(e) => setUnit(e.target.value as MedUnit)} data-testid="med-unit">
                {MED_UNITS.map((u) => <option key={u} value={u}>{M.unitsLong[u]}</option>)}
              </Select>
            </label>
          </div>
          <label className={field}>
            <span className={label}>{D.defaultDose}</span>
            <Input inputMode="decimal" value={dose} onChange={(e) => setDose(e.target.value)} aria-invalid={!!errors.defaultDose} aria-describedby={errors.defaultDose ? `${uid}-dose` : undefined} data-testid="med-dose" />
            <Err id={`${uid}-dose`} msg={errors.defaultDose} />
          </label>
          {editing && hasHistory ? <p className="m-0 text-[0.85rem] text-muted" data-testid="med-in-use">{D.inUse}</p> : null}
          {editing ? <p className="m-0 text-[0.8rem] text-muted">{D.archiveHint}</p> : null}
          <Footer
            D={D}
            busy={busy}
            canDelete={editing && !hasHistory}
            confirm={confirm}
            setConfirm={setConfirm}
            onDelete={() => void run(() => api.deleteMedication(med!.id), D.deletedMed)}
            extra={editing ? (
              <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void run(async () => { await api.updateMedication(med!.id, { archived: !med!.archived }); }, med!.archived ? D.restored : D.archived)} data-testid="med-archive">
                {med!.archived ? D.restore : D.archive}
              </Button>
            ) : null}
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------- intake
export interface IntakeMed { id: string; name: string; unit: MedUnit; defaultDose: number | null }

export function IntakeDialog({ open, onOpenChange, med, entry, timeZone, onDone }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  med: IntakeMed;
  /** an intake to edit; absent = a new one at another time or with another dose than the quick save */
  entry?: MedsIntakeItemDto | null;
  timeZone: string;
  onDone: () => void;
}) {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const M = medsText(lang);
  const D = M.dlg;
  const api = useApi();
  const { toast } = useLive();
  const key = useIdempotencyKey();
  const uid = useId();
  const editing = !!entry;
  const [dose, setDose] = useState(inputNum(entry ? entry.dose : med.defaultDose, lang));
  const [when, setWhen] = useState(() => utcToZonedInput(entry ? entry.at : nowMs(), timeZone));
  const [note, setNote] = useState(entry?.note ?? '');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);

  async function run(job: () => Promise<void>, done: string) {
    setBusy(true);
    setProblem(null);
    try {
      await job();
      key.settle();
      toast(done);
      onDone();
      onOpenChange(false);
    } catch (e) {
      setProblem(toProblem(e));
    }
    setBusy(false);
  }

  function save() {
    const v = validateIntake({ dose, when, note }, med.unit, timeZone, nowMs(), M.err, lang, M.units);
    setErrors(v.errors);
    if (!v.body) return;
    const body = v.body;
    void run(async () => {
      if (editing) await api.updateIntake(entry!.id, body);
      else await api.createIntake({ medicationId: med.id, ...body }, key.keyFor(JSON.stringify({ id: med.id, ...body })));
    }, D.savedEntry);
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o); }}>
      <DialogContent title={`${editing ? D.intakeEdit : D.intakeNew}: ${med.name}`} description={fill(D.desc, { tz: timeZone })} data-testid="intake-dialog">
        <form className="flex flex-col gap-4" noValidate onSubmit={(e) => { e.preventDefault(); save(); }}>
          {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
          {Object.keys(errors).length ? <p className="m-0 text-[0.85rem] font-semibold text-bad" role="alert">{M.err.fix}</p> : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className={field}>
              <span className={label}>{`${D.dose} (${M.units[med.unit]})`}</span>
              <Input inputMode="decimal" value={dose} onChange={(e) => setDose(e.target.value)} aria-invalid={!!errors.dose} aria-describedby={errors.dose ? `${uid}-dose` : undefined} data-testid="intake-dose" />
              <Err id={`${uid}-dose`} msg={errors.dose} />
            </label>
            <label className={field}>
              <span className={label}>{D.when}</span>
              <Input type="datetime-local" required value={when} onChange={(e) => setWhen(e.target.value)} aria-invalid={!!errors.when} aria-describedby={errors.when ? `${uid}-when` : undefined} data-testid="intake-when" />
              <Err id={`${uid}-when`} msg={errors.when} />
            </label>
          </div>
          <label className={field}>
            <span className={label}>{D.note}</span>
            <textarea
              value={note}
              maxLength={200}
              rows={2}
              onChange={(e) => setNote(e.target.value)}
              aria-invalid={!!errors.note}
              aria-describedby={errors.note ? `${uid}-note` : undefined}
              data-testid="intake-note"
              className="min-h-[64px] w-full rounded-xl border-2 border-border bg-surface px-3 py-2 text-[1rem] focus-visible:border-primary"
            />
            <Err id={`${uid}-note`} msg={errors.note} />
          </label>
          <Footer D={D} busy={busy} canDelete={editing} confirm={confirm} setConfirm={setConfirm} onDelete={() => void run(() => api.deleteIntake(entry!.id), D.deletedEntry)} />
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------- reading
export function ReadingDialog({ open, onOpenChange, entry, subscriptionId, units, timeZone, onDone }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** a reading to edit; absent = a new one */
  entry?: MedsReadingItemDto | null;
  subscriptionId?: string | undefined;
  /** the glucose units of the instance (the default unit of a new glucose reading) */
  units: GlucoseUnit;
  timeZone: string;
  onDone: () => void;
}) {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const M = medsText(lang);
  const D = M.dlg;
  const api = useApi();
  const { toast } = useLive();
  const key = useIdempotencyKey();
  const uid = useId();
  const editing = !!entry;
  const [type, setType] = useState<ReadingType>(entry?.type ?? 'glucose');
  const [value, setValue] = useState(inputNum(entry?.value, lang));
  const [value2, setValue2] = useState(inputNum(entry?.value2, lang));
  const [unit, setUnit] = useState<GlucoseUnit>(entry?.type === 'glucose' ? (entry.unit === 'mmol' ? 'mmol' : 'mg/dl') : units);
  const [when, setWhen] = useState(() => utcToZonedInput(entry ? entry.at : nowMs(), timeZone));
  const [note, setNote] = useState(entry?.note ?? '');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);

  async function run(job: () => Promise<void>, done: string) {
    setBusy(true);
    setProblem(null);
    try {
      await job();
      key.settle();
      toast(done);
      onDone();
      onOpenChange(false);
    } catch (e) {
      setProblem(toProblem(e));
    }
    setBusy(false);
  }

  function save() {
    const v = validateReading({ type, value, value2, unit, when, note }, timeZone, nowMs(), M.err, lang);
    setErrors(v.errors);
    if (!v.body) return;
    const b = v.body;
    void run(async () => {
      if (editing) {
        await api.updateReading(entry!.id, { at: b.at, value: b.value, ...(type === 'blood_pressure' ? { value2: b.value2 } : {}), ...(type === 'glucose' ? { unit } : {}), note: b.note });
      } else {
        const input = { type: b.type, at: b.at, value: b.value, ...(b.value2 != null ? { value2: b.value2 } : {}), ...(b.unit ? { unit: b.unit } : {}), note: b.note };
        await api.createReading(input, key.keyFor(JSON.stringify(input)), subscriptionId);
      }
    }, D.savedEntry);
  }

  const unitText = type === 'glucose' ? glucoseUnitLabel(unit) : type === 'weight' ? 'kg' : type === 'ketones' ? 'mmol/L' : type === 'temperature' ? '°C' : '';

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o); }}>
      <DialogContent title={editing ? `${D.readingEdit}: ${M.types[type]}` : D.readingNew} description={fill(D.desc, { tz: timeZone })} data-testid="reading-dialog">
        <form className="flex flex-col gap-4" noValidate onSubmit={(e) => { e.preventDefault(); save(); }}>
          {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
          {Object.keys(errors).length ? <p className="m-0 text-[0.85rem] font-semibold text-bad" role="alert">{M.err.fix}</p> : null}
          {!editing ? (
            <div className="flex flex-col gap-1.5">
              <span className={label}>{D.type}</span>
              <Segment name={D.type} items={READING_TYPES} value={type} onChange={(t) => { setType(t); setErrors({}); }} format={(t) => M.types[t]} testPrefix="reading-type" />
            </div>
          ) : null}
          {type === 'blood_pressure' ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className={field}>
                <span className={label}>{D.systolic}</span>
                <Input inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={!!errors.value} aria-describedby={errors.value ? `${uid}-value` : undefined} data-testid="reading-value" />
                <Err id={`${uid}-value`} msg={errors.value} />
              </label>
              <label className={field}>
                <span className={label}>{D.diastolic}</span>
                <Input inputMode="numeric" value={value2} onChange={(e) => setValue2(e.target.value)} aria-invalid={!!errors.value2} aria-describedby={errors.value2 ? `${uid}-value2` : undefined} data-testid="reading-value2" />
                <Err id={`${uid}-value2`} msg={errors.value2} />
              </label>
            </div>
          ) : (
            <label className={field}>
              <span className={label}>{`${D.value} (${unitText})`}</span>
              <Input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={!!errors.value} aria-describedby={errors.value ? `${uid}-value` : undefined} data-testid="reading-value" />
              <Err id={`${uid}-value`} msg={errors.value} />
            </label>
          )}
          {type === 'glucose' ? (
            <div className="flex flex-col gap-1.5">
              <span className={label}>{D.glucoseUnit}</span>
              <Segment name={D.glucoseUnit} items={GLUCOSE_UNITS} value={unit} onChange={(u) => { setUnit(u); setErrors({}); }} format={glucoseUnitLabel} testPrefix="reading-unit" />
            </div>
          ) : null}
          <label className={field}>
            <span className={label}>{D.when}</span>
            <Input type="datetime-local" required value={when} onChange={(e) => setWhen(e.target.value)} aria-invalid={!!errors.when} aria-describedby={errors.when ? `${uid}-when` : undefined} data-testid="reading-when" />
            <Err id={`${uid}-when`} msg={errors.when} />
          </label>
          <label className={field}>
            <span className={label}>{D.note}</span>
            <textarea
              value={note}
              maxLength={200}
              rows={2}
              onChange={(e) => setNote(e.target.value)}
              aria-invalid={!!errors.note}
              aria-describedby={errors.note ? `${uid}-note` : undefined}
              data-testid="reading-note"
              className="min-h-[64px] w-full rounded-xl border-2 border-border bg-surface px-3 py-2 text-[1rem] focus-visible:border-primary"
            />
            <Err id={`${uid}-note`} msg={errors.note} />
          </label>
          {!editing ? (
            <p className="m-0 text-[0.8rem] text-muted" data-testid="reading-hba1c-hint">
              {D.hba1c}{' '}
              <Link to={`/dashboard/journal${subscriptionId ? `?i=${subscriptionId}` : ''}`} className="font-semibold">{M.editInJournal}</Link>
            </p>
          ) : null}
          <Footer D={D} busy={busy} canDelete={editing} confirm={confirm} setConfirm={setConfirm} onDelete={() => void run(() => api.deleteReading(entry!.id), D.deletedEntry)} />
        </form>
      </DialogContent>
    </Dialog>
  );
}
