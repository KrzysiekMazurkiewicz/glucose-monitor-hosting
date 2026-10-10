"""Testy kodu etapu 2: wektorowa klasyfikacja włączeń i wyprzedzenie zgodne z alerts_sim (test 6 z PLAN 9), reguła progu
(2.6), werdykt (3.3), krzywe przy budżecie z bootstrapem blokowym (curves.py) i powtarzalność TCN."""

import numpy as np
import pandas as pd
import pytest

from ghml import alerts_sim as asim
from ghml import curves as cv
from ghml import evaluate as ev
from ghml.labels import find_episodes
from ghml.normalize import TZ

MIN = 60_000
T0 = 1_762_000_200_000 - 1_762_000_200_000 % 300_000


def synth_ctx(seed: int = 1, days: int = 6) -> ev.EvalCtx:
    """Odczyty co 5 min na siatce: fala dobowa, szum, zejścia poniżej 70 (epizody), do 75 („prawie”) i do 88 z szybkim
    wzrostem (8a), interwencje, bolusy i wpisy węglowodanów w losowych chwilach."""
    rng = np.random.default_rng(seed)
    n = days * 288
    g = T0 + np.arange(n, dtype="int64") * 300_000
    v = 140 + 35 * np.sin(np.arange(n) / 288 * 2 * np.pi) + rng.normal(0, 5, n)
    for k in rng.choice(np.arange(30, n - 40, 25), 16, replace=False):
        depth = rng.choice([55.0, 62.0, 75.0, 88.0])
        v[k:k + 8] = np.linspace(v[k], depth, 8)
        v[k + 8:k + 14] = depth
        steps = 4 if depth == 88.0 else 7  # 88: wzrost ≥ 2 mg/dL/min przez 15 min bez wpisu („prawdopodobnie leczony”, 8a)
        v[k + 14:k + 14 + steps] = np.linspace(depth, 130, steps)
    v = np.round(np.clip(v, 40, 400))
    lt = pd.to_datetime(g, unit="ms", utc=True).tz_convert(TZ)
    night = np.asarray((lt.hour >= 22) | (lt.hour < 7))
    eps = find_episodes(g, v, threshold=70)
    eps2 = find_episodes(g, v, threshold=54)
    iv = np.sort(rng.choice(g, 25, replace=False) + rng.integers(0, 300_000, 25))
    ins = np.sort(rng.choice(g, 40, replace=False))
    carbs = np.sort(rng.choice(g, 20, replace=False))
    unknown = rng.random(n) < 0.02
    return ev.EvalCtx(t=g, night=night, has_data=np.ones(n, dtype=bool), sensor=np.full(n, "dexcom-g6", dtype=object), unknown=unknown,
                      cgm_t=g, cgm_v=v.astype(float), eps=eps, eps2=eps2, interventions=iv, insulin_t=ins, carbs_t=carbs,
                      b0_on=np.zeros(n, dtype=bool), b0_onsets=[])  # fmt: skip


CTX = synth_ctx()


def test_synthetic_scenario_has_every_class():
    cls = CTX.classify(np.arange(CTX.t.size), ev.V8A)
    assert len(CTX.eps) >= 5
    assert {"trafny", "spozniony", "prawie", "zapobiezony", "prawdopodobnie_leczony", "falszywy", "nieznany", "w_epizodzie"} <= set(cls)


@pytest.mark.parametrize("v", [ev.MAIN, ev.V8A, ev.V8B], ids=lambda v: v.name)
def test_vectorized_classify_equals_alerts_sim(v):
    idx = np.arange(0, CTX.t.size, 3)
    got = CTX.classify(idx, v)
    unknown_at = lambda t: bool(CTX.unknown[np.searchsorted(CTX.t, t)])  # noqa: E731
    want = [asim.classify(int(CTX.t[i]), CTX.eps, CTX.interventions, CTX.cgm_t, CTX.cgm_v, unknown_at, near=v.near, treated_class=v.treated,
                          insulin_t=CTX.insulin_t, carbs_t=CTX.carbs_t) for i in idx]  # fmt: skip
    assert list(got) == want


def test_episode_leads_equal_alerts_sim():
    rng = np.random.default_rng(5)
    on = np.zeros(CTX.t.size, dtype=bool)
    for k in rng.choice(CTX.t.size - 20, 60, replace=False):
        on[k:k + rng.integers(1, 12)] = True
    got = ev.episode_leads(CTX, CTX.eps, on, with_b0=False)
    st, en = ev.onsets(on)
    alarms = [asim.Alarm(int(CTX.t[a]), int(CTX.t[b - 1]) + ev.GRID_MS) for a, b in zip(st, en)]
    want = [asim.episode_lead_ms(e, alarms, CTX.interventions) for e in CTX.eps]
    assert got.tolist() == want
    assert (got > 0).any() and (got == 0).any()


def test_episode_lead_stops_at_first_intervention():
    e = CTX.eps[0]
    i0 = np.searchsorted(CTX.t, e.start_ms - 40 * MIN)
    on = np.zeros(CTX.t.size, dtype=bool)
    on[i0:i0 + 3] = True  # alarm od 40 do 30 min przed początkiem
    ctx = synth_ctx()
    ctx.interventions = np.array([], dtype="int64")
    assert ev.episode_leads(ctx, [e], on, with_b0=False)[0] == e.start_ms - int(ctx.t[i0])
    ctx.interventions = np.array([e.start_ms - 42 * MIN], dtype="int64")  # interwencja przed alarmem: nie ma czego ostrzegać
    assert ev.episode_leads(ctx, [e], on, with_b0=False)[0] == 0


def test_threshold_rule_takes_most_sensitive_threshold_within_budget():
    score = -CTX.cgm_v
    cal = np.ones(CTX.t.size, dtype=bool)
    cand = -np.arange(120, 59, -1.0)
    th_d, th_n, info = ev.threshold_rule(CTX, score, cal, cand, ev.MAIN, budget_day=1.0, budget_night=2.0)
    rates = {th: ev.false_rates(CTX, ev.alarm_mask(score, th, th, CTX.night), cal, ev.MAIN)[:2] for th in np.sort(cand)}
    assert th_d == min(th for th, (fd, _) in rates.items() if fd <= 1.0)
    assert th_n == min(th for th, (_, fn) in rates.items() if fn <= 2.0)
    assert not info["poza_budzetem_dzien"] and not info["poza_budzetem_noc"]
    th_d, th_n, info = ev.threshold_rule(CTX, score, cal, cand, ev.MAIN, budget_day=-1.0, budget_night=-1.0)
    assert info["poza_budzetem_dzien"] and info["poza_budzetem_noc"] and th_d == th_n == cand.max()


@pytest.mark.parametrize("est,lo,hi,cost_ok,want", [
    (6.0, 1.0, 11.0, True, "przewaga"), (6.0, 1.0, 11.0, False, "nierozstrzygnięte"), (4.0, 0.5, 8.0, True, "nierozstrzygnięte"),
    (1.0, -2.0, 4.9, True, "brak istotnej przewagi"), (-3.0, -6.0, 0.0, True, "brak istotnej przewagi"),
])  # fmt: skip
def test_verdict_rule(est, lo, hi, cost_ok, want):
    assert ev.verdict(est, lo, hi, cost_ok, 5.0) == want


def test_envelope_is_best_point_within_budget():
    x = np.array([[3.0, 2.0, 1.0, 0.5, np.nan]])
    y = np.array([[0.9, 0.8, 0.5, 0.6, 1.0]])
    got = cv._envelope_rows(x, y, np.array([0.4, 0.5, 1.0, 2.5, 10.0]))[0]
    assert np.isnan(got[0]) and got[1:].tolist() == [0.6, 0.6, 0.8, 0.9]


def test_bootstrap_weights_and_rates():
    w = cv.weights(7, 50, seed=3)
    assert w.shape == (51, 7) and (w[0] == 1).all() and (w.sum(axis=1) == 7).all()
    fr = cv.Frame(np.zeros(1, dtype="int64"), hd=np.full(7, 15.0), hn=np.full(7, 9.0), ep_block=np.zeros(0, dtype="int64"),
                  ep_night=np.zeros(0, dtype=bool), nd=np.array([2, 0, 1, 1, 0, 0, 2]), nn=np.array([1, 1, 0, 0, 0, 1, 0]))  # fmt: skip
    d = cv.Decomp(fd=np.array([[1, 0, 2, 0, 0, 1, 0.0]]), fn=np.array([[0, 1, 0, 0, 0, 0, 0.0]]), wd=np.array([[1, 0, 1, 0, 0, 0, 2.0]]),
                  wn=np.array([[1, 0, 0, 0, 0, 1, 0.0]]))  # fmt: skip
    r = cv.rates(fr, d, w)
    assert r["x_dzien"][0, 0] == pytest.approx(4 / 7) and r["x_noc"][0, 0] == pytest.approx(1 / 7)
    assert r["y_dzien"][0, 0] == pytest.approx(4 / 6) and r["y_noc"][0, 0] == pytest.approx(2 / 3)
    c = cv.ci(r["y_dzien"][:, 0])
    assert c["est"] == pytest.approx(4 / 6) and c["lo"] <= c["est"] <= c["hi"]


def test_decompose_with_fixed_threshold_matches_direct_counts():
    month = pd.to_datetime(CTX.t, unit="ms", utc=True).tz_convert(TZ).strftime("%Y-%m").to_numpy()
    folds = sorted(set(month))
    lt = pd.to_datetime([e.start_ms for e in CTX.eps], unit="ms", utc=True).tz_convert(TZ)
    epf = pd.DataFrame({"k": range(len(CTX.eps)), "start": [e.start_ms for e in CTX.eps], "fald": lt.strftime("%Y-%m"),
                        "noc": (lt.hour >= 22) | (lt.hour < 7)})  # fmt: skip
    fr = cv.frame(CTX, epf, folds, month)
    score = -CTX.cgm_v
    r = cv.rates(fr, cv.decompose(CTX, fr, score, folds, month, epf, thresholds=[-85.0]), np.ones((1, fr.n_blocks)))
    on = ev.alarm_mask(score, -85.0, -85.0, CTX.night)
    fd = fn = 0
    for f in folds:  # włączenia liczone w obrębie miesiąca fałdu, jak w run_policy
        fd_f, fn_f, _ = ev.false_rates(CTX, on, month == f, ev.MAIN)
        h = (month == f)
        fd += fd_f * (CTX.has_data & h & ~CTX.night).sum() * 5 / 60 / ev.DAY_H
        fn += fn_f * (CTX.has_data & h & CTX.night).sum() * 5 / 60 / ev.NIGHT_H_WEEK
    days = (CTX.has_data & ~CTX.night).sum() * 5 / 60 / ev.DAY_H
    nights = (CTX.has_data & CTX.night).sum() * 5 / 60 / cv.NIGHT_H
    assert r["x_dzien"][0, 0] == pytest.approx(fd / days) and r["x_noc"][0, 0] == pytest.approx(fn / nights)
    warned = ev.episode_leads(CTX, CTX.eps, on) > 0
    nm = epf["noc"].to_numpy()
    assert r["y_dzien"][0, 0] == pytest.approx(warned[~nm].mean()) and r["y_noc"][0, 0] == pytest.approx(warned[nm].mean())


TCN_CHECK = """
import numpy as np
from ghml.models import tcn
rng = np.random.default_rng(0)
seq = rng.normal(size=(400, 8, 24)).astype(np.float32)
seq[:, 1] = 0
x = tcn.prepare_input(seq, rng.normal(size=(400, 3)))
y = (seq[:, 0, -1:] * 3 + rng.normal(size=(400, 3))).astype(np.float32)
y[::7, 2] = np.nan
a = tcn.fit_predict(x[:340], y[:340], x[340:], y[340:], x[:50], epochs=2)
b = tcn.fit_predict(x[:340], y[:340], x[340:], y[340:], x[:50], epochs=2)
c = tcn.fit_predict(x[:340], y[:340], x[340:], y[340:], x[:5], epochs=2)
assert a.shape == (50, 3) and np.isfinite(a).all() and np.array_equal(a, b) and np.allclose(a[:5], c, atol=1e-5)
print("ok")
"""


def _run_isolated(code: str):
    import subprocess
    import sys
    from pathlib import Path

    return subprocess.run([sys.executable, "-c", code], cwd=Path(__file__).parents[1], capture_output=True, text=True, timeout=600)


def test_tcn_is_repeatable_and_batch_independent():
    """W osobnym procesie, jak w torze 1 (torch i LightGBM nie mogą być w jednym procesie)."""
    r = _run_isolated(TCN_CHECK)
    assert r.returncode == 0 and r.stdout.strip() == "ok", (r.returncode, r.stderr[-800:])


def test_track1_and_report_do_not_load_torch():
    r = _run_isolated("import sys, ghml.track1, ghml.report, ghml.night\nprint('torch' in sys.modules, 'lightgbm' in sys.modules)")
    assert r.returncode == 0 and r.stdout.split() == ["False", "True"], (r.stdout, r.stderr[-500:])


def test_curve_never_uses_always_on_threshold():
    """Wynik z masą w zerze (jak B4-wierny, B6): kwantyl wypada na zerze, ale próg krzywej musi być powyżej minimum."""
    month = pd.to_datetime(CTX.t, unit="ms", utc=True).tz_convert(TZ).strftime("%Y-%m").to_numpy()
    folds = sorted(set(month))
    lt = pd.to_datetime([e.start_ms for e in CTX.eps], unit="ms", utc=True).tz_convert(TZ)
    epf = pd.DataFrame({"k": range(len(CTX.eps)), "start": [e.start_ms for e in CTX.eps], "fald": lt.strftime("%Y-%m"),
                        "noc": (lt.hour >= 22) | (lt.hour < 7)})  # fmt: skip
    fr = cv.frame(CTX, epf, folds, month)
    score = np.where(CTX.cgm_v < 80, 1.0, 0.0)
    q = cv.decompose(CTX, fr, score, folds, month, epf, levels=[0.1, 0.5])
    fixed = cv.decompose(CTX, fr, score, folds, month, epf, thresholds=[1.0])
    for name in ("fd", "fn", "wd", "wn"):
        assert (getattr(q, name) == getattr(fixed, name)[0]).all()


def test_ci_needs_value_in_most_resamples():
    a = np.r_[0.4, np.full(80, np.nan), np.linspace(0.3, 0.5, 20)]
    assert np.isnan(cv.ci(a)["lo"]) and cv.ci(a)["poza_zakresem"] == pytest.approx(0.8)
    b = np.r_[np.nan, np.linspace(0.3, 0.5, 100)]
    assert np.isnan(cv.ci(b)["lo"])
    c = np.r_[0.4, np.linspace(0.3, 0.5, 100)]
    assert 0.3 <= cv.ci(c)["lo"] < 0.4 < cv.ci(c)["hi"] <= 0.5


def _owner_reference(ctx, score, th, cgm_now, h_ms):
    """Wolna kopia logiki `alarm_events` z metrics.py właściciela (pętle, bez numpy), na naszej siatce i epizodach."""
    al = [i for i in range(ctx.t.size) if np.isfinite(score[i]) and score[i] >= th and np.isfinite(cgm_now[i]) and cgm_now[i] >= 70]
    ons, last = [], None
    for i in al:
        if last is None or ctx.t[i] - ctx.t[last] > 30 * MIN:
            ons.append(i)
        last = i
    fa = [not (ctx.cgm_v[(ctx.cgm_t >= ctx.t[o] + 5 * MIN) & (ctx.cgm_t <= ctx.t[o] + h_ms)] < 70).any() for o in ons]
    at = ctx.t[al] if al else np.zeros(0, dtype="int64")
    leads = []
    for e in ctx.eps:
        w = at[(at >= e.start_ms - h_ms) & (at < e.start_ms)]
        leads.append((e.start_ms - w[0]) / MIN if w.size else np.nan)
    return ons, fa, leads


@pytest.mark.parametrize("h_min", [30, 60])
def test_owner_definitions_match_reference(h_min):
    from ghml import owner_eval as oe

    rng = np.random.default_rng(11)
    score = -CTX.cgm_v + rng.normal(0, 8, CTX.t.size)
    cgm_now = CTX.cgm_v.copy()
    cgm_now[rng.random(CTX.t.size) < 0.03] = np.nan
    th = np.quantile(score, 0.9)
    ons, fa, leads = _owner_reference(CTX, score, th, cgm_now, h_min * MIN)
    slots = oe.alarm_slots(score, th, cgm_now)
    got_on = oe.onsets(slots)
    assert got_on.tolist() == ons
    assert oe.false_flags(CTX, got_on, h_min * MIN).tolist() == fa
    got_leads = oe.detections(CTX, slots, np.array([e.start_ms for e in CTX.eps], dtype="int64"), h_min * MIN)
    assert np.allclose(got_leads, leads, equal_nan=True)
    assert np.isfinite(got_leads).any() and (np.array(fa)).any() and not np.array(fa).all()


def _table(fd, fn, hd=15.0, hn=9.0):
    from ghml import thresholds as thr

    fd, fn = np.asarray(fd, dtype=float), np.asarray(fn, dtype=float)
    nd = fd.shape[1]
    dates = np.array([pd.Timestamp("2026-05-01").date() + pd.Timedelta(days=i) for i in range(nd)])
    return thr.DailyTable(dates, np.arange(nd), np.arange(fd.shape[0], dtype=float), fd, fn, np.full(nd, hd), np.full(nd, hn), np.ones(nd, dtype=bool))


def test_threshold_pick_is_most_sensitive_within_budget():
    from ghml import thresholds as thr

    # kandydaci 0, 1, 2, 3 (rosnąco = coraz mniej alarmów); 4 dni po 15 h dnia i 9 h nocy
    tab = _table(fd=[[3, 3, 3, 3], [2, 1, 1, 0], [1, 1, 0, 0], [0, 0, 0, 0]], fn=[[1, 1, 1, 1], [1, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]])
    sel = np.arange(4)
    th_d, th_n, out_d, out_n = thr._pick(tab, sel, budget_day=1.0, budget_night=2.0)
    assert (th_d, out_d) == (1.0, False)  # 4 fałszywe w 4 dni = 1 na dobę
    assert (th_n, out_n) == (1.0, False)  # kandydat 0: 4 na 4 noce = 7 na tydzień > 2; kandydat 1: 1,75 na tydzień
    th_d, th_n, out_d, out_n = thr._pick(tab, sel, budget_day=-1.0, budget_night=-1.0)
    assert (th_d, th_n, out_d, out_n) == (3.0, 3.0, True, True)  # nic w budżecie: najwyższy kandydat i znacznik


def test_threshold_rules_use_only_earlier_days_and_take_higher_of_two():
    from ghml import thresholds as thr

    # 60 dni: maj (31) i czerwiec (29 z 30); kandydat 0 ma 2 fałszywe na dobę w maju, 0 w czerwcu
    fd = np.zeros((3, 60))
    fd[0, :31] = 2
    fd[1, :31] = 1
    tab = _table(fd=fd, fn=np.zeros((3, 60)))
    june = thr.fold_dates(tab, "2026-06")
    daily = thr.thresholds(tab, "codziennie", ["2026-06"], {}, 1.0, 2.0)["2026-06"][0]
    assert daily[june[0]] == 1.0  # 30 dni wstecz to sam maj: kandydat 1 (1 na dobę) mieści się w budżecie
    assert daily[june[-1]] == 0.0  # pod koniec czerwca okno ma już prawie same dni czerwca
    assert np.isnan(daily[:31]).all()
    fd2 = np.zeros((3, 60))
    fd2[0, :31], fd2[1, :31] = 2, 2  # maj: w budżecie dopiero kandydat 2
    fd2[0, 31:45] = 2  # pierwsza połowa czerwca: kandydat 0 poza budżetem, kandydat 1 w budżecie
    tab2 = _table(fd=fd2, fn=np.zeros((3, 60)))
    prev = {"2026-07": ["2026-05", "2026-06"]}
    tab2 = thr.DailyTable(*[getattr(tab2, f) for f in ("dates", "date_idx", "cands", "fd", "fn", "hd", "hn", "oos")])
    tab2.dates = np.array([pd.Timestamp("2026-05-01").date() + pd.Timedelta(days=i) for i in range(60)] + [pd.Timestamp("2026-07-01").date()])
    tab2.fd = np.c_[tab2.fd, np.zeros(3)]
    tab2.fn = np.c_[tab2.fn, np.zeros(3)]
    tab2.hd, tab2.hn, tab2.oos = np.r_[tab2.hd, 15.0], np.r_[tab2.hn, 9.0], np.r_[tab2.oos, True]
    th = thr.thresholds(tab2, "wyzszy_z_dwoch", ["2026-07"], prev, 1.0, 2.0)["2026-07"][0]
    assert th[-1] == 2.0  # maj wymaga kandydata 2, czerwiec kandydata 1: bierzemy wyższy
    assert thr.previous_months([], ["2025-11", "2025-12", "2026-03"], "2025-10") == {"2025-11": ["2025-10"], "2025-12": ["2025-10", "2025-11"], "2026-03": ["2025-11", "2025-12"]}


def test_grid_threshold_before_and_after_fold():
    from ghml import thresholds as thr

    tab = _table(fd=np.zeros((2, 5)), fn=np.zeros((2, 5)))
    thd = np.array([np.nan, 1.0, 2.0, np.nan, np.nan])
    thn = np.array([np.nan, 5.0, 6.0, np.nan, np.nan])
    night = np.array([False, True, False, True, False])
    g = thr.grid_threshold(tab, (thd, thn), night)
    assert g.tolist() == [1.0, 5.0, 2.0, np.inf, np.inf]


TCN_V2_CHECK = """
import numpy as np, torch
from ghml.models import tcn_v2
m = tcn_v2.TCNv2(22)
assert sum(p.numel() for p in m.parameters()) == 38788  # tyle co sieć właściciela (39 tys. parametrów)
rng = np.random.default_rng(0)
N = 900
X = rng.normal(size=(N, 22)).astype(np.float32)
Y = np.c_[rng.normal(size=(N, 2)), rng.random((N, 2)) < 0.2].astype(np.float32)
M = np.ones((N, 4), dtype=np.float32)
t = np.arange(N, dtype="int64") * 300_000
per = [("a", int(t[600]), int(t[600]), int(t[N - 1]) + 1)]
trm = np.zeros((1, N), bool); trm[0, :500] = True
vam = np.zeros((1, N), bool); vam[0, 510:600] = True
cfg = dict(tcn_v2.CFG, epochs=2)
devs = ["cpu"] + (["mps"] if torch.backends.mps.is_available() else [])
for d in devs:
    a = tcn_v2.fold_outputs(X, Y, M, t, np.ones(N, bool), trm, vam, per, device=d, seeds=(0,), cfg=cfg, log=lambda m: None)
    b = tcn_v2.fold_outputs(X, Y, M, t, np.ones(N, bool), trm, vam, per, device=d, seeds=(0,), cfg=cfg, log=lambda m: None)
    assert np.array_equal(a, b, equal_nan=True), d
    assert np.isnan(a[:600]).all() and np.isfinite(a[600:]).all()
print("ok", len(devs))
"""


def test_tcn_v2_matches_owner_size_and_is_repeatable():
    r = _run_isolated(TCN_V2_CHECK)
    assert r.returncode == 0 and r.stdout.startswith("ok"), (r.returncode, r.stderr[-800:])


def test_network_validation_is_21_days_with_data_before_the_fold():
    """Walidacja wewnętrzna sieci (PLAN 13.3, Split v4): ostatnie 21 dni z danymi przed fałdem, 1 dzień przerwy po obu stronach,
    dni bez danych się nie liczą; uczenie kończy się przed nią."""
    import datetime as dt

    from ghml.splits import Split
    from ghml.track1 import inner_masks, periods

    split = Split(dev=("2025-08", "2025-12"), folds_tune=("2025-11",), folds_clean=("2025-12",))
    t = np.arange(int(dt.datetime(2025, 8, 1, tzinfo=TZ).timestamp() * 1000), int(dt.datetime(2026, 1, 1, tzinfo=TZ).timestamp() * 1000), 300_000, dtype="int64")
    days = pd.to_datetime(t, unit="ms", utc=True).tz_convert(TZ).date
    cgm = np.where((days >= dt.date(2025, 10, 15)) & (days <= dt.date(2025, 10, 19)), np.nan, 120.0)  # 5 dni bez danych w październiku
    ds = pd.DataFrame({"t": t, "cgm": cgm})
    per = periods(split, inner="2025-10")
    tr, va = inner_masks(split, ds, per)
    assert tr.shape == va.shape == (len(per), t.size)
    nov = [i for i, p in enumerate(per) if p[0] == "2025-11"][0]
    vdays = sorted(set(days[va[nov]]))
    assert len(vdays) == 21 and vdays[-1] == dt.date(2025, 10, 30)  # 31.10 to przerwa przed fałdem listopadowym
    assert not any(dt.date(2025, 10, 15) <= d <= dt.date(2025, 10, 19) for d in vdays)  # dni bez danych pominięte
    assert max(days[tr[nov]]) < vdays[0] - dt.timedelta(days=1)  # dzień przerwy między uczeniem a walidacją
    assert not (tr[nov] & va[nov]).any()
