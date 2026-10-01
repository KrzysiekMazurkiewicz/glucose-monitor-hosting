import { useId } from 'react';

/** Illustrative demo chart (not real data) – same curve as the prototype. */
const W = 520;
const H = 200;
const N = 40;
const LOW = 70;
const HIGH = 180;

function point(i: number): number {
  return 122 + 44 * Math.sin(i / 6.2) + 14 * Math.sin(i / 2.3 + 1) - i * 0.5;
}

const points = () => Array.from({ length: N }, (_, i) => point(i));

export function chartLast(): number {
  return Math.round(point(N - 1));
}

/** share of the demo readings inside the 70–180 mg/dL target range, in % (the "time in range" tile) */
export function chartTimeInRange(): number {
  const pts = points();
  return Math.round((pts.filter((p) => p >= LOW && p <= HIGH).length / pts.length) * 100);
}

/** direction of the last readings: change over the last 3 samples, in mg/dL */
export function chartTrend(): 'up' | 'down' | 'flat' {
  const d = point(N - 1) - point(N - 4);
  return d > 5 ? 'up' : d < -5 ? 'down' : 'flat';
}

export function GlucoseChart({ alt }: { alt: string }) {
  const gid = `gc${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`; // usable inside url(#…)
  const y = (v: number) => H - 18 - ((v - 40) / (300 - 40)) * (H - 30);
  const x = (k: number) => 34 + (k / (N - 1)) * (W - 48);
  const pts = points();
  const d = pts.map((p, k) => `${k ? 'L' : 'M'}${x(k).toFixed(1)} ${y(p).toFixed(1)}`).join(' ');
  const area = `${d} L${x(N - 1).toFixed(1)} ${(H - 18).toFixed(1)} L${x(0).toFixed(1)} ${(H - 18).toFixed(1)} Z`;
  const last = pts[N - 1] ?? 0;
  return (
    <svg className="block h-auto w-full" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={alt}>
      <defs>
        <linearGradient id={gid} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" style={{ stopColor: 'var(--chart-line)', stopOpacity: 0.22 }} />
          <stop offset="100%" style={{ stopColor: 'var(--chart-line)', stopOpacity: 0 }} />
        </linearGradient>
      </defs>
      <rect x="34" y={y(HIGH).toFixed(1)} width={W - 48} height={(y(LOW) - y(HIGH)).toFixed(1)} rx="6" style={{ fill: 'var(--chart-band)' }} opacity="0.7" />
      <g style={{ stroke: 'var(--border)' }} strokeWidth="1">
        <line x1="34" x2={W - 14} y1={y(250).toFixed(1)} y2={y(250).toFixed(1)} strokeDasharray="3 5" />
        <line x1="34" x2={W - 14} y1={y(54).toFixed(1)} y2={y(54).toFixed(1)} strokeDasharray="3 5" />
      </g>
      <g style={{ fill: 'var(--muted)' }} fontSize="12" fontFamily="inherit">
        <text x="2" y={(y(250) + 4).toFixed(1)}>250</text>
        <text x="2" y={(y(HIGH) + 4).toFixed(1)}>180</text>
        <text x="10" y={(y(LOW) + 4).toFixed(1)}>70</text>
      </g>
      <path d={area} style={{ fill: `url(#${gid})` }} />
      <path d={d} fill="none" style={{ stroke: 'var(--chart-line)' }} strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={x(N - 1).toFixed(1)} cy={y(last).toFixed(1)} r="12" style={{ fill: 'var(--chart-line)' }} opacity="0.18" className="motion-safe:animate-ping [transform-box:fill-box] [transform-origin:center]" />
      <circle cx={x(N - 1).toFixed(1)} cy={y(last).toFixed(1)} r="7" style={{ fill: 'var(--chart-line)', stroke: 'var(--surface)' }} strokeWidth="3" />
    </svg>
  );
}
