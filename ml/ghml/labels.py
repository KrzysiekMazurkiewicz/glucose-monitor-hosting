"""Etykiety: epizody niskich, interwencje, wynik nieznany, zadania Z1/Z4/Z5 i znaczniki analiz czułości.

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

import datetime as dt
from dataclasses import dataclass

import numpy as np
import pandas as pd

from ghml.normalize import MIN_MS, TZ, is_night_hour, local_times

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


# =====================================================================================================================
# Etap 1: interwencje, wynik nieznany, zadania Z1 / Z4 / Z5 i znaczniki do analiz czułości (PLAN 2.5, 3.2, 3.4)
# Etykiety korzystają z przyszłości z definicji; nigdy nie są cechą przed swoim `known_at`.
# =====================================================================================================================

H_MS = 30 * MIN_MS  # horyzont ostrzeżenia Z1
SLACK_MS = 15 * MIN_MS  # zapas na zbyt wczesne ostrzeżenie (PLAN 3.2)
SLOT_MS = 5 * MIN_MS
UNKNOWN_MIN_COVERAGE, UNKNOWN_MAX_GAP_MS = 0.8, 15 * MIN_MS
CARBS_INTERVENTION_G = 5.0


def intervention_times(tr: pd.DataFrame) -> np.ndarray:
    """Czasy interwencji (PLAN 2.5): węglowodany co najmniej 5 g, cel tymczasowy z powodem `Hypo`, wstrzymanie pompy."""
    if tr is None or tr.empty:
        return np.zeros(0, dtype="int64")
    d = tr[~tr["dup"]]
    carbs = d["carbs"].fillna(0) >= CARBS_INTERVENTION_G
    hypo = (d["kind"] == "temp_target") & d["reason"].fillna("").str.strip().str.lower().eq("hypo")
    suspend = d["kind"] == "suspend"
    return np.sort(d.loc[carbs | hypo | suspend, "t"].to_numpy(dtype="int64"))


def unknown_outcome(grid_t: np.ndarray, cgm_t: np.ndarray, *, horizon_ms: int = H_MS, slack_ms: int = SLACK_MS) -> np.ndarray:
    """Wynik nieznany (PLAN 2.5): w oknie [t, t+H+15 min] pokrycie CGM poniżej 80% (okna 5-min) albo przerwa dłuższa niż
    15 min (także od t do pierwszego odczytu i od ostatniego do końca okna)."""
    out = np.zeros(grid_t.size, dtype=bool)
    span = horizon_ms + slack_ms
    n_slots = span // SLOT_MS
    for i, t in enumerate(grid_t.tolist()):
        lo, hi = np.searchsorted(cgm_t, t, side="left"), np.searchsorted(cgm_t, t + span, side="right")
        w = cgm_t[lo:hi]
        if w.size == 0:
            out[i] = True
            continue
        slots = np.unique(np.minimum((w - t) // SLOT_MS, n_slots - 1)).size
        gaps = np.diff(np.concatenate([[t], w, [t + span]]))
        out[i] = slots / n_slots < UNKNOWN_MIN_COVERAGE or gaps.max() > UNKNOWN_MAX_GAP_MS
    return out


def episode_starts(eps: list[Episode]) -> np.ndarray:
    return np.array(sorted(e.start_ms for e in eps), dtype="int64")


def z1_labels(grid_t: np.ndarray, eps: list[Episode], *, horizon_ms: int = H_MS) -> np.ndarray:
    """Z1: epizod poziomu 1 zaczyna się w (t, t+H]. Wiersze w trakcie epizodu i nieznane odrzuca `training_mask`."""
    s = episode_starts(eps)
    lo = np.searchsorted(s, grid_t, side="right")
    hi = np.searchsorted(s, grid_t + horizon_ms, side="right")
    return (hi > lo).astype("int8")


H_CLASS_EDGES_MIN = (15, 30, 45, 60)  # y_h0..y_h3: początek epizodu w (t, t+15], (t+15, t+30], (t+30, t+45], (t+45, t+60]


def horizon_classes(grid_t: np.ndarray, eps: list[Episode]) -> np.ndarray:
    """Etykiety y_h0..y_h3 i y_brak (TRENING.md 3) jako macierz wiersze × 5: klasa pierwszego początku epizodu po chwili t
    według przedziałów 15-minutowych do 60 min, a bez takiego początku y_brak. Dokładnie jedna klasa = 1."""
    g = np.asarray(grid_t, dtype="int64")
    s = episode_starts(eps)
    out = np.zeros((g.size, len(H_CLASS_EDGES_MIN) + 1), dtype="int8")
    i = np.searchsorted(s, g, side="right")
    lead = np.where(i < s.size, s[np.minimum(i, max(s.size - 1, 0))] - g if s.size else 0, np.iinfo("int64").max)
    cls = np.full(g.size, len(H_CLASS_EDGES_MIN))
    for k, edge in reversed(list(enumerate(H_CLASS_EDGES_MIN))):
        cls = np.where(lead <= edge * MIN_MS, k, cls)
    out[np.arange(g.size), cls] = 1
    return out


def in_episode(grid_t: np.ndarray, eps: list[Episode]) -> np.ndarray:
    """Chwile od początku epizodu do potwierdzenia jego końca (PLAN 2.5); bez znanego końca: do ostatniego odczytu poniżej + 30 min."""
    out = np.zeros(grid_t.size, dtype=bool)
    for e in eps:
        end = e.end_confirmed_ms if e.end_confirmed_ms is not None else e.last_below_ms + 30 * MIN_MS
        out |= (grid_t >= e.start_ms) & (grid_t <= end)
    return out


def value_at(grid_t: np.ndarray, cgm_t: np.ndarray, cgm_v: np.ndarray, offset_ms: int, tol_ms: int = 150_000) -> np.ndarray:
    """Z4: wartość CGM w chwili t + offset (najbliższy odczyt w ±2,5 min), z surowych odczytów, nigdy z `suggested.bg`."""
    target = grid_t + offset_ms
    i = np.clip(np.searchsorted(cgm_t, target), 1, max(cgm_t.size - 1, 1))
    if cgm_t.size == 0:
        return np.full(grid_t.size, np.nan)
    left, right = cgm_t[i - 1], cgm_t[np.minimum(i, cgm_t.size - 1)]
    use_right = np.abs(right - target) < np.abs(left - target)
    j = np.where(use_right, np.minimum(i, cgm_t.size - 1), i - 1)
    ok = np.abs(cgm_t[j] - target) <= tol_ms
    return np.where(ok, cgm_v[j], np.nan)


def training_mask(grid_t: np.ndarray, eps: list[Episode], unknown: np.ndarray) -> np.ndarray:
    """Wiersze treningowe Z1: bez kroków w trakcie epizodu i potwierdzenia końca, bez nieznanego wyniku (PLAN 2.5)."""
    return ~in_episode(grid_t, eps) & ~unknown


def night_labels(cgm_t: np.ndarray, eps: list[Episode], *, forecast_hhmm=(21, 30), min_coverage: float = 0.8) -> pd.DataFrame:
    """Z5, ryzyko nocy (PLAN 3.4): prognoza o 21:30 na okno 22:00–07:00. Tylko noce z co najmniej 80% pokryciem CGM.
    Noc, w której o 21:30 trwa już epizod, ma osobną kategorię `trwa`."""
    if cgm_t.size == 0:
        return pd.DataFrame(columns=["noc", "t_prognozy", "pokrycie", "etykieta", "kategoria"])
    first = dt.datetime.fromtimestamp(cgm_t[0] / 1000, TZ).date()
    last = dt.datetime.fromtimestamp(cgm_t[-1] / 1000, TZ).date()
    rows = []
    d = first
    while d <= last:
        f = int(dt.datetime(d.year, d.month, d.day, *forecast_hhmm, tzinfo=TZ).timestamp() * 1000)
        a = int(dt.datetime(d.year, d.month, d.day, 22, 0, tzinfo=TZ).timestamp() * 1000)
        nd = d + dt.timedelta(days=1)
        b = int(dt.datetime(nd.year, nd.month, nd.day, 7, 0, tzinfo=TZ).timestamp() * 1000)
        w = cgm_t[(cgm_t >= a) & (cgm_t < b)]
        cov = np.unique((w - a) // SLOT_MS).size / ((b - a) // SLOT_MS)
        ongoing = any(e.start_ms <= f and (e.end_ms if e.end_ms is not None else e.last_below_ms + 30 * MIN_MS) > f for e in eps)
        hit = any(a <= e.start_ms < b for e in eps)
        cat = "trwa" if ongoing else ("nieznana" if cov < min_coverage else "zwykla")
        rows.append({"noc": d, "t_prognozy": f, "pokrycie": cov, "etykieta": int(hit) if cat == "zwykla" else None, "kategoria": cat})
        d = nd
    return pd.DataFrame(rows)


def probably_treated(t_alarm: int, cgm_t: np.ndarray, cgm_v: np.ndarray, insulin_t: np.ndarray, carbs_t: np.ndarray | None = None, *,
                     window_ms: int = H_MS + SLACK_MS, low: float = 100, rise_mgdl_per_min: float = 2.0, rise_window_ms: int = 15 * MIN_MS,
                     search_ms: int = 30 * MIN_MS, pre_ms: int = 30 * MIN_MS) -> bool:  # fmt: skip
    """Analiza czułości 8a (PLAN 3.2 pkt 7, decyzja 10.10.2026): „prawdopodobnie leczony” z kształtu CGM.

    W oknie alarmu [t, t + H + 15 min] minimum poniżej 100 mg/dL; wzrost co najmniej 2 mg/dL/min przez 15 min, który zaczyna
    się w ciągu 30 min od minimum; bez bolusa i SMB od 30 min przed minimum do początku wzrostu (SMB z UAM po zjedzeniu jest
    normalny, więc po początku wzrostu nie przeszkadza); bez wpisanych węglowodanów (wpisane to interwencja, klasa
    `zapobiezony`). `insulin_t`: czasy bolusów i SMB; `carbs_t`: czasy wpisów węglowodanów."""
    w = (cgm_t >= t_alarm) & (cgm_t <= t_alarm + window_ms)
    if not w.any():
        return False
    tt, vv = cgm_t[w], cgm_v[w]
    k = int(np.argmin(vv))
    if vv[k] >= low:
        return False
    t_min = int(tt[k])
    rise = None
    seg = (cgm_t >= t_min) & (cgm_t <= t_min + search_ms)
    for s_t, s_v in zip(cgm_t[seg].tolist(), cgm_v[seg].tolist()):
        j = int(np.searchsorted(cgm_t, s_t + rise_window_ms))
        for jj in (j - 1, j):
            if 0 <= jj < cgm_t.size and abs(int(cgm_t[jj]) - (s_t + rise_window_ms)) <= 150_000 and cgm_t[jj] > s_t:
                if (cgm_v[jj] - s_v) / ((cgm_t[jj] - s_t) / MIN_MS) >= rise_mgdl_per_min:
                    rise = s_t
                    break
        if rise is not None:
            break
    if rise is None:
        return False
    if insulin_t.size and np.any((insulin_t >= t_min - pre_ms) & (insulin_t < rise)):
        return False
    if carbs_t is not None and carbs_t.size and np.any((carbs_t >= t_min - pre_ms) & (carbs_t <= rise + rise_window_ms)):
        return False
    return True


def compression_suspect(e: Episode, cgm_t: np.ndarray, cgm_v: np.ndarray, therapy_t: np.ndarray, hypo_tt_t: np.ndarray) -> bool:
    """Podejrzany spadek od ucisku (PLAN 2.5, tylko analiza czułości): noc, spadek szybszy niż 2 mg/dL/min przed epizodem,
    bez bolusa, SMB, węglowodanów i celu `Hypo` w oknie, odbicie w ciągu 30 min od początku."""
    from ghml.normalize import is_night_hour

    if not is_night_hour(np.array([dt.datetime.fromtimestamp(e.start_ms / 1000, TZ).hour]))[0]:
        return False
    win = (e.start_ms - 30 * MIN_MS, e.start_ms + 30 * MIN_MS)
    for arr in (therapy_t, hypo_tt_t):
        if arr.size and np.any((arr >= win[0]) & (arr <= win[1])):
            return False
    pre = (cgm_t >= e.start_ms - 15 * MIN_MS) & (cgm_t <= e.start_ms)
    if pre.sum() < 2:
        return False
    tt, vv = cgm_t[pre], cgm_v[pre]
    fast = (vv[-1] - vv[0]) / max((tt[-1] - tt[0]) / MIN_MS, 1e-9) < -2.0
    return bool(fast and e.end_ms is not None and e.end_ms - e.start_ms <= 30 * MIN_MS)


def sensor_start_flag(e: Episode, sensor_change_t: np.ndarray, cgm_t: np.ndarray, warmup_gap_ms: int = 90 * MIN_MS) -> bool:
    """Epizod w pierwszych 2 h po starcie sensora (wpis zmiany sensora albo przerwa rozgrzewania), tylko analiza czułości."""
    if sensor_change_t.size and np.any((sensor_change_t <= e.start_ms) & (e.start_ms - sensor_change_t <= 2 * 3_600_000)):
        return True
    i = np.searchsorted(cgm_t, e.start_ms)
    prev = cgm_t[:i]
    gaps = np.diff(prev) if prev.size > 1 else np.zeros(0)
    if gaps.size:
        big = np.flatnonzero(gaps >= warmup_gap_ms)
        if big.size and e.start_ms - prev[big[-1] + 1] <= 2 * 3_600_000:
            return True
    return False


def regime_change_flag(grid_t: np.ndarray, cgm_t: np.ndarray, day_class: pd.Series, *, gap_ms: int = 7 * 86_400_000,
                       days: int = 3, persist_days: int = 3, extra_ms=()) -> np.ndarray:  # fmt: skip
    """Pierwsze `days` dni po przerwie w danych dłuższej niż 7 dni albo po trwałej (co najmniej 3 dni) zmianie klasy głównego
    źródła CGM doby (PLAN 2.6, decyzja 3), a także od chwil z `extra_ms` (zmiany reżimu wpisane w konfiguracji, np. wersja
    AAPS; TRENING.md 11 J0.2). `day_class`: dzień lokalny → klasa głównego źródła; pojedyncze odczyty innego źródła nie
    przełączają reżimu."""
    marks: list[int] = [int(m) for m in extra_ms]
    if cgm_t.size > 1:
        big = np.flatnonzero(np.diff(cgm_t) > gap_ms)
        marks += cgm_t[big + 1].tolist()
    s = day_class.dropna().sort_index()
    if not s.empty:
        runs = (s != s.shift()).cumsum()
        segs = [(g.index[0], g.iloc[0], len(g)) for _, g in s.groupby(runs)]
        prev = None
        for day, cls, n in segs:
            if n >= persist_days:
                if prev is not None and cls != prev:
                    marks.append(int(dt.datetime(day.year, day.month, day.day, tzinfo=TZ).timestamp() * 1000))
                prev = cls
    out = np.zeros(grid_t.size, dtype=bool)
    for m in marks:
        out |= (grid_t >= m) & (grid_t < m + days * 86_400_000)
    return out
