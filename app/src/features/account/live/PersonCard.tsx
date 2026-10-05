import { cn } from '@/lib/utils';

/*
 * How a person looks on the account screens: an avatar with a stable colour (and, on the big card, a freshness dot) and the
 * card of the "Dziś" screen. One place instead of copied classes, so every screen shows the same person the same way.
 * Colours come from CSS tokens (--avatar-N-bg / --avatar-N-fg in index.css, light and dark; personPalette.test.ts keeps every
 * pair ≥ 4.5:1), nothing here is a fixed colour that works in one theme only.
 */

/** how many avatar hues there are (the tokens --avatar-0-* … --avatar-7-*) */
export const AVATAR_TONES = 8;

/** A stable hue for a person: the same key (the instance subdomain) always gets the same colour, on every screen and in every session. */
export function personTone(key: string): number {
  let h = 0x811c9dc5; // FNV-1a, 32 bit
  const k = key.toLowerCase();
  for (let i = 0; i < k.length; i++) {
    h ^= k.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % AVATAR_TONES;
}

export type Freshness = 'fresh' | 'aging' | 'none';
/** readings up to this old are "fresh" (the Today status itself turns "stale" after 20 minutes) */
export const FRESH_MINUTES = 10;

/** the dot on the avatar: green for fresh data, amber for older, grey without readings */
export function freshnessOf(hasReadings: boolean, minutesSinceLast: number): Freshness {
  if (!hasReadings) return 'none';
  return minutesSinceLast <= FRESH_MINUTES ? 'fresh' : 'aging';
}

const DOT: Record<Freshness, string> = { fresh: 'bg-g-ok', aging: 'bg-g-high', none: 'bg-g-stale' };

/** The round initial of a person. Decorative: the name is always next to it in text, so it is hidden from screen readers. */
export function PersonAvatar({ name, tone, size = 'md', freshness }: { name: string; tone: number; size?: 'sm' | 'md'; freshness?: Freshness }) {
  const t = ((Math.trunc(tone) % AVATAR_TONES) + AVATAR_TONES) % AVATAR_TONES;
  const initial = (Array.from(name.trim())[0] ?? '?').toLocaleUpperCase();
  return (
    <span
      aria-hidden="true"
      data-testid="person-avatar"
      data-tone={t}
      className={cn('relative inline-grid shrink-0 select-none place-items-center rounded-full font-bold', size === 'md' ? 'h-10 w-10 text-[1rem]' : 'h-5 w-5 text-[0.65rem]')}
      style={{ background: `var(--avatar-${t}-bg)`, color: `var(--avatar-${t}-fg)` }}
    >
      {initial}
      {freshness && size === 'md' ? <span data-fresh={freshness} className={cn('absolute -bottom-px -right-px h-3 w-3 rounded-full ring-2 ring-surface', DOT[freshness])} /> : null}
    </span>
  );
}

export interface PersonCardProps {
  name: string;
  tone: number;
  freshness: Freshness;
  /** read out by screen readers in place of the dot ("Data is fresh") */
  freshnessLabel: string;
  /** "6 min ago" */
  ago: string;
  /** the formatted last value, null without readings */
  value: string | null;
  arrow: string;
  /** "−1 / 5 min" */
  delta: string;
  /** shown instead of the value without readings */
  dash: string;
  /** the colour class of the value by range: text-g-ok, text-g-high, text-g-low, text-g-stale */
  valueClass: string;
  /** read out after the value: the unit and the range ("mg/dL, High") */
  valueSr?: string;
  /** only for the switchable variant */
  selected?: boolean;
  /** present: the card is a toggle button (aria-pressed); absent: a plain card for the only person */
  onSelect?: () => void;
  testId?: string;
}

const BASE = 'relative flex min-w-0 items-center gap-3.5 overflow-hidden rounded-2xl border bg-surface px-4 py-3.5 text-left text-foreground shadow-[0_1px_2px_rgba(20,32,30,0.05)]';
const IDLE = 'border-border transition-[border-color,background-color,box-shadow] duration-150 hover:border-primary/40 hover:bg-surface2/40 hover:shadow-[0_2px_10px_rgba(20,32,30,0.08)]';
// the chosen person: brand-colour border and soft ring, a tinted background and an accent bar (shape, not colour alone)
const CHOSEN = 'border-primary/70 bg-primary-soft/40 shadow-[0_0_0_3px_color-mix(in_srgb,var(--primary)_16%,transparent)] before:absolute before:inset-y-3 before:left-0 before:w-[3px] before:rounded-r-full before:bg-primary';

/** One person on "Dziś": avatar, name, how fresh the data is, the value with its trend and change. */
export function PersonCard(p: PersonCardProps) {
  // read out as a sentence: the label gets exactly one full stop, whatever the translation ends with
  const freshness = `${p.freshnessLabel.replace(/[.\s]+$/, '')}.`;
  const body = (
    <>
      <PersonAvatar name={p.name} tone={p.tone} freshness={p.freshness} />
      {/* the {' '} text nodes keep the accessible name readable ("Patrycja Data is fresh. 6 min ago 205 → …") without relying on CSS to separate the parts */}
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate text-[1rem] font-bold leading-tight">{p.name}</span>{' '}
        <span className="text-[0.78rem] leading-tight text-muted">
          <span className="sr-only">{freshness}</span>{' '}
          {p.ago}
        </span>
      </span>{' '}
      <span className="flex shrink-0 flex-col items-end gap-1">
        <span data-testid="person-card-value" className={cn('whitespace-nowrap text-[1.625rem] font-extrabold leading-none tracking-[-0.03em] tabular-nums', p.valueClass)}>
          {p.value ? `${p.value} ${p.arrow}` : p.dash}
          {p.valueSr ? <>{' '}<span className="sr-only">{p.valueSr}</span></> : null}
        </span>{' '}
        <span className="whitespace-nowrap text-[0.72rem] leading-none text-muted tabular-nums">{p.delta}</span>
      </span>
    </>
  );
  if (!p.onSelect) {
    return (
      <div data-testid={p.testId} className={cn(BASE, 'border-border')}>
        {body}
      </div>
    );
  }
  return (
    <button type="button" aria-pressed={!!p.selected} onClick={p.onSelect} data-testid={p.testId} className={cn(BASE, 'min-h-11', p.selected ? CHOSEN : IDLE)}>
      {body}
    </button>
  );
}
