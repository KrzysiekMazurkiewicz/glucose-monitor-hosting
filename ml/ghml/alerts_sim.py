"""Symulacja polityk alarmowych i klasy alarmów (ml/PLAN.md 3.1–3.2), wspólna dla modeli i punktów odniesienia.

Polityka daje wynik co 5 min. Bez histerezy alarm jest włączony, dopóki wynik ≥ progu; z histerezą (TRENING.md 5.4, ta sama
dla modeli i reguł) włącza się przy wyniku ≥ progu, a wyłącza dopiero, gdy przez 2 kolejne kroki wynik do utrzymania spadnie
poniżej 0,8·progu (klasyfikatory) albo prognoza jest wyżej niż próg + 5 mg/dL (prognozy i reguły w mg/dL). Progi osobno
dla dnia i nocy; znak wyniku: domyślnie większy = groźniej, dla prognoz w mg/dL można podać „niżej = gorzej”. Powiadomienie
przy włączeniu i ponowienie co 30 min (jak `repeatMin` reguły `low`). Każde włączenie dostaje klasę (okno [t, t + H + 15 min],
H = 30 min):
- `trafny`: epizod poziomu 1 zaczyna się w oknie co najmniej 15 min po włączeniu;
- `spozniony`: epizod zaczyna się wcześniej niż 15 min po włączeniu (osobna kategoria, poza trafnością);
- `prawie`: bez epizodu, ale minimum w oknie poniżej 80 (analiza czułości 8b: 90) albo krótki spadek poniżej 70;
- `zapobiezony`: bez epizodu, ale w oknie była interwencja (labels.intervention_times);
- `falszywy`: wyraźnie fałszywy, żaden z powyższych; tylko te liczą się do kosztu (punktów pracy);
- `nieznany`: wynik nieznany (labels.unknown_outcome), poza wszystkimi miarami, tylko liczony;
- `w_epizodzie`: włączenie w trakcie epizodu albo potwierdzania jego końca, nie jest liczone.
Analiza czułości 8a (decyzja 10.10.2026) dodaje `prawdopodobnie_leczony` (kształt CGM, labels.probably_treated) po
`zapobiezony`: zabiera alarmy tylko z wyraźnie fałszywych, więc obniża koszt. 8b podnosi próg „prawie” do 90.
"""

from __future__ import annotations

import datetime as dt
from dataclasses import dataclass, field

import numpy as np

from ghml.labels import Episode, probably_treated
from ghml.normalize import MIN_MS, TZ

H_MS = 30 * MIN_MS
SLACK_MS = 15 * MIN_MS
REPEAT_MS = 30 * MIN_MS
MIN_LEAD_MS = 15 * MIN_MS
MAX_LEAD_MS = 45 * MIN_MS
NEAR_MGDL = 80
DAY_HOURS, NIGHT_HOURS_WEEK = 15.0, 63.0  # dzień 07–22 to 15 h, noc 22–07 to 9 h × 7
OFF_RATIO = 0.8  # histereza klasyfikatorów i reguł względnych: wyłączenie, gdy wynik do utrzymania < 0,8·progu
OFF_MGDL = 5.0  # histereza prognoz i reguł w mg/dL: wyłączenie, gdy prognoza > próg + 5 mg/dL
OFF_STEPS = 2  # przez tyle kolejnych kroków po 5 min
KINDS = ("bez", "wzgledna", "mgdl")


def alarm_state(score: np.ndarray, threshold, *, kind: str = "bez", lower_is_worse: bool = False, score_on: np.ndarray | None = None,
                off_steps: int = OFF_STEPS) -> np.ndarray:  # fmt: skip
    """Stan alarmu na siatce 5 min. `threshold`: liczba albo próg na każdy krok (np. osobno dzień i noc). `kind`:
    „bez” (alarm, dopóki wynik ≥ progu), „wzgledna” (wyłączenie, gdy `score_on` < 0,8·progu przez `off_steps` kroków) albo
    „mgdl” (wyłączenie, gdy wynik < próg − 5 przez `off_steps` kroków; dla wyniku „niżej = gorzej”: prognoza > próg + 5).
    `score_on`: wynik do utrzymania alarmu (np. p(h0)+p(h1)+p(h2)), domyślnie ten sam. Brak wyniku (NaN) nie włącza alarmu
    i liczy się jak spadek poniżej poziomu wyłączenia. Przerzutnik: włączony od ostatniego włączenia do pierwszego wyłączenia."""
    sign = -1.0 if lower_is_worse else 1.0
    s = sign * np.asarray(score, dtype=float)
    th = sign * np.broadcast_to(np.asarray(threshold, dtype=float), s.shape)
    son = s if score_on is None else sign * np.asarray(score_on, dtype=float)
    trigger = np.nan_to_num(s, nan=-np.inf) >= th
    if kind == "bez":
        return trigger
    if kind == "wzgledna":
        release = ~(np.nan_to_num(son, nan=-np.inf) >= OFF_RATIO * th)
    elif kind == "mgdl":
        release = ~(np.nan_to_num(son, nan=-np.inf) >= th - OFF_MGDL)
    else:
        raise ValueError(kind)
    reset = release.copy()
    for k in range(1, off_steps):
        reset[k:] &= release[:-k]
        reset[:k] = False
    idx = np.arange(s.size)
    last_on = np.maximum.accumulate(np.where(trigger, idx, -1))
    last_off = np.maximum.accumulate(np.where(reset & ~trigger, idx, -1))
    return (last_on >= 0) & (last_on > last_off)


@dataclass
class Alarm:
    t_on: int
    t_off: int  # pierwsza chwila z wynikiem poniżej progu (albo koniec danych)
    notifications: list = field(default_factory=list)
    cls: str = ""
    lead_ms: int | None = None
    night: bool = False


def alarms_from_scores(grid_t: np.ndarray, score: np.ndarray, threshold: float, *, threshold_night: float | None = None,
                       kind: str = "bez", lower_is_worse: bool = False, score_on: np.ndarray | None = None) -> list[Alarm]:  # fmt: skip
    """Włączenia alarmu ze stanu `alarm_state` (próg dzień albo osobno noc 22–07, histereza `kind`, znak wyniku); powiadomienia
    przy włączeniu i co 30 min, dopóki trwa."""
    th = threshold if threshold_night is None else np.where([_is_night(int(t)) for t in grid_t], threshold_night, threshold)
    on = alarm_state(score, th, kind=kind, lower_is_worse=lower_is_worse, score_on=score_on)
    out, start = [], None
    for i, t in enumerate(grid_t.tolist()):
        if on[i] and start is None:
            start = t
        elif not on[i] and start is not None:
            out.append(Alarm(start, t))
            start = None
    if start is not None:
        out.append(Alarm(start, int(grid_t[-1]) + 1))
    for a in out:
        a.notifications = list(range(a.t_on, a.t_off, REPEAT_MS))
        a.night = _is_night(a.t_on)
    return out


def _is_night(t: int) -> bool:
    h = dt.datetime.fromtimestamp(t / 1000, TZ).hour
    return h >= 22 or h < 7


def _in_episode(t: int, eps: list[Episode]) -> bool:
    for e in eps:
        end = e.end_confirmed_ms if e.end_confirmed_ms is not None else e.last_below_ms + 30 * MIN_MS
        if e.start_ms <= t <= end:
            return True
    return False


def classify(t: int, eps: list[Episode], interventions: np.ndarray, cgm_t: np.ndarray, cgm_v: np.ndarray, unknown_at, *,
             near: float = NEAR_MGDL, treated_class: bool = False, insulin_t: np.ndarray | None = None,
             carbs_t: np.ndarray | None = None) -> str:  # fmt: skip
    """Klasa jednego włączenia alarmu w chwili t. `unknown_at(t)` mówi, czy wynik jest nieznany."""
    if _in_episode(t, eps):
        return "w_epizodzie"
    if unknown_at(t):
        return "nieznany"
    end = t + H_MS + SLACK_MS
    starts = [e.start_ms for e in eps if t < e.start_ms <= end]
    if starts:
        return "trafny" if min(starts) - t >= MIN_LEAD_MS else "spozniony"
    w = (cgm_t >= t) & (cgm_t <= end)
    vv = cgm_v[w]
    if vv.size and (vv.min() < near or (vv < 70).any()):
        return "prawie"
    if interventions.size and np.any((interventions >= t) & (interventions <= end)):
        return "zapobiezony"
    if treated_class and probably_treated(t, cgm_t, cgm_v, insulin_t if insulin_t is not None else np.zeros(0, dtype="int64"), carbs_t):
        return "prawdopodobnie_leczony"
    return "falszywy"


def episode_lead_ms(e: Episode, alarms: list[Alarm], interventions: np.ndarray) -> int:
    """Wyprzedzenie (PLAN 3.2 pkt 4): od pierwszej chwili z włączonym alarmem w [początek − 45 min, początek − 15 min],
    przed pierwszą interwencją poprzedzającą epizod; 0 dla nieostrzeżonych, najwyżej 45 min."""
    lo, hi = e.start_ms - MAX_LEAD_MS, e.start_ms - MIN_LEAD_MS
    before = interventions[(interventions >= lo) & (interventions < e.start_ms)] if interventions.size else interventions
    limit = min(hi, int(before.min()) - 1) if before.size else hi
    best = None
    for a in alarms:
        s, f = max(a.t_on, lo), min(a.t_off - 1, limit)
        if s <= f and (best is None or s < best):
            best = s
    return 0 if best is None else min(e.start_ms - best, MAX_LEAD_MS)


@dataclass
class PolicyResult:
    alarms: list
    classes: dict
    leads_ms: list  # dla każdego epizodu poziomu 1 (kolejność jak `eps`)
    false_day_per_day: float
    false_night_per_week: float
    notifications: int


def evaluate_policy(grid_t: np.ndarray, score: np.ndarray, threshold: float, eps: list[Episode], interventions: np.ndarray,
                    cgm_t: np.ndarray, cgm_v: np.ndarray, unknown_at, data_hours_day: float, data_hours_night: float, *,
                    near: float = NEAR_MGDL, treated_class: bool = False, insulin_t: np.ndarray | None = None,
                    carbs_t: np.ndarray | None = None) -> PolicyResult:  # fmt: skip
    alarms = alarms_from_scores(grid_t, score, threshold)
    for a in alarms:
        a.cls = classify(a.t_on, eps, interventions, cgm_t, cgm_v, unknown_at, near=near, treated_class=treated_class, insulin_t=insulin_t, carbs_t=carbs_t)
    classes: dict[str, int] = {}
    for a in alarms:
        classes[a.cls] = classes.get(a.cls, 0) + 1
    leads = [episode_lead_ms(e, alarms, interventions) for e in eps]
    f_day = sum(1 for a in alarms if a.cls == "falszywy" and not a.night)
    f_night = sum(1 for a in alarms if a.cls == "falszywy" and a.night)
    return PolicyResult(
        alarms, classes, leads,
        f_day / (data_hours_day / DAY_HOURS) if data_hours_day else np.nan,
        f_night / (data_hours_night / NIGHT_HOURS_WEEK) if data_hours_night else np.nan,
        sum(len(a.notifications) for a in alarms),
    )  # fmt: skip


def family_cost(model_alarms: list[Alarm]) -> dict:
    """Pełny koszt dla rodziny (PLAN 3.2 pkt 6): wszystkie powiadomienia modelu ponad B0-rodzina (także trafne i ponowienia),
    w dzień i w nocy, plus 5 najgorszych nocy (noc przypisana do wieczora, w którym się zaczęła)."""
    nights: dict[dt.date, int] = {}
    day = night = 0
    for a in model_alarms:
        for n in a.notifications:
            lt = dt.datetime.fromtimestamp(n / 1000, TZ)
            if lt.hour >= 22 or lt.hour < 7:
                night += 1
                key = (lt - dt.timedelta(days=1)).date() if lt.hour < 7 else lt.date()
                nights[key] = nights.get(key, 0) + 1
            else:
                day += 1
    worst = sorted(nights.items(), key=lambda kv: (-kv[1], kv[0]))[:5]
    return {"dzien": day, "noc": night, "najgorsze_noce": worst}
