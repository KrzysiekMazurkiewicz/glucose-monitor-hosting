"""Ocena polityk alarmowych na fałdach (ml/PLAN.md 2.6, 3.2, 3.3), wspólna dla modeli i punktów odniesienia.

Polityka = B0-rodzina ∪ sygnał (model albo darmowy sygnał). Sygnał daje wynik co 5 min; próg (osobno dzień i noc) ustawia
reguła progu na wynikach poza próbą z dni kalibracji (ostatnie 90 dni z danymi przed fałdem, w których istnieją wyniki poza
próbą). Klasy włączeń jak alerts_sim.classify, ale wektorowo na siatce 5 min. Wyprzedzenie epizodu: najwcześniejsza chwila
z włączonym alarmem B0 albo sygnału w [początek − 45, początek − 15] min i przed pierwszą interwencją (najwyżej 45 min).
"""

from __future__ import annotations

import datetime as dt
from dataclasses import dataclass, field

import numpy as np
import pandas as pd
from scipy import stats

from ghml.alerts_sim import H_MS, MAX_LEAD_MS, MIN_LEAD_MS, NEAR_MGDL, REPEAT_MS, SLACK_MS, alarm_state
from ghml.labels import probably_treated
from ghml.normalize import MIN_MS, TZ

GRID_MS = 5 * MIN_MS
DAY_H, NIGHT_H_WEEK = 15.0, 63.0
CAL_FACTOR = 0.75  # TRENING.md 5.4: próg kalibrujemy na 0,75 budżetu (koszt zrealizowany ma się zmieścić w 1,3 × budżet)
MIN_OOF_DAYS = (30, 60)  # TRENING.md 5.4: co najmniej 30 dni wyników poza próbą dla progu dnia, 60 dla nocy
# TRENING.md 5.4 (poprawka po etapie D, 11.10.2026; PLAN 13.19), od etapu C dla wszystkich polityk; domyślne argumenty
# funkcji zostają przy etapie 2 (karta v0 i bramka etapu C)
SCANS = ("od_czulego", "od_ostroznego")
SCAN = "od_ostroznego"  # kierunek szukania progu
COSTS = ("wlaczenia", "powiadomienia")
COST = "powiadomienia"  # koszt do budżetu: wyraźnie fałszywe powiadomienia (włączenie i ponowienia co 30 min)
DEGENERATE_SHARE = 0.25  # alarm polityki włączony dłużej niż ta część czasu z danymi w fałdzie = polityka zdegenerowana
CLASSES = ("trafny", "spozniony", "prawie", "zapobiezony", "prawdopodobnie_leczony", "falszywy", "nieznany", "w_epizodzie")


@dataclass
class Variant:
    """Wariant oceny: główny albo analiza czułości 8a (klasa „prawdopodobnie leczony”) i 8b („prawie” od 90)."""

    name: str = "glowny"
    near: float = NEAR_MGDL
    treated: bool = False


MAIN, V8A, V8B = Variant(), Variant("8a", treated=True), Variant("8b", near=90)


@dataclass
class EvalCtx:
    """Wszystko, co potrzebne do oceny na siatce 5 min miesięcy rozwojowych (bez miesięcy potwierdzenia)."""

    t: np.ndarray  # siatka (ms)
    night: np.ndarray
    has_data: np.ndarray  # CGM świeży w chwili t
    sensor: np.ndarray
    unknown: np.ndarray
    cgm_t: np.ndarray  # odczyty do etykiet (po deduplikacji, pełne dane miesięcy rozwojowych)
    cgm_v: np.ndarray
    eps: list  # epizody poziomu 1
    eps2: list  # epizody poziomu 2
    interventions: np.ndarray
    insulin_t: np.ndarray  # bolusy i SMB
    carbs_t: np.ndarray
    b0_on: np.ndarray  # alarm B0-rodzina (niski albo bardzo niski) włączony w chwili t
    b0_onsets: list  # (czas, reguła) pierwszych alarmów epizodów B0
    pre: dict = field(default_factory=dict)

    def __post_init__(self):
        t = self.t
        end = t + H_MS + SLACK_MS
        starts = np.array(sorted(e.start_ms for e in self.eps), dtype="int64")
        j = np.searchsorted(starts, t, side="right")
        nxt = np.where(j < starts.size, starts[np.minimum(j, max(starts.size - 1, 0))] if starts.size else 0, np.iinfo("int64").max)
        self.pre["next_start"] = np.where(nxt <= end, nxt, np.iinfo("int64").max)
        lo = np.searchsorted(self.cgm_t, t, side="left")
        hi = np.searchsorted(self.cgm_t, end, side="right")
        winmin = np.full(t.size, np.inf)
        for i in np.flatnonzero(hi > lo):
            winmin[i] = self.cgm_v[lo[i]:hi[i]].min()
        self.pre["winmin"] = winmin
        k = np.searchsorted(self.interventions, t, side="left")
        nxt_iv = np.where(k < self.interventions.size, self.interventions[np.minimum(k, max(self.interventions.size - 1, 0))] if self.interventions.size else 0, np.iinfo("int64").max)
        self.pre["iv_in_window"] = nxt_iv <= end
        in_ep = np.zeros(t.size, dtype=bool)
        for e in self.eps:
            stop = e.end_confirmed_ms if e.end_confirmed_ms is not None else e.last_below_ms + 30 * MIN_MS
            in_ep |= (t >= e.start_ms) & (t <= stop)
        self.pre["in_ep"] = in_ep
        self.pre["treated"] = {}

    def treated_at(self, i: int) -> bool:
        cache = self.pre["treated"]
        if i not in cache:
            cache[i] = probably_treated(int(self.t[i]), self.cgm_t, self.cgm_v, self.insulin_t, self.carbs_t)
        return cache[i]

    def classify(self, idx: np.ndarray, v: Variant) -> np.ndarray:
        """Klasy włączeń w chwilach siatki `idx` (kolejność jak alerts_sim.classify)."""
        out = np.full(idx.size, "falszywy", dtype=object)
        p = self.pre
        lead = p["next_start"][idx] - self.t[idx]
        prawie = p["winmin"][idx] < max(v.near, 70)
        rest = np.ones(idx.size, dtype=bool)
        for name, m in (
            ("w_epizodzie", p["in_ep"][idx]), ("nieznany", self.unknown[idx]),
            ("trafny", lead < np.iinfo("int64").max // 2), ("prawie", prawie), ("zapobiezony", p["iv_in_window"][idx]),
        ):  # fmt: skip
            hit = rest & m
            if name == "trafny":
                out[hit & (lead < MIN_LEAD_MS)] = "spozniony"
                out[hit & (lead >= MIN_LEAD_MS)] = "trafny"
            else:
                out[hit] = name
            rest &= ~hit
        if v.treated:
            for k in np.flatnonzero(rest):
                if self.treated_at(int(idx[k])):
                    out[k] = "prawdopodobnie_leczony"
        return out


def onsets(on: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Indeksy włączeń i wyłączeń (wyłączenie = pierwszy indeks bez alarmu; dla trwającego do końca: len)."""
    d = np.diff(np.concatenate([[False], on, [False]]).astype(int))
    return np.flatnonzero(d == 1), np.flatnonzero(d == -1)


def alarm_mask(score: np.ndarray, th_day: float, th_night: float, night: np.ndarray, idx: np.ndarray | None = None, *, kind: str = "bez",
               score_on: np.ndarray | None = None) -> np.ndarray:  # fmt: skip
    """Alarm na siatce przy progach dzień/noc; `kind` = histereza z alerts_sim.alarm_state („bez” jak w etapie 2)."""
    th = np.where(night, th_night, th_day)
    on = alarm_state(score, th, kind=kind, score_on=score_on)
    if idx is not None:
        m = np.zeros(on.size, dtype=bool)
        m[idx] = True
        on &= m
    return on


def notification_steps(ctx: EvalCtx, st: np.ndarray, en: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Chwile siatki powiadomień przebiegów alarmu [st, en): włączenie i ponowienia co 30 min, dopóki alarm trwa (te same
    czasy co `notifications`). Zwraca (indeks siatki powiadomienia, numer przebiegu)."""
    if not st.size:
        return np.zeros(0, dtype=np.int64), np.zeros(0, dtype=np.int64)
    t0, t1 = ctx.t[st], ctx.t[en - 1] + GRID_MS
    n = -(-(t1 - t0) // REPEAT_MS)
    run = np.repeat(np.arange(st.size), n)
    k = np.arange(run.size) - np.repeat(np.cumsum(n) - n, n)
    return np.searchsorted(ctx.t, t0[run] + k * REPEAT_MS, side="right") - 1, run


def false_counts(ctx: EvalCtx, st: np.ndarray, en: np.ndarray, cls: np.ndarray, cost: str = "wlaczenia") -> tuple[np.ndarray, np.ndarray]:
    """Chwile siatki, które liczą się do kosztu przebiegów alarmu [st, en) o klasach `cls` (klasa przebiegu = klasa jego
    włączenia), osobno dzień i noc: `wlaczenia` (etap 2) = włączenia wyraźnie fałszywe, według pory włączenia;
    `powiadomienia` (TRENING.md 5.4 po etapie D) = ich powiadomienia, każde według swojej pory."""
    if cost not in COSTS:
        raise ValueError(cost)
    if cost == "wlaczenia":
        idx = st[cls == "falszywy"]
    else:
        steps, run = notification_steps(ctx, st, en)
        idx = steps[cls[run] == "falszywy"] if steps.size else steps
    night = ctx.night[idx]
    return idx[~night], idx[night]


def false_rates(ctx: EvalCtx, on: np.ndarray, days_mask: np.ndarray, v: Variant, cost: str = "wlaczenia") -> tuple[float, float, dict]:
    """Wyraźnie fałszywe w dzień (na dobę) i w nocy (na tydzień) na godziny z danymi w `days_mask`, w jednostkach kosztu
    `cost` (`false_counts`); plus liczby klas włączeń."""
    st, en = onsets(on & days_mask)
    cls = ctx.classify(st, v) if st.size else np.zeros(0, dtype=object)
    fd, fn = false_counts(ctx, st, en, cls, cost)
    hours_day = (ctx.has_data & days_mask & ~ctx.night).sum() * GRID_MS / 3_600_000
    hours_night = (ctx.has_data & days_mask & ctx.night).sum() * GRID_MS / 3_600_000
    f_day = fd.size / (hours_day / DAY_H) if hours_day else np.nan
    f_night = fn.size / (hours_night / NIGHT_H_WEEK) if hours_night else np.nan
    counts = {c: int((cls == c).sum()) for c in CLASSES}
    return float(f_day), float(f_night), counts


def scan_pick(n: int, within, k: int = 2, scan: str = "od_czulego") -> list:
    """Indeks wybranego kandydata progu osobno dla każdego z `k` kryteriów (dzień, noc); kandydaci rosnąco, 0 = najczulszy.
    `within(i)` zwraca `k` wartości „koszt kandydata i mieści się w budżecie”. `od_czulego` (etap 2): pierwszy w budżecie,
    idąc od najczulszego. `od_ostroznego` (PLAN 13.19): idąc od najmniej czułego, ostatni przed pierwszym przekroczeniem
    budżetu, czyli najczulszy, przy którym mieszczą się też wszystkie mniej czułe. Koszt nie rośnie razem z czułością do
    końca (alarm włączony prawie bez przerwy ma mało włączeń), więc szukanie od czułego może wybrać alarm stale włączony
    (etap D: alarm z prognozy, próg 200 mg/dL). None: żaden kandydat."""
    if scan not in SCANS:
        raise ValueError(scan)
    best, done = [None] * k, [False] * k
    for i in range(n) if scan == "od_czulego" else range(n - 1, -1, -1):
        for j, ok in enumerate(within(i)):
            if done[j]:
                continue
            if ok:
                best[j], done[j] = i, scan == "od_czulego"
            else:
                done[j] = scan == "od_ostroznego"
        if all(done):
            break
    return best


def threshold_rule(ctx: EvalCtx, score: np.ndarray, cal: np.ndarray, candidates: np.ndarray, v: Variant, *,
                   budget_day: float = 1.0, budget_night: float = 2.0, kind: str = "bez", factor: float = 1.0,
                   min_days: tuple[int, int] = (0, 0), score_on: np.ndarray | None = None, scan: str = "od_czulego",
                   cost: str = "wlaczenia") -> tuple[float, float, dict]:  # fmt: skip
    """Najczulszy próg (najniższy), przy którym wyraźnie fałszywe w dniach kalibracji mieszczą się w `factor` × budżet, osobno
    dla dnia i nocy (PLAN 2.6, 3.2 pkt 5; TRENING.md 5.4: factor 0,75), szukany w kierunku `scan` (`scan_pick`), z kosztem
    w jednostkach `cost` (`false_counts`); od etapu C `SCAN` i `COST`. Alarm liczony na całej siatce z histerezą `kind`,
    potem zawężony do dni kalibracji. Bez progu w budżecie: najwyższy kandydat i znacznik. Gdy dni kalibracji z danymi
    jest mniej niż `min_days` (dzień, noc), próg jest nieokreślony (NaN = brak alarmu) i oznaczony."""
    cand = np.sort(np.unique(candidates[np.isfinite(candidates)]))
    cd = ctx.t[cal & ctx.has_data]
    n_days = len(set(pd.to_datetime(cd, unit="ms", utc=True).tz_convert(TZ).date)) if cd.size else 0

    def within(i):
        on = alarm_mask(score, cand[i], cand[i], ctx.night, kind=kind, score_on=score_on) & cal
        fd, fn, _ = false_rates(ctx, on, cal, v, cost)
        return fd <= factor * budget_day, fn <= factor * budget_night

    i_d, i_n = scan_pick(cand.size, within, 2, scan)
    info = {"poza_budzetem_dzien": i_d is None, "poza_budzetem_noc": i_n is None, "dni_kalibracji": n_days,
            "okno_niepelne_dzien": n_days < min_days[0], "okno_niepelne_noc": n_days < min_days[1]}  # fmt: skip
    th_d = float(cand[i_d] if i_d is not None else cand[-1])
    th_n = float(cand[i_n] if i_n is not None else cand[-1])
    return (np.nan if info["okno_niepelne_dzien"] else th_d, np.nan if info["okno_niepelne_noc"] else th_n, info)


def episode_leads(ctx: EvalCtx, eps: list, on: np.ndarray, with_b0: bool = True) -> np.ndarray:
    """Wyprzedzenie każdego epizodu (ms) dla polityki z maską alarmu `on` na siatce, połączonej z B0-rodzina."""
    on = on | ctx.b0_on if with_b0 else on
    out = np.zeros(len(eps), dtype="int64")
    t = ctx.t
    for k, e in enumerate(eps):
        lo, hi = e.start_ms - MAX_LEAD_MS, e.start_ms - MIN_LEAD_MS
        iv = ctx.interventions[(ctx.interventions >= lo) & (ctx.interventions < e.start_ms)]
        if iv.size:
            hi = min(hi, int(iv.min()) - 1)
        a, b = np.searchsorted(t, lo, side="left"), np.searchsorted(t, hi, side="right")
        hit = np.flatnonzero(on[a:b])
        if hit.size:
            out[k] = min(e.start_ms - int(t[a + hit[0]]), MAX_LEAD_MS)
    return out


def notifications(ctx: EvalCtx, on: np.ndarray) -> np.ndarray:
    """Czasy powiadomień sygnału: włączenie i ponowienia co 30 min, dopóki alarm trwa."""
    st, en = onsets(on)
    out = []
    for a, b in zip(st.tolist(), en.tolist()):
        t0, t1 = int(ctx.t[a]), int(ctx.t[b - 1]) + GRID_MS
        out += list(range(t0, t1, REPEAT_MS))
    return np.array(out, dtype="int64")


def noon_block(ms: np.ndarray) -> np.ndarray:
    """Blok „od południa do południa” (PLAN 3.3): numer doby liczonej od 12:00 czasu lokalnego."""
    lt = pd.to_datetime(np.asarray(ms, dtype="int64"), unit="ms", utc=True).tz_convert(TZ)
    return ((lt - pd.Timedelta(hours=12)).normalize().tz_localize(None).values.astype("datetime64[D]").astype("int64"))


def week_block(ms: np.ndarray) -> np.ndarray:
    return noon_block(ms) // 7


def bca_ci(d: np.ndarray, blocks: np.ndarray, *, B: int = 4000, alpha: float = 0.05, seed: int = 20261010) -> tuple[float, float, float]:
    """Średnia i przedział BCa z bootstrapu blokowego (bloki z powtórzeniami, jackknife po blokach dla przyspieszenia)."""
    d = np.asarray(d, dtype=float)
    if d.size == 0:
        return np.nan, np.nan, np.nan
    est = float(d.mean())
    ub, inv = np.unique(blocks, return_inverse=True)
    sums = np.bincount(inv, weights=d, minlength=ub.size)
    cnts = np.bincount(inv, minlength=ub.size).astype(float)
    rng = np.random.default_rng(seed)
    pick = rng.integers(0, ub.size, size=(B, ub.size))
    boot = sums[pick].sum(axis=1) / np.maximum(cnts[pick].sum(axis=1), 1)
    prop = ((boot < est).mean() + 0.5 * (boot == est).mean())
    prop = min(max(prop, 1 / (B + 1)), B / (B + 1))
    z0 = stats.norm.ppf(prop)
    jack = (sums.sum() - sums) / np.maximum(cnts.sum() - cnts, 1)
    jm = jack.mean()
    num, den = ((jm - jack) ** 3).sum(), 6 * (((jm - jack) ** 2).sum() ** 1.5)
    a = num / den if den > 0 else 0.0
    qs = []
    for q in (alpha / 2, 1 - alpha / 2):
        z = stats.norm.ppf(q)
        qs.append(stats.norm.cdf(z0 + (z0 + z) / (1 - a * (z0 + z))))
    lo, hi = np.quantile(boot, qs)
    return est, float(lo), float(hi)


def mcnemar(warned_a: np.ndarray, warned_b: np.ndarray) -> dict:
    b = int((warned_a & ~warned_b).sum())
    c = int((~warned_a & warned_b).sum())
    p = 1.0 if b + c == 0 else min(1.0, 2 * stats.binom.cdf(min(b, c), b + c, 0.5))
    return {"tylko_model": b, "tylko_darmowa": c, "p": float(p)}


def verdict(est: float, lo: float, hi: float, cost_ok: bool, margin: float = 5.0) -> str:
    """Trzy możliwe wyniki z PLAN 3.3 (minuty wyprzedzenia na epizod)."""
    if lo > 0 and est >= margin and cost_ok:
        return "przewaga"
    if hi < margin:
        return "brak istotnej przewagi"
    return "nierozstrzygnięte"


def local_date(ms: int) -> dt.date:
    return dt.datetime.fromtimestamp(ms / 1000, TZ).date()
