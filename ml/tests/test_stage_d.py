"""Etap D (TRENING.md 5.2, 5.3, 6.1, 6.2, 7 D): składnik A i klasyfikator odniesienia (LightGBM), detektor TCN (osobny
proces, bo torch i LightGBM nie mogą działać w jednym procesie), mapa Platta, maski okresów, E*/N*, OOF i miary gęste.
Tylko dane syntetyczne."""

import datetime as dt
import json
import os
import subprocess
import sys
import textwrap
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.metrics import average_precision_score

from ghml import stage_d as sd
from ghml import track1 as t1
from ghml.models import forecast, platt
from ghml.normalize import TZ
from ghml.splits import Split, load_config

ROOT = Path(__file__).parents[1]


def _isolated(code: str, timeout: int = 900) -> subprocess.CompletedProcess:
    env = {**os.environ, "PYTHONPATH": str(ROOT), "GHML_URZADZENIE": "cpu"}
    return subprocess.run([sys.executable, "-c", textwrap.dedent(code)], cwd=ROOT, capture_output=True, text=True, timeout=timeout, env=env)


# --- detektor (osobne procesy) ----------------------------------------------------------------------------------------

def test_detector_is_the_full_causal_tcn_restricted_to_needed_positions():
    """Liczenie tylko pozycji potrzebnych ostatniemu krokowi daje tę samą funkcję co pełny splot Conv1d na 48 krokach
    (także gdy pole widzenia przekracza okno), przy tej samej liczbie parametrów; 40–100 tys. parametrów (TRENING.md 6.2)."""
    r = _isolated("""
        import torch
        from torch import nn
        from torch.nn import functional as F
        from ghml.models import detector as d

        class Full(nn.Module):
            def __init__(self, c_in, dil):
                super().__init__()
                self.pads = [2 * x for x in dil]
                self.blocks = nn.ModuleList()
                ch = c_in
                for x in dil:
                    self.blocks.append(nn.ModuleDict({"conv": nn.Conv1d(ch, 64, 3, dilation=x), "res": nn.Conv1d(ch, 64, 1)}))
                    ch = 64
                self.reg = nn.Sequential(nn.Linear(64, 64), nn.ReLU(), nn.Linear(64, 2))
                self.cls = nn.Sequential(nn.Linear(64, 64), nn.ReLU(), nn.Linear(64, 5))
            def forward(self, x):
                h = x.transpose(1, 2)
                for b, pad in zip(self.blocks, self.pads):
                    h = torch.relu(b["conv"](F.pad(h, (pad, 0)))) + b["res"](h)
                return self.reg(h[:, :, -1]), self.cls(h[:, :, -1])

        torch.manual_seed(0)
        x = torch.randn(64, 48, 14)
        for dil in ((1, 2, 4, 8), (1, 2, 4, 8, 16)):
            f, p = Full(14, dil).eval(), d.Detector(14, dil=dil).eval()
            with torch.no_grad():
                for i, blk in enumerate(f.blocks):
                    w = blk["conv"].weight
                    p.conv[i].weight.copy_(w.permute(0, 2, 1).reshape(64, -1)); p.conv[i].bias.copy_(blk["conv"].bias)
                    p.res[i].weight.copy_(blk["res"].weight[:, :, 0]); p.res[i].bias.copy_(blk["res"].bias)
                p.reg.load_state_dict(f.reg.state_dict()); p.cls.load_state_dict(f.cls.state_dict())
                a, b = f(x), p(x)
            assert sum(t.numel() for t in f.parameters()) == sum(t.numel() for t in p.parameters())
            assert max(float((a[0] - b[0]).abs().max()), float((a[1] - b[1]).abs().max())) < 1e-5, dil
        assert 40_000 <= d.n_params() <= 100_000 and d.receptive_field() == 31
        print("ok")
    """)
    assert r.returncode == 0 and r.stdout.strip().endswith("ok"), r.stderr[-3000:]


def test_detector_schedule_augmentation_masks_and_repeatability():
    r = _isolated("""
        import numpy as np, torch
        from ghml.models import detector as d
        cfg = d.CFG
        # harmonogram: rozgrzewka do lr w pierwszej epoce, potem cosinus do lr/20
        spe, ep = 10, 5
        lrs = [d.lr_at(s, spe, ep, cfg) for s in range(spe * ep)]
        assert abs(lrs[spe - 1] - cfg["lr"]) < 1e-12 and lrs[0] < cfg["lr"]
        assert all(b <= a + 1e-15 for a, b in zip(lrs[spe:], lrs[spe + 1:]))
        assert abs(lrs[-1] - cfg["lr"] / 20) < 2e-5
        # augmentacja: ukrycie grupy = kanały 0 i flaga 1; szum tylko przy odczycie
        x = torch.ones(4, 48, 14)
        x[1, :, d.I_NO_CGM] = 1.0
        x[0, :, d.I_NO_CGM] = 0.0
        x[1, :, d.I_CGM] = 0.0
        noise = torch.full((4, 48), 0.5)
        hide = torch.tensor([[True, False], [False, True], [False, False], [True, True]])
        y = d.augment(x.clone(), noise, hide)
        assert torch.all(y[0, :, list(d.LOOP_GROUP)] == 0) and torch.all(y[0, :, d.I_NO_LOOP] == 1)
        assert torch.all(y[0, :, list(d.ENTRY_GROUP)] == 1)
        assert torch.all(y[1, :, list(d.ENTRY_GROUP)] == 0) and torch.all(y[1, :, d.I_NO_ENTRY] == 1)
        assert torch.all(y[1, :, d.I_CGM] == 0)  # brak odczytu: bez szumu
        assert torch.all(y[0, :, d.I_CGM] == 1.5) and torch.all(y[2, :, list(d.LOOP_GROUP + d.ENTRY_GROUP)] == 1)
        # maski: wiersze z maską 0 nie zmieniają straty
        rng = np.random.default_rng(0)
        reg, logits = torch.randn(6, 2), torch.randn(6, 5)
        yr, mr = torch.randn(6, 2), torch.tensor([[1., 1.], [1., 0.], [0., 0.], [1., 1.], [0., 1.], [1., 1.]])
        yc, mc = torch.tensor([0, 1, 4, 2, 3, 4]), torch.tensor([1., 1., 0., 1., 0., 1.])
        cw = torch.tensor([3., 3., 3., 3., 1.])
        l1 = d.combine(*d.loss_terms(reg, logits, yr, mr, yc, mc, cw, 0.3), 1.0)
        yr2, yc2 = yr.clone(), yc.clone()
        yr2[2] += 7; yr2[1, 1] += 7; yc2[2] = 0; yc2[4] = 1
        l2 = d.combine(*d.loss_terms(reg, logits, yr2, mr, yc2, mc, cw, 0.3), 1.0)
        assert abs(float(l1) - float(l2)) < 1e-6
        # powtarzalność na procesorze i różnica między ziarnami
        N = 900
        W = rng.normal(size=(N, 48, 14)).astype(np.float32)
        data = d.Data(W, rng.normal(scale=.3, size=(N, 2)).astype(np.float32), np.ones((N, 2), np.float32), rng.integers(0, 5, N),
                      np.ones(N, np.float32), "cpu")
        tr, va = np.arange(700), np.arange(700, N)
        outs = [d.predict(d.train(data, tr, va, seed=s, epochs=3)[0], data, va) for s in (0, 0, 1)]
        assert np.array_equal(outs[0], outs[1]) and not np.array_equal(outs[0], outs[2])
        m, best, losses = d.train(data, tr, va, seed=0, epochs=3)
        assert len(losses) == 3 and best == int(np.argmin(losses)) + 1
        print("ok")
    """)
    assert r.returncode == 0 and r.stdout.strip().endswith("ok"), r.stderr[-3000:]


def test_detector_job_writes_task_files_and_resumes(tmp_path):
    """Zadania detektora przez tcn_run w osobnym procesie: plik na zadanie, wznowienie pomija gotowe; proces nadrzędny
    (etap D) nie ładuje torcha."""
    rng = np.random.default_rng(1)
    N = 600
    W = rng.normal(size=(N, 48, 14)).astype(np.float32)
    np.save(tmp_path / "okna.npy", W)
    code = f"""
        import sys, numpy as np
        from pathlib import Path
        import ghml.stage_d
        from ghml.models import tcn_run
        rng = np.random.default_rng(2)
        N = {N}
        tr = np.zeros((2, N), bool); tr[0, :300] = True; tr[1, :400] = True
        va = np.zeros((2, N), bool); va[0, 300:350] = True; va[1, 400:450] = True
        full = tr | va
        pred = np.zeros((2, N), bool); pred[0, 450:520] = True; pred[1, 520:] = True
        inp = {{"Yr": rng.normal(scale=.3, size=(N, 2)).astype(np.float32), "Mr": np.ones((N, 2), np.float32), "Yc": rng.integers(0, 5, N),
               "Mc": np.ones(N, np.float32), "train_masks": tr, "val_masks": va, "full_masks": full, "pred_masks": pred}}
        per = [("a", 0, 0, 0), ("b", 0, 0, 0)]
        out = Path(r"{tmp_path}") / "B"
        tasks = [{{"okres": i, "ziarno": 0, "tryb": m, "epoki": 2}} for i in (0, 1) for m in ("zatrzymana", "douczona", "pomocnicza")]
        extra = {{"zadania": tasks, "okna": r"{tmp_path / 'okna.npy'}", "wyjscie": str(out), "watki": 1, "skala_cgm": 50.0}}
        n1 = tcn_run.in_subprocess("detektor", inp, per, Path(r"{tmp_path}") / "praca", device="cpu", extra=extra)["zadania"]
        n2 = tcn_run.in_subprocess("detektor", inp, per, Path(r"{tmp_path}") / "praca", device="cpu", extra=extra)["zadania"]
        z = np.load(out / "zatrzymana-b-0.npz")
        d = np.load(out / "douczona-b-0.npz")
        p = np.load(out / "pomocnicza-a-0.npz")
        assert int(n1) == 6 and int(n2) == 0
        assert z["pred"].shape == (pred[1].sum(), 7) and np.array_equal(z["pred_idx"], np.flatnonzero(pred[1]))
        assert z["val_pred"].shape == (50, 7) and len(z["val_losses"]) == 2 and int(z["n_train"]) == 400
        assert int(d["n_train"]) == 450 and "val_pred" not in d.files and "val_pred" in p.files and int(p["n_train"]) == 300
        assert "torch" not in sys.modules and "lightgbm" in sys.modules
        print("ok")
    """
    r = _isolated(code)
    assert r.returncode == 0 and r.stdout.strip().endswith("ok"), r.stderr[-3000:]


# --- LightGBM i mapa Platta -------------------------------------------------------------------------------------------

def test_forecast_settings_follow_training_recipe():
    for head, _t, _m in forecast.heads():
        p = forecast.params(head, seed=3, threads=4)
        assert p["seed"] == 3 and p["num_threads"] == 4 and p["deterministic"]
        assert {k: p[k] for k in forecast.BASE} == forecast.BASE and p["min_data_in_leaf"] == 300 and p["learning_rate"] == 0.03
        mono = p.get("monotone_constraints")
        if head == "p_z1":
            assert mono[forecast.FEATURES.index("cgm")] == -1 and mono[forecast.FEATURES.index("slope15")] == -1
            assert sum(abs(v) for v in mono) == 2
        else:
            assert mono is None  # LightGBM nie dopuszcza ograniczeń monotoniczności przy celu kwantylowym
    assert forecast.params("p_z1", 0, 4)["objective"] == "binary" and forecast.params("p_z1", 0, 4)["scale_pos_weight"] == 3.0
    assert forecast.params("p90_60", 0, 4)["objective"] == "quantile" and forecast.params("p90_60", 0, 4)["alpha"] == 0.9
    assert [h for h, _t, _m in forecast.heads(False)] == ["p10_30", "p50_30", "p90_30", "p10_60", "p50_60", "p90_60"]
    assert {h: m for h, _t, m in forecast.heads()} == {"p10_30": "wiersz_treningowy_45", "p50_30": "wiersz_treningowy_45", "p90_30": "wiersz_treningowy_45",
                                                        "p10_60": "wiersz_treningowy_75", "p50_60": "wiersz_treningowy_75", "p90_60": "wiersz_treningowy_75",
                                                        "p_z1": "wiersz_treningowy_45"}  # fmt: skip


def test_forecast_stopped_and_refit_versions():
    rng = np.random.default_rng(0)
    n = 4000
    X = rng.normal(size=(n, len(forecast.FEATURES))).astype(np.float32)
    y = 0.5 * X[:, forecast.FEATURES.index("d15")] + rng.normal(scale=0.3, size=n)
    tr, va = np.arange(3000), np.arange(3000, n)
    m, best, _s = forecast.fit_stopped(X, y, tr, va, "p50_30", seed=0, threads=1)
    assert 1 <= best <= forecast.MAX_ROUNDS and m.best_iteration == best
    m2, _ = forecast.fit_rounds(X, y, np.arange(n), "p50_30", seed=0, threads=1, rounds=37)
    assert m2.num_trees() == 37
    a = forecast.predict(m, X, va, best)
    b = forecast.predict(forecast.fit_stopped(X, y, tr, va, "p50_30", seed=0, threads=1)[0], X, va, best)
    assert np.array_equal(a, b)  # powtarzalne
    q10 = forecast.predict(forecast.fit_stopped(X, y, tr, va, "p10_30", seed=0, threads=1)[0], X, va)
    assert 0.05 < (y[va] < q10).mean() < 0.2


def test_platt_recovers_scale_and_handles_one_class():
    rng = np.random.default_rng(0)
    z = rng.normal(size=20000)
    p = 1 / (1 + np.exp(-z))
    y = rng.random(z.size) < 1 / (1 + np.exp(-(0.5 * z - 1.0)))
    a, b = platt.fit(p, y)
    assert abs(a - 0.5) < 0.05 and abs(b + 1.0) < 0.05
    assert platt.fit(p, np.zeros(z.size)) == (1.0, 0.0)
    out = platt.apply(np.array([0.2, np.nan]), a, b)
    assert np.isnan(out[1]) and abs(out[0] - 1 / (1 + np.exp(-(a * np.log(0.25) + b)))) < 1e-12


# --- okresy, E*/N*, OOF, miary ------------------------------------------------------------------------------------------

def _grid_ds() -> pd.DataFrame:
    t0 = int(dt.datetime(2025, 8, 6, tzinfo=TZ).timestamp() * 1000)
    t1_ = int(dt.datetime(2026, 10, 9, 23, 55, tzinfo=TZ).timestamp() * 1000)
    t = np.arange(t0, t1_ + 1, 5 * 60_000, dtype="int64")
    gap = (t >= int(dt.datetime(2026, 1, 4, tzinfo=TZ).timestamp() * 1000)) & (t < int(dt.datetime(2026, 3, 13, tzinfo=TZ).timestamp() * 1000))
    return pd.DataFrame({"t": t, "cgm": np.where(gap, np.nan, 120.0), "czesc": "rozwojowe"})


def test_period_masks_keep_training_before_evaluation_month():
    split = Split.from_config(load_config("osoba-testowa-1"))
    ds = _grid_ds()
    per = t1.periods(split)
    m = sd.period_masks(split, ds, per)
    t = ds["t"].to_numpy()
    months = pd.to_datetime(t, unit="ms", utc=True).tz_convert(TZ).strftime("%Y-%m").to_numpy()
    for i, (name, train_end, p0, p1) in enumerate(per):
        assert (t[m["full"][i]] < p0 - 86_400_000 + 1).all() and (t[m["pred"][i]] >= p0).all() and (t[m["pred"][i]] < p1).all()
        assert not (m["train"][i] & m["val"][i]).any() and (m["train"][i] | m["val"][i] <= m["full"][i]).all()
        days = sorted(set(pd.to_datetime(t[m["val"][i]], unit="ms", utc=True).tz_convert(TZ).date))
        assert len(days) == 21  # walidacja wewnętrzna: 21 dni z danymi
        assert t[m["train"][i]].max() < t[m["val"][i]].min() - 86_400_000  # 1 dzień przerwy
        if name != "wewnetrzny":  # okres przewiduje od swojego miesiąca do następnego fałdu (2025-12: także 1–3 stycznia)
            assert months[m["pred"][i]][0] == name and m["pred"][i].any()


def _fake_run(tmp_path: Path, names, seeds, tuning, best_trees, best_epochs) -> dict:
    rng = np.random.default_rng(0)
    n = 40
    pred = np.zeros((len(names), n), dtype=bool)
    for i in range(len(names)):
        pred[i, 10 * i:10 * i + 10] = True
    val = np.zeros((len(names), n), dtype=bool)
    for d in ("A", "B"):
        (tmp_path / d).mkdir(exist_ok=True)
    for i, name in enumerate(names):
        pm = np.flatnonzero(pred[i])
        vi = np.arange(30, 40)
        for s in seeds:
            for mode in ("zatrzymana", "douczona", "pomocnicza"):
                a = {"pred_idx": pm, "pred": rng.random((pm.size, 7)).astype(np.float32), "threads": 1, "val_idx": vi,
                     "val_pred": rng.random(vi.size)}  # fmt: skip
                for h in sd.ALL_HEADS:
                    a[f"best_{h}"] = best_trees[(i, s)]
                np.savez(sd.task_path(tmp_path / "A", mode, name, s), **a)
                b = {"pred_idx": pm, "pred": rng.normal(size=(pm.size, 7)).astype(np.float32), "best_epoch": best_epochs[(i, s)], "val_idx": vi,
                     "val_pred": rng.normal(size=(vi.size, 7)).astype(np.float32)}  # fmt: skip
                np.savez(sd.task_path(tmp_path / "B", mode, name, s), **b)
    lab = {"y_z1": (rng.random(n) < 0.3).astype(float), "Mc": np.ones(n, np.float32), "y_low": rng.random(n) < 0.3}
    cgm = np.full(n, 100.0)
    cgm[15] = np.nan  # bez świeżego odczytu w miesiącu przewidywania drugiego okresu
    ds = pd.DataFrame({"t": np.arange(n), "cgm": cgm})
    return {"names": names, "seeds": seeds, "tuning": tuning, "masks": {"pred": pred, "val": val}, "lab": lab, "ds": ds}


def test_stars_are_medians_over_tuning_folds_and_seeds(tmp_path):
    names, seeds = ["wewnetrzny", "x", "y", "z"], [0, 1]
    trees = {(i, s): 100 * (i + 1) + s for i in range(4) for s in seeds}
    epochs = {(i, s): 3 + i + 10 * s for i in range(4) for s in seeds}
    B = _fake_run(tmp_path, names, seeds, [1, 3], trees, epochs)
    st = sd.stars(B, tmp_path)
    assert st["N"]["p10_30"] == int(np.floor(np.median([200, 201, 400, 401]) + 0.5)) == 301
    assert st["E"] == int(np.floor(np.median([4, 14, 6, 16]) + 0.5)) == 10


def test_refit_platt_comes_from_helper_model_and_oof_is_calibrated(tmp_path):
    names, seeds = ["wewnetrzny", "x"], [0, 1]
    B = _fake_run(tmp_path, names, seeds, [1], {(i, s): 10 for i in range(2) for s in seeds}, {(i, s): 3 for i in range(2) for s in seeds})
    res = sd.assemble(B, tmp_path, "douczona")
    for i, name in enumerate(names):
        h = [np.load(sd.task_path(tmp_path / "B", "pomocnicza", name, s)) for s in seeds]
        s_val, _ = sd.detector_scores(np.mean([x["val_pred"][:, :5] for x in h], axis=0))
        assert np.allclose(res["platt"]["B"][name]["zespol"], platt.fit(s_val, B["lab"]["y_low"][h[0]["val_idx"]]))
        own = np.load(sd.task_path(tmp_path / "B", "douczona", name, 0))
        s_own, _ = sd.detector_scores(own["val_pred"][:, :5])
        assert not np.allclose(res["platt"]["B"][name]["0"], platt.fit(s_own, B["lab"]["y_low"][own["val_idx"]]))
        k = [np.load(sd.task_path(tmp_path / "A", "pomocnicza", name, s)) for s in seeds]
        assert np.allclose(res["platt"]["K"][name]["1"], platt.fit(k[1]["val_pred"], B["lab"]["y_z1"][k[1]["val_idx"]]))
        pm = np.flatnonzero(B["masks"]["pred"][i])
        a, b = res["platt"]["B"][name]["zespol"]
        L = np.mean([np.load(sd.task_path(tmp_path / "B", "douczona", name, s))["pred"][:, :5] for s in seeds], axis=0)
        s_raw, son_raw = sd.detector_scores(L)
        live = np.isfinite(B["ds"]["cgm"].to_numpy()[pm])
        assert np.allclose(res["wynik"]["B"][len(seeds), pm][live], platt.apply(s_raw, a, b)[live])
        assert np.allclose(res["utrzymanie"]["B"][len(seeds), pm][live], platt.apply(son_raw, a, b)[live])
    assert np.isnan(res["wynik"]["B"][:, 15]).all() and np.isnan(res["wynik"]["K"][:, 15]).all()  # bez świeżego odczytu: brak wyniku
    assert np.isfinite(res["wynik"]["B"][:, 14]).all() and np.isfinite(res["wynik"]["A"][:, 14]).all()


def test_weighted_average_precision_matches_sklearn():
    rng = np.random.default_rng(0)
    n = 3000
    y = rng.random(n) < 0.1
    s = np.round(rng.normal(size=n) + y, 1)  # remisy
    inv = rng.integers(0, 50, n)
    one = np.ones((1, 50))
    assert abs(sd.weighted_ap(s, y, one, inv)[0] - average_precision_score(y, s)) < 1e-12
    w = rng.integers(0, 3, (1, 50)).astype(float)
    rep = np.repeat(np.arange(n), w[0, inv].astype(int))
    assert abs(sd.weighted_ap(s, y, w, inv)[0] - average_precision_score(y[rep], s[rep])) < 1e-12
    s2 = s.copy()
    s2[:100] = np.nan  # brak wyniku = najniższy wynik
    s3 = np.where(np.isnan(s2), s.min() - 5, s2)
    assert abs(sd.weighted_ap(s2, y, one, inv)[0] - average_precision_score(y, s3)) < 1e-12


def test_labels_masks_per_horizon():
    ds = pd.DataFrame({"y_d30": [0.1, np.nan, -0.2, 0.0], "y_d60": [0.2, 0.1, np.nan, 0.3], "wiersz_treningowy_45": [True, True, True, False],
                       "wiersz_treningowy_75": [True, False, True, False], "y_h0": [0, 0, 0, 0], "y_h1": [0, 0, 1, 0], "y_h2": [1, 0, 0, 0],
                       "y_h3": [0, 0, 0, 0], "y_brak": [0, 1, 0, 1], "y_z1": [0, 0, 1, 0]})  # fmt: skip
    lab = sd.labels(ds)
    assert lab["Mr"].tolist() == [[1, 1], [0, 0], [1, 0], [0, 0]]
    assert lab["Mc"].tolist() == [1, 0, 1, 0] and lab["Yc"].tolist() == [2, 4, 1, 4]
    assert lab["y_low"].tolist() == [True, False, True, False] and lab["ok"].tolist() == [True, False, True, False]
    assert lab["jedna_klasa_poza_wt75"] == 0


def test_stage_d_module_does_not_load_torch():
    r = _isolated("import sys, ghml.stage_d\nprint('torch' in sys.modules, 'lightgbm' in sys.modules)")
    assert r.returncode == 0 and r.stdout.split() == ["False", "True"], r.stderr[-2000:]
