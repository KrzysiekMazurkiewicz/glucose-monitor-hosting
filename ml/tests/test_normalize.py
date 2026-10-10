"""Czas zdarzenia, czas „wiadomo od” i deduplikacja CGM (zgodnie z backendem i PLAN 2.3)."""

import datetime as dt

import numpy as np
import pandas as pd
from bson import ObjectId

from ghml import normalize as nz

MS = 1_700_000_000_000  # 2023-11-14T22:13:20Z


def test_parse_time_ms_like_backend_time():
    assert nz.parse_time_ms(MS + 0.5) == MS + 1  # Math.round
    assert nz.parse_time_ms(-2.5) == -2
    assert nz.parse_time_ms("2023-11-14T22:13:20.000Z") == MS
    assert nz.parse_time_ms("2023-11-14T23:13:20+0100") == MS
    assert nz.parse_time_ms("2023-11-14T23:13:20.000+01:00") == MS
    assert nz.parse_time_ms("2023-11-14T22:13:20") == MS  # bez strefy: UTC jak backend w kontenerze
    assert nz.parse_time_ms("Tue Nov 14 2023 22:13:20 GMT+0000") == MS
    assert nz.parse_time_ms(str(MS)) is None  # Date.parse z samych cyfr to NaN
    assert nz.parse_time_ms(True) is None
    assert nz.parse_time_ms("nonsens") is None
    assert nz.parse_time_ms(float("nan")) is None


def test_parse_time_ms_extended_json_and_datetime():
    assert nz.parse_time_ms({"$date": "2023-11-14T22:13:20Z"}) == MS
    assert nz.parse_time_ms({"$date": {"$numberLong": str(MS)}}) == MS
    assert nz.parse_time_ms({"$numberLong": str(MS)}) == MS
    assert nz.parse_time_ms(dt.datetime(2023, 11, 14, 22, 13, 20)) == MS
    assert nz.parse_time_ms(dt.datetime(2023, 11, 14, 23, 13, 20, tzinfo=dt.timezone(dt.timedelta(hours=1)))) == MS


def test_as_number_like_backend_num():
    assert nz.as_number("45") == 45.0 and nz.as_number(" 45.5 ") == 45.5
    assert nz.as_number("") is None and nz.as_number("1_000") is None and nz.as_number("abc") is None
    assert nz.as_number(True) is None and nz.as_number(None) is None
    assert nz.as_number({"$numberDouble": "NaN"}) is None
    assert nz.as_number({"$numberLong": "12"}) == 12.0


def test_oid_time():
    oid = ObjectId("6501a2b3c4d5e6f708192a3b")
    expected = int("6501a2b3", 16) * 1000
    assert nz.oid_time_ms(oid) == expected
    assert nz.oid_time_ms({"$oid": str(oid)}) == expected
    assert nz.oid_time_ms(str(oid)) == expected
    assert nz.oid_time_ms("nie-oid") is None and nz.oid_time_ms(None) is None


def test_event_time_field_order_matches_backend():
    # treatments: created_at przed date (treatmentTime); entries: date przed dateString (entryTime)
    t = {"created_at": "2023-11-14T22:13:20Z", "date": MS + 60_000}
    assert nz.event_time_ms(t, "treatments") == MS
    assert nz.event_time_ms({"date": MS, "dateString": "2020-01-01T00:00:00Z"}, "entries") == MS
    assert nz.event_time_ms({"dateString": "2023-11-14T22:13:20Z"}, "entries") == MS
    assert nz.event_time_ms({"mills": MS}, "devicestatus") == MS
    assert nz.event_time_ms({"startDate": "2023-11-14T22:13:20Z", "created_at": "2020-01-01T00:00:00Z"}, "profile") == MS
    assert nz.event_time_ms({}, "entries") is None


def test_known_at_prefers_srvcreated_and_is_not_before_event():
    oid = {"$oid": format(MS // 1000 + 600, "08x") + "0" * 16}  # wstawiony 10 min po zdarzeniu
    doc = {"_id": oid, "date": MS}
    assert nz.known_at_raw_ms(doc) == (MS + 600_000, "_id")
    assert nz.known_at_raw_ms(doc | {"srvCreated": MS + 1_000}) == (MS + 1_000, "srvCreated")
    assert nz.known_at_raw_ms({}) == (None, "brak")
    early = {"_id": {"$oid": format(MS // 1000 - 60, "08x") + "0" * 16}, "date": MS}  # zegar telefonu do przodu
    assert nz.known_at_ms(early, "entries") == MS


def test_dedup_main_source_per_day_and_window():
    day = int(dt.datetime(2025, 5, 1, 8, 0, tzinfo=nz.TZ).timestamp() * 1000)
    t = day + np.arange(10) * 5 * nz.MIN_MS
    a = pd.DataFrame({"t": t, "sgv": 100, "src": "dev-a"})
    b = pd.DataFrame({"t": t[:4] + 90_000, "sgv": 101, "src": "dev-b"})  # 1,5 min obok: duplikaty
    c = pd.DataFrame({"t": [t[-1] + 4 * nz.MIN_MS], "sgv": 102, "src": "dev-c"})  # 4 min od ostatniego: luka, zostaje
    same = pd.DataFrame({"t": [t[0]], "sgv": 99, "src": "dev-a"})  # ten sam czas i źródło: zostaje ostatni
    d = nz.dedup_cgm(pd.concat([a, b, c, same]))
    assert list(d["src"]).count("dev-b") == 0 and list(d["src"]).count("dev-c") == 1
    assert d.loc[d["t"] == t[0], "sgv"].item() == 99
    assert d["main"].sum() == 10 and d["t"].is_monotonic_increasing


def test_main_source_changes_between_days():
    d1 = int(dt.datetime(2025, 5, 1, 8, 0, tzinfo=nz.TZ).timestamp() * 1000)
    d2 = d1 + 24 * 3600_000
    a = pd.DataFrame({"t": d1 + np.arange(20) * 300_000, "sgv": 100, "src": "dev-a"})
    b = pd.DataFrame({"t": d2 + np.arange(20) * 60_000, "sgv": 100, "src": "dev-b"})
    d = nz.dedup_cgm(pd.concat([a, b]))
    assert d.groupby("day")["src"].agg(lambda s: s.iloc[0]).tolist() == ["dev-a", "dev-b"]
    cad = nz.cadence_minutes(d)
    assert set(cad[d["src"] == "dev-a"]) == {5} and set(cad[d["src"] == "dev-b"]) == {1}


def test_secondary_source_interleaved_is_dropped():
    """TRENING.md 11 J0.2: drugie źródło z odczytami 0,5–2 min po głównym i innymi wartościami odpada w całości."""
    day = int(dt.datetime(2026, 2, 1, 8, 0, tzinfo=nz.TZ).timestamp() * 1000)
    t = day + np.arange(24) * 5 * nz.MIN_MS
    a = pd.DataFrame({"t": t, "sgv": 100 + np.arange(24), "src": "dev-a"})
    b = pd.DataFrame({"t": t[:20] + np.tile([30_000, 60_000, 90_000, 120_000], 5), "sgv": 160 - np.arange(20), "src": "dev-b"})
    d = nz.dedup_cgm(pd.concat([a, b]))
    assert (d["src"] == "dev-a").all() and d["sgv"].tolist() == a["sgv"].tolist()


def test_secondary_fills_only_gaps_with_a_missing_main_reading():
    """Poboczne dopełnia przerwy głównego od 7,5 min (brak co najmniej jednego odczytu; pojedynczy brak trwa ok. 598 s)
    i tylko dalej niż ±2,5 min od przyjętego; w przerwie 7 min odpada, choć do sąsiadów ma po 3,5 min."""
    day = int(dt.datetime(2026, 2, 1, 8, 0, tzinfo=nz.TZ).timestamp() * 1000)
    t = day + np.arange(30) * 5 * nz.MIN_MS
    main_t = np.delete(t, [10, 20, 21])  # pojedynczy brak (t9–t11) i podwójny (t19–t22)
    main_t = np.where(main_t == t[11], t[11] - 2_000, main_t)  # pojedynczy brak trwa 598 s, nie równo 10 min
    main_t = np.where(main_t == t[26], t[25] + 7 * nz.MIN_MS, main_t)  # przerwa 7 min: odczyt przesunięty, żaden nie brakuje
    a = pd.DataFrame({"t": main_t, "sgv": 100, "src": "dev-a"})
    b_t = np.r_[t[[8, 9, 10, 11, 18, 19, 20, 21, 22, 24]] + 60_000, t[25] + 210_000]  # minutę po siatce, plus środek przerwy 7 min
    b = pd.DataFrame({"t": b_t, "sgv": 140, "src": "dev-b"})
    d = nz.dedup_cgm(pd.concat([a, b]))
    assert sorted(d.loc[d["src"] == "dev-b", "t"].tolist()) == [t[10] + 60_000, t[20] + 60_000, t[21] + 60_000]
    assert d["main"].sum() == len(main_t)


def test_secondary_window_is_2_5_min():
    day = int(dt.datetime(2026, 2, 1, 8, 0, tzinfo=nz.TZ).timestamp() * 1000)
    a = pd.DataFrame({"t": [day, day + 30 * nz.MIN_MS, day + 35 * nz.MIN_MS], "sgv": 100, "src": "dev-a"})  # przerwa 30 min
    b = pd.DataFrame({"t": [day + 135_000, day + 30 * nz.MIN_MS - 165_000], "sgv": 120, "src": "dev-b"})  # 2,25 i 2,75 min od głównego
    d = nz.dedup_cgm(pd.concat([a, b]))
    assert d.loc[d["src"] == "dev-b", "t"].tolist() == [day + 30 * nz.MIN_MS - 165_000]


def test_dedup_empty():
    d = nz.dedup_cgm(pd.DataFrame({"t": pd.Series(dtype="int64"), "sgv": pd.Series(dtype=float), "src": pd.Series(dtype=object)}))
    assert d.empty and {"main", "day"} <= set(d.columns)
    assert nz.cadence_minutes(d).size == 0
