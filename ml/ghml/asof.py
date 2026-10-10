"""Wartości w chwili t (ml/PLAN.md 2.4): złączenie wstecz po `known_at`, nigdy „najbliższy”.

Siatka 5-minutowa tylko indeksuje chwile t; zdarzeń nie przesuwa. W chwili t widać wyłącznie dokumenty z `known_at` ≤ t,
każdy ze swoim czasem zdarzenia. Duplikaty z różnych uploaderów (±2 min) rozstrzygamy przyczynowo: odczyt odpada, gdy
istnieje sprzeczny odczyt znany wcześniej (a ten jest widoczny zawsze, gdy widoczny jest odrzucany), więc wynik w chwili t
nie zależy od dokumentów, które dotrą później (test 1 z PLAN 9). Etykiety liczymy osobno, na pełnych danych (labels.py).
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from ghml.normalize import DEDUP_WINDOW_MS, MIN_MS

GRID_MS = 5 * MIN_MS
CGM_MAX_AGE_MS = 10 * MIN_MS  # odczyt starszy niż 10 min to brak dla cech (B0 ma własne 15 min, baselines.py)
LOOP_MAX_AGE_MS = 10 * MIN_MS


def grid(start_ms: int, end_ms: int, step_ms: int = GRID_MS) -> np.ndarray:
    """Chwile t co 5 min, wyrównane do pełnych 5 minut UTC, od `start_ms` do `end_ms` włącznie."""
    first = -(-int(start_ms) // step_ms) * step_ms
    return np.arange(first, int(end_ms) + 1, step_ms, dtype="int64")


def causal_suppressed(t: np.ndarray, src: np.ndarray, known: np.ndarray, window_ms: int = DEDUP_WINDOW_MS) -> np.ndarray:
    """Maska odczytów odrzuconych jako duplikaty: w ±2 min jest odczyt innego źródła (albo tego samego źródła z tym samym
    czasem) znany wcześniej; remis rozstrzyga nazwa źródła, potem czas. Wejście posortowane po `t`."""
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
        conflict = close & ((src[:-off] != src[off:]) | (dt == 0))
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
        keep = ~causal_suppressed(t, src, known)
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

    @classmethod
    def from_frame(cls, loop: pd.DataFrame) -> "LoopView":
        if loop is None or loop.empty:
            return cls([], np.zeros(0, dtype="int64"), np.zeros(0, dtype="int64"), {})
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
        return cls(df.to_dict("records"), df["known"].to_numpy(dtype="int64"), best, members)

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

    @classmethod
    def from_frame(cls, tr: pd.DataFrame) -> "TreatmentsView":
        names = ("carbs", "bolus_normal", "bolus_smb", "duration_min", "target_low", "target_high")
        if tr is None or tr.empty:
            z = np.zeros(0)
            return cls(z.astype("int64"), z.astype("int64"), {n: z for n in names} | {"kind": z.astype(object), "reason": z.astype(object)})
        d = tr[~tr["dup"]].sort_values(["t", "known"], kind="stable")
        cols = {n: d[n].to_numpy(dtype=float) for n in names}
        cols["kind"] = d["kind"].to_numpy(dtype=object)
        cols["reason"] = d["reason"].to_numpy(dtype=object)
        prof_t, prof_known, profiles = [], [], []
        if "profile" in d:
            for r in d[d["kind"] == "effective_profile"].itertuples():
                sch = {k: _schedule(r.profile.get(k)) for k in PROFILE_SCHEDULES} if isinstance(r.profile, dict) else {}
                if sch and all(v is not None for v in sch.values()):
                    prof_t.append(int(r.t))
                    prof_known.append(int(r.known))
                    profiles.append(sch)
        return cls(d["t"].to_numpy(dtype="int64"), d["known"].to_numpy(dtype="int64"), cols,
                   np.array(prof_t, dtype="int64"), np.array(prof_known, dtype="int64"), profiles)  # fmt: skip

    def window(self, now: int, lookback_ms: int) -> np.ndarray:
        """Indeksy wpisów ze zdarzeniem w [now − lookback, now] i `known_at` ≤ now."""
        lo = np.searchsorted(self.t, now - lookback_ms, side="left")
        hi = np.searchsorted(self.t, now, side="right")
        idx = np.arange(lo, hi)
        return idx[self.known[lo:hi] <= now]

    def profile_at(self, now: int) -> dict | None:
        """Profil obowiązujący w chwili `now`: najpóźniejszy (po czasie zdarzenia) ze zdarzeniem ≤ now i `known_at` ≤ now."""
        i = int(np.searchsorted(self.prof_t, now, side="right")) - 1
        while i >= 0 and self.prof_known[i] > now:
            i -= 1
        return self.profiles[i] if i >= 0 else None
