import { useApi } from '@/api/context';
import { toProblem, validationFailedText } from '@/api/problem';
import type { AapsBuildStatus, AdminBuildDetailDto, AdminBuildsDto, AdminLogDto, AdminLogWho, AdminRateLimitsDto, AdminSettingsDto, ProblemDetails } from '@/api/types';
import { config } from '@/config';
import { Fragment, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { FieldError } from '@/components/Field';
import { useLive } from '@/components/Live';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/features/auth/AuthContext';
import { ConfirmDialog } from '@/features/dashboard/dialogs';
import { isNegativeWhole, parseWhole } from '@/features/admin/limits/model';
import { useAsync } from '@/lib/async';
import { cn } from '@/lib/utils';
import { fill } from '@/features/account/live/text';
import { LimitsCard } from './LimitsCard';
import { AboutSystem } from '../SystemVersion';
import { BuildWindowCard } from '../BuildWindowCard';
import { btnGhost, btnPrimary, card, Kpi, mono, PageTitle, Pill, Section, useConsole } from './shared';

/* Buildy APK, Aktywność i logi, Ustawienia – the three "System / Konfiguracja" screens of the mock-up */

const B_TONE = {
  queued: 'bg-[#E3ECF8] text-[#2A5DA8]',
  waiting_resources: 'bg-[#FBF0DE] text-[#9A5B10]',
  building: 'bg-[#EEEAF6] text-[#5B4A8A]',
  done: 'bg-[#E4F4EC] text-[#0B7A52]',
  error: 'bg-[#FBE4E4] text-[#B42A2A]',
  canceled: 'bg-[#ECE8DF] text-[#4A5654]',
} as const satisfies Record<AapsBuildStatus, string>;

function adminBuildLabel(labels: Record<AapsBuildStatus, string>, status: AapsBuildStatus): string {
  switch (status) {
    case 'queued': return labels.queued;
    case 'waiting_resources': return labels.waiting_resources;
    case 'building': return labels.building;
    case 'done': return labels.done;
    case 'error': return labels.error;
    case 'canceled': return labels.canceled;
    default: return status satisfies never;
  }
}

export function Builds() {
  const { T, lang } = useConsole();
  const api = useApi();
  const builds = useAsync<AdminBuildsDto>((signal) => api.getAdminBuilds({ signal }), [api]);
  const b = builds.data;
  const [open, setOpen] = useState<string | null>(null);
  const E = ERR_TEXT[lang.slice(0, 2)] ?? ERR_TEXT.en!;
  const dt = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return (
    <>
      <PageTitle title={T.buildsH} sub={T.buildsP} />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-3" data-testid="admin-build-kpis">
        <Kpi label={T.bk.queued} value={b ? String(b.stats.queued) : '—'} />
        <Kpi label={T.bk.today} value={b ? fill(T.bk.todayV, { n: b.stats.today }) : '—'} />
        <Kpi label={T.bk.avg} value={b?.stats.avgMin != null ? fill(T.bk.avgV, { n: b.stats.avgMin }) : '—'} />
        <Kpi label={T.bk.errors} value={b ? String(b.stats.errorsToday) : '—'} sub={b?.stats.lastError ?? undefined} subClass={b?.stats.errorsToday ? 'text-[#B42A2A]' : undefined} />
      </div>
      <Section a={builds} T={T} h="h-48">
        {(d) => {
          const cur = d.runner.current;
          return (
            <div className="flex flex-wrap gap-4">
              <section className={cn(card, 'flex-[1_1_380px] gap-3 px-[22px] py-5')} aria-labelledby="adm-runner-h" data-testid="admin-runner">
                <div className="flex items-center justify-between gap-3">
                  <h2 id="adm-runner-h" className={cn('m-0 text-[0.94rem] font-semibold', mono)}>{d.runner.name}</h2>
                  <Pill className={d.runner.state === 'working' ? B_TONE.building : d.runner.state === 'idle' ? B_TONE.done : B_TONE.canceled}>{T.runner[d.runner.state]}</Pill>
                </div>
                {cur ? (
                  <>
                    <span className="text-[0.8rem] text-muted">{fill(T.runnerLine, { host: cur.subdomain, v: cur.version, stage: T.stages[cur.stage] })}</span>
                    <div aria-hidden="true" className="h-2 overflow-hidden rounded bg-surface2"><div className="h-full rounded bg-[#5B4A8A]" style={{ width: `${cur.progress}%` }} /></div>
                    <div className="flex flex-wrap gap-5 text-[0.8rem]">
                      <span className="text-muted">CPU <b className="text-foreground tabular-nums">{cur.cpuPct}%</b></span>
                      <span className="text-muted">RAM <b className="text-foreground tabular-nums">{fill(T.ofGb, { v: cur.ramGb, max: cur.ramTotalGb })}</b></span>
                      <span className="text-muted">{T.left} <b className="text-foreground tabular-nums">{fill(T.leftV, { n: cur.etaMin })}</b></span>
                    </div>
                  </>
                ) : <p className="m-0 text-[0.875rem] text-muted">{T.runnerIdle}</p>}
              </section>
              <section className={cn(card, 'flex-[1_1_320px] gap-2 px-[22px] py-5')} aria-labelledby="adm-queue-h">
                <h2 id="adm-queue-h" className="m-0 text-[1rem] font-extrabold">{T.queueH}</h2>
                {!d.queue.length ? <p className="m-0 text-[0.875rem] text-muted">{T.queueNone}</p> : null}
                <ol className="m-0 list-none p-0">
                  {d.queue.map((q) => (
                    <li key={q.position} className="flex items-center gap-3 border-b border-border py-2.5 text-[0.8rem] last:border-b-0">
                      <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-surface2 text-[0.69rem] font-bold">{q.position}</span>
                      <span className="flex min-w-0 flex-1 flex-col"><b className={cn('truncate', mono)}>{q.subdomain}</b><span className="truncate text-[0.75rem] text-muted">{q.email} · AAPS {q.version}</span></span>
                      <span className="text-muted tabular-nums">{fill(T.etaV, { n: q.etaMin })}</span>
                    </li>
                  ))}
                </ol>
              </section>
            </div>
          );
        }}
      </Section>
      <BuildWindowCard />
      <section className={cn(card, 'overflow-hidden')} aria-labelledby="adm-rb-h">
        <h2 id="adm-rb-h" className="m-0 px-[22px] py-4 text-[1rem] font-extrabold">{T.recentBuilds}</h2>
        <div className="border-t border-border">
          <Section a={builds} T={T}>
            {(d) => (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] border-collapse text-[0.8rem]" data-testid="admin-builds">
                  <tbody>
                    {d.recent.map((r) => (
                      <Fragment key={r.id}>
                        <tr className="border-b border-border last:border-b-0">
                          <td className="whitespace-nowrap px-[22px] py-3 tabular-nums text-muted">{dt.format(new Date(r.at))}</td>
                          <td className="px-2 py-3"><b className={cn('block', mono)}>{r.subdomain}</b><span className="text-[0.75rem] text-muted">{r.email}</span></td>
                          <td className="px-2 py-3 text-muted">AAPS {r.version}</td>
                          <td className="px-2 py-3">
                            {r.status === 'error' ? (
                              <button type="button" className="inline-flex items-center gap-1.5" aria-expanded={open === r.id} onClick={() => setOpen((x) => (x === r.id ? null : r.id))} data-testid="admin-build-error">
                                <Pill className={B_TONE[r.status]}>{adminBuildLabel(T.bStatus, r.status)}</Pill>
                                <span className="text-[0.75rem] font-semibold text-primary underline">{open === r.id ? E.hide : E.show}</span>
                              </button>
                            ) : <Pill className={B_TONE[r.status]}>{adminBuildLabel(T.bStatus, r.status)}</Pill>}
                            {r.status === 'error' && r.error?.code ? <span className={cn('mt-0.5 block text-[0.7rem] text-muted', mono)}>{r.error.code}{r.error.ref ? ` · ${r.error.ref}` : ''}</span> : null}
                          </td>
                          <td className="px-[22px] py-3 text-right tabular-nums">{r.durationMin != null ? fill(T.bk.avgV, { n: r.durationMin }) : '—'}</td>
                        </tr>
                        {open === r.id ? (
                          <tr className="border-b border-border bg-surface2/60">
                            <td colSpan={5} className="px-[22px] py-4"><BuildError id={r.id} /></td>
                          </tr>
                        ) : null}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        </div>
      </section>
    </>
  );
}

const ERR_TEXT: Record<string, { show: string; hide: string; h: string; code: string; msg: string; ref: string; detail: string; stage: string; attempts: string; commit: string; times: string; logsH: string; tailH: string; tailNone: string; copy: string; copied: string; hint: string }> = {
  pl: {
    show: 'szczegóły', hide: 'zwiń', h: 'Co poszło nie tak', code: 'Kod', msg: 'Komunikat', ref: 'Numer zgłoszenia', detail: 'Powód techniczny', stage: 'Etap',
    attempts: 'Próby', commit: 'Commit AAPS', times: 'Start / koniec', logsH: 'Dziennik buildu', tailH: 'Koniec logu kompilacji (build.log)',
    tailNone: 'Brak logu hosta – błąd wystąpił przed kompilacją albo build jest sprzed tej zmiany.', copy: 'Kopiuj raport', copied: 'Skopiowano raport błędu',
    hint: 'Raport nie zawiera haseł klucza ani ścieżek serwera – możesz go wkleić, żeby poprawić błąd.',
  },
  en: {
    show: 'details', hide: 'hide', h: 'What went wrong', code: 'Code', msg: 'Message', ref: 'Reference', detail: 'Technical reason', stage: 'Stage',
    attempts: 'Attempts', commit: 'AAPS commit', times: 'Start / end', logsH: 'Build log', tailH: 'End of the compile log (build.log)',
    tailNone: 'No host log – the error happened before compiling or the build predates this change.', copy: 'Copy report', copied: 'Error report copied',
    hint: 'The report has no key passwords or server paths – you can paste it to get the error fixed.',
  },
};

/** the error of one APK build: code, message, technical reason, the stage log and the host build.log tail, with "Copy report" */
function BuildError({ id }: { id: string }) {
  const { lang } = useConsole();
  const E = ERR_TEXT[lang.slice(0, 2)] ?? ERR_TEXT.en!;
  const api = useApi();
  const { toast } = useLive();
  const d = useAsync<AdminBuildDetailDto>((signal) => api.getAdminBuild(id, { signal }), [api, id]);
  if (d.status === 'error' && !d.data) return <ProblemAlert problem={d.error} onRetry={d.reload} className="mb-0!" />;
  if (!d.data) return <div className="h-24 animate-pulse rounded-lg bg-surface2" aria-hidden="true" />;
  const b = d.data;
  const report = [
    `${config.brand} – błąd buildu APK`,
    `build: ${b.id}`,
    `osoba: ${b.subdomain} (${b.email})`,
    `AAPS: ${b.version}${b.sourceCommit ? ` @ ${b.sourceCommit}` : ''}`,
    `etap: ${b.stage ?? '—'} · próby: ${b.attempts}`,
    `start: ${b.startedAt ?? '—'} · koniec: ${b.finishedAt ?? '—'}`,
    `kod: ${b.error?.code ?? '—'} · ref: ${b.error?.ref ?? '—'}`,
    `komunikat: ${b.error?.message ?? '—'}`,
    `powód: ${b.error?.detail ?? '—'}`,
    '',
    '--- dziennik ---',
    ...b.logs.map((l) => `${l.at} [${l.level}] ${l.text}`),
    '',
    '--- build.log (koniec) ---',
    ...(b.hostTail.length ? b.hostTail : ['(brak)']),
  ].join('\n');
  const kv: [string, string][] = [
    [E.code, b.error?.code ?? '—'], [E.ref, b.error?.ref ?? '—'], [E.msg, b.error?.message ?? '—'], [E.detail, b.error?.detail ?? '—'],
    [E.stage, b.stage ?? '—'], [E.attempts, String(b.attempts)], [E.commit, b.sourceCommit ?? '—'],
  ];
  return (
    <div className="flex flex-col gap-3" data-testid="admin-build-detail">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <b className="text-[0.9rem]">{E.h}</b>
        <button type="button" className={btnGhost} onClick={() => void navigator.clipboard?.writeText(report).then(() => toast(E.copied), () => undefined)} data-testid="admin-build-copy">{E.copy}</button>
      </div>
      <dl className="m-0 grid gap-x-6 gap-y-1 text-[0.8rem] sm:grid-cols-2">
        {kv.map(([k, v]) => <div key={k} className="flex gap-2"><dt className="shrink-0 text-muted">{k}:</dt><dd className={cn('m-0 min-w-0 break-words', mono)}>{v}</dd></div>)}
      </dl>
      <div>
        <span className="mb-1 block text-[0.75rem] font-semibold text-muted">{E.logsH}</span>
        <pre className={cn('m-0 max-h-48 overflow-auto rounded-lg bg-[#14201E] p-3 text-[0.72rem] leading-relaxed text-[#D6E4E0]', mono)}>{b.logs.map((l) => `${l.at.slice(11, 19)} ${l.level === 'error' ? '✖' : '·'} ${l.text}`).join('\n') || '—'}</pre>
      </div>
      <div>
        <span className="mb-1 block text-[0.75rem] font-semibold text-muted">{E.tailH}</span>
        {b.hostTail.length
          ? <pre className={cn('m-0 max-h-72 overflow-auto rounded-lg bg-[#14201E] p-3 text-[0.72rem] leading-relaxed text-[#F2C9C9]', mono)} data-testid="admin-build-tail">{b.hostTail.join('\n')}</pre>
          : <p className="m-0 text-[0.8rem] text-muted">{E.tailNone}</p>}
      </div>
      <p className="m-0 text-[0.75rem] text-muted">{E.hint}</p>
    </div>
  );
}

const WHO_TONE: Record<AdminLogWho, string> = {
  admin: 'bg-[#EEEAF6] text-[#5B4A8A]',
  customer: 'bg-[#E3ECF8] text-[#2A5DA8]',
  system: 'bg-[#ECE8DF] text-[#4A5654]',
  billing: 'bg-[#FBF0DE] text-[#9A5B10]',
};

export function Logs() {
  const { T, lang, q } = useConsole();
  const api = useApi();
  const [who, setWho] = useState<AdminLogWho | 'all'>('all');
  const logs = useAsync<AdminLogDto[]>((signal) => api.listAdminLogs(who, { signal }), [api, who]);
  const rl = useAsync<AdminRateLimitsDto>((signal) => api.getAdminRateLimits({ signal }), [api]);
  const dt = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const needle = q.trim().toLowerCase();
  return (
    <>
      <PageTitle title={T.logsH} sub={T.logsP} />
      <section className={cn(card, 'mb-4 overflow-hidden')} aria-labelledby="admin-rl-h" data-testid="admin-rate-limits">
        <div className="border-b border-border px-4 py-3.5">
          <h2 id="admin-rl-h" className="m-0 text-[0.95rem] font-semibold">{T.rl.h}</h2>
          <p className="m-0 mt-0.5 text-[0.8rem] text-muted">{T.rl.p}</p>
        </div>
        <Section a={rl} T={T} h="h-16">
          {(d) =>
            !d.items.length ? (
              <p className="m-0 px-4 py-5 text-[0.875rem] text-muted">{T.rl.none}</p>
            ) : (
              <table className="w-full border-collapse text-[0.8rem]">
                <thead>
                  <tr className="text-left text-[0.72rem] uppercase tracking-wide text-muted">
                    <th scope="col" className="px-4 py-2 font-semibold">{T.rl.method}</th>
                    <th scope="col" className="px-4 py-2 font-semibold">{T.rl.route}</th>
                    <th scope="col" className="px-4 py-2 text-right font-semibold">{T.rl.count}</th>
                  </tr>
                </thead>
                <tbody>
                  {d.items.map((r) => (
                    <tr key={`${r.method} ${r.route}`} className={cn('border-t border-border', r.count > 50 ? 'text-[#B42A2A]' : '')}>
                      <td className={cn('px-4 py-2', mono)}>{r.method}</td>
                      <td className={cn('break-all px-4 py-2', mono)}>{r.route}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{r.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          }
        </Section>
      </section>
      <section className={cn(card, 'overflow-hidden')}>
        <div role="group" aria-label={T.logsH} className="flex flex-wrap gap-1.5 border-b border-border px-4 py-3.5">
          {(['all', 'admin', 'customer', 'system', 'billing'] as const).map((k) => (
            <button key={k} type="button" aria-pressed={who === k} onClick={() => setWho(k)} className={cn('h-8 rounded-full border px-3 text-[0.8rem] font-semibold', who === k ? 'border-foreground bg-foreground text-surface' : 'border-border bg-surface text-muted hover:text-foreground')}>{T.logF[k]}</button>
          ))}
        </div>
        <Section a={logs} T={T}>
          {(ls) => {
            const rows = needle ? ls.filter((l) => `${l.text} ${l.target}`.toLowerCase().includes(needle)) : ls;
            return (
              <>
                {!rows.length ? <p className="m-0 p-10 text-center text-[0.875rem] text-muted">{T.noLogs}</p> : null}
                <ul className="m-0 list-none p-0" data-testid="admin-logs">
                  {rows.map((l) => (
                    <li key={l.id} className="flex flex-wrap items-center gap-3 border-b border-border px-5 py-3 text-[0.8rem] last:border-b-0">
                      <span className="w-[110px] shrink-0 tabular-nums text-muted">{dt.format(new Date(l.at))}</span>
                      <Pill className={WHO_TONE[l.who]}>{T.who[l.who]}</Pill>
                      <span className="min-w-0 flex-[1_1_240px]">{l.text}</span>
                      <span className={cn('truncate text-[0.75rem] text-muted', mono)}>{l.target}</span>
                    </li>
                  ))}
                </ul>
              </>
            );
          }}
        </Section>
      </section>
    </>
  );
}

const textLink = 'rounded-sm font-semibold text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary focus-visible:outline-solid focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-primary';

export function Settings() {
  const { T, reloadAll } = useConsole();
  const { t } = useTranslation();
  const api = useApi();
  const { session } = useAuth();
  const { toast } = useLive();
  const settings = useAsync<AdminSettingsDto>((signal) => api.getAdminSettings({ signal }), [api]);
  const [draft, setDraft] = useState<{ base: number; v: number } | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [stale, setStale] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [forcedReadOnly, setForcedReadOnly] = useState(false);
  const s = settings.data;
  // the draft belongs to the loaded total: a reload with another total drops it
  const raw = draft && s && draft.base === s.seats.total ? draft.v : (s?.seats.total ?? 0);
  // `max` is only the technical bound of the field (1000), not a hardware limit; a missing max (older server) is not guessed
  const hi = s?.seats.max;
  const total = typeof hi === 'number' ? Math.min(hi, raw) : raw;
  const setTotal = (v: number) => {
    if (!s) return;
    const next = typeof hi === 'number' ? Math.min(hi, Math.max(0, v)) : Math.max(0, v);
    setDraft({ base: s.seats.total, v: next });
    setTyped(null);
    setProblem(null);
    setStale(false);
  };
  const onType = (txt: string) => {
    if (!s) return;
    setTyped(txt);
    setProblem(null);
    setStale(false);
    const n = parseWhole(txt);
    if (n !== null && (typeof hi !== 'number' || n <= hi)) setDraft({ base: s.seats.total, v: n });
  };
  const typedN = typed === null ? null : parseWhole(typed);
  const typedIssue: 'type' | 'min' | 'max' | null = typed === null ? null : typedN === null ? (isNegativeWhole(typed) ? 'min' : 'type') : typeof hi === 'number' && typedN > hi ? 'max' : null;

  const staff = s?.admins.find((a) => a.email === session?.email)?.role;
  const readOnly = forcedReadOnly || staff === 'support' || staff === 'finance';
  const frozen = s?.seats.frozen === true;
  const canEdit = !readOnly && !frozen;
  const budget = s?.seats.memoryBudget;
  const overBudget = typeof budget === 'number' && total > budget;

  const mapped = problem ? validationFailedText(problem) : null;
  const serverMsg = mapped?.key === 'problem_validation_failed_total_max'
    ? t('problem_validation_failed_total_max', { max: mapped.values.max })
    : mapped?.key === 'problem_validation_failed_total_min'
      ? t('problem_validation_failed_total_min', { taken: mapped.values.taken })
      : null;
  const typedMsg = typedIssue === 'type' ? t('lim_err_type') : typedIssue === 'min' ? t('lim_err_min', { min: 0 }) : typedIssue === 'max' ? t('problem_validation_failed_total_max', { max: hi }) : null;
  const fieldMsg = typedMsg ?? serverMsg;

  async function save(overConfirmed = false) {
    if (!s) return;
    if (overBudget && !overConfirmed) {
      setConfirm(true);
      return;
    }
    setConfirm(false);
    setBusy(true);
    setProblem(null);
    try {
      await api.updateAdminSeats(total, s.seats.version);
      toast(T.seatsSaved);
      setDraft(null);
      setTyped(null);
      setStale(false);
      settings.reload();
      reloadAll();
    } catch (e) {
      const p = toProblem(e);
      if (p.status === 409 && p.code === 'stale_version') {
        // somebody saved another number meanwhile: drop the draft and show what is saved now
        setStale(true);
        setDraft(null);
        setTyped(null);
        settings.reload();
      } else if (p.status === 403 && p.code === 'forbidden') {
        setForcedReadOnly(true);
      } else {
        setProblem(p);
      }
    } finally {
      setBusy(false);
    }
  }

  const row = 'flex flex-wrap items-center justify-between gap-3 border-b border-border py-3 text-[0.875rem] last:border-b-0';
  return (
    <>
      <PageTitle title={T.settingsH} sub={T.settingsP} />
      <Section a={settings} T={T} h="h-64">
        {(st) => {
          const cap = st.seats.max;
          const atFloor = total <= 0;
          const atCap = typeof cap === 'number' && total >= cap;
          const belowTaken = total < st.seats.taken;
          const dirty = total !== st.seats.total;
          const canSave = canEdit && !busy && dirty && typedIssue === null;
          const errId = fieldMsg ? 'adm-seats-err' : undefined;
          const describedBy = ['adm-seats-note', typeof cap === 'number' ? 'adm-seats-max' : null, errId].filter(Boolean).join(' ');
          return (
            <div className="grid min-w-0 items-start gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr))]">
              <section className={cn(card, 'gap-3 px-[22px] py-5')} aria-labelledby="adm-seats-h" data-testid="admin-settings-seats">
                <h2 id="adm-seats-h" className="m-0 text-[1rem] font-extrabold">{T.seatsH}</h2>
                <div className="flex flex-wrap items-center gap-3" role="group" aria-labelledby="adm-seats-h">
                  <button type="button" aria-label={T.seatsMinus} aria-describedby={describedBy} disabled={!canEdit || atFloor} aria-disabled={!canEdit || atFloor} onClick={() => setTotal(total - 1)} className={cn(btnGhost, 'h-11 w-11 px-0 text-[1.1rem]')}>−</button>
                  <output aria-live="polite" aria-describedby={describedBy} className="min-w-[64px] text-center text-[2rem] font-extrabold tabular-nums" data-testid="admin-seats-total">{total}</output>
                  <button type="button" aria-label={T.seatsPlus} aria-describedby={describedBy} disabled={!canEdit || atCap} aria-disabled={!canEdit || atCap} onClick={() => setTotal(total + 1)} className={cn(btnGhost, 'h-11 w-11 px-0 text-[1.1rem]')}>+</button>
                  <span className="text-[0.8rem] text-muted">
                    {fill(T.seatsTaken, { taken: st.seats.taken, free: Math.max(0, total - st.seats.taken) })}
                    {typeof cap === 'number' ? <> · <span id="adm-seats-max" data-testid="admin-seats-max">{fill(T.seatsMax, { max: cap })}</span></> : null}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <label htmlFor="adm-seats-input" className="text-[0.8rem] font-semibold">{T.seatsInput}</label>
                  <Input
                    id="adm-seats-input"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    disabled={!canEdit}
                    value={typed ?? String(total)}
                    onChange={(e) => onType(e.target.value)}
                    onBlur={() => setTyped(null)}
                    aria-invalid={fieldMsg ? true : undefined}
                    aria-describedby={describedBy}
                    className="w-28 text-center tabular-nums"
                    data-testid="admin-seats-input"
                  />
                </div>
                {fieldMsg ? (
                  <div id="adm-seats-err" role="alert" data-testid="admin-seats-error" className="rounded-lg border border-bad bg-bad-bg px-3 py-2">
                    <FieldError>{fieldMsg}</FieldError>
                  </div>
                ) : null}
                {frozen ? <p role="status" data-testid="admin-seats-frozen" className="m-0 rounded-lg border border-warn bg-warn-bg px-3 py-2 text-[0.8rem] leading-relaxed text-warn">{T.seatsFrozen}</p> : null}
                {readOnly ? <p role="status" data-testid="admin-seats-readonly" className="m-0 text-[0.8rem] leading-relaxed text-muted">{T.seatsReadOnly}</p> : null}
                {stale ? <p role="alert" data-testid="admin-seats-stale" className="m-0 rounded-lg border border-warn bg-warn-bg px-3 py-2 text-[0.8rem] leading-relaxed text-warn">{fill(T.seatsStale, { saved: st.seats.total })}</p> : null}
                {typeof budget === 'number' ? (
                  overBudget ? (
                    <p role="status" data-testid="admin-seats-over-budget" className="m-0 rounded-lg border border-warn bg-warn-bg px-3 py-2 text-[0.8rem] leading-relaxed text-warn">{fill(T.seatsOverBudget, { total, n: budget })}</p>
                  ) : (
                    <p data-testid="admin-seats-budget" className="m-0 text-[0.75rem] leading-relaxed text-muted">{fill(T.seatsBudget, { n: budget })}</p>
                  )
                ) : null}
                {belowTaken ? <p data-testid="admin-seats-below-taken" className="m-0 text-[0.75rem] leading-relaxed text-muted">{fill(T.seatsBelowTaken, { taken: st.seats.taken })}</p> : null}
                <p id="adm-seats-note" className="m-0 text-[0.75rem] leading-relaxed text-muted">{T.seatsNote}</p>
                {problem && !fieldMsg ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
                <button type="button" disabled={!canSave} onClick={() => void save()} className={cn(btnPrimary, 'h-11 self-start')}>{T.seatsSave}</button>
                <ConfirmDialog
                  open={confirm}
                  onOpenChange={setConfirm}
                  title={T.seatsConfirmH}
                  body={<p className="m-0 text-[0.9rem] leading-relaxed">{fill(T.seatsConfirmP, { total, n: typeof budget === 'number' ? budget : 0 })}</p>}
                  confirmLabel={T.seatsConfirm}
                  busy={busy}
                  onConfirm={() => void save(true)}
                  testId="admin-seats-confirm"
                />
              </section>
              <section className={cn(card, 'gap-2 px-[22px] py-5')} aria-labelledby="adm-prices-h" data-testid="admin-settings-plans">
                <h2 id="adm-prices-h" className="m-0 text-[1rem] font-extrabold">{T.pricesH}</h2>
                <p className="m-0 text-[0.875rem] leading-relaxed">
                  {T.pricesLead}{' '}
                  <Link to="/admin/pricing" className={textLink}>{T.pricesLink}</Link>
                  {T.pricesAfter}
                </p>
                <p className="m-0 text-[0.875rem] leading-relaxed">{fill(T.trialNote, { n: st.trialDays })}</p>
              </section>
              <LimitsCard settings={st} onReload={() => { settings.reload(); reloadAll(); }} seatsDraft={total} />
              <section className={cn(card, 'gap-1 px-[22px] py-5')} aria-labelledby="adm-admins-h">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 id="adm-admins-h" className="m-0 text-[1rem] font-extrabold">{T.adminsH}</h2>
                  <button
                    type="button"
                    disabled
                    aria-disabled={true}
                    aria-describedby="adm-admins-soon"
                    data-testid="admin-admins-add"
                    className="h-[34px] shrink-0 cursor-not-allowed rounded-[9px] border border-dashed border-border bg-transparent px-3 text-[0.8rem] font-semibold text-g-soon disabled:cursor-not-allowed disabled:opacity-100"
                  >
                    {T.add} · {T.soon}
                  </button>
                </div>
                <p id="adm-admins-soon" className="m-0 text-[0.75rem] leading-relaxed text-muted">{T.addSoonDesc}</p>
                {st.admins.map((a) => (
                  <div key={a.email} className={row}>
                    <span className="flex min-w-0 flex-col"><b>{a.name}</b><span className="truncate text-[0.75rem] text-muted">{a.email}</span></span>
                    <Pill className="bg-surface2 text-muted">{T.roles[a.role]}</Pill>
                  </div>
                ))}
                <p className="m-0 pt-2 text-[0.75rem] leading-relaxed text-muted">{T.rolesNote}</p>
              </section>
            </div>
          );
        }}
      </Section>
      <AboutSystem />
    </>
  );
}
