/** Illustrative demo chart (not real data) – same curve as the prototype. */
const W = 520;
const H = 200;
const N = 40;

function point(i: number): number {
  return 122 + 44 * Math.sin(i / 6.2) + 14 * Math.sin(i / 2.3 + 1) - i * 0.5;
}

export function chartLast(): number {
  return Math.round(point(N - 1));
}

export function GlucoseChart({ alt }: { alt: string }) {
  const y = (v: number) => H - 18 - ((v - 40) / (300 - 40)) * (H - 30);
  const x = (k: number) => 34 + (k / (N - 1)) * (W - 48);
  const pts = Array.from({ length: N }, (_, i) => point(i));
  const d = pts.map((p, k) => `${k ? 'L' : 'M'}${x(k).toFixed(1)} ${y(p).toFixed(1)}`).join(' ');
  const last = pts[N - 1] ?? 0;
  return (
    <svg className="block h-auto w-full" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={alt}>
      <rect x="34" y={y(180).toFixed(1)} width={W - 48} height={(y(70) - y(180)).toFixed(1)} rx="6" style={{ fill: 'var(--chart-band)' }} />
      <g style={{ stroke: 'var(--border)' }} strokeWidth="1">
        <line x1="34" x2={W - 14} y1={y(250).toFixed(1)} y2={y(250).toFixed(1)} strokeDasharray="3 5" />
        <line x1="34" x2={W - 14} y1={y(54).toFixed(1)} y2={y(54).toFixed(1)} strokeDasharray="3 5" />
      </g>
      <g style={{ fill: 'var(--muted)' }} fontSize="12" fontFamily="system-ui,sans-serif">
        <text x="2" y={(y(250) + 4).toFixed(1)}>250</text>
        <text x="2" y={(y(180) + 4).toFixed(1)}>180</text>
        <text x="10" y={(y(70) + 4).toFixed(1)}>70</text>
      </g>
      <path d={d} fill="none" style={{ stroke: 'var(--chart-line)' }} strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={x(N - 1).toFixed(1)} cy={y(last).toFixed(1)} r="7" style={{ fill: 'var(--chart-line)', stroke: 'var(--surface)' }} strokeWidth="3" />
    </svg>
  );
}
