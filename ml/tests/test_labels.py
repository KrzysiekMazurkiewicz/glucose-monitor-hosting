"""Definicja epizodu (PLAN 2.5) na danych syntetycznych: odczyty co 1 i co 5 min, duplikaty, przerwy, wartości 39/40."""

import datetime as dt

import numpy as np
import pandas as pd
import pytest

from ghml.labels import LEVEL1, LEVEL2, episodes_frame, find_episodes
from ghml.normalize import MIN_MS, TZ, cadence_minutes, cgm_reading, dedup_cgm

NOON = int(dt.datetime(2025, 3, 10, 12, 0, tzinfo=TZ).timestamp() * 1000)


def every(values, step_min=5, start=NOON):
    t = [start + i * step_min * MIN_MS for i in range(len(values))]
    return np.array(t, dtype="int64"), np.array(values, dtype=float)


def at(minutes, values, start=NOON):
    return np.array([start + int(m * MIN_MS) for m in minutes], dtype="int64"), np.array(values, dtype=float)


def l1(t, v, cad=None, **kw):
    return find_episodes(t, v, cad, threshold=LEVEL1, **kw)


# --- odczyty co 5 min ---------------------------------------------------------------------------------------------------

def test_5min_three_readings_below_are_15_minutes():
    t, v = every([100, 90, 65, 62, 60, 80, 85, 90, 95, 100])
    (ep,) = l1(t, v)
    assert ep.start_ms == t[2]
    assert ep.confirmed_ms == t[2] + 15 * MIN_MS
    assert ep.end_ms == t[5] and ep.end_confirmed_ms == t[5] + 15 * MIN_MS
    assert ep.duration_min == 15 and ep.n_below == 3 and not ep.censored


def test_5min_strict_variant_needs_reading_15_minutes_after_start():
    t, v = every([100, 90, 65, 62, 60, 80, 85, 90, 95, 100])
    assert l1(t, v, last_reading_counts=False) == []
    t, v = every([100, 65, 62, 60, 61, 80, 85, 90, 95])
    (ep,) = l1(t, v, last_reading_counts=False)
    assert ep.start_ms == t[1]


def test_5min_two_readings_below_are_not_an_episode():
    t, v = every([100, 65, 62, 80, 90, 100, 100])
    assert l1(t, v) == []


def test_5min_one_missing_reading_is_bridged():
    t, v = at([-10, -5, 0, 10, 15, 20, 25, 30, 35], [100, 90, 60, 61, 62, 90, 95, 100, 100])
    (ep,) = l1(t, v)
    assert ep.start_ms == t[2]


def test_5min_gap_over_10_minutes_moves_the_start():
    t, v = at([-5, 0, 15, 20, 25, 30, 35, 40, 45], [90, 60, 61, 62, 63, 90, 95, 100, 100])
    (ep,) = l1(t, v)
    assert ep.start_ms == t[2]


def test_threshold_values_are_not_below():
    t, v = every([75, 70, 70, 70, 70, 75, 80])
    assert l1(t, v) == []
    t, v = every([75, 69, 69, 69, 75, 80, 85, 90])
    assert len(l1(t, v)) == 1
    t, v = every([60, 54, 54, 54, 54, 60, 65])
    assert find_episodes(t, v, threshold=LEVEL2) == []


# --- odczyty co 1 min ---------------------------------------------------------------------------------------------------

def test_1min_fifteen_minutes_below():
    t, v = every([100] * 5 + [65] * 15 + [90] * 20, step_min=1)
    (ep,) = l1(t, v)
    assert ep.start_ms == t[5] and ep.end_ms == t[20] and ep.duration_min == 15


def test_1min_fourteen_minutes_below_is_not_enough():
    t, v = every([100] * 5 + [65] * 14 + [90] * 20, step_min=1)
    assert l1(t, v) == []


def test_1min_twelve_of_fifteen_minutes_covered_is_enough():
    minutes = [m for m in range(-5, 40) if m not in (3, 7, 11)]
    values = [65 if 0 <= m < 18 else 100 for m in minutes]
    t, v = at(minutes, values)
    (ep,) = l1(t, v)
    assert ep.start_ms == NOON


def test_1min_sparse_coverage_never_confirms():
    minutes = [m for m in range(0, 60) if m % 3 != 2]  # 10 z 15 minut, przerwy 2 min
    t, v = at(minutes, [65] * len(minutes))
    assert l1(t, v) == []
    # ten sam przebieg z jawnym odstępem 5 min nie podlega regule 12 z 15
    assert len(l1(t, v, np.full(t.size, 5))) == 1


# --- koniec epizodu i przerwy -------------------------------------------------------------------------------------------

def test_short_recovery_does_not_end_episode():
    t, v = every([100, 65, 62, 60, 61, 75, 80, 64, 62, 60, 61, 80, 85, 90, 95])
    (ep,) = l1(t, v)
    assert ep.start_ms == t[1] and ep.end_ms == t[11] and ep.n_below == 8


def test_long_gap_censors_episode_and_needs_new_confirmation():
    t1, v1 = at([0, 5, 10, 15], [65, 62, 60, 61])
    t2, v2 = at([60, 65, 70, 75, 80, 85, 90, 95], [62, 60, 61, 63, 85, 90, 95, 100])
    t, v = np.concatenate([t1, t2]), np.concatenate([v1, v2])
    first, second = l1(t, v)
    assert first.censored and first.end_ms is None and first.last_below_ms == t1[-1]
    assert second.start_ms == t2[0] and second.end_ms == t2[4] and not second.censored


def test_gap_up_to_30_minutes_inside_episode_is_bridged():
    t, v = at([0, 5, 10, 15, 40, 45, 50, 55, 60, 65], [65, 62, 60, 61, 60, 62, 80, 85, 90, 95])
    (ep,) = l1(t, v)
    assert ep.start_ms == t[0] and ep.end_ms == t[6] and not ep.censored


def test_data_ending_inside_episode_is_censored():
    t, v = every([90, 65, 62, 60, 61])
    (ep,) = l1(t, v)
    assert ep.censored and ep.end_ms is None


def test_unsorted_or_duplicate_times_are_rejected():
    t, v = at([0, 5, 5, 10], [60, 60, 60, 60])
    with pytest.raises(ValueError):
        l1(t, v)


# --- duplikaty i wartości graniczne sensora ----------------------------------------------------------------------------

def test_duplicates_from_second_uploader_do_not_change_episode():
    t, v = every([100, 90, 65, 62, 60, 80, 85, 90, 95, 100])
    a = pd.DataFrame({"t": t, "sgv": v, "src": "dev-a"})
    copy = a.copy()  # ten sam dokument wysłany dwa razy
    b = pd.DataFrame({"t": t + 30_000, "sgv": v, "src": "dev-b"})  # drugi uploader, przesunięty o 30 s
    d = dedup_cgm(pd.concat([a, copy, b, b.iloc[[3]]]))
    assert (d["src"] == "dev-a").all() and len(d) == len(t)
    (ep,) = l1(d["t"], d["sgv"], cadence_minutes(d))
    assert (ep.start_ms, ep.end_ms) == (t[2], t[5])


def test_second_uploader_fills_gaps_of_main_source():
    t, v = every([100, 90, 65, 62, 60, 61, 80, 85, 90, 95, 100])
    main = pd.DataFrame({"t": t, "sgv": v, "src": "dev-a"}).drop(index=[3, 4])
    other = pd.DataFrame({"t": t[[3, 4]] + 40_000, "sgv": v[[3, 4]], "src": "dev-b"})
    d = dedup_cgm(pd.concat([main, other]))
    assert len(d) == len(t) and (d["src"] == "dev-b").sum() == 2
    (ep,) = l1(d["t"], d["sgv"], cadence_minutes(d))
    assert ep.start_ms == t[2]


def test_sensor_low_values_39_and_40_count_below_54():
    docs = [{"type": "sgv", "sgv": s, "date": NOON + i * 5 * MIN_MS} for i, s in enumerate([80, 60, 50, 40, 39, 39, 45, 60, 75, 80, 85, 90])]
    readings = [cgm_reading(d) for d in docs]
    t = np.array([r[0] for r in readings])
    v = np.array([r[1] for r in readings])
    (ep2,) = find_episodes(t, v, threshold=LEVEL2)
    assert ep2.start_ms == t[2] and ep2.end_ms == t[7]
    (ep1,) = l1(t, v)
    assert ep1.start_ms == t[1] and ep1.end_ms == t[8]


def test_cgm_reading_bounds_and_types():
    base = {"date": NOON}
    assert cgm_reading(base | {"type": "sgv", "sgv": 39}) == (NOON, 39)
    assert cgm_reading(base | {"sgv": "45.4"}) == (NOON, 45)
    assert cgm_reading(base | {"type": "sgv", "sgv": 600}) == (NOON, 600)
    assert cgm_reading(base | {"type": "sgv", "sgv": 601}) is None
    assert cgm_reading(base | {"type": "sgv", "sgv": 10}) is None  # kody błędów sensora poniżej 20 to brak odczytu
    assert cgm_reading(base | {"type": "mbg", "mbg": 50}) is None
    assert cgm_reading(base | {"type": None, "sgv": 50}) is None
    assert cgm_reading(base | {"type": "sgv", "sgv": 50, "isValid": False}) is None
    assert cgm_reading({"type": "sgv", "sgv": 50, "dateString": "2025-03-10T11:00:00Z"}) == (NOON, 50)


def test_sensor_error_codes_make_a_gap():
    values = [65, 62, 5, 5, 61, 63, 64, 90, 95, 100]  # 10 i 15 min: kody błędów, czyli przerwa 15 min
    docs = [{"type": "sgv", "sgv": s, "date": NOON + i * 5 * MIN_MS} for i, s in enumerate(values)]
    rows = [r for r in (cgm_reading(d) for d in docs) if r]
    t, v = np.array([r[0] for r in rows]), np.array([r[1] for r in rows])
    (ep,) = l1(t, v)
    assert ep.start_ms == NOON + 20 * MIN_MS  # od 0 min nie da się potwierdzić 15 min bez przerwy dłuższej niż 10 min


def test_regime_flag_ignores_single_readings_of_other_source():
    import datetime as dt

    from ghml.labels import regime_change_flag

    days = [dt.date(2026, 3, 1) + dt.timedelta(days=i) for i in range(12)]
    cls = pd.Series(["g6"] * 4 + ["inne"] + ["g6"] * 2 + ["g7"] * 5, index=days)  # jeden dzień „inne” to nie zmiana reżimu
    day0 = int(dt.datetime(2026, 3, 1, tzinfo=TZ).timestamp() * 1000)
    grid_t = day0 + np.arange(0, 12 * 288) * 5 * MIN_MS
    flag = regime_change_flag(grid_t, grid_t, cls)
    flagged_days = sorted({days[int((t - day0) // 86_400_000)] for t in grid_t[flag]})
    assert flagged_days == [dt.date(2026, 3, 8), dt.date(2026, 3, 9), dt.date(2026, 3, 10)]


def test_regime_flag_days_from_config():
    """Zmiany reżimu z konfiguracji (`zmiany_rezimu`, np. wersja AAPS) oznaczają 3 dni od początku dnia, jak wykryte z danych."""
    import datetime as dt

    from ghml.labels import regime_change_flag
    from ghml.splits import day_start_ms

    day0 = day_start_ms("2026-10-01")
    grid_t = day0 + np.arange(0, 8 * 288) * 5 * MIN_MS
    flag = regime_change_flag(grid_t, grid_t, pd.Series(dtype=object), extra_ms=[day_start_ms("2026-10-04")])
    flagged_days = sorted({dt.datetime.fromtimestamp(t / 1000, TZ).date() for t in grid_t[flag]})
    assert flagged_days == [dt.date(2026, 10, 4), dt.date(2026, 10, 5), dt.date(2026, 10, 6)]
    assert not regime_change_flag(grid_t, grid_t, pd.Series(dtype=object)).any()


def test_night_labels_censored_episode_does_not_last_forever():
    import datetime as dt

    from ghml.labels import night_labels

    start = int(dt.datetime(2026, 3, 1, 12, 0, tzinfo=TZ).timestamp() * 1000)
    tt = start + np.arange(0, 5 * 288) * 5 * MIN_MS  # pięć dób co 5 min
    vv = np.full(tt.size, 120.0)
    vv[:6] = 60  # epizod na samym początku, zamknięty przerwą (koniec nieznany)
    tt = np.concatenate([tt[:6], tt[20:]])
    vv = np.concatenate([vv[:6], vv[20:]])
    eps = find_episodes(tt, vv, threshold=LEVEL1)
    assert eps[0].censored
    nl = night_labels(tt, eps)
    assert (nl["kategoria"] == "trwa").sum() == 0 and (nl["kategoria"] == "zwykla").sum() >= 3
