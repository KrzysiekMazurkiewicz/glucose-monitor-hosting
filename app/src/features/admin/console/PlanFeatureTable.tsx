import { TriangleAlert } from 'lucide-react';
import { Fragment, useEffect, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { AdminPlanDto, ProblemDetails } from '@/api/types';
import { useLive } from '@/components/Live';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { NAV_GROUPS } from '@/features/dashboard/AccountNav';
import { screenRows, type ScreenRow } from '@/features/entitlements/screenCatalog';
import { clearCachedPlans } from '@/features/pricing/plansCache';
import { tl } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';
import {
  cellChanges,
  matrixPlanBlocked,
  orderedFeatures,
  sameKeys,
  toggleKey,
} from './planFeatures';
import { btnGhost, btnPrimary } from './shared';

type Removal = 'retain' | 'end_of_period';
type Copy = {
  features: string;
  matrixCaption: string;
  removal: string;
  retain: string;
  end: string;
  removalNote: string;
  preview: string;
  previewBusy: string;
  affected: string;
  affectedNone: string;
  previewFirst: string;
  save: string;
  saving: string;
  saved: string;
  savedMany: string;
  savedSome: string;
  failedSome: string;
  discard: string;
  dirty: string;
  confirmH: string;
  confirmOne: string;
  confirmNone: string;
  confirmRetain: string;
  confirmEnd: string;
  confirmGo: string;
  cancel: string;
  confirmMany: string;
  cell: string;
  aapsWarn: string;
  always: string;
  snapshot: string;
  on: string;
  off: string;
};

function useCompact(): boolean {
  const query = '(max-width: 767px)';
  const [on, setOn] = useState(() => typeof window.matchMedia === 'function' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const apply = () => setOn(mq.matches);
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, []);
  return on;
}

const fill = (s: string, vars: Record<string, string | number>) => s.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(vars[k] ?? ''));

function previewStamp(list: { id: string }[], draft: Record<string, string[]>, removal: Removal): string {
  return `${removal}|${list.map((p) => `${p.id}:${[...(draft[p.id] ?? [])].sort().join(',')}`).join('|')}`;
}

export function AapsSaleWarning({ id, text, testId }: { id?: string; text: string; testId: string }) {
  return (
    <p id={id} role="status" data-testid={testId} className="m-0 flex max-w-full items-start gap-2 rounded-lg border border-warn bg-warn-bg px-3 py-2 text-[0.8rem] font-semibold text-warn">
      <TriangleAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
      <span className="min-w-0">{text}</span>
    </p>
  );
}

export function PlanFeatureTable({
  plans,
  lang: _lang,
  P,
  builderOff,
  draft,
  setDraft,
  onHold,
  onSaved,
}: {
  plans: AdminPlanDto[];
  lang: string;
  P: Copy;
  builderOff: boolean;
  draft: Record<string, string[]>;
  setDraft: (next: Record<string, string[]> | ((prev: Record<string, string[]>) => Record<string, string[]>)) => void;
  onHold: (kept: Record<string, string[]>) => void;
  onSaved: () => void;
}) {
  const api = useApi();
  const { toast } = useLive();
  const { t } = useTranslation();
  const menu = screenRows(NAV_GROUPS);
  const groups = NAV_GROUPS.map((g) => ({ g: g.g, items: menu.filter((r) => r.group === g.g) }));
  const toggles = menu.filter((r) => !r.locked);
  const compact = useCompact();
  const [removal, setRemoval] = useState<Removal>('retain');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [preview, setPreview] = useState<{ stamp: string; rows: { id: string; name: string; n: number }[] } | null>(null);
  const [previewProblems, setPreviewProblems] = useState<{ id: string; name: string; problem: ProblemDetails }[]>([]);
  const [result, setResult] = useState<{ saved: string[]; failed: { id: string; name: string; problem?: ProblemDetails; message?: string }[] } | null>(null);

  const removals = plans.reduce((n, p) => n + p.features.filter((f) => !(draft[p.id] ?? []).includes(f.key)).length, 0);
  const dirty = plans.filter((p) => !sameKeys(p.features.map((f) => f.key), draft[p.id] ?? []));
  const changes = plans.reduce((n, p) => n + cellChanges(p.features.map((f) => f.key), draft[p.id] ?? []), 0);
  const blockedOf = (p: AdminPlanDto) => matrixPlanBlocked(p.active, draft[p.id] ?? [], builderOff);
  const savable = dirty.filter((p) => !blockedOf(p));
  const blocked = dirty.filter((p) => blockedOf(p));
  const stamp = previewStamp(savable, draft, removal);
  const fresh = preview !== null && preview.stamp === stamp;

  function setCell(planId: string, key: string, on: boolean) {
    setResult(null);
    setDraft((prev) => ({ ...prev, [planId]: toggleKey(prev[planId] ?? [], key, on) }));
  }

  function discard() {
    const next: Record<string, string[]> = {};
    for (const p of plans) next[p.id] = p.features.map((f) => f.key);
    setDraft(next);
    setRemoval('retain');
    setPreview(null);
    setPreviewProblems([]);
    setResult(null);
    setConfirm(false);
  }

  async function runPreview(list: AdminPlanDto[]): Promise<boolean> {
    setBusy(true);
    setPreviewProblems([]);
    const ok: { id: string; name: string; n: number }[] = [];
    const bad: { id: string; name: string; problem: ProblemDetails }[] = [];
    try {
      for (const p of list) {
        try {
          const r = await api.previewAdminPlanFeatures(p.id, { features: orderedFeatures(draft[p.id] ?? []), featureRemoval: removal });
          ok.push({ id: p.id, name: p.name, n: r.affectedCustomers });
        } catch (e) {
          bad.push({ id: p.id, name: p.name, problem: toProblem(e) });
        }
      }
      if (bad.length) {
        setPreview(null);
        setPreviewProblems(bad);
        return false;
      }
      setPreview({ stamp: previewStamp(list, draft, removal), rows: ok });
      return true;
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (busy || changes === 0) return;
    if (savable.length === 0) {
      setResult({ saved: [], failed: blocked.map((p) => ({ id: p.id, name: p.name, message: P.aapsWarn })) });
      return;
    }
    if (!fresh) {
      const ok = await runPreview(savable);
      if (!ok) return;
    }
    if (blocked.length) setResult({ saved: [], failed: blocked.map((p) => ({ id: p.id, name: p.name, message: P.aapsWarn })) });
    setConfirm(true);
  }

  async function persist() {
    setBusy(true);
    const saved: string[] = [];
    const failed: { id: string; name: string; problem?: ProblemDetails; message?: string }[] = blocked.map((p) => ({ id: p.id, name: p.name, message: P.aapsWarn }));
    const kept: Record<string, string[]> = {};
    for (const p of blocked) kept[p.id] = draft[p.id] ?? [];
    try {
      for (const p of savable) {
        try {
          await api.updateAdminPlan(p.id, { features: orderedFeatures(draft[p.id] ?? []), featureRemoval: removal });
          clearCachedPlans(); // each stored plan makes the cached storefront catalogue out of date, also when a later plan of this save fails
          saved.push(p.name);
        } catch (e) {
          failed.push({ id: p.id, name: p.name, problem: toProblem(e) });
          kept[p.id] = draft[p.id] ?? [];
        }
      }
      setConfirm(false);
      if (failed.length === 0) {
        setResult(null);
        toast(saved.length > 1 ? P.savedMany : P.saved);
        onSaved();
        return;
      }
      setResult({ saved, failed });
      onHold(kept);
      if (saved.length) onSaved();
    } finally {
      setBusy(false);
    }
  }

  function onCellKey(e: KeyboardEvent<HTMLInputElement>) {
    const key = e.key;
    if (key !== 'ArrowRight' && key !== 'ArrowLeft' && key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'Home' && key !== 'End') return;
    const el = e.currentTarget;
    const row = Number(el.dataset.row);
    const col = Number(el.dataset.col);
    const rowCount = toggles.length;
    const colCount = plans.length;
    let r = row;
    let c = col;
    if (key === 'ArrowRight') c = Math.min(colCount - 1, col + 1);
    else if (key === 'ArrowLeft') c = Math.max(0, col - 1);
    else if (key === 'ArrowDown') r = Math.min(rowCount - 1, row + 1);
    else if (key === 'ArrowUp') r = Math.max(0, row - 1);
    else if (key === 'Home') c = 0;
    else c = colCount - 1;
    if (r === row && c === col) return;
    e.preventDefault();
    el.closest('[data-matrix-grid]')?.querySelector<HTMLInputElement>(`input[data-row="${r}"][data-col="${c}"]`)?.focus();
  }

  const shown = fresh ? preview : null;
  const rowIndex = new Map(toggles.map((r, i) => [r.navKey, i]));

  function labelOf(row: ScreenRow): string {
    return tl(t, `an_${row.navKey}`);
  }

  function cellControl(row: ScreenRow, plan: AdminPlanDto, col: number) {
    const name = labelOf(row);
    if (row.locked) {
      const label = `${fill(P.cell, { feature: name, plan: plan.name })}. ${P.always}`;
      return (
        <label className="inline-flex h-11 items-center gap-2">
          <input
            type="checkbox"
            checked
            disabled
            aria-disabled="true"
            aria-label={label}
            aria-describedby={`admin-always-${row.navKey}`}
            data-testid={`admin-matrix-locked-${plan.id}-${row.navKey}`}
            className="h-5 w-5 accent-primary"
          />
          <span className="text-[0.75rem] font-semibold text-muted">{P.always}</span>
        </label>
      );
    }
    const on = (draft[plan.id] ?? []).includes(row.featureKey);
    const label = fill(P.cell, { feature: name, plan: plan.name });
    const warn = builderOff && row.featureKey === 'aaps_build' && on;
    return (
      <label className="relative inline-flex h-11 w-14 items-center justify-center">
        <input
          type="checkbox"
          role="switch"
          checked={on}
          disabled={busy}
          aria-label={label}
          aria-describedby={warn ? `admin-aaps-warn-${plan.id}` : undefined}
          data-row={rowIndex.get(row.navKey)}
          data-col={col}
          data-testid={`admin-matrix-${plan.id}-${row.featureKey}`}
          onChange={(e) => setCell(plan.id, row.featureKey, e.target.checked)}
          onKeyDown={onCellKey}
          className="peer absolute inset-0 z-10 m-0 cursor-pointer opacity-0 disabled:cursor-not-allowed"
        />
        <span aria-hidden="true" className="pointer-events-none relative block h-7 w-12 rounded-full peer-focus-visible:outline-solid peer-focus-visible:outline-[3px] peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary">
          <span className={cn('absolute inset-0 rounded-full border-2', on ? 'border-primary bg-primary' : 'border-input-border bg-surface2')} />
          <span className={cn('absolute top-1 h-5 w-5 rounded-full', on ? 'left-6 bg-primary-foreground' : 'left-1 bg-muted')} />
        </span>
      </label>
    );
  }

  function rowTitle(row: ScreenRow) {
    return (
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span>{labelOf(row)}</span>
        {row.soon ? <span className="rounded-full bg-surface2 px-1.5 py-0.5 text-[0.62rem] font-bold uppercase tracking-wide text-g-soon">{t('l2_soon_badge')}</span> : null}
        {row.beta ? <span className="rounded-full bg-[#E3ECF8] px-1.5 py-0.5 text-[0.62rem] font-bold tracking-wide text-[#2A5DA8] dark:bg-[#1E3358] dark:text-[#C5D8F5]">{t('beta')}</span> : null}
      </span>
    );
  }

  function planHead(p: AdminPlanDto) {
    const warn = builderOff && (draft[p.id] ?? []).includes('aaps_build');
    return (
      <span data-testid={`admin-plan-col-${p.id}`}>
        <span className="block font-extrabold">{p.name}</span>
        <span className="mt-0.5 block text-[0.75rem] font-semibold text-muted">{p.active ? P.on : P.off}</span>
        {warn ? <span className="mt-2 block"><AapsSaleWarning id={`admin-aaps-warn-${p.id}`} text={P.aapsWarn} testId={`admin-aaps-unpurchasable-${p.id}`} /></span> : null}
      </span>
    );
  }

  return (
    <div className="grid min-w-0 gap-4" data-testid="admin-plan-matrix">
      <div>
        <h3 className="m-0 text-[0.8rem] font-semibold">{P.features}</h3>
        <p className="m-0 mt-1 text-[0.8rem] text-muted">{P.matrixCaption}</p>
        <p role="note" data-testid="admin-plan-snapshot" className="m-0 mt-2 rounded-lg border border-border bg-surface2 px-3 py-2 text-[0.85rem] text-foreground">{P.snapshot}</p>
      </div>
      <div className="sr-only">
        {menu.filter((r) => r.locked).map((r) => <span key={r.navKey} id={`admin-always-${r.navKey}`}>{P.always}</span>)}
      </div>
      {compact ? (
        <div className="grid gap-4" data-matrix-grid data-testid="admin-plan-matrix-cards">
          <ul className="m-0 grid list-none gap-2 p-0">
            {plans.map((p) => <li key={p.id}>{planHead(p)}</li>)}
          </ul>
          {groups.map((g) => (
            <section key={g.g} aria-labelledby={`admin-cards-${g.g}`} className="grid gap-2">
              <h4 id={`admin-cards-${g.g}`} className="m-0 text-[0.69rem] font-bold uppercase tracking-[0.08em] text-muted" data-testid={`admin-matrix-group-${g.g}`}>{tl(t, `an_g_${g.g}`)}</h4>
              {g.items.map((row) => (
                <article key={row.navKey} aria-labelledby={`admin-card-${row.navKey}`} className="rounded-xl border border-border bg-surface px-3 py-3" data-testid={`admin-matrix-row-${row.navKey}`}>
                  <h5 id={`admin-card-${row.navKey}`} className="m-0 text-[0.95rem] font-semibold">{rowTitle(row)}</h5>
                  <ul className="m-0 mt-2 grid list-none gap-1 p-0">
                    {plans.map((p, col) => (
                      <li key={p.id} className="flex items-center justify-between gap-2 border-t border-border py-1 first:border-0">
                        <span className="min-w-0 text-[0.85rem] font-semibold">{p.name}</span>
                        {cellControl(row, p, col)}
                      </li>
                    ))}
                  </ul>
                </article>
              ))}
            </section>
          ))}
        </div>
      ) : (
        <div data-matrix-grid data-testid="admin-plan-matrix-table">
          <table className="w-full table-fixed border-collapse text-left text-[0.875rem]">
            <caption className="sr-only">{P.matrixCaption}</caption>
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className="w-[34%] bg-surface px-3 py-2 font-semibold">{P.features}</th>
                {plans.map((p) => (
                  <th key={p.id} scope="col" className="bg-surface px-2 py-2 align-top font-semibold">{planHead(p)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <Fragment key={g.g}>
                  <tr className="border-b border-border bg-surface2">
                    <th scope="colgroup" colSpan={plans.length + 1} className="px-3 py-2 text-left text-[0.69rem] font-bold uppercase tracking-[0.08em] text-muted" data-testid={`admin-matrix-group-${g.g}`}>
                      {tl(t, `an_g_${g.g}`)}
                    </th>
                  </tr>
                  {g.items.map((row) => (
                    <tr key={row.navKey} className="border-b border-border" data-testid={`admin-matrix-row-${row.navKey}`}>
                      <th scope="row" className="bg-surface px-3 py-2 font-semibold">{rowTitle(row)}</th>
                      {plans.map((p, col) => (
                        <td key={p.id} className="px-2 py-2 text-center">{cellControl(row, p, col)}</td>
                      ))}
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {removals > 0 ? (
        <fieldset className="m-0 grid gap-2 border-0 p-0" data-testid="admin-feature-removal">
          <legend className="text-[0.8rem] font-semibold">{P.removal}</legend>
          <label className="flex min-w-0 items-start gap-2 text-[0.875rem]"><input type="radio" name="matrix-removal" className="mt-1 shrink-0" checked={removal === 'retain'} onChange={() => setRemoval('retain')} /><span className="min-w-0 break-words">{P.retain}</span></label>
          <label className="flex min-w-0 items-start gap-2 text-[0.875rem]"><input type="radio" name="matrix-removal" className="mt-1 shrink-0" checked={removal === 'end_of_period'} onChange={() => setRemoval('end_of_period')} /><span className="min-w-0 break-words">{P.end}</span></label>
          <p className="m-0 text-[0.8rem] text-muted">{P.removalNote}</p>
        </fieldset>
      ) : null}
      {shown ? (
        <ul className="m-0 grid list-none gap-1 p-0" data-testid="admin-features-matrix-affected">
          {shown.rows.map((r) => (
            <li key={r.id} className="text-[0.9rem] font-semibold" data-testid={`admin-features-affected-${r.id}`}>
              {r.name}: {r.n === 0 ? P.affectedNone : fill(P.affected, { n: r.n })}
            </li>
          ))}
        </ul>
      ) : changes > 0 ? <p className="m-0 text-[0.8rem] text-muted">{P.previewFirst}</p> : null}
      {previewProblems.map((p) => (
        <div key={p.id}>
          <p className="m-0 mb-1 text-[0.85rem] font-semibold">{p.name}</p>
          <ProblemAlert problem={p.problem} className="mb-0!" />
        </div>
      ))}
      {result ? (
        <div data-testid="admin-features-save-result">
          {result.saved.length ? <p role="status" className="m-0 text-[0.9rem] font-semibold">{fill(P.savedSome, { names: result.saved.join(', ') })}</p> : null}
          {result.failed.length ? <p role="status" className="m-0 mt-1 text-[0.9rem] font-semibold">{fill(P.failedSome, { names: result.failed.map((f) => f.name).join(', ') })}</p> : null}
          <div className="mt-2 grid gap-2">
            {result.failed.map((f) => f.problem
              ? (
                <div key={f.id}>
                  <p className="m-0 mb-1 text-[0.85rem] font-semibold">{f.name}</p>
                  <ProblemAlert problem={f.problem} className="mb-0!" />
                </div>
              )
              : <p key={f.id} role="alert" data-testid="admin-aaps-block" className="m-0 text-[0.9rem] font-semibold text-warn">{f.name}: {f.message}</p>)}
          </div>
        </div>
      ) : null}
      {changes > 0 || result ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-surface2 px-3 py-3" data-testid="admin-plan-draft" aria-live="polite">
          {changes > 0 ? <p className="m-0 text-[0.9rem] font-extrabold">{fill(P.dirty, { n: changes })}</p> : null}
          <div className="ml-auto flex flex-wrap gap-2">
            <button type="button" className={btnGhost} disabled={busy || savable.length === 0} onClick={() => void runPreview(savable)} data-testid="admin-features-matrix-preview">{busy ? P.previewBusy : P.preview}</button>
            <button type="button" className={btnGhost} disabled={busy || changes === 0} onClick={discard} data-testid="admin-plan-discard">{P.discard}</button>
            <button type="button" className={btnPrimary} disabled={busy || changes === 0} onClick={() => void save()} data-testid="admin-plan-matrix-save">{busy ? P.saving : P.save}</button>
          </div>
        </div>
      ) : null}
      {confirm && shown ? (
        <Dialog open onOpenChange={(o) => { if (!o && !busy) setConfirm(false); }}>
          <DialogContent title={P.confirmH} description={fill(P.confirmMany, { mode: removal === 'retain' ? P.confirmRetain : P.confirmEnd })} data-testid="admin-features-matrix-confirm">
            <ul className="m-0 list-none p-0">
              {shown.rows.map((r) => (
                <li key={r.id} className="border-t border-border py-2 text-[0.9rem] first:border-0">
                  <b>{r.name}.</b> {r.n === 0 ? P.affectedNone : fill(P.affected, { n: r.n })}
                </li>
              ))}
            </ul>
            {blocked.length ? <p className="m-0 text-[0.85rem] font-semibold text-warn">{blocked.map((p) => p.name).join(', ')}: {P.aapsWarn}</p> : null}
            <div className="flex justify-end gap-2">
              <button type="button" className={btnGhost} disabled={busy} onClick={() => setConfirm(false)}>{P.cancel}</button>
              <button type="button" className={btnPrimary} disabled={busy} onClick={() => void persist()} data-testid="admin-features-matrix-confirm-go">{P.confirmGo}</button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
