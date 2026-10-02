import { Loader2, X } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { ActivityIntensity, JournalEntryDto, JournalEntryInput, JournalKind, ProblemDetails } from '@/api/types';
import { useLive } from '@/components/Live';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useIdempotencyKey } from '@/lib/idempotency';
import { cn } from '@/lib/utils';
import { journalText } from './journalText';
import { nsText } from './nsText';
import { fill } from './text';

/*
 * New / edit journal entry. Fields follow the kind (the backend's rules): a meal needs a name or carbs, insulin a
 * dose, activity a duration or a name, a note text, HbA1c a value. Saved entries are notes – never sent to the pump.
 */

export const KINDS: JournalKind[] = ['meal', 'insulin', 'activity', 'note', 'hba1c'];
export const KIND_COLOR: Record<JournalKind, { bg: string; fg: string }> = {
  meal: { bg: '#E39A2E', fg: '#14201E' },
  insulin: { bg: '#4F72B8', fg: '#FFFFFF' },
  activity: { bg: '#3FA372', fg: '#14201E' },
  note: { bg: '#8A9492', fg: '#14201E' },
  hba1c: { bg: '#8A5BB0', fg: '#FFFFFF' },
};
const TAG_RE = /^[\p{L}\p{N}_-]{1,24}$/u;

/** "YYYY-MM-DDTHH:mm" in the browser's local time (what <input type="datetime-local"> shows) */
function localInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
const toNum = (s: string): number | null => {
  const v = s.trim().replace(',', '.');
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};

export function EntryDialog({
  open,
  onOpenChange,
  subscriptionId,
  entry,
  initialKind = 'meal',
  suggestions = [],
  loopMeals = [],
  attachAt,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  subscriptionId?: string;
  /** an own entry to edit; absent = a new one */
  entry?: JournalEntryDto | null;
  initialKind?: JournalKind;
  suggestions?: string[];
  /** meals from the loop (Nightscout) without a description – a new meal near one of them can describe it instead */
  loopMeals?: { at: string; carbs: number | null }[];
  /** describe this loop meal ("Describe" on a Nightscout row) */
  attachAt?: string;
  onSaved: (e: JournalEntryDto | null) => void;
}) {
  const { i18n } = useTranslation();
  const T = journalText(i18n.language);
  const d = T.dialog;
  const api = useApi();
  const { toast } = useLive();
  const key = useIdempotencyKey();
  const uid = useId();
  const [kind, setKind] = useState<JournalKind>(entry?.kind ?? initialKind);
  const [when, setWhen] = useState(localInput(entry ? new Date(entry.at) : attachAt ? new Date(attachAt) : new Date()));
  const [attach, setAttach] = useState(true);
  const [title, setTitle] = useState(entry?.title ?? '');
  const [carbs, setCarbs] = useState(entry?.carbs != null ? String(entry.carbs) : '');
  const [insulin, setInsulin] = useState(entry?.insulin != null ? String(entry.insulin) : '');
  const [minutes, setMinutes] = useState(entry?.minutes != null ? String(entry.minutes) : '');
  const [intensity, setIntensity] = useState<ActivityIntensity | null>(entry?.intensity ?? null);
  const [value, setValue] = useState(entry?.value != null ? String(entry.value) : '');
  const [note, setNote] = useState(entry?.note ?? '');
  const [tags, setTags] = useState<string[]>(entry?.tags ?? []);
  const [tagDraft, setTagDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const editing = !!entry;
  const NT = nsText(i18n.language).journal;
  // the loop meal this entry describes: kept when editing a description; for a new meal the nearest one within ±30 min
  const candidate = (() => {
    if (entry) return entry.attachedTo ? { at: entry.attachedTo, carbs: null as number | null } : null;
    if (kind !== 'meal') return null;
    if (attachAt) return loopMeals.find((m) => m.at === attachAt) ?? { at: attachAt, carbs: null };
    const t = new Date(when).getTime();
    return loopMeals.filter((m) => Math.abs(Date.parse(m.at) - t) <= 30 * 60_000).sort((a, b) => Math.abs(Date.parse(a.at) - t) - Math.abs(Date.parse(b.at) - t))[0] ?? null;
  })();
  const attaching = !!candidate && (attach || !!entry?.attachedTo);

  function addTag(raw: string) {
    const t = raw.trim().replace(/^#/, '').toLowerCase();
    if (!t || !TAG_RE.test(t) || tags.includes(t) || tags.length >= 8) return;
    setTags([...tags, t]);
    setTagDraft('');
  }

  async function save() {
    setBusy(true);
    setProblem(null);
    const draftTag = tagDraft.trim().replace(/^#/, '').toLowerCase();
    const allTags = draftTag && TAG_RE.test(draftTag) && !tags.includes(draftTag) ? [...tags, draftTag].slice(0, 8) : tags;
    const body: JournalEntryInput = {
      kind,
      at: attaching ? candidate!.at : new Date(when).toISOString(),
      title: kind === 'meal' || kind === 'activity' || kind === 'note' ? title.trim() || null : null,
      carbs: kind === 'meal' && !attaching ? toNum(carbs) : null,
      insulin: kind === 'insulin' ? toNum(insulin) : null,
      minutes: kind === 'activity' ? toNum(minutes) : null,
      intensity: kind === 'activity' ? intensity : null,
      value: kind === 'hba1c' ? toNum(value) : null,
      tags: allTags,
      note: note.trim() || null,
      ...(attaching && !editing ? { attachTo: candidate!.at } : {}),
    };
    try {
      const saved = editing
        ? await api.updateJournalEntry(entry!.id, { at: body.at, title: body.title, carbs: body.carbs, insulin: body.insulin, minutes: body.minutes, intensity: body.intensity, value: body.value, tags: body.tags, note: body.note })
        : await api.createJournalEntry(body, key.keyFor(JSON.stringify(body)), subscriptionId);
      key.settle();
      toast(d.saved);
      onSaved(saved);
      onOpenChange(false);
    } catch (e) {
      setProblem(toProblem(e));
    }
    setBusy(false);
  }

  async function remove() {
    setBusy(true);
    try {
      await api.deleteJournalEntry(entry!.id);
      toast(d.deleted);
      onSaved(null);
      onOpenChange(false);
    } catch (e) {
      setProblem(toProblem(e));
    }
    setBusy(false);
  }

  const field = 'flex flex-col gap-1.5';
  const label = 'text-[0.85rem] font-semibold';
  const freeTitle = kind === 'meal' || kind === 'activity' || kind === 'note';
  const suggest = suggestions.filter((s) => !tags.includes(s) && (!tagDraft || s.startsWith(tagDraft.toLowerCase()))).slice(0, 6);

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o); }}>
      <DialogContent title={editing ? d.editTitle : d.newTitle} description={d.desc} data-testid="entry-dialog">
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {problem ? <ProblemAlert problem={problem} className="!mb-0" /> : null}
          {!editing ? (
            <div className="flex flex-col gap-1.5">
              <span className={label} id={`${uid}-kind`}>{d.kind}</span>
              <div role="group" aria-labelledby={`${uid}-kind`} className="flex flex-wrap gap-1.5">
                {KINDS.map((k) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={kind === k}
                    onClick={() => setKind(k)}
                    data-testid={`entry-kind-${k}`}
                    className={cn('flex h-9 items-center gap-2 rounded-full border px-3 text-[0.85rem] font-semibold', kind === k ? 'border-foreground bg-foreground text-background' : 'border-border bg-surface text-muted hover:text-foreground')}
                  >
                    <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full" style={{ background: KIND_COLOR[k].bg }} />
                    {T.kinds[k]}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          {candidate && !editing ? (
            <div className="flex flex-col gap-2 rounded-xl border-2 border-primary/40 bg-primary-soft px-3.5 py-3" data-testid="entry-attach">
              <b className="text-[0.9rem]">{NT.attachH}</b>
              <span className="text-[0.85rem]">{fill(NT.attachP, { carbs: candidate.carbs ?? '—', time: new Intl.DateTimeFormat(i18n.language, { hour: '2-digit', minute: '2-digit' }).format(new Date(candidate.at)) })}</span>
              <label className="flex items-center gap-2 text-[0.85rem] font-semibold">
                <input type="checkbox" checked={attach} onChange={(e) => setAttach(e.target.checked)} className="h-4 w-4 accent-[var(--primary)]" data-testid="entry-attach-check" />
                {NT.attachCheck}
              </label>
            </div>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className={field}>
              <span className={label}>{d.when}</span>
              <Input type="datetime-local" required value={when} onChange={(e) => setWhen(e.target.value)} data-testid="entry-when" />
            </label>
            {kind === 'meal' && !attaching ? (
              <label className={field}>
                <span className={label}>{d.carbs}</span>
                <Input inputMode="decimal" value={carbs} onChange={(e) => setCarbs(e.target.value)} data-testid="entry-carbs" />
              </label>
            ) : kind === 'meal' ? (
              <p className="m-0 self-end pb-3 text-[0.85rem] text-muted">{NT.attachCarbs}</p>
            ) : kind === 'insulin' ? (
              <label className={field}>
                <span className={label}>{d.insulin}</span>
                <Input inputMode="decimal" required value={insulin} onChange={(e) => setInsulin(e.target.value)} data-testid="entry-insulin" />
              </label>
            ) : kind === 'activity' ? (
              <label className={field}>
                <span className={label}>{d.minutes}</span>
                <Input inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} data-testid="entry-minutes" />
              </label>
            ) : kind === 'hba1c' ? (
              <label className={field}>
                <span className={label}>{d.value}</span>
                <Input inputMode="decimal" required value={value} onChange={(e) => setValue(e.target.value)} data-testid="entry-value" />
              </label>
            ) : null}
          </div>
          {freeTitle ? (
            <label className={field}>
              <span className={label}>{d.name}</span>
              <Input value={title} maxLength={80} placeholder={kind === 'meal' ? d.mealName : kind === 'activity' ? d.activityName : ''} onChange={(e) => setTitle(e.target.value)} data-testid="entry-title" />
            </label>
          ) : null}
          {kind === 'activity' ? (
            <div className="flex flex-col gap-1.5">
              <span className={label} id={`${uid}-int`}>{d.intensity}</span>
              <div role="group" aria-labelledby={`${uid}-int`} className="flex gap-0.5 self-start rounded-[10px] bg-surface2 p-[3px]">
                {(['light', 'moderate', 'hard'] as const).map((v) => (
                  <button key={v} type="button" aria-pressed={intensity === v} onClick={() => setIntensity(intensity === v ? null : v)} className={cn('rounded-lg px-3 py-1.5 text-[0.8rem] font-semibold', intensity === v ? 'bg-surface text-foreground shadow-[0_1px_2px_rgba(20,32,30,0.08)]' : 'text-muted hover:text-foreground')}>
                    {T.journal.intensity[v]}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          <label className={field}>
            <span className={label}>{d.note}</span>
            <textarea
              value={note}
              maxLength={500}
              rows={2}
              placeholder={d.notePh}
              onChange={(e) => setNote(e.target.value)}
              data-testid="entry-note"
              className="min-h-[64px] w-full rounded-xl border-2 border-border bg-surface px-3 py-2 text-[1rem] focus-visible:border-primary"
            />
          </label>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${uid}-tag`} className={label}>{d.tags}</label>
            <div className="flex flex-wrap items-center gap-1.5 rounded-xl border-2 border-border bg-surface px-2 py-1.5 focus-within:border-primary">
              {tags.map((t) => (
                <span key={t} className="flex items-center gap-1 rounded-full bg-surface2 py-0.5 pl-2.5 pr-1 text-[0.8rem] font-semibold">
                  #{t}
                  <button type="button" aria-label={fill(d.removeTag, { t })} onClick={() => setTags(tags.filter((x) => x !== t))} className="grid h-5 w-5 place-items-center rounded-full hover:bg-border">
                    <X aria-hidden="true" className="h-3 w-3" />
                  </button>
                </span>
              ))}
              <input
                id={`${uid}-tag`}
                value={tagDraft}
                placeholder={tags.length ? '' : d.tagsPh}
                onChange={(e) => setTagDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ',' || e.key === ' ') {
                    if (tagDraft.trim()) {
                      e.preventDefault();
                      addTag(tagDraft);
                    }
                  } else if (e.key === 'Backspace' && !tagDraft && tags.length) setTags(tags.slice(0, -1));
                }}
                aria-describedby={`${uid}-taghint`}
                data-testid="entry-tag"
                className="min-w-[8rem] flex-1 border-0 bg-transparent px-1 py-1 text-[0.95rem] outline-none"
              />
            </div>
            {suggest.length ? (
              <div className="flex flex-wrap gap-1.5">
                {suggest.map((s) => (
                  <button key={s} type="button" onClick={() => addTag(s)} className="rounded-full border border-dashed border-border px-2.5 py-0.5 text-[0.8rem] text-muted hover:text-foreground">#{s}</button>
                ))}
              </div>
            ) : null}
            <span id={`${uid}-taghint`} className="text-[0.75rem] text-muted">{d.tagsHint}</span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            {editing ? (
              confirm ? (
                <span className="flex items-center gap-2">
                  <span className="text-[0.85rem] font-semibold text-accent">{d.confirmDelete}</span>
                  <Button type="button" variant="outlineDanger" size="sm" disabled={busy} onClick={() => void remove()} data-testid="entry-delete-yes">{d.confirmYes}</Button>
                </span>
              ) : (
                <Button type="button" variant="ghost" size="sm" onClick={() => setConfirm(true)} data-testid="entry-delete">{d.delete}</Button>
              )
            ) : <span />}
            <span className="flex gap-2">
              <DialogClose asChild><Button type="button" variant="secondary" disabled={busy}>{d.cancel}</Button></DialogClose>
              <Button type="submit" disabled={busy} data-testid="entry-save">
                {busy ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
                {busy ? d.saving : d.save}
              </Button>
            </span>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
