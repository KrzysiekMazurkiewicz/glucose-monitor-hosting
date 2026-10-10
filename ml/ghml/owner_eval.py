"""Ocena według definicji właściciela (PLAN 6.1; jego `metrics.py`), obok definicji planu (3.2).

- Alarm: wynik ≥ próg przy cukrze ≥ 70 mg/dL w chwili t (przy niskim cukrze nie alarmujemy).
- Włączenie: chwila alarmu po ponad 30 min bez alarmu.
- Fałszywy: po włączeniu w [t + 5 min, t + H] nie ma odczytu poniżej 70.
- Wykryty epizod: jest chwila alarmu w [początek − H, początek). Wyprzedzenie to początek minus pierwsza taka chwila, więc może
  być dowolnie krótkie (plan wymaga co najmniej 15 min).
- Fałszywe na dobę: na doby z danymi (chwile z odczytem CGM / 288).

H = 60 min. Epizody: poziom 1 z PLAN 2.5, te same co w definicjach planu. Polityka to sam sygnał, bez B0-rodzina (jak
u właściciela). Krzywe i niepewność jak w curves.py: wspólny poziom kwantyla wyników w miesiącu fałdu, próg osobno na fałd,
bootstrap blokowy po dobach od południa do południa, te same losowania dla wszystkich polityk.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from ghml import curves as cv
from ghml import evaluate as ev
from ghml.normalize import MIN_MS

H_MS = 60 * MIN_MS
MERGE_SLOTS = 6  # 30 min na siatce 5 min
LOW = 70.0
SLOTS_PER_DAY = 288


def alarm_slots(score: np.ndarray, th: float, cgm_now: np.ndarray) -> np.ndarray:
    return (np.nan_to_num(score, nan=-np.inf) >= th) & (np.nan_to_num(cgm_now, nan=-np.inf) >= LOW)


def onsets(slots: np.ndarray) -> np.ndarray:
    idx = np.flatnonzero(slots)
    return idx[np.r_[True, np.diff(idx) > MERGE_SLOTS]] if idx.size else idx


def false_flags(ctx: ev.EvalCtx, on_idx: np.ndarray, h_ms: int = H_MS) -> np.ndarray:
    """Dla każdego włączenia: brak odczytu poniżej 70 w [t + 5 min, t + H] (surowe odczyty po deduplikacji)."""
    t = ctx.t[on_idx]
    lo = np.searchsorted(ctx.cgm_t, t + 5 * MIN_MS, side="left")
    hi = np.searchsorted(ctx.cgm_t, t + h_ms, side="right")
    below = np.r_[0, np.cumsum(ctx.cgm_v < LOW)]
    return (below[hi] - below[lo]) == 0


def detections(ctx: ev.EvalCtx, slots: np.ndarray, starts: np.ndarray, h_ms: int = H_MS) -> np.ndarray:
    """Wyprzedzenie (min) każdego epizodu: początek minus pierwsza chwila alarmu w [początek − H, początek); NaN = niewykryty."""
    at = ctx.t[slots]
    i0 = np.searchsorted(at, starts - h_ms, side="left")
    i1 = np.searchsorted(at, starts, side="left")
    out = np.full(starts.size, np.nan)
    hit = i1 > i0
    out[hit] = (starts[hit] - at[i0[hit]]) / MIN_MS
    return out


@dataclass
class DecompB:
    fa: np.ndarray  # (punkty krzywej, bloki): fałszywe włączenia
    det: np.ndarray  # wykryte epizody
    leads: np.ndarray  # (punkty krzywej, epizody): wyprzedzenie w min, NaN = niewykryty


@dataclass
class FrameB:
    days: np.ndarray  # doby z danymi na blok (chwile z odczytem / 288)
    n_ep: np.ndarray  # epizody na blok
    fr: cv.Frame
    cgm_now: np.ndarray  # cukier w chwili t (wartość „as-of” ze zbioru), do warunku ≥ 70


def frame_b(ctx: ev.EvalCtx, epf, folds, month: np.ndarray, cgm_now: np.ndarray) -> FrameB:
    fr = cv.frame(ctx, epf, folds, month)
    ok = fr.grid_block >= 0
    days = np.bincount(fr.grid_block[ok & ctx.has_data], minlength=fr.n_blocks) / SLOTS_PER_DAY
    return FrameB(days, np.bincount(fr.ep_block, minlength=fr.n_blocks), fr, np.asarray(cgm_now, dtype=float))


def _point(ctx, fb: FrameB, epf, folds, month, slots_by_fold: dict, h_ms: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    nb = fb.fr.n_blocks
    fa, det = np.zeros(nb), np.zeros(nb)
    leads = np.full(len(epf), np.nan)
    starts = epf["start"].to_numpy(dtype="int64")
    fold_of_ep = epf["fald"].to_numpy()
    for f in folds:
        evm = month == f
        sl = slots_by_fold[f] & evm
        on = onsets(sl)
        if on.size:
            ff = false_flags(ctx, on, h_ms)
            np.add.at(fa, fb.fr.grid_block[on[ff]], 1)
        sel = np.flatnonzero(fold_of_ep == f)
        if sel.size:
            ld = detections(ctx, slots_by_fold[f], starts[sel], h_ms)  # alarm tuż przed początkiem fałdu też się liczy
            leads[sel] = ld
            hit = sel[np.isfinite(ld)]
            np.add.at(det, fb.fr.ep_block[hit], 1)
    return fa, det, leads


def decompose(ctx: ev.EvalCtx, fb: FrameB, score: np.ndarray, folds, month, epf, *, levels=cv.LEVELS, thresholds=None,
              h_ms: int = H_MS) -> DecompB:  # fmt: skip
    rows = []
    for p in (levels if thresholds is None else thresholds):
        by_fold = {}
        for f in folds:
            if thresholds is None:
                s = score[(month == f) & np.isfinite(score)]
                th = np.quantile(s, p) if s.size else np.inf
                if s.size and th <= s.min():
                    above = s[s > s.min()]
                    th = above.min() if above.size else np.inf
            else:
                th = p
            by_fold[f] = alarm_slots(score, th, fb.cgm_now)
        rows.append(_point(ctx, fb, epf, folds, month, by_fold, h_ms))
    return DecompB(np.array([r[0] for r in rows]), np.array([r[1] for r in rows]), np.array([r[2] for r in rows]))


def rates(fb: FrameB, d: DecompB, w: np.ndarray) -> dict[str, np.ndarray]:
    with np.errstate(invalid="ignore", divide="ignore"):
        return {"x": (w @ d.fa.T) / (w @ fb.days)[:, None], "y": (w @ d.det.T) / (w @ fb.n_ep)[:, None]}


def best_level(r: dict, target: float) -> int | None:
    """Indeks punktu krzywej (próba oryginalna) z największym odsetkiem wykrytych przy koszcie ≤ `target`."""
    x, y = r["x"][0], r["y"][0]
    ok = np.flatnonzero(np.isfinite(x) & np.isfinite(y) & (x <= target))
    return int(ok[np.argmax(y[ok])]) if ok.size else None


def at_target(r: dict, target: float) -> np.ndarray:
    return cv._envelope_rows(r["x"], r["y"], np.array([target]))[:, 0]


LEAD_EDGES = np.r_[np.arange(0, 60, 5), 60.01]  # przedziały po 5 min (60 włącznie)


def lead_summary(leads: np.ndarray) -> dict:
    v = leads[np.isfinite(leads)]
    if not v.size:
        return {"wykryte": 0}
    hist = np.histogram(v, bins=LEAD_EDGES)[0]
    return {"wykryte": int(v.size), "mediana": float(np.median(v)), "q25": float(np.quantile(v, 0.25)), "q75": float(np.quantile(v, 0.75)),
            "co_najmniej_15": float((v >= 15).mean()), "liczby": hist.tolist(), "wartosci": np.sort(v).tolist()}  # fmt: skip


def band(r: dict, xs: np.ndarray) -> dict:
    """Krzywa i pasmo 95% na wspólnej siatce kosztu (fałszywe na dobę)."""
    y = cv._envelope_rows(r["x"], r["y"], xs)
    ok = np.isfinite(y[1:]).mean(axis=0) >= 0.9
    lo, hi = np.full(xs.size, np.nan), np.full(xs.size, np.nan)
    if ok.any():
        lo[ok], hi[ok] = np.nanquantile(y[1:, ok], [0.025, 0.975], axis=0)
    return {"x": xs, "y": y[0], "lo": lo, "hi": hi}
