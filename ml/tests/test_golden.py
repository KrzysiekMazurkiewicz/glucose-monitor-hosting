"""Test 3 z PLAN 9: porty w Pythonie dają to samo co oryginały uruchomione w node.

Wzorce (tests/golden/*_golden.json) powstają skryptem tests/golden/generate.sh z oryginalnego `evaluateRule` (alerts.ts),
z prawdziwej maszyny epizodów `evaluateAlerts` w harnessie testów backendu i z ar2.js + bgnow.js Nightscouta 15.0.8.
Po zmianie alerts.ts albo scenariuszy trzeba wzorce odświeżyć (generate.sh) i ten test pokaże różnice.
"""

import json
import math
from pathlib import Path

import numpy as np
import pytest

from ghml import baselines as bl

G = Path(__file__).parent / "golden"
SCEN = json.loads((G / "scenarios.json").read_text())


def verdict_to_js(v: tuple) -> dict:
    return {"state": "on", "value": v[1]} if v[0] == "on" else {"state": v[0]}


@pytest.mark.parametrize("i", range(len(SCEN["rules"])))
def test_evaluate_rule_matches_alerts_ts(i):
    c = SCEN["rules"][i]
    expected = json.loads((G / "rules_golden.json").read_text())[i]
    got = bl.evaluate_rule(c["rule"], c["threshold"], [tuple(r) for r in c["readings"]], c["now"], loop_at=c.get("loop_at"), last_reading_at=c.get("last_reading_at"))
    exp = {k: v for k, v in expected.items() if k in ("state", "value")}
    assert verdict_to_js(got) == exp, c


def b0_log(res: bl.B0Result) -> list:
    """Wiersze jak alert_log: alarmy (reguła, czas, wartość) i „koniec alarmu” po epizodzie, w którym coś wysłano."""
    rows = [[r, None, t, v] for r, t, v, _rep in res.notifications]
    sent_since = {(r, s) for r, s, _e in res.episodes}
    for rule, since, end in res.episodes:
        if end is not None and any(n[0] == rule and since <= n[1] <= end for n in res.notifications) and (rule, since) in sent_since:
            rows.append(["resolved", rule, end, None])
    return sorted(rows, key=lambda r: (r[2], r[0] == "resolved", r[0]))


@pytest.mark.parametrize("i", range(len(SCEN["machine"])))
def test_episode_machine_matches_evaluate_alerts(i):
    c = SCEN["machine"][i]
    expected = json.loads((G / "machine_golden.json").read_text())[i]
    assert expected["name"] == c["name"]
    r = np.array(c["readings"], dtype="int64")
    res = bl.simulate_b0(r[:, 0], r[:, 1], r[:, 2], c["start"], c["end"], rules=c["rules"])
    exp = sorted(([row[0], row[1], row[2], None if row[0] == "resolved" else row[3]] for row in expected["log"]), key=lambda x: (x[2], x[0] == "resolved", x[0]))
    assert b0_log(res) == exp


@pytest.mark.parametrize("i", range(len(SCEN["ar2"])))
def test_ar2_matches_nightscout(i):
    c = SCEN["ar2"][i]
    e = json.loads((G / "ar2_golden.json").read_text())[i]
    got = bl.ar2([tuple(s) for s in c["sgvs"]], c["now"], bg_target_bottom=c.get("bgTargetBottom", 80), bg_target_top=c.get("bgTargetTop", 180))
    assert [list(p) for p in got.predicted] == e["predicted"]
    assert math.isclose(got.avg_loss, e["avgLoss"], rel_tol=1e-12, abs_tol=1e-15)
    assert (got.level, got.event, got.notify) == (e["level"], e["event"], e["notify"])


@pytest.mark.parametrize("i", range(len(SCEN["machine"])))
def test_fast_b0_equals_golden_tested_machine(i):
    c = SCEN["machine"][i]
    r = np.array(c["readings"], dtype="int64")
    slow = bl.simulate_b0(r[:, 0], r[:, 1], r[:, 2], c["start"], c["end"], rules=c["rules"])
    fast = bl.simulate_b0_fast(r[:, 0], r[:, 1], r[:, 2], c["start"], c["end"], rules=c["rules"])
    if c["name"] == "odczyt_z_przyszlosci":
        pytest.skip("odczyt z datą w przyszłości: szybka wersja widzi go dopiero od jego czasu (known_at ≥ czas zdarzenia)")
    assert slow.notifications == fast.notifications and sorted(slow.episodes) == sorted(fast.episodes)


def test_fast_b0_random_sequences():
    rng = np.random.default_rng(3)
    for _ in range(30):
        n = 80
        t = np.cumsum(rng.integers(4, 7, n)) * 60_000 + 1_760_000_000_000
        v = np.clip(110 + np.cumsum(rng.normal(0, 6, n)), 40, 250)
        known = t + rng.integers(0, 400_000, n)
        a = bl.simulate_b0(t, v, known, int(t[0]), int(t[-1]) + 1_800_000)
        b = bl.simulate_b0_fast(t, v, known, int(t[0]), int(t[-1]) + 1_800_000)
        assert a.notifications == b.notifications and sorted(a.episodes) == sorted(b.episodes)
