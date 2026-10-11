"""Etap G (TRENING.md 7, PLAN 3.2 pkt 6, 3.3): przypisanie nocy, pełny koszt dla rodziny, wynik według reguły decyzji.
Tylko dane syntetyczne."""

import datetime as dt

import numpy as np

from ghml import evaluate as ev
from ghml import stage_g as sg
from ghml import thresholds as thr
from ghml.normalize import MIN_MS, TZ

T0 = int(dt.datetime(2026, 3, 2, 12, 0, tzinfo=TZ).timestamp() * 1000)


def test_night_keys_assign_night_to_the_evening_date():
    ms = [int(dt.datetime(2026, 3, 2, h, 30, tzinfo=TZ).timestamp() * 1000) for h in (22, 23)] + \
         [int(dt.datetime(2026, 3, 3, h, 30, tzinfo=TZ).timestamp() * 1000) for h in (0, 6)]  # fmt: skip
    assert set(sg._night_keys(np.array(ms))) == {dt.date(2026, 3, 2)}


def _ctx(days: int, b0_hours=()) -> ev.EvalCtx:
    g = T0 + np.arange(days * 288, dtype="int64") * 5 * MIN_MS
    hour = np.array([dt.datetime.fromtimestamp(int(t) / 1000, TZ).hour for t in g])
    b0 = np.isin(hour, list(b0_hours))
    return ev.EvalCtx(t=g, night=(hour >= 22) | (hour < 7), has_data=np.ones(g.size, dtype=bool), sensor=np.full(g.size, "x"),
                      unknown=np.zeros(g.size, dtype=bool), cgm_t=g.copy(), cgm_v=np.full(g.size, 150.0), eps=[], eps2=[],
                      interventions=np.zeros(0, dtype="int64"), insulin_t=np.zeros(0, dtype="int64"), carbs_t=np.zeros(0, dtype="int64"),
                      b0_on=b0, b0_onsets=[])  # fmt: skip


def test_family_cost_counts_signal_notifications_outside_b0_with_worst_nights():
    c = _ctx(10, b0_hours=(23,))  # alarm GlucareHub o 23: powiadomienia sygnału w tej godzinie nie są dodatkowe
    month = np.array([dt.datetime.fromtimestamp(int(t) / 1000, TZ).strftime("%Y-%m") for t in c.t])
    score = np.ones(c.t.size)  # sygnał włączony cały czas: powiadomienie co 30 min
    tab = thr.daily_table(c, score, np.ones(c.t.size, dtype=bool), kind="wzgledna", cands=np.array([0.5]))
    fd = thr.fold_dates(tab, "2026-03")
    thd = np.full(tab.dates.size, np.nan)
    thd[fd] = 0.5
    G = {"S": {"ctx": c, "month": month}}
    r = {"_tab": tab, "_th": {"2026-03": (thd, thd.copy())}, "_score": score, "_son": None, "_model": "K"}
    k = sg.family_cost(G, r, ["2026-03"])
    assert abs(k["dodatkowe_dzien_na_dobe"] - 30.0) < 1e-9  # 15 h dnia × 2 na godzinę
    assert abs(k["dodatkowe_noc_na_noc"] - 16.0) < 0.5  # 9 h nocy × 2, bez 2 powiadomień o 23 (alarm B0)
    assert k["najgorsze_noce"][0] == 16 and len(k["najgorsze_noce"]) == 5 and k["noce"] >= 9


def test_verdict_follows_plan_3_3_with_cost_limit():
    s = {"roznica_b3_uls": {"razem": {"roznica_min": 6.4, "ci": [3.5, 9.4]}}, "falszywe_dzien_na_dobe": 0.99, "falszywe_noc_na_tydzien": 1.47}
    assert sg.verdict(s, (1.0, 2.0)) == "przewaga"
    assert sg.verdict(s | {"falszywe_dzien_na_dobe": 1.4}, (1.0, 2.0)) == "nierozstrzygnięte"  # koszt ponad 1,3 × budżet
    s2 = {"roznica_b3_uls": {"razem": {"roznica_min": 0.9, "ci": [-2.1, 3.7]}}, "falszywe_dzien_na_dobe": 0.75, "falszywe_noc_na_tydzien": 0.2}
    assert sg.verdict(s2, (1.0, 2.0)) == "brak istotnej przewagi" and sg.verdict({}, (1.0, 2.0)) == "–"
