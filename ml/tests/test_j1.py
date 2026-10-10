"""Etap J1 (TRENING.md 11): reguły syntetycznego `known_at` do kontroli J0.3 i tabela opóźnień odczytów. Tylko dane syntetyczne."""

import datetime as dt

import numpy as np
import pandas as pd

from ghml.build import policy_from
from ghml.j1 import delay_table, synthetic_known_at
from ghml.normalize import MIN_MS, TZ

REF = {"opoznienie_ms": {"entries": 198_000, "treatments": 224_000, "devicestatus": 182_000}, "percentyl": 95}


def test_synthetic_known_at_applies_reference_delays_to_every_document():
    pol = policy_from(synthetic_known_at(REF))
    t = int(dt.datetime(2026, 1, 5, 12, 0, tzinfo=TZ).timestamp() * 1000)
    for coll, delay in REF["opoznienie_ms"].items():
        for raw in (t + 5_000, t + 3 * 3_600_000):  # na żywo albo z dużym opóźnieniem: zawsze czas zdarzenia + p95 osoby odniesienia
            k, synthetic = pol.resolve(coll, t, raw)
            assert synthetic and k == t + delay


def test_delay_table_shares_above_15_minutes():
    t0 = int(dt.datetime(2026, 2, 1, 8, 0, tzinfo=TZ).timestamp() * 1000)
    t = t0 + np.arange(10) * 5 * MIN_MS
    lag = np.array([0.5, 0.5, 1, 1, 2, 2, 16, 20, 30, 0.2]) * MIN_MS
    rows = delay_table(pd.DataFrame({"t": t, "known_raw": (t + lag).astype("int64")}))
    feb = rows[0]
    assert feb["miesiac"] == "2026-02" and feb["odczyty"] == 10 and abs(feb["ponad_15_min"] - 0.3) < 1e-12
    assert rows[-1]["miesiac"] == "razem" and rows[-1]["odczyty"] == 10
