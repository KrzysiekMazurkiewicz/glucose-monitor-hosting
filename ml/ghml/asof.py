"""Wartości w chwili t (ml/PLAN.md 2.4): złączenie wstecz po `known_at`, nigdy „najbliższy”.

Siatka 5-minutowa tylko indeksuje chwile t; zdarzeń nie przesuwa. W chwili t widać wyłącznie dokumenty z `known_at` ≤ t,
każdy ze swoim czasem zdarzenia. Nadmiarowe odczyty CGM czyścimy przyczynowo, tymi samymi regułami co etykiety (TRENING.md
11 J0.2): w obrębie źródła reguła A (normalize.same_source_keep), między źródłami odczyt odpada, gdy w ±2,5 min jest
sprzeczny odczyt znany wcześniej (a ten jest widoczny zawsze, gdy widoczny jest odrzucany). Wynik w chwili t nie zależy
więc od dokumentów, które dotrą później (test 1 z PLAN 9). Etykiety liczymy osobno, na pełnych danych (labels.py).
"""

from __future__ import annotations

import datetime as dt
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from ghml.normalize import INSULIN_MODELS, MIN_MS, SAME_SOURCE_WINDOW_1MIN_MS, SECONDARY_WINDOW_MS, TZ, same_source_keep, same_source_window_ms

GRID_MS = 5 * MIN_MS
CGM_MAX_AGE_MS = 10 * MIN_MS  # odczyt starszy niż 10 min to brak dla cech (B0 ma własne 15 min, baselines.py)
LOOP_MAX_AGE_MS = 10 * MIN_MS


def grid(start_ms: int, end_ms: int, step_ms: int = GRID_MS) -> np.ndarray:
    """Chwile t co 5 min, wyrównane do pełnych 5 minut UTC, od `start_ms` do `end_ms` włącznie."""
    first = -(-int(start_ms) // step_ms) * step_ms
    return np.arange(first, int(end_ms) + 1, step_ms, dtype="int64")


def causal_suppressed(t: np.ndarray, src: np.ndarray, known: np.ndarray, window_ms: int = SECONDARY_WINDOW_MS,
                      same_window_ms=SAME_SOURCE_WINDOW_1MIN_MS) -> np.ndarray:  # fmt: skip
    """Maska odczytów odrzuconych dla cech (TRENING.md 11 J0.2, przyczynowo). Najpierw reguła A w obrębie źródła, w
    kolejności „znany wcześniej” (ta sama funkcja co w etykietach). Potem między źródłami, wśród odczytów, które ją
    przeszły: odczyt odpada, gdy w ±2,5 min jest odczyt innego źródła znany wcześniej; remis rozstrzyga nazwa źródła,
    potem czas. Dopełniania tylko przerw głównego źródła od 7,5 min tu nie ma: główne źródło doby zależy od całej doby,
    czyli od przyszłości. Wejście posortowane po `t`."""
    out = ~same_source_keep(t, src, known, same_window_ms)
    idx = np.flatnonzero(~out)
    out[idx[_cross_source_suppressed(t[idx], src[idx], known[idx], window_ms)]] = True
    return out


def _cross_source_suppressed(t: np.ndarray, src: np.ndarray, known: np.ndarray, window_ms: int) -> np.ndarray:
    n = t.size
    out = np.zeros(n, dtype=bool)
    if n < 2:
        return out
    rank_key = np.lexsort((t, src, known))  # porządek „znany wcześniej”
    rank = np.empty(n, dtype="int64")
    rank[rank_key] = np.arange(n)
    off = 1
    while off < n:
        dt = t[off:] - t[:-off]
        close = dt <= window_ms
        if not close.any():
            break
        a, b = np.arange(n - off), np.arange(off, n)
        conflict = close & (src[:-off] != src[off:])
        a, b = a[conflict], b[conflict]
        out[b[rank[a] < rank[b]]] = True
        out[a[rank[b] < rank[a]]] = True
        off += 1
    return out


@dataclass
class CgmView:
    """Odczyty CGM posortowane po czasie zdarzenia, z `known_at` i maską duplikatów."""

    t: np.ndarray
    v: np.ndarray
    known: np.ndarray
    src: np.ndarray

    @classmethod
    def from_frame(cls, cgm: pd.DataFrame) -> "CgmView":
        d = cgm.sort_values(["t", "known"], kind="stable")
        t = d["t"].to_numpy(dtype="int64")
        src = d["src"].astype(str).to_numpy()
        known = d["known"].to_numpy(dtype="int64")
        win = same_source_window_ms(d["src_class"].to_numpy()) if "src_class" in d else SAME_SOURCE_WINDOW_1MIN_MS
        keep = ~causal_suppressed(t, src, known, same_window_ms=win)
        return cls(t[keep], d["sgv"].to_numpy(dtype=float)[keep], known[keep], src[keep])

    def window(self, now: int, lookback_ms: int) -> tuple[np.ndarray, np.ndarray]:
        """Odczyty ze zdarzeniem w (now − lookback, now] i `known_at` ≤ now, rosnąco po czasie."""
        lo = np.searchsorted(self.t, now - lookback_ms, side="right")
        hi = np.searchsorted(self.t, now, side="right")
        m = self.known[lo:hi] <= now
        return self.t[lo:hi][m], self.v[lo:hi][m]

    def last(self, now: int, max_age_ms: int | None = None) -> tuple[int | None, float | None]:
        """Ostatni odczyt z `date` ≤ now i `known_at` ≤ now (złączenie wstecz)."""
        tt, vv = self.window(now, 24 * 3_600_000)
        if not tt.size or (max_age_ms is not None and now - tt[-1] > max_age_ms):
            return None, None
        return int(tt[-1]), float(vv[-1])


@dataclass
class LoopView:
    """Decyzje pętli (devicestatus z `suggested`) posortowane po `known_at`. W chwili t: najnowsza decyzja (po
    `suggested.timestamp`) spośród znanych, nie starsza niż 10 min; jej duplikaty scalone z tych, które też są już znane."""

    records: list
    known: np.ndarray
    best: np.ndarray  # dla każdego prefiksu: indeks wiersza z największym sug_ts
    members: dict
    by_sug: dict = field(default_factory=dict)  # tablice posortowane po (sug_ts, −known) dla okna TCN (window_at)

    @classmethod
    def from_frame(cls, loop: pd.DataFrame) -> "LoopView":
        if loop is None or loop.empty:
            return cls([], np.zeros(0, dtype="int64"), np.zeros(0, dtype="int64"), {}, _loop_by_sug(None))
        df = loop.sort_values(["known", "sug_ts"], kind="stable").reset_index(drop=True)
        sug = df["sug_ts"].to_numpy(dtype="int64")
        best = np.zeros(len(df), dtype="int64")
        cur = 0
        for i in range(len(df)):
            if sug[i] >= sug[cur]:
                cur = i
            best[i] = cur
        members: dict[str, list[int]] = {}
        for i, g in enumerate(df["group"].to_numpy()):
            members.setdefault(g, []).append(i)
        return cls(df.to_dict("records"), df["known"].to_numpy(dtype="int64"), best, members, _loop_by_sug(df))

    def at(self, now: int, max_age_ms: int = LOOP_MAX_AGE_MS) -> dict | None:
        n = int(np.searchsorted(self.known, now, side="right"))
        if n == 0:
            return None
        row = self.records[int(self.best[n - 1])]
        if now - int(row["sug_ts"]) > max_age_ms:
            return None
        merged: dict = {}
        for i in self.members[row["group"]]:  # w kolejności `known_at`: pierwsza znana wartość wygrywa
            if i >= n:
                break
            for k, v in self.records[i].items():
                cur = merged.get(k)
                if k not in merged or cur is None or (isinstance(cur, float) and np.isnan(cur)):
                    merged[k] = v
        return merged


WINDOW_LOOP_FIELDS = ("iob", "cob", "iob_activity", "target_bg")


def _loop_by_sug(df: pd.DataFrame | None) -> dict:
    if df is None or df.empty:
        z = np.zeros(0)
        return {"sug": z.astype("int64"), "known": z.astype("int64")} | {f: z for f in WINDOW_LOOP_FIELDS}
    sug, known = df["sug_ts"].to_numpy(dtype="int64"), df["known"].to_numpy(dtype="int64")
    o = np.lexsort((-known, sug))  # rosnąco po sug_ts; przy duplikatach najpierw znany najwcześniej (z prawej po searchsorted)
    out = {"sug": sug[o], "known": known[o]}
    for f in WINDOW_LOOP_FIELDS:
        out[f] = pd.to_numeric(df[f], errors="coerce").to_numpy(dtype=float)[o] if f in df else np.full(o.size, np.nan)
    return out


def last_known(t: np.ndarray, known: np.ndarray, at: int, now: int) -> int:
    """Indeks najpóźniejszego (po czasie zdarzenia) zdarzenia z czasem ≤ `at` i `known_at` ≤ `now` (tablice po czasie); −1, gdy brak."""
    i = int(np.searchsorted(t, at, side="right")) - 1
    while i >= 0 and known[i] > now:
        i -= 1
    return i


PROFILE_SCHEDULES = ("sens", "carbratio", "basal")


def _schedule(entries) -> tuple[np.ndarray, np.ndarray] | None:
    """Harmonogram z profilu AAPS (`timeAsSeconds`, `value`) jako tablice posortowane po sekundzie doby."""
    if not isinstance(entries, list):
        return None
    pts = sorted((int(e["timeAsSeconds"]), float(e["value"])) for e in entries
                 if isinstance(e, dict) and e.get("timeAsSeconds") is not None and e.get("value") is not None)  # fmt: skip
    if not pts:
        return None
    return np.array([a for a, _ in pts], dtype="int64"), np.array([b for _, b in pts], dtype=float)


@dataclass
class TreatmentsView:
    """Wpisy terapii bez duplikatów, posortowane po czasie zdarzenia, z `known_at` (tablice numpy dla szybkich okien).
    Do tego profile obowiązujące z AAPS (`Note` z `profileJson`, rodzaj `effective_profile`) z harmonogramami."""

    t: np.ndarray
    known: np.ndarray
    cols: dict
    prof_t: np.ndarray = field(default_factory=lambda: np.zeros(0, dtype="int64"))
    prof_known: np.ndarray = field(default_factory=lambda: np.zeros(0, dtype="int64"))
    profiles: list = field(default_factory=list)
    events: dict = field(default_factory=dict)  # rodzaj → (czas, known_at, [wartości]) po czasie zdarzenia: bazy tymczasowe, wymiany, icfg

    @classmethod
    def from_frame(cls, tr: pd.DataFrame) -> "TreatmentsView":
        names = ("carbs", "bolus_normal", "bolus_smb", "duration_min", "target_low", "target_high")
        if tr is None or tr.empty:
            z = np.zeros(0)
            return cls(z.astype("int64"), z.astype("int64"), {n: z for n in names} | {"kind": z.astype(object), "reason": z.astype(object)},
                       events=_treatment_events(None))  # fmt: skip
        d = tr[~tr["dup"]].sort_values(["t", "known"], kind="stable")
        cols = {n: d[n].to_numpy(dtype=float) for n in names}
        cols["kind"] = d["kind"].to_numpy(dtype=object)
        cols["reason"] = d["reason"].to_numpy(dtype=object)
        prof_t, prof_known, profiles = [], [], []
        if "profile" in d:
            for r in d[d["kind"] == "effective_profile"].itertuples():
                sch = {k: _schedule(r.profile.get(k)) for k in PROFILE_SCHEDULES} if isinstance(r.profile, dict) else {}
                if sch and all(v is not None for v in sch.values()):
                    dia = pd.to_numeric(pd.Series([r.profile.get("dia")]), errors="coerce").iloc[0]
                    prof_t.append(int(r.t))
                    prof_known.append(int(r.known))
                    profiles.append(sch | {"dia_h": float(dia)})
        return cls(d["t"].to_numpy(dtype="int64"), d["known"].to_numpy(dtype="int64"), cols,
                   np.array(prof_t, dtype="int64"), np.array(prof_known, dtype="int64"), profiles, _treatment_events(d))  # fmt: skip

    def window(self, now: int, lookback_ms: int) -> np.ndarray:
        """Indeksy wpisów ze zdarzeniem w [now − lookback, now] i `known_at` ≤ now."""
        lo = np.searchsorted(self.t, now - lookback_ms, side="left")
        hi = np.searchsorted(self.t, now, side="right")
        idx = np.arange(lo, hi)
        return idx[self.known[lo:hi] <= now]

    def profile_at(self, now: int, known_by: int | None = None) -> dict | None:
        """Profil obowiązujący w chwili `now`: najpóźniejszy (po czasie zdarzenia) ze zdarzeniem ≤ now i `known_at` ≤ now
        (albo ≤ `known_by`, gdy krok okna TCN leży przed chwilą liczenia okna)."""
        i = last_known(self.prof_t, self.prof_known, now, now if known_by is None else known_by)
        return self.profiles[i] if i >= 0 else None


def _treatment_events(d: pd.DataFrame | None) -> dict:
    """Zdarzenia potrzebne cechom i oknu TCN, posortowane po czasie zdarzenia: bazy tymczasowe (koniec, dawka, procent,
    czy zerowa), wymiany wkłucia i sensora, `icfg` bolusów (szczyt i czas działania insuliny, AAPS 4.0+)."""
    empty = (np.zeros(0, dtype="int64"), np.zeros(0, dtype="int64"))
    out = {"temp_basal": empty + (np.zeros(0, dtype="int64"), np.zeros(0), np.zeros(0), np.zeros(0, dtype=bool)),
           "site_change": empty, "sensor_change": empty, "icfg": empty + (np.zeros(0), np.zeros(0))}  # fmt: skip
    if d is None or d.empty:
        return out
    tb = d[d["kind"] == "temp_basal"]
    if len(tb):
        dur = pd.to_numeric(tb["duration_min"], errors="coerce").fillna(0).to_numpy()
        rate = pd.to_numeric(tb["absolute"], errors="coerce").to_numpy(dtype=float) if "absolute" in tb else np.full(len(tb), np.nan)
        pct = pd.to_numeric(tb["percent"], errors="coerce").to_numpy(dtype=float) if "percent" in tb else np.full(len(tb), np.nan)
        t = tb["t"].to_numpy(dtype="int64")
        out["temp_basal"] = (t, tb["known"].to_numpy(dtype="int64"), t + (dur * MIN_MS).astype("int64"), rate, pct,
                             (np.nan_to_num(rate, nan=-1) == 0) | (np.nan_to_num(pct, nan=0) <= -100))  # fmt: skip
    for kind in ("site_change", "sensor_change"):
        x = d[d["kind"] == kind]
        out[kind] = (x["t"].to_numpy(dtype="int64"), x["known"].to_numpy(dtype="int64"))
    if "icfg_peak_min" in d:
        x = d[d["icfg_peak_min"].notna() | d["icfg_dia_min"].notna()]
        out["icfg"] = (x["t"].to_numpy(dtype="int64"), x["known"].to_numpy(dtype="int64"), x["icfg_peak_min"].to_numpy(dtype=float),
                       x["icfg_dia_min"].to_numpy(dtype=float))  # fmt: skip
    return out


@dataclass
class InsulinView:
    """Model insuliny z `devicestatus.configuration` (AAPS 3.x, co godzinę), po czasie zdarzenia: szczyt działania w min
    (Rapid-Acting Oref 75, Ultra-Rapid Oref 55, Lyumjev 45, Free-Peak z ustawienia; TRENING.md 4)."""

    t: np.ndarray
    known: np.ndarray
    peak_min: np.ndarray

    @classmethod
    def from_frame(cls, other: pd.DataFrame | None) -> "InsulinView":
        if other is None or other.empty or "ins_model" not in other:
            z = np.zeros(0)
            return cls(z.astype("int64"), z.astype("int64"), z)
        x = other[other["ins_model"].notna()].sort_values(["t", "known"], kind="stable")
        fixed = x["ins_model"].map(lambda m: INSULIN_MODELS.get(int(m), ("", None))[1]).astype(float)
        peak = fixed.where(fixed.notna(), pd.to_numeric(x["ins_peak_cfg"], errors="coerce")).to_numpy(dtype=float)
        return cls(x["t"].to_numpy(dtype="int64"), x["known"].to_numpy(dtype="int64"), peak)

    def at(self, now: int) -> tuple[int | None, float]:
        """(czas zdarzenia, szczyt w min) ostatniej znanej konfiguracji; (None, NaN), gdy brak."""
        i = last_known(self.t, self.known, now, now)
        return (int(self.t[i]), float(self.peak_min[i])) if i >= 0 else (None, np.nan)


# --- okno TCN (TRENING.md 4): 48 kroków po 5 min, liczone w całości w chwili t ------------------------------------------

WINDOW_STEPS = 48
WINDOW_STEP_MS = 5 * MIN_MS
WINDOW_CHANNELS = ("cgm", "d5", "iob", "cob", "iob_activity", "basal_rel", "smb_krok", "carbs_krok", "target_bg", "hour_sin", "hour_cos",
                   "brak_cgm", "brak_petli", "brak_wpisow")  # fmt: skip
WINDOW_SCALED = ("cgm", "d5", "iob", "cob", "iob_activity", "basal_rel", "smb_krok", "carbs_krok", "target_bg")
TREATMENTS_PRESENT_MS = 6 * 3_600_000  # brak jakiegokolwiek wpisu terapii przez 6 h = brak strumienia wpisów
TEMP_BASAL_LOOKBACK_MS = 24 * 3_600_000


def basal_rel_at(tr: "TreatmentsView", at: int, known_by: int) -> float:
    """Baza w chwili `at` względem bazy z profilu: dawka bazy tymczasowej / baza profilu (albo 1 + procent/100); bez aktywnej
    bazy tymczasowej 1, gdy w ostatnich 6 h była jakakolwiek; inaczej NaN. Tylko dokumenty z `known_at` ≤ `known_by`."""
    t, known, end, rate, pct, _zero = tr.events["temp_basal"]
    i = last_known(t, known, at, known_by)
    if i < 0:
        return np.nan
    if at >= end[i]:
        return 1.0 if at - t[i] <= TREATMENTS_PRESENT_MS else np.nan
    if not np.isnan(pct[i]) and np.isnan(rate[i]):
        return 1.0 + pct[i] / 100.0
    p = tr.profile_at(at, known_by)
    if p is None or np.isnan(rate[i]):
        return 1.0 + pct[i] / 100.0 if not np.isnan(pct[i]) else np.nan
    secs, vals = p["basal"]
    lt = dt.datetime.fromtimestamp(at / 1000, TZ)
    base = float(vals[max(int(np.searchsorted(secs, lt.hour * 3600 + lt.minute * 60 + lt.second, side="right")) - 1, 0)])
    return rate[i] / base if base > 0 else np.nan


def window_at(now: int, cgm: CgmView, loop: LoopView, tr: "TreatmentsView", scale: dict, steps: int = WINDOW_STEPS) -> np.ndarray:
    """Okno TCN w chwili `now` (kroki × kanały WINDOW_CHANNELS). Krok s (co 5 min, ostatni = now) widzi dokumenty o czasie
    zdarzenia ≤ s i `known_at` ≤ now dla całego okna (semantyka produkcji: węglowodany wpisane o 12:40 z datą 12:00 są
    w oknie liczonym o 13:00 widoczne od kroku 12:00). CGM: ostatni odczyt ≤ s nie starszy niż 10 min, d5 jak w cechach;
    pętla: decyzja z `suggested.timestamp` ≤ s nie starsza niż 10 min (przy duplikatach znana najwcześniej); SMB
    i węglowodany: suma wpisów ze zdarzeniem w (s − 5 min, s]; `basal_rel` jak `basal_rel_at`. Skalowanie stałymi
    z konfiguracji (`skalowanie_tcn`: x' = (x − przesunięcie) / skala), brak = 0 i flaga."""
    S = now - (steps - 1 - np.arange(steps, dtype="int64")) * WINDOW_STEP_MS
    out = {c: np.full(steps, np.nan) for c in WINDOW_CHANNELS}
    lo = int(S[0]) - 20 * MIN_MS
    a, b = np.searchsorted(cgm.t, lo, side="left"), np.searchsorted(cgm.t, now, side="right")
    m = cgm.known[a:b] <= now
    tt, vv = cgm.t[a:b][m], cgm.v[a:b][m]
    if tt.size:
        i = np.searchsorted(tt, S, side="right") - 1
        fresh = (i >= 0) & (S - tt[np.maximum(i, 0)] <= 10 * MIN_MS)
        last_t, last_v = tt[np.maximum(i, 0)], vv[np.maximum(i, 0)]
        out["cgm"] = np.where(fresh, last_v, np.nan)
        target = last_t - 5 * MIN_MS
        j = np.searchsorted(tt, target)
        best = np.full(steps, np.nan)
        bd = np.full(steps, 150_001)
        for c in (j - 1, j):
            ok = (c >= 0) & (c < tt.size)
            cc = np.clip(c, 0, tt.size - 1)
            dd = np.abs(tt[cc] - target)
            better = ok & (dd < bd)
            best = np.where(better, vv[cc], best)
            bd = np.where(better, dd, bd)
        out["d5"] = np.where(fresh, last_v - best, np.nan)
    ls = loop.by_sug
    a, b = np.searchsorted(ls["sug"], int(S[0]) - 10 * MIN_MS, side="left"), np.searchsorted(ls["sug"], now, side="right")
    m = ls["known"][a:b] <= now
    sug = ls["sug"][a:b][m]
    if sug.size:
        i = np.searchsorted(sug, S, side="right") - 1
        ok = (i >= 0) & (S - sug[np.maximum(i, 0)] <= 10 * MIN_MS)
        for f in WINDOW_LOOP_FIELDS:
            out[f] = np.where(ok, ls[f][a:b][m][np.maximum(i, 0)], np.nan)
    out["brak_petli"] = np.isnan(out["iob"]).astype(float)
    idx = tr.window(now, steps * WINDOW_STEP_MS)
    idx = idx[tr.t[idx] > S[0] - WINDOW_STEP_MS]
    smb, carbs = np.zeros(steps), np.zeros(steps)
    if idx.size:
        k = (tr.t[idx] - (S[0] - WINDOW_STEP_MS) - 1) // WINDOW_STEP_MS
        np.add.at(smb, k, np.nan_to_num(tr.cols["bolus_smb"][idx]))
        np.add.at(carbs, k, np.nan_to_num(tr.cols["carbs"][idx]))
    out["smb_krok"], out["carbs_krok"] = smb, carbs
    present = tr.window(now, steps * WINDOW_STEP_MS + TREATMENTS_PRESENT_MS)
    pt = np.sort(tr.t[present])
    j = np.searchsorted(pt, S, side="right") - 1
    out["brak_wpisow"] = ~((j >= 0) & (S - pt[np.maximum(j, 0)] < TREATMENTS_PRESENT_MS)) if pt.size else np.ones(steps, dtype=bool)
    out["basal_rel"] = np.array([basal_rel_at(tr, int(s), now) for s in S.tolist()])
    hours = np.array([(lambda x: x.hour + x.minute / 60)(dt.datetime.fromtimestamp(int(s) / 1000, TZ)) for s in S.tolist()])
    out["hour_sin"], out["hour_cos"] = np.sin(2 * np.pi * hours / 24), np.cos(2 * np.pi * hours / 24)
    out["brak_cgm"] = np.isnan(out["cgm"]).astype(float)
    out["brak_wpisow"] = np.asarray(out["brak_wpisow"], dtype=float)
    for c in WINDOW_SCALED:
        off, sc = scale[c]
        out[c] = np.nan_to_num((out[c] - off) / sc)
    return np.stack([out[c] for c in WINDOW_CHANNELS], axis=1).astype(np.float32)
