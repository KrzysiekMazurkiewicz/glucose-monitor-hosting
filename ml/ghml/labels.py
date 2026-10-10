"""Etykiety. Etap 0 potrzebuje tylko epizodów niskich; interwencje, wynik nieznany i zadania Z1/Z4/Z5 dochodzą w etapie 1.

Epizod (ml/PLAN.md 2.5), liczony w czasie na surowych odczytach po deduplikacji (normalize.dedup_cgm):
- początek: pierwszy odczyt poniżej progu, po którym odczyty zostają poniżej progu przez co najmniej 15 min, bez przerwy
  dłuższej niż 10 min; przy danych co 1 min co najmniej 12 z tych 15 min ma odczyt;
- koniec: pierwszy odczyt na poziomie co najmniej progu, po którym tak samo zostają co najmniej 15 min (te same warunki);
- każdy odczyt reprezentuje swój nominalny odstęp (1 albo 5 min), więc przy odczytach co 5 min 15 min to trzy kolejne
  odczyty (0, 5, 10 min). `last_reading_counts=False` daje wariant ostrzejszy: odczyt co najmniej 15 min po początku;
- przerwa w danych dłuższa niż 30 min w trakcie epizodu zamyka go z nieznanym końcem (`censored`). Po przerwie nowy
  epizod wymaga nowego potwierdzenia.
Poziom 1: próg 70 mg/dL, poziom 2: próg 54 mg/dL, liczone niezależnie. Odczyty 39/40 („LOW”) są poniżej obu progów.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

from ghml.normalize import MIN_MS, is_night_hour, local_times

LEVEL1, LEVEL2 = 70, 54
CONFIRM_MS = 15 * MIN_MS  # czas poniżej (początek) i powyżej (koniec) progu
MAX_GAP_MS = 10 * MIN_MS  # najdłuższa przerwa między odczytami w potwierdzanym przebiegu
COVER_1MIN = 12  # przy danych co 1 min: tyle minut z 15 musi mieć odczyt
EPISODE_GAP_MS = 30 * MIN_MS  # dłuższa przerwa w trakcie epizodu zamyka go z nieznanym końcem


@dataclass(frozen=True)
class Episode:
    start_ms: int  # pierwszy odczyt poniżej progu
    confirmed_ms: int  # start + 15 min: od tej chwili epizod istnieje dla cech (PLAN 2.4)
    end_ms: int | None  # pierwszy odczyt ≥ progu z potwierdzonych 15 min; None = koniec nieznany
    end_confirmed_ms: int | None  # koniec + 15 min
    last_below_ms: int  # ostatni odczyt poniżej progu w epizodzie
    n_below: int  # liczba odczytów poniżej progu w epizodzie
    censored: bool  # zamknięty przerwą w danych albo końcem danych

    @property
    def duration_min(self) -> float | None:
        return None if self.end_ms is None else (self.end_ms - self.start_ms) / MIN_MS


def _infer_cadence(t: np.ndarray) -> int:
    if t.size < 3:
        return 5
    return int(np.clip(np.rint(np.median(np.diff(t)) / MIN_MS), 1, 5))


def _run_confirmed(t, below, cad, i, want_below, *, min_ms, max_gap_ms, cover_1min, last_reading_counts) -> bool:
    """Czy od odczytu `i` trwa przebieg po jednej stronie progu (przerwy ≤ max_gap_ms) przez co najmniej `min_ms`."""
    n = t.size
    t0 = t[i]
    one_min = cad[i] == 1
    minutes: set[int] = set()
    j = i
    while True:
        if one_min and t[j] - t0 < min_ms:
            minutes.add(int((t[j] - t0) // MIN_MS))
        covered = t[j] - t0 + (cad[j] * MIN_MS if last_reading_counts else 0)
        if covered >= min_ms:
            return (not one_min) or len(minutes) >= cover_1min
        j += 1
        if j >= n or below[j] != want_below or t[j] - t[j - 1] > max_gap_ms:
            return False


def find_episodes(
    t_ms,
    sgv,
    cadence_min=None,
    *,
    threshold: float,
    min_ms: int = CONFIRM_MS,
    max_gap_ms: int = MAX_GAP_MS,
    cover_1min: int = COVER_1MIN,
    episode_gap_ms: int = EPISODE_GAP_MS,
    last_reading_counts: bool = True,
) -> list[Episode]:
    """Epizody poniżej `threshold` na odczytach posortowanych rosnąco po czasie, bez powtórzeń czasu.

    `cadence_min`: nominalny odstęp każdego odczytu w minutach (normalize.cadence_minutes); bez niego mediana odstępów.
    """
    t = np.asarray(t_ms, dtype="int64")
    v = np.asarray(sgv, dtype=float)
    if t.size != v.size:
        raise ValueError("t_ms i sgv mają różne długości")
    if t.size and np.any(np.diff(t) <= 0):
        raise ValueError("odczyty muszą być posortowane rosnąco i bez powtórzeń czasu (najpierw normalize.dedup_cgm)")
    cad = np.full(t.size, _infer_cadence(t), dtype="int64") if cadence_min is None else np.asarray(cadence_min, dtype="int64")
    below = v < threshold
    opts = dict(min_ms=min_ms, max_gap_ms=max_gap_ms, cover_1min=cover_1min, last_reading_counts=last_reading_counts)

    out: list[Episode] = []
    in_ep = False
    start = last_below = n_below = 0

    def close(end: int | None) -> None:
        out.append(
            Episode(
                start_ms=int(t[start]),
                confirmed_ms=int(t[start]) + min_ms,
                end_ms=None if end is None else int(t[end]),
                end_confirmed_ms=None if end is None else int(t[end]) + min_ms,
                last_below_ms=int(t[last_below]),
                n_below=n_below,
                censored=end is None,
            )
        )

    i = 0
    while i < t.size:
        if not in_ep:
            if below[i] and _run_confirmed(t, below, cad, i, True, **opts):
                in_ep, start, last_below, n_below = True, i, i, 1
            i += 1
            continue
        if t[i] - t[i - 1] > episode_gap_ms:
            close(None)
            in_ep = False
            continue  # ten sam odczyt jeszcze raz, już poza epizodem
        if below[i]:
            last_below, n_below = i, n_below + 1
        elif _run_confirmed(t, below, cad, i, False, **opts):
            close(i)
            in_ep = False
        i += 1
    if in_ep:
        close(None)
    return out


def episodes_frame(episodes: list[Episode], level: int) -> pd.DataFrame:
    """Epizody jako tabela: miesiąc i pora (dzień 07–22, noc 22–07) według lokalnego czasu początku."""
    cols = ["level", "start_ms", "end_ms", "censored", "duration_min", "n_below", "month", "night"]
    if not episodes:
        return pd.DataFrame(columns=cols)
    df = pd.DataFrame(
        {
            "level": level,
            "start_ms": [e.start_ms for e in episodes],
            "end_ms": [e.end_ms for e in episodes],
            "censored": [e.censored for e in episodes],
            "duration_min": [e.duration_min for e in episodes],
            "n_below": [e.n_below for e in episodes],
        }
    )
    lt = local_times(df["start_ms"])
    df["month"] = lt.strftime("%Y-%m")
    df["night"] = is_night_hour(lt.hour)
    return df[cols]
