"""Strojenie składnika B (TRENING.md 6.3, etap E) w procesie potomnym (tcn_run, rodzaj `strojenie_detektora`), mechanika
z ghml/tuning.py.

Próba: na każdym fałdzie strojenia (kolejno) wersja zatrzymana z TRENING.md 5.2 (uczenie bez 21 dni walidacji wewnętrznej,
najwyżej `epoki` epok, wspólne ziarno), miara fałdu = najniższa po epokach CE głowicy softmax bez wag klas na walidacji
wewnętrznej (`detector.evaluate_ce`, porównywalna między próbami o różnych `p` i `w`); wartość próby = średnia po fałdach,
im niżej, tym lepiej.

Przestrzeń: TRENING.md 6.3 z poprawką 6.2 po etapie D (pole widzenia ma pokrywać okno, więc przy L = 48 dylatacje
1-2-4-8-16, 63 kroki): kanały {32, 48, 64, 96}, dropout 0–0,3, lr 3e-4–3e-3 (log), weight decay 1e-5–1e-3 (log), wagi klas
p 1–5, waga CE w 0,5–2, szum CGM 0–5 mg/dL, ukrycie grup 0–0,3. Pierwsza próba = ustawienia startowe z etapu D.
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import torch

from ghml import tuning
from ghml.models import detector as d

FIXED = {"dil": (1, 2, 4, 8, 16)}
START = {"c": 64, "drop": 0.1, "lr": 1e-3, "wd": 1e-4, "p": 3.0, "w": 1.0, "noise_mgdl": 3.0, "hide_p": 0.15}


def space(trial) -> dict:
    return {"c": trial.suggest_categorical("c", [32, 48, 64, 96]), "drop": trial.suggest_float("drop", 0.0, 0.3),
            "lr": trial.suggest_float("lr", 3e-4, 3e-3, log=True), "wd": trial.suggest_float("wd", 1e-5, 1e-3, log=True),
            "p": trial.suggest_float("p", 1.0, 5.0), "w": trial.suggest_float("w", 0.5, 2.0),
            "noise_mgdl": trial.suggest_float("noise_mgdl", 0.0, 5.0), "hide_p": trial.suggest_float("hide_p", 0.0, 0.3)}  # fmt: skip


def config(params: dict) -> dict:
    """Pełna konfiguracja detektora z parametrów próby (reszta jak w etapie D, dylatacje pokrywające okno)."""
    return dict(d.CFG, **FIXED, **params)


def evaluator(data: d.Data, arr: dict, folds: list[int], epochs: int, cgm_scale: float):
    def evaluate(params: dict, seed: int, on_first) -> dict:
        cfg = config(params)

        def fold(i: int) -> dict:
            tr, va = np.flatnonzero(arr["train_masks"][i]), np.flatnonzero(arr["val_masks"][i])
            _m, best_ep, ces = d.train(data, tr, va, seed, epochs, cfg=cfg, cgm_scale=cgm_scale, select="ce")
            return {"wartosc": float(min(ces)), "epoki": int(best_ep)}

        return tuning.fold_loop(folds, fold, on_first)

    return evaluate


def run(arr: dict, job: dict, log=print) -> dict:
    """Próby, dosiew i podsumowanie (ghml.tuning) dla ustawień z `job["strojenie"]`; stan w katalogu `job["wyjscie"]`."""
    st = job["strojenie"]
    torch.set_num_threads(int(job["watki"]))
    torch.use_deterministic_algorithms(True)
    out = Path(job["wyjscie"])
    out.mkdir(parents=True, exist_ok=True)
    data = d.Data(np.load(job["okna"]), arr["Yr"], arr["Mr"], arr["Yc"], arr["Mc"], job["urzadzenie"])
    evaluate = evaluator(data, arr, list(st["faldy"]), int(st["epoki"]), float(job["skala_cgm"]))
    s = tuning.open_study(out / "optuna-B.sqlite3", "E-B", "minimize", int(st["ziarno_tpe"]), START)
    spent = tuning.run_trials(s, tuning.objective(evaluate, space, int(st["ziarno"])), max_trials=int(st["proby"]), budget_s=float(st["budzet_s"]),
                              share=float(st["udzial_prob"]), log=log)  # fmt: skip
    state = tuning.reseed(s, evaluate, list(st["dodatkowe_ziarna"]), top=int(st["najlepsze"]), budget_s=float(st["budzet_s"]), spent_s=spent,
                          path=out / "dosiew-B.json", log=log)  # fmt: skip
    res = tuning.summary(s, state, int(st["ziarno"])) | {"urzadzenie": job["urzadzenie"], "staly": {k: list(v) for k, v in FIXED.items()},
                                                          "wybrana_konfiguracja": None, "parametry_modelu_wybranej": None}  # fmt: skip
    if res["wybrana"] is not None:
        # nadpisania detector.CFG dla uczenia końcowego (proces główny nie importuje torcha, więc dostaje gotową konfigurację)
        res["wybrana_konfiguracja"] = {k: list(v) if isinstance(v, tuple) else v for k, v in dict(FIXED, **res["wybrana"]["parametry"]).items()}
        res["parametry_modelu_wybranej"] = d.n_params(config(res["wybrana"]["parametry"]), data.W.shape[2])
    (out / "wynik-B.json").write_text(json.dumps(res, ensure_ascii=False, indent=1, default=float))
    return res
