/*
 * Raport okresu w aplikacji (E21; polecenie właściciela 10.10.2026): GET /v1/me/reports (14 / 30 / 90 dni) – czas w zakresach, średnia, GMI, zmienność,
 * niedocukrzenia, profil doby (AGP) i wnioski. Rysunek AGP liczony tu (czysta funkcja), ekran tylko go wyświetla.
 */

/** y 40–300 mg/dL jak wykresy aplikacji */
const yOf = (v: number, height: number) => height - ((Math.max(40, Math.min(300, v)) - 40) / 260) * height;

/**
 * AGP: 48 półgodzin doby → ścieżki SVG: pasmo 5–95%, pasmo 25–75% i mediana. Półgodzina bez danych (null) przerywa pasma i linię.
 */
export function agpPaths(agp: (number[] | null)[], width: number, height: number): { outer: string; inner: string; median: string } {
  const step = width / Math.max(1, agp.length - 1);
  const runs: { i: number; p: number[] }[][] = [];
  let run: { i: number; p: number[] }[] = [];
  agp.forEach((p, i) => {
    if (p && p.length === 5) run.push({ i, p });
    else if (run.length) {
      runs.push(run);
      run = [];
    }
  });
  if (run.length) runs.push(run);
  const pt = (i: number, v: number) => `${(i * step).toFixed(1)},${yOf(v, height).toFixed(1)}`;
  const band = (lo: number, hi: number) =>
    runs
      .map((r) => `M${r.map((s) => pt(s.i, s.p[hi]!)).join('L')}L${[...r].reverse().map((s) => pt(s.i, s.p[lo]!)).join('L')}Z`)
      .join('');
  return {
    outer: band(0, 4),
    inner: band(1, 3),
    median: runs.map((r) => `M${r.map((s) => pt(s.i, s.p[2]!)).join('L')}`).join(''),
  };
}

/** zmiana czasu w zakresie względem poprzedniego okresu w punktach procentowych (bez poprzedniego okresu – null) */
export function tirChange(bands: number[], previous: number[] | null | undefined): number | null {
  if (!previous || previous.length !== 5 || bands.length !== 5) return null;
  return Math.round(bands[2]! - previous[2]!);
}
