"""Test 6 z PLAN 9: symulacja alarmów, po jednym przypadku na każdą klasę z 3.2, plus ponowienia, granica epizodu,
wynik nieznany, wyprzedzenie z interwencją i koszt na godziny z danymi."""

import datetime as dt

import numpy as np
import pytest

from ghml import alerts_sim as sim
from ghml.labels import LEVEL1, find_episodes, unknown_outcome
from ghml.normalize import MIN_MS, TZ

T = int(dt.datetime(2026, 5, 6, 12, 0, tzinfo=TZ).timestamp() * 1000)  # środa, dzień


def cgm(values_by_min: dict[int, float], start=-60, end=120, base=150.0):
    """Odczyty co 5 min od T+start do T+end; wartości podane w minutach względem T, między nimi liniowo."""
    mins = np.arange(start, end + 1, 5)
    keys = sorted(values_by_min)
    vals = np.interp(mins, keys, [values_by_min[k] for k in keys]) if keys else np.full(mins.size, base)
    return (T + mins * MIN_MS).astype("int64"), vals


def setup(values, drop_minutes=()):
    t, v = cgm(values)
    keep = ~np.isin((t - T) // MIN_MS, list(drop_minutes))
    t, v = t[keep], v[keep]
    eps = find_episodes(t, v, threshold=LEVEL1)
    unknown_t = np.arange(T - 60 * MIN_MS, T + 121 * MIN_MS, 5 * MIN_MS)
    unk = dict(zip(unknown_t.tolist(), unknown_outcome(unknown_t, t).tolist()))
    return t, v, eps, (lambda x: unk[x])


def cls(values, at=0, interventions=(), drop=(), **kw):
    t, v, eps, unk = setup(values, drop)
    return sim.classify(T + at * MIN_MS, eps, np.array([T + m * MIN_MS for m in interventions], dtype="int64"), t, v, unk, **kw)


def test_trafny_and_spozniony():
    assert cls({-60: 150, 0: 120, 25: 69, 60: 60, 90: 60, 120: 100}) == "trafny"  # epizod ok. 25 min po alarmie
    assert cls({-60: 150, 0: 85, 10: 69, 60: 60, 90: 60, 120: 100}) == "spozniony"  # epizod 10 min po alarmie


def test_prawie_with_threshold_80_and_90():
    assert cls({-60: 150, 0: 110, 20: 75, 45: 110, 120: 150}) == "prawie"
    near85 = {-60: 150, 0: 110, 20: 85, 45: 110, 120: 150}
    assert cls(near85) == "falszywy"
    assert cls(near85, near=90) == "prawie"  # analiza czułości 8b


def test_zapobiezony_and_falszywy():
    assert cls({-60: 150, 0: 110, 20: 95, 45: 110, 120: 150}, interventions=(10,)) == "zapobiezony"
    assert cls({-60: 150, 120: 150}) == "falszywy"


def test_nieznany_when_gap_over_15_minutes():
    assert cls({-60: 150, 120: 150}, drop=range(10, 41)) == "nieznany"


def test_prawdopodobnie_leczony_only_in_sensitivity_8a():
    shape = {-60: 150, 0: 120, 20: 88, 35: 125, 60: 140, 120: 150}  # minimum 88, potem wzrost ponad 2 mg/dL/min, bez wpisów
    assert cls(shape) == "falszywy"  # wynik główny bez zmian
    assert cls(shape, treated_class=True) == "prawdopodobnie_leczony"
    assert cls(shape, treated_class=True, insulin_t=np.array([T + 15 * MIN_MS])) == "falszywy"  # bolus przed wzrostem
    assert cls(shape, treated_class=True, insulin_t=np.array([T + 30 * MIN_MS])) == "prawdopodobnie_leczony"  # SMB po początku wzrostu
    assert cls({-60: 150, 0: 120, 20: 104, 35: 140, 120: 150}, treated_class=True) == "falszywy"  # minimum nie poniżej 100
    assert cls({-60: 150, 0: 110, 20: 72, 35: 120, 60: 140, 120: 150}, treated_class=True) == "prawie"  # „prawie” ma pierwszeństwo


def test_alarm_during_episode_is_not_counted_and_after_end_confirmation_is():
    vals = {-60: 60, -5: 60, 0: 80, 120: 150}  # epizod trwa do t≈0, koniec potwierdzony ok. 15 min później
    t, v, eps, unk = setup(vals)
    (e,) = eps
    iv = np.zeros(0, dtype="int64")
    assert sim.classify(e.start_ms + 10 * MIN_MS, eps, iv, t, v, unk) == "w_epizodzie"
    assert sim.classify(e.end_confirmed_ms, eps, iv, t, v, unk) == "w_epizodzie"
    assert sim.classify(e.end_confirmed_ms + 5 * MIN_MS, eps, iv, t, v, unk) == "falszywy"


def test_renotification_every_30_minutes():
    grid = np.arange(T, T + 120 * MIN_MS, 5 * MIN_MS)
    score = ((grid >= T) & (grid < T + 70 * MIN_MS)).astype(float)
    (a,) = sim.alarms_from_scores(grid, score, 0.5)
    assert [(n - T) // MIN_MS for n in a.notifications] == [0, 30, 60]


@pytest.mark.parametrize(
    "alarm_from, alarm_to, iv, lead",
    [(-60, 0, None, 45), (-10, 0, None, 0), (-25, 0, -30, 0), (-40, 0, -30, 40), (-20, -14, None, 20), (-14, 0, None, 0)],
)
def test_lead_time_rules(alarm_from, alarm_to, iv, lead):
    e = find_episodes(*cgm({-60: 150, 0: 69, 60: 60, 90: 60, 120: 100}), threshold=LEVEL1)[0]
    s = e.start_ms
    alarm = sim.Alarm(s + alarm_from * MIN_MS, s + alarm_to * MIN_MS)
    ivs = np.array([s + iv * MIN_MS] if iv is not None else [], dtype="int64")
    assert sim.episode_lead_ms(e, [alarm], ivs) == lead * MIN_MS


def test_cost_per_hours_with_data():
    grid = np.arange(T, T + 6 * 3_600_000, 5 * MIN_MS)
    score = np.zeros(grid.size)
    score[[0, 30]] = 1  # dwa krótkie alarmy w dzień, bez niskich: wyraźnie fałszywe
    t, v = (grid, np.full(grid.size, 150.0))
    res = sim.evaluate_policy(grid, score, 0.5, [], np.zeros(0, dtype="int64"), t, v, lambda _t: False, data_hours_day=30, data_hours_night=63)
    assert res.classes == {"falszywy": 2} and res.false_day_per_day == 1.0 and res.false_night_per_week == 0.0


def test_family_cost_assigns_night_to_evening():
    night = int(dt.datetime(2026, 5, 6, 23, 30, tzinfo=TZ).timestamp() * 1000)
    after_midnight = int(dt.datetime(2026, 5, 7, 2, 0, tzinfo=TZ).timestamp() * 1000)
    a = [sim.Alarm(night, night + 1, [night, night + 30 * MIN_MS]), sim.Alarm(after_midnight, after_midnight + 1, [after_midnight]), sim.Alarm(T, T + 1, [T])]
    c = sim.family_cost(a)
    assert c["noc"] == 3 and c["dzien"] == 1 and c["najgorsze_noce"] == [(dt.date(2026, 5, 6), 3)]
