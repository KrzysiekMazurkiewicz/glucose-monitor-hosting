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


def test_offline_delays_only_documents_in_drawn_hours_and_rebuilds_views():
    import pandas as pd

    from ghml import offline
    from ghml.asof import CgmView, InsulinView, LoopView, TreatmentsView
    from ghml.build import Prepared

    t = T0 + np.arange(400, dtype="int64") * 30 * MIN_MS  # 200 godzin, odczyt co 30 min
    cgm = pd.DataFrame({"t": t, "sgv": np.full(t.size, 100.0), "known": t + MIN_MS, "src": "x", "src_class": "dexcom"})
    empty = pd.DataFrame()
    prep = Prepared(cgm, empty, empty, None, CgmView.from_frame(cgm), LoopView.from_frame(None), TreatmentsView.from_frame(None), {"x": "dexcom"},
                    InsulinView.from_frame(None))  # fmt: skip
    scen = {"kolekcje": ("cgm", "tr", "loop", "other"), "udzial": (0.3, 0.3), "opoznienie_min": (15, 60)}
    off, info = offline.delayed(prep, scen, seed=1)
    old, new = cgm["known"].to_numpy(), off.cgm["known"].to_numpy()
    late = new > old
    assert (new >= old).all() and late.any() and not late.all() and info["kolekcje"] == ["cgm"]
    assert (new[late] - t[late] >= 15 * MIN_MS).all() and (new[late] - t[late] <= 60 * MIN_MS).all()
    hours = t // 3_600_000
    assert set(hours[late]) & set(hours[~late]) == set()  # opóźniona cała godzina
    assert info["opoznione_dokumenty"] == int(late.sum()) and np.array_equal(off.cgm_view.known, new)  # widok po czasie zdarzenia
    assert np.array_equal(prep.cgm["known"].to_numpy(), old)  # oryginał bez zmian


def test_detector_saves_weights_and_predicts_on_extra_windows(tmp_path):
    import os
    import subprocess
    import sys
    import textwrap
    from pathlib import Path

    root = Path(__file__).parents[1]
    code = f"""
        import numpy as np, torch
        from pathlib import Path
        from ghml.models import detector as d
        rng = np.random.default_rng(0)
        N = 300
        W = rng.normal(size=(N, 48, 14)).astype(np.float32)
        W2 = W + 0.5
        np.save("{tmp_path}/w.npy", W); np.save("{tmp_path}/w2.npy", W2)
        per = [["p0", 0, 0, 0]]
        arr = {{"Yr": rng.normal(scale=.3, size=(N, 2)).astype(np.float32), "Mr": np.ones((N, 2), np.float32), "Yc": rng.integers(0, 5, N),
               "Mc": np.ones(N, np.float32), "train_masks": np.array([np.arange(N) < 200]), "val_masks": np.array([np.arange(N) >= 200]),
               "full_masks": np.array([np.arange(N) < 250]), "pred_masks": np.array([np.arange(N) >= 250])}}
        job = {{"urzadzenie": "cpu", "watki": 1, "wyjscie": "{tmp_path}/out", "okna": "{tmp_path}/w.npy", "skala_cgm": 50.0, "okresy": per,
               "zadania": [{{"okres": 0, "ziarno": 0, "tryb": "douczona", "epoki": 2}}], "okna_dodatkowe": {{"x": "{tmp_path}/w2.npy"}},
               "zapisz_wagi": True, "konfiguracja": {{"c": 32, "dil": [1, 2, 4, 8, 16]}}}}
        assert d.run_tasks(arr, job, log=lambda m: None) == 1
        z = np.load("{tmp_path}/out/douczona-p0-0.npz")
        cfg = dict(d.CFG, c=32, dil=(1, 2, 4, 8, 16))
        m = d.Detector(14, cfg["c"], cfg["dil"], cfg["k"], cfg["drop"], cfg["hidden"])
        m.load_state_dict(torch.load("{tmp_path}/out/douczona-p0-0.pt", weights_only=True))
        pm = np.arange(250, N)
        data = d.Data(W, arr["Yr"], arr["Mr"], arr["Yc"], arr["Mc"], "cpu")
        assert np.allclose(d.predict(m, data, pm), z["pred"], atol=1e-6)
        assert np.allclose(d.predict_array(m, W2, pm, "cpu"), z["pred_x"], atol=1e-6) and not np.allclose(z["pred_x"], z["pred"])
        print("ok")
    """
    env = {**os.environ, "PYTHONPATH": str(root), "GHML_URZADZENIE": "cpu"}
    r = subprocess.run([sys.executable, "-c", textwrap.dedent(code)], cwd=root, capture_output=True, text=True, timeout=600, env=env)
    assert r.returncode == 0 and r.stdout.strip().endswith("ok"), r.stderr[-3000:]
