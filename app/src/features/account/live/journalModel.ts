import type { JournalEntryDto } from '@/api/types';

/** loop microboluses (Nightscout insulin ≤ 1 U without a name, at most 30 min apart): 3+ in a row become one row */
const MICRO_U = 1;
export type DayItem = { type: 'entry'; e: JournalEntryDto } | { type: 'group'; id: string; items: JournalEntryDto[] };
export function withMicroGroups(items: JournalEntryDto[]): DayItem[] {
  const out: DayItem[] = [];
  let run: JournalEntryDto[] = [];
  const isMicro = (e: JournalEntryDto) => e.source === 'nightscout' && e.kind === 'insulin' && e.insulin != null && e.insulin <= MICRO_U && !e.title && !e.tags.length && !e.annotationId;
  const flush = () => {
    if (run.length >= 3) out.push({ type: 'group', id: `micro-${run[0]!.id}`, items: run });
    else run.forEach((e) => out.push({ type: 'entry', e }));
    run = [];
  };
  for (const e of items) {
    const prev = run[run.length - 1];
    if (isMicro(e) && (!prev || Math.abs(Date.parse(prev.at) - Date.parse(e.at)) <= 30 * 60_000)) run.push(e);
    else {
      flush();
      if (isMicro(e)) run.push(e);
      else out.push({ type: 'entry', e });
    }
  }
  flush();
  return out;
}

