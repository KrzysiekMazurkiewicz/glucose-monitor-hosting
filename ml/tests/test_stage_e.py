"""Etap E (TRENING.md 6.3): mechanika strojenia (budżet, przerywanie po pierwszym fałdzie, dosiew, wybór według średniej
pogorszonej o odchylenie, wznawianie), ocena prób LightGBM (A, K), strojenie detektora w osobnym procesie, potok uczenia
z etapu D z konfiguracją ze strojenia. Tylko dane syntetyczne."""

import json
import os
import subprocess
import sys
import textwrap
from pathlib import Path

import numpy as np
import optuna
import pandas as pd
from optuna.trial import TrialState

from ghml import stage_d as sd
from ghml import stage_e as se
from ghml import tuning
from ghml.models import forecast, lgbm_tuning

ROOT = Path(__file__).parents[1]


def _isolated(code: str, timeout: int = 900) -> subprocess.CompletedProcess:
    env = {**os.environ, "PYTHONPATH": str(ROOT), "GHML_URZADZENIE": "cpu"}
    return subprocess.run([sys.executable, "-c", textwrap.dedent(code)], cwd=ROOT, capture_output=True, text=True, timeout=timeout, env=env)


# --- mechanika strojenia --------------------------------------------------------------------------------------------------

def _toy(calls: list):
    """Miara po fałdach: −(x − 0,3)² + przesunięcie fałdu + mały szum ziarna (więcej = lepiej)."""

    def evaluate(params, seed, on_first):
        def fold(i):
            calls.append((round(params["x"], 6), seed, i))
            return {"wartosc": -(params["x"] - 0.3) ** 2 + 0.01 * i + 0.001 * np.sin(seed + 10 * params["x"]), "krok": i}

        return tuning.fold_loop([0, 1, 2], fold, on_first)

    return evaluate


def _space(trial):
    return {"x": trial.suggest_float("x", 0.0, 1.0)}


def test_trials_start_with_stage_d_settings_respect_limits_and_resume(tmp_path):
    calls: list = []
    ev = _toy(calls)
    s = tuning.open_study(tmp_path / "s.sqlite3", "t", "maximize", 1, {"x": 0.9})
    spent = tuning.run_trials(s, tuning.objective(ev, _space, 0), max_trials=12, budget_s=1e6, share=0.6, log=lambda m: None)
    assert len(tuning.finished(s)) == 12 and s.trials[0].params == {"x": 0.9} and spent >= 0
    assert s.trials[0].user_attrs["faldy"] and len(s.trials[0].user_attrs["faldy"]) == 3 and s.trials[0].user_attrs["krok"] == [0, 1, 2]
    pruned = [t for t in s.trials if t.state == TrialState.PRUNED]
    assert all(t.number >= tuning.STARTUP_TRIALS for t in pruned)  # przerywanie dopiero po 5 ukończonych
    for t in pruned:  # przerwana próba liczy tylko pierwszy fałd
        assert sum(1 for c in calls if c[0] == round(t.params["x"], 6) and c[1] == 0) == 1
    state = tuning.reseed(s, ev, [1, 2], top=3, budget_s=1e6, spent_s=spent, path=tmp_path / "d.json", log=lambda m: None)
    assert state["k"] == 3 and len(state["wyniki"]) == 6
    n_calls = len(calls)
    s2 = tuning.open_study(tmp_path / "s.sqlite3", "t", "maximize", 1, {"x": 0.9})  # wznowienie: nic nowego do liczenia
    tuning.run_trials(s2, tuning.objective(ev, _space, 0), max_trials=12, budget_s=1e6, share=0.6, log=lambda m: None)
    tuning.reseed(s2, ev, [1, 2], top=3, budget_s=1e6, spent_s=spent, path=tmp_path / "d.json", log=lambda m: None)
    assert len(calls) == n_calls and len(s2.trials) == 12
    out = tuning.summary(s2, json.loads((tmp_path / "d.json").read_text()), 0)
    seeded = [r for r in out["najlepsze"] if r["kryterium"] is not None]
    assert len(seeded) == 3 and out["wybrana"]["kryterium"] == max(r["kryterium"] for r in seeded)
    best = out["najlepsze"][0]
    assert best["miejsce"] == 1 and set(best["wartosci"]) == {"0", "1", "2"}
    assert abs(best["kryterium"] - (np.mean(list(best["wartosci"].values())) - np.std(list(best["wartosci"].values()), ddof=1))) < 1e-12
    assert out["start"] == s2.trials[0].value and out["ukonczone"] + out["przerwane"] == 12


def test_budget_limits_trials_and_reseed_and_minimize_uses_mean_plus_sd(tmp_path):
    calls: list = []

    def slow(params, seed, on_first):
        import time as _t

        _t.sleep(0.05)
        r = _toy(calls)(params, seed, on_first)
        return r | {"wartosc": -r["wartosc"]}

    s = tuning.open_study(tmp_path / "m.sqlite3", "m", "minimize", 2, None)
    spent = tuning.run_trials(s, tuning.objective(slow, _space, 0), max_trials=50, budget_s=1.0, share=0.5, log=lambda m: None)
    assert 1 <= len(tuning.finished(s)) < 50  # koniec czasu przed limitem prób
    state = tuning.reseed(s, slow, [1, 2], top=10, budget_s=1.0, spent_s=spent, path=tmp_path / "m.json", log=lambda m: None)
    assert state["k"] <= 10 and len(state["wyniki"]) == 2 * state["k"]
    out = tuning.summary(s, state, 0)
    seeded = [r for r in out["najlepsze"] if r["kryterium"] is not None]
    if seeded:
        r = seeded[0]
        assert abs(r["kryterium"] - (r["srednia"] + r["odchylenie"])) < 1e-12 and out["wybrana"]["kryterium"] == min(x["kryterium"] for x in seeded)
    else:
        assert out["wybrana"]["proba"] == out["najlepsze"][0]["proba"]


def test_interrupted_running_trial_is_marked_failed_and_not_counted(tmp_path):
    s = tuning.open_study(tmp_path / "r.sqlite3", "r", "maximize", 3, {"x": 0.2})
    t = s.ask()  # próba rozpoczęta i nieukończona (przerwany proces)
    assert t.number == 0
    s2 = tuning.open_study(tmp_path / "r.sqlite3", "r", "maximize", 3, {"x": 0.2})
    assert s2.trials[0].state == TrialState.FAIL and tuning.finished(s2) == []
    tuning.run_trials(s2, tuning.objective(_toy([]), _space, 0), max_trials=2, budget_s=1e6, share=1.0, log=lambda m: None)
    assert len(tuning.finished(s2)) == 2


# --- LightGBM: ocena prób A i K -------------------------------------------------------------------------------------------

def _synthetic_base(n: int = 4000, seed: int = 0) -> dict:
    rng = np.random.default_rng(seed)
    F = len(forecast.FEATURES)
    X = rng.normal(size=(n, F)).astype(np.float32)
    sig = X[:, forecast.FEATURES.index("slope15")]  # spadek (ujemne nachylenie) = ryzyko, zgodnie z monotonicznością K
    low = (-sig + rng.normal(scale=0.7, size=n)) > 1.3
    cgm = 130 + 15 * sig + rng.normal(scale=5, size=n)
    ds = pd.DataFrame({"cgm": cgm, "y_d30": (0.4 * sig + rng.normal(scale=0.2, size=n)), "y_d60": (0.6 * sig + rng.normal(scale=0.3, size=n)),
                       "wiersz_treningowy_45": True, "wiersz_treningowy_75": rng.random(n) > 0.05, "y_z1": low.astype(float),
                       "y_h12": low.astype(float)})  # fmt: skip
    u = np.arange(n) / n  # dwa okresy: uczenie, przerwa, walidacja wewnętrzna, potem miesiąc oceny
    train = np.array([u < 0.65, u < 0.75])
    val = np.array([(u >= 0.66) & (u < 0.825), (u >= 0.76) & (u < 0.925)])
    full = np.array([u < 0.825, u < 0.925])
    pred = np.array([(u >= 0.825) & (u < 0.91), u >= 0.925])
    return {"ds": ds, "X": X, "masks": {"train": train, "val": val, "full": full, "pred": pred}, "names": ["2026-04", "2026-09"], "threads": 1,
            "lab": {"m75": ds["wiersz_treningowy_75"].to_numpy(bool), "y_low": low}}  # fmt: skip


def test_lgbm_trial_value_is_mean_pr_auc_over_tuning_folds():
    from sklearn.metrics import average_precision_score

    B = _synthetic_base()
    for model, params in (("A", lgbm_tuning.start("A")), ("K", lgbm_tuning.start("K")), ("K", lgbm_tuning.start("K") | {"cel": "y_h12"})):
        r = lgbm_tuning.evaluator(B, model, [0, 1])(params, 0, None)
        assert len(r["faldy"]) == 2 and abs(r["wartosc"] - np.mean(r["faldy"])) < 1e-12 and all(0 < v <= 1 for v in r["faldy"])
        assert all(d_ >= 1 for d_ in r["drzewa"])
        base_rate = np.mean([average_precision_score(B["lab"]["y_low"][B["masks"]["val"][i] & B["lab"]["m75"]], np.zeros(int((B["masks"]["val"][i] & B["lab"]["m75"]).sum())))
                             for i in (0, 1)])  # fmt: skip
        assert r["wartosc"] > base_rate + 0.05, model  # sygnał w danych: lepiej niż stały wynik
    ov, cel = lgbm_tuning.split_params("K", lgbm_tuning.start("K"))
    assert cel == "y_z1" and "cel" not in ov and lgbm_tuning.split_params("A", {"num_leaves": 20}) == ({"num_leaves": 20}, None)


def test_lgbm_spaces_match_trening_6_3_and_contain_the_start():
    s = optuna.create_study(direction="maximize")
    for model in ("A", "K"):
        s.enqueue_trial(lgbm_tuning.start(model))
        t = s.ask()
        p = (lgbm_tuning.space if model == "A" else lgbm_tuning.k_space)(t)
        assert p == lgbm_tuning.start(model)  # start leży w przestrzeni (wartości z kolejki przyjęte bez zmian)
    d = t.distributions
    assert (d["num_leaves"].low, d["num_leaves"].high) == (15, 127) and (d["min_data_in_leaf"].low, d["min_data_in_leaf"].high) == (100, 1000)
    assert (d["learning_rate"].low, d["learning_rate"].high, d["learning_rate"].log) == (0.01, 0.1, True)
    assert (d["feature_fraction"].low, d["lambda_l2"].high, d["min_gain_to_split"].high) == (0.5, 20.0, 1.0)
    assert set(d["cel"].choices) == {"y_z1", "y_h12"}


# --- potok etapu D z konfiguracją ze strojenia -----------------------------------------------------------------------------

def test_stage_d_tasks_use_tuned_parameters_and_k_target(tmp_path, monkeypatch):
    B = _synthetic_base(1500)
    B["seeds"] = [0]
    seen = []

    def fit_stopped(X, y, tr, va, head, seed, threads, overrides=None):
        seen.append((head, overrides, int(va.size), "stopped"))
        return object(), 3, 0.0

    def fit_rounds(X, y, rows, head, seed, threads, rounds, overrides=None):
        seen.append((head, overrides, int(rows.size), "rounds"))
        return object(), 0.0

    monkeypatch.setattr(sd.forecast, "fit_stopped", fit_stopped)
    monkeypatch.setattr(sd.forecast, "fit_rounds", fit_rounds)
    monkeypatch.setattr(sd.forecast, "predict", lambda m, X, rows, num_iteration=None: np.zeros(rows.size))
    conf = {"A": {"num_leaves": 17}, "K": {"num_leaves": 99}, "K_cel": "y_h12", "B": {"c": 32}}
    sd.lgbm_tasks(B, [(0, 0, "zatrzymana")], tmp_path, log=lambda m: None, conf=conf)
    a_calls = [x for x in seen if x[0] != forecast.CLASSIFIER[0]]
    k_calls = [x for x in seen if x[0] == forecast.CLASSIFIER[0]]
    assert len(a_calls) == 6 and all(x[1] == {"num_leaves": 17} for x in a_calls)
    assert k_calls == [(forecast.CLASSIFIER[0], {"num_leaves": 99}, int((B["masks"]["val"][0] & B["lab"]["m75"]).sum()), "stopped")]  # K na wierszach _75
    nstar = {h: 5 for h, _t, _m in forecast.heads()}
    sd.lgbm_tasks(B, [(0, 0, "pomocnicza")], tmp_path, nstar=nstar, log=lambda m: None, conf=conf)
    assert seen[-1][:2] == (forecast.CLASSIFIER[0], {"num_leaves": 99}) and seen[-1][3] == "rounds"
    assert sd.k_target(None) == ("y_z1", "wiersz_treningowy_45") and sd.k_target(conf) == ("y_h12", "wiersz_treningowy_75")


def test_run_dir_key_depends_on_config_and_prefix(tmp_path):
    B = _synthetic_base(200)
    B |= {"data_sha": "x" * 64, "seeds": [0, 1], "pdir": tmp_path}
    win = tmp_path / "okna-abc.npy"
    d0 = sd.run_dir(B, win)
    d1 = sd.run_dir(B, win, prefix="etap-e", conf={"A": {"num_leaves": 20}})
    d2 = sd.run_dir(B, win, prefix="etap-e", conf={"A": {"num_leaves": 21}})
    assert d0.name.startswith("etap-d-") and d1.name.startswith("etap-e-") and len({d0.name[7:], d1.name[7:], d2.name[7:]}) == 3


def test_stage_e_settings_from_config_and_chosen_configuration():
    from ghml.splits import load_config

    cfg = load_config("osoba-testowa-1")
    B = {"cfg": cfg, "tuning": [1, 3, 5, 8], "names": [f"m{i}" for i in range(11)]}
    st = se.settings(B)
    assert st["budzet_s"] == 3600 * cfg["strojenie"]["godziny_na_model"] and st["dodatkowe_ziarna"] == [1, 2] and st["epoki"] == 20
    assert st["faldy_nazwy"] == ["m1", "m3", "m5", "m8"] and st["proby"] == 50 and st["najlepsze"] == 10
    tun = {"A": {"wybrana": {"parametry": {"num_leaves": 40}}}, "K": {"wybrana": {"parametry": {"num_leaves": 50, "cel": "y_h12"}}},
           "B": {"wybrana_konfiguracja": {"c": 48, "dil": [1, 2, 4, 8, 16]}}}  # fmt: skip
    assert se.chosen_conf(tun) == {"A": {"num_leaves": 40}, "K": {"num_leaves": 50}, "K_cel": "y_h12", "B": {"c": 48, "dil": [1, 2, 4, 8, 16]}}


# --- detektor: strojenie w osobnym procesie ---------------------------------------------------------------------------------

def test_detector_tuning_job_in_subprocess_resumes_and_returns_window_covering_config(tmp_path):
    r = _isolated(f"""
        import json, sys, time
        import numpy as np, torch
        from pathlib import Path
        from ghml.models import detector as d, detector_tuning as dt
        rng = np.random.default_rng(0)
        N = 500
        W = rng.normal(size=(N, 48, 14)).astype(np.float32)
        np.save("{tmp_path}/okna.npy", W)
        yc = rng.integers(0, 5, N)
        arr = {{"Yr": rng.normal(scale=.3, size=(N, 2)).astype(np.float32), "Mr": np.ones((N, 2), np.float32), "Yc": yc, "Mc": np.ones(N, np.float32),
               "train_masks": np.array([np.arange(N) < 300, np.arange(N) < 350]), "val_masks": np.array([(np.arange(N) >= 300) & (np.arange(N) < 400),
               np.arange(N) >= 400])}}
        st = {{"faldy": [0, 1], "epoki": 2, "ziarno": 0, "dodatkowe_ziarna": [1, 2], "proby": 3, "budzet_s": 1e6, "udzial_prob": 0.6,
              "najlepsze": 2, "ziarno_tpe": 7}}
        job = {{"urzadzenie": "cpu", "watki": 1, "wyjscie": "{tmp_path}/wyj", "okna": "{tmp_path}/okna.npy", "skala_cgm": 50.0, "strojenie": st}}
        res = dt.run(arr, job, log=lambda m: None)
        assert res["proby"] == 3 and res["k_dosiew"] == 2 and res["najlepsze"][0]["miejsce"] == 1
        assert res["wybrana_konfiguracja"]["dil"] == [1, 2, 4, 8, 16] and res["parametry_modelu_wybranej"] > 0
        import optuna
        s = optuna.load_study(study_name="E-B", storage="sqlite:///{tmp_path}/wyj/optuna-B.sqlite3")
        assert s.trials[0].params == dt.START and s.direction == optuna.study.StudyDirection.MINIMIZE
        n1 = len(json.loads(Path("{tmp_path}/wyj/dosiew-B.json").read_text())["wyniki"])
        res2 = dt.run(arr, job, log=lambda m: None)  # wznowienie: nic nowego
        assert res2["proby"] == 3 and len(json.loads(Path("{tmp_path}/wyj/dosiew-B.json").read_text())["wyniki"]) == n1 == 4
        # CE bez wag klas: miara strojenia zgodna z ręcznym liczeniem i najlepsza epoka = minimum tej miary
        data = d.Data(W, arr["Yr"], arr["Mr"], yc, arr["Mc"], "cpu")
        tr, va = np.arange(300), np.arange(300, 400)
        cfg = dt.config(dt.START)
        model, best, ces = d.train(data, tr, va, 0, 3, cfg=cfg, select="ce")
        assert best == int(np.argmin(ces)) + 1
        with torch.no_grad():
            logits = model(torch.from_numpy(W[va]))[1]
            manual = float(torch.nn.functional.cross_entropy(logits, torch.from_numpy(yc[va])))
        assert abs(manual - d.evaluate_ce(model, data, va)) < 1e-5 and abs(manual - ces[best - 1]) < 1e-5
        assert "lightgbm" not in sys.modules
        print("ok")
    """)
    assert r.returncode == 0 and r.stdout.strip().endswith("ok"), r.stderr[-3000:]


def test_stage_e_does_not_load_torch():
    r = _isolated("""
        import sys
        from ghml import stage_e
        assert "torch" not in sys.modules
        print("ok")
    """)
    assert r.returncode == 0 and r.stdout.strip().endswith("ok"), r.stderr[-2000:]
