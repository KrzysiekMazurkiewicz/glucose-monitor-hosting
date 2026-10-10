"""Cechy w chwili t według źródła (ml/PLAN.md 5 i 6, T5): CGM i czas, stan pętli, wpisy terapii.

W MVP (tor 1) używamy CGM, czasu i stanu pętli; wpisy terapii są dla toru 2 (T5 b). Każda cecha w chwili t pochodzi tylko
z dokumentów z `known_at` ≤ t (asof.py). Cechy związane z niskimi liczy detektor na bieżąco, na odczytach znanych w chwili t
(PLAN 2.4). Kalendarz: dzień tygodnia, weekend i polskie święta państwowe, bez kalendarza szkolnego (PLAN 12 pkt 7).
"""

from __future__ import annotations

import datetime as dt
import math
from functools import lru_cache

import numpy as np
import pandas as pd

from ghml.asof import CGM_MAX_AGE_MS, CgmView, LoopView, TreatmentsView
from ghml.normalize import MIN_MS, TZ, is_night_hour

DAY_MS = 86_400_000
LOW = 70
CAP_MIN = 24 * 60.0  # „dawno temu” dla minut od zdarzenia


def easter(year: int) -> dt.date:
    """Wielkanoc (algorytm Meeusa/Jonesa/Butchera, kalendarz gregoriański)."""
    a, b, c = year % 19, year // 100, year % 100
    d, e = b // 4, b % 4
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = c // 4, c % 4
    l_ = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l_) // 451
    month = (h + l_ - 7 * m + 114) // 31
    day = (h + l_ - 7 * m + 114) % 31 + 1
    return dt.date(year, month, day)


@lru_cache(maxsize=None)
def holidays_pl(year: int) -> frozenset[dt.date]:
    """Polskie święta państwowe (dni ustawowo wolne). Wigilia dniem wolnym od 2025 roku."""
    e = easter(year)
    fixed = [(1, 1), (1, 6), (5, 1), (5, 3), (8, 15), (11, 1), (11, 11), (12, 25), (12, 26)] + ([(12, 24)] if year >= 2025 else [])
    movable = [e, e + dt.timedelta(days=1), e + dt.timedelta(days=49), e + dt.timedelta(days=60)]
    return frozenset([dt.date(year, mm, dd) for mm, dd in fixed] + movable)


def time_features(now: int) -> dict:
    lt = dt.datetime.fromtimestamp(now / 1000, TZ)
    h = lt.hour + lt.minute / 60
    return {
        "hour_sin": math.sin(2 * math.pi * h / 24), "hour_cos": math.cos(2 * math.pi * h / 24), "dow": lt.weekday(),
        "weekend": lt.weekday() >= 5, "holiday": lt.date() in holidays_pl(lt.year), "night": bool(is_night_hour(np.array([lt.hour]))[0]),
    }  # fmt: skip


CGM_KEYS = ("cgm", "cgm_age_min", "d5", "d15", "d30", "slope15", "slope30", "accel", "min60", "max60", "std60", "mean120", "n60",
            "below70_now", "share_below70_24h", "min_since_low_start", "in_low_run")  # fmt: skip


def _slope(tt: np.ndarray, vv: np.ndarray) -> float:
    if tt.size < 3:
        return np.nan
    x = (tt - tt[-1]) / MIN_MS
    xm, vm = x.mean(), vv.mean()
    den = ((x - xm) ** 2).sum()
    return float(((x - xm) * (vv - vm)).sum() / den) if den > 0 else np.nan


def _value_ago(tt: np.ndarray, vv: np.ndarray, target: int, tol_ms: int = 150_000) -> float:
    i = np.searchsorted(tt, target)
    best, bd = np.nan, tol_ms + 1
    for j in (i - 1, i):
        if 0 <= j < tt.size and abs(int(tt[j]) - target) < bd:
            best, bd = float(vv[j]), abs(int(tt[j]) - target)
    return best


def low_runs(tt: np.ndarray, vv: np.ndarray, threshold: float = LOW, min_ms: int = 15 * MIN_MS, max_gap_ms: int = 10 * MIN_MS) -> list[tuple[int, int, bool]]:
    """Przebiegi poniżej progu na odczytach (przerwy do 10 min): (początek, ostatni odczyt, potwierdzony ≥ 15 min).
    Każdy odczyt reprezentuje nominalny odstęp (mediana odstępów w oknie), jak w definicji epizodu (labels.py)."""
    if tt.size == 0:
        return []
    cad = float(np.median(np.diff(tt))) if tt.size > 2 else 5 * MIN_MS
    cad = min(max(cad, MIN_MS), 5 * MIN_MS)
    below = vv < threshold
    runs, start, prev = [], None, None
    for t, b in zip(tt.tolist(), below.tolist()):
        if b and start is not None and t - prev <= max_gap_ms:
            prev = t
            continue
        if start is not None:
            runs.append((start, prev, prev - start + cad >= min_ms))
            start = None
        if b:
            start = prev = t
    if start is not None:
        runs.append((start, prev, prev - start + cad >= min_ms))
    return runs


def cgm_features(view: CgmView, now: int) -> dict:
    tt, vv = view.window(now, DAY_MS)
    out = dict.fromkeys(CGM_KEYS, np.nan)
    if tt.size:
        out["cgm_age_min"] = (now - int(tt[-1])) / MIN_MS
    if not tt.size or now - int(tt[-1]) > CGM_MAX_AGE_MS:
        return out
    last_t, last_v = int(tt[-1]), float(vv[-1])
    out["cgm"] = last_v
    for k in (5, 15, 30):
        out[f"d{k}"] = last_v - _value_ago(tt, vv, last_t - k * MIN_MS)
    m15, m30 = tt >= last_t - 15 * MIN_MS, tt >= last_t - 30 * MIN_MS
    out["slope15"], out["slope30"] = _slope(tt[m15], vv[m15]), _slope(tt[m30], vv[m30])
    prev = (tt >= last_t - 30 * MIN_MS) & (tt <= last_t - 15 * MIN_MS)
    out["accel"] = out["slope15"] - _slope(tt[prev], vv[prev])
    w60, w120 = tt > now - 60 * MIN_MS, tt > now - 120 * MIN_MS
    out["min60"], out["max60"], out["std60"] = float(vv[w60].min()), float(vv[w60].max()), float(vv[w60].std())
    out["mean120"], out["n60"] = float(vv[w120].mean()), int(w60.sum())
    out["below70_now"] = last_v < LOW
    out["share_below70_24h"] = float((vv < LOW).mean())
    confirmed = [r for r in low_runs(tt, vv) if r[2]]
    out["min_since_low_start"] = (now - confirmed[-1][0]) / MIN_MS if confirmed else CAP_MIN
    out["in_low_run"] = bool(confirmed) and confirmed[-1][1] == last_t
    return out


LOOP_KEYS = ("ds_age_min", "iob", "basaliob", "iob_activity", "cob", "eventual_bg", "target_bg", "sens_ratio", "variable_sens",
             "insulin_req", "carbs_req", "carbs_req_within", "enacted_rate", "bg_offset") + tuple(
    f"pred_{c}_{k}" for c in ("iob", "cob", "uam", "zt") for k in ("min30", "min60", "at30", "at60"))  # fmt: skip


def loop_features(view: LoopView, now: int, cgm: float) -> dict:
    out = dict.fromkeys(LOOP_KEYS, np.nan)
    r = view.at(now)
    if r is None:
        return out
    for k in LOOP_KEYS:
        if k in r and r[k] is not None:
            out[k] = float(r[k])
    if np.isnan(out["carbs_req"]):
        out["carbs_req"] = 0.0  # AAPS wysyła carbsReq tylko, gdy węglowodany są potrzebne: przy świeżej decyzji brak to 0
    out["ds_age_min"] = (now - int(r["sug_ts"])) / MIN_MS
    if r.get("bg") is not None and not np.isnan(cgm):
        out["bg_offset"] = cgm - float(r["bg"])
    return out


TR_KEYS = ("carbs_3h", "bolus_normal_3h", "smb_30m", "min_since_carbs", "tt_active", "tt_target", "tt_activity", "tt_hypo", "tt_eating_soon",
           "ins_1h", "carb_2h")  # fmt: skip


def treatment_features(view: TreatmentsView, now: int) -> dict:
    out = dict.fromkeys(TR_KEYS, np.nan)
    c = view.cols
    i3 = view.window(now, 3 * 3_600_000)
    out["carbs_3h"] = float(np.nansum(c["carbs"][i3])) if i3.size else 0.0
    out["bolus_normal_3h"] = float(np.nansum(c["bolus_normal"][i3])) if i3.size else 0.0
    i30 = view.window(now, 30 * MIN_MS)
    out["smb_30m"] = float(np.nansum(c["bolus_smb"][i30])) if i30.size else 0.0
    i60 = view.window(now, 60 * MIN_MS)  # insulina z bolusów i SMB w ostatniej godzinie (TCN v2 właściciela, PLAN 6.1)
    out["ins_1h"] = float(np.nansum(c["bolus_normal"][i60]) + np.nansum(c["bolus_smb"][i60])) if i60.size else 0.0
    i2h = view.window(now, 2 * 3_600_000)
    out["carb_2h"] = float(np.nansum(c["carbs"][i2h])) if i2h.size else 0.0
    i24 = view.window(now, DAY_MS)
    carb_idx = i24[np.nan_to_num(c["carbs"][i24]) > 0] if i24.size else i24
    out["min_since_carbs"] = (now - int(view.t[carb_idx[-1]])) / MIN_MS if carb_idx.size else CAP_MIN
    i12 = view.window(now, 12 * 3_600_000)
    tt_idx = [j for j in i12.tolist() if c["kind"][j] == "temp_target"]
    active = [j for j in tt_idx if not np.isnan(c["duration_min"][j]) and int(view.t[j]) + c["duration_min"][j] * MIN_MS > now and c["duration_min"][j] > 0]
    out["tt_active"] = bool(active)
    if active:
        j = active[-1]
        lo, hi = c["target_low"][j], c["target_high"][j]
        out["tt_target"] = float(np.nanmean([lo, hi])) if not (np.isnan(lo) and np.isnan(hi)) else np.nan
        reason = (c["reason"][j] or "").strip().lower()
        out["tt_activity"], out["tt_hypo"], out["tt_eating_soon"] = reason == "activity", reason == "hypo", reason == "eating soon"
    else:
        out["tt_activity"] = out["tt_hypo"] = out["tt_eating_soon"] = False
    return out


PROFILE_KEYS = ("p_sens", "p_carbratio", "p_basal")


def profile_features(view: TreatmentsView, now: int) -> dict:
    """ISF, przelicznik węglowodanów i baza z profilu obowiązującego w chwili t (AAPS `Note` z `profileJson`, `known_at` ≤ t),
    według godziny lokalnej (Europe/Warsaw, PLAN 11)."""
    out = dict.fromkeys(PROFILE_KEYS, np.nan)
    p = view.profile_at(now)
    if p is None:
        return out
    lt = dt.datetime.fromtimestamp(now / 1000, TZ)
    sec = lt.hour * 3600 + lt.minute * 60 + lt.second
    for key, name in (("sens", "p_sens"), ("carbratio", "p_carbratio"), ("basal", "p_basal")):
        secs, vals = p[key]
        out[name] = float(vals[max(int(np.searchsorted(secs, sec, side="right")) - 1, 0)])
    return out


def features_at(now: int, cgm: CgmView, loop: LoopView, tr: TreatmentsView, src_class: dict | None = None) -> dict:
    f = {"t": now, **time_features(now), **cgm_features(cgm, now)}
    f.update(loop_features(loop, now, f["cgm"]))
    f.update(treatment_features(tr, now))
    f.update(profile_features(tr, now))
    if src_class is not None:
        tt, _ = cgm.window(now, DAY_MS)
        last_src = cgm.src[np.searchsorted(cgm.t, tt[-1])] if tt.size else None
        f["sensor"] = src_class.get(last_src, "brak") if last_src is not None else "brak"
    return f


def build_features(grid_t: np.ndarray, cgm: CgmView, loop: LoopView, tr: TreatmentsView, src_class: dict | None = None) -> pd.DataFrame:
    return pd.DataFrame([features_at(int(t), cgm, loop, tr, src_class) for t in grid_t])


# --- sekwencje dla sieci (TCN): 2 h po 5 min, tylko dokumenty znane w chwili t ----------------------------------------

SEQ_STEPS = 24
SEQ_CHANNELS = ("cgm", "cgm_brak", "bolus", "smb", "wegle", "iob", "cob", "petla_brak")
STEP_MS = 5 * MIN_MS


def _step_ends(now: int, steps: int) -> np.ndarray:
    return now - (steps - 1 - np.arange(steps, dtype="int64")) * STEP_MS


def _sequence_entries(cgm: CgmView, tr: TreatmentsView, now: int, steps: int) -> np.ndarray:
    """Kanały z wpisów: krok k obejmuje (now − (steps − k)·5 min, now − (steps − k − 1)·5 min]. CGM: ostatni odczyt ze
    zdarzeniem w kroku (0 i znacznik braku, gdy nie ma); bolus (NORMAL), SMB i węglowodany: suma wpisów ze zdarzeniem w kroku."""
    out = np.zeros((len(SEQ_CHANNELS), steps), dtype=np.float32)
    span = steps * STEP_MS
    lo = now - span
    out[1, :] = 1.0
    tt, vv = cgm.window(now, span)
    if tt.size:
        k = (tt - lo - 1) // STEP_MS
        last = np.r_[k[1:] != k[:-1], True]  # odczyty rosnąco po czasie: ostatni w kroku
        out[0, k[last]] = vv[last]
        out[1, k[last]] = 0.0
    idx = tr.window(now, span)
    idx = idx[tr.t[idx] > lo]
    if idx.size:
        k = (tr.t[idx] - lo - 1) // STEP_MS
        for ch, col in ((2, "bolus_normal"), (3, "bolus_smb"), (4, "carbs")):
            np.add.at(out[ch], k, np.nan_to_num(tr.cols[col][idx]))
    return out


def loop_values(loop: LoopView, at: int) -> tuple[float, float]:
    """Aktywna insulina i węglowodany z decyzji pętli znanej w chwili `at` (NaN, gdy brak świeżej decyzji)."""
    r = loop.at(at)
    if r is None or r.get("iob") is None or np.isnan(float(r["iob"])):
        return np.nan, np.nan
    cob = r.get("cob")
    return float(r["iob"]), (np.nan if cob is None else float(cob))


def _fill_loop(out: np.ndarray, iob: np.ndarray, cob: np.ndarray) -> None:
    ok = ~np.isnan(iob)
    out[5] = np.where(ok, iob, 0.0)
    out[6] = np.where(ok, np.nan_to_num(cob), 0.0)
    out[7] = (~ok).astype(np.float32)


def sequence_at(cgm: CgmView, tr: TreatmentsView, loop: LoopView, now: int, steps: int = SEQ_STEPS) -> np.ndarray:
    """Wejście TCN w chwili `now`: kanały × kroki. Kanały z wpisów jak w `_sequence_entries` (dokumenty z `known_at` ≤ now);
    aktywna insulina i węglowodany z pętli: stan znany na koniec kroku (`known_at` ≤ koniec kroku ≤ now). Sekwencja nie widzi
    przyszłości (test 1 i 2 z PLAN 9 w tests/test_no_future.py)."""
    out = _sequence_entries(cgm, tr, now, steps)
    vals = np.array([loop_values(loop, int(e)) for e in _step_ends(now, steps)], dtype=float).reshape(steps, 2)
    _fill_loop(out, vals[:, 0], vals[:, 1])
    return out


def build_sequences(grid_t: np.ndarray, cgm: CgmView, tr: TreatmentsView, loop: LoopView, steps: int = SEQ_STEPS) -> np.ndarray:
    """`sequence_at` dla wielu chwil naraz: stan pętli liczony raz na każdy koniec kroku (te same chwile co w `sequence_at`)."""
    g = np.asarray(grid_t, dtype="int64")
    out = np.zeros((g.size, len(SEQ_CHANNELS), steps), dtype=np.float32)
    if not g.size:
        return out
    ends = g[:, None] - (steps - 1 - np.arange(steps, dtype="int64"))[None, :] * STEP_MS
    uniq = np.unique(ends)
    vals = np.array([loop_values(loop, int(e)) for e in uniq], dtype=float).reshape(-1, 2)
    pos = np.searchsorted(uniq, ends)
    for i, now in enumerate(g.tolist()):
        out[i] = _sequence_entries(cgm, tr, now, steps)
        _fill_loop(out[i], vals[pos[i], 0], vals[pos[i], 1])
    return out


# --- okno wejściowe TCN v2 właściciela (PLAN 6.1): 4 h po 5 min, każdy krok to cechy w chwili tego kroku ----------------

V2_FEATURES = (  # (nazwa u właściciela, kolumna ghml, średnia, skala): normalizacja jak w jego tcn_v2.py
    ("g", "cgm", 130.0, 50.0), ("a_iob", "iob", 0.0, 2.0), ("a_cob", "cob", 0.0, 30.0), ("a_iob_activity", "iob_activity", 0.0, 0.02),
    ("a_rate", "enacted_rate", 0.0, 1.0), ("a_insulinReq", "insulin_req", 0.0, 0.5), ("a_targetBG", "target_bg", 100.0, 20.0),
    ("p_sens", "p_sens", 80.0, 40.0), ("p_carbratio", "p_carbratio", 15.0, 10.0), ("p_basal", "p_basal", 0.5, 0.5),
    ("ins_1h", "ins_1h", 0.0, 1.0), ("carb_2h", "carb_2h", 0.0, 20.0), ("tt", "tt_target", 100.0, 30.0), ("d1", "d5", 0.0, 5.0),
    ("d3", "d15", 0.0, 15.0),
)  # fmt: skip
V2_MISSING = ("g", "a_iob", "ins_1h", "tt", "p_sens")
V2_STEPS = 48


def v2_matrix(df: pd.DataFrame) -> np.ndarray:
    """Wiersze × 22 kanały: 15 cech znormalizowanych (brak → 0), 5 znaczników braku, pora doby (sin, cos)."""
    cols = []
    for name, col, m, s in V2_FEATURES:
        v = pd.to_numeric(df[col], errors="coerce").to_numpy(dtype=np.float64)
        cols.append(np.nan_to_num((v - m) / s))
        if name in V2_MISSING:
            cols.append(np.isnan(v).astype(np.float64))
    cols += [df["hour_sin"].to_numpy(dtype=np.float64), df["hour_cos"].to_numpy(dtype=np.float64)]
    return np.stack(cols, axis=1).astype(np.float32)


def v2_window_at(cgm: CgmView, loop: LoopView, tr: TreatmentsView, now: int, steps: int = V2_STEPS) -> np.ndarray:
    """Okno TCN v2 w chwili `now` (kroki × kanały): cechy `features_at` w chwilach now − 47·5 min … now. Każdy krok widzi tylko
    dokumenty znane w swojej chwili (≤ now), więc okno nie widzi przyszłości (testy 1 i 2 w tests/test_no_future.py)."""
    return v2_matrix(pd.DataFrame([features_at(int(s), cgm, loop, tr) for s in _step_ends(now, steps)]))


def v2_windows(matrix: np.ndarray, grid_t: np.ndarray, idx: np.ndarray, steps: int = V2_STEPS) -> np.ndarray:
    """To samo z gotowej macierzy wierszy ciągłej siatki 5 min (zbiór danych): okno wiersza i to wiersze i − 47 … i."""
    g = np.asarray(grid_t, dtype="int64")
    assert (np.diff(g) == STEP_MS).all(), "siatka musi być ciągła co 5 min"
    idx = np.asarray(idx)
    assert (idx >= steps - 1).all(), "za mało historii na pełne okno"
    return matrix[idx[:, None] - (steps - 1 - np.arange(steps))[None, :]]
