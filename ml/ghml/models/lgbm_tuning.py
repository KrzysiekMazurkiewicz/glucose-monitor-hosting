"""Strojenie LightGBM w etapie E (TRENING.md 6.3): przestrzeń i ocena próby dla A (prognoza P10) i K (klasyfikator).
Tylko w procesie bez torcha (ghml/models/__init__.py); mechanika prób i dosiewu w ghml/tuning.py.

Ocena próby na fałdzie strojenia: wersja zatrzymana z TRENING.md 5.2 (uczenie bez 21 dni walidacji wewnętrznej, wczesne
zatrzymanie na niej, jak w etapie D), miara = PR-AUC wyniku alarmowego względem y_h1 ∨ y_h2 na wierszach
`wiersz_treningowy_75` walidacji wewnętrznej (definicja z TRENING.md 6). A: model P10 zmiany cukru za 30 min, wynik
−(cgm_t + 50·P10_30); parametry przenoszone potem na P50/P90 i 60 min. K (kandydat po etapie D): prawdopodobieństwo
klasyfikatora, cel do wyboru `y_z1` albo `y_h12` (= y_h1 ∨ y_h2, TRENING.md 2). Wartość próby = średnia po fałdach,
im wyżej, tym lepiej.
"""

from __future__ import annotations

import numpy as np
from sklearn.metrics import average_precision_score

from ghml import tuning
from ghml.models import forecast

START = {"num_leaves": 31, "min_data_in_leaf": 300, "learning_rate": 0.03, "feature_fraction": 0.8, "lambda_l2": 5.0, "min_gain_to_split": 0.0}
K_TARGETS = {"y_z1": ("y_z1", "wiersz_treningowy_45"), "y_h12": ("y_h12", "wiersz_treningowy_75")}


def space(trial) -> dict:
    return {"num_leaves": trial.suggest_int("num_leaves", 15, 127), "min_data_in_leaf": trial.suggest_int("min_data_in_leaf", 100, 1000),
            "learning_rate": trial.suggest_float("learning_rate", 0.01, 0.1, log=True),
            "feature_fraction": trial.suggest_float("feature_fraction", 0.5, 1.0), "lambda_l2": trial.suggest_float("lambda_l2", 0.0, 20.0),
            "min_gain_to_split": trial.suggest_float("min_gain_to_split", 0.0, 1.0)}  # fmt: skip


def k_space(trial) -> dict:
    return space(trial) | {"cel": trial.suggest_categorical("cel", list(K_TARGETS))}


def start(model: str) -> dict:
    return dict(START) if model == "A" else START | {"cel": "y_z1"}


def split_params(model: str, params: dict) -> tuple[dict, str | None]:
    """(nadpisania parametrów LightGBM, cel K albo None dla A)."""
    p = dict(params)
    return (p, None) if model == "A" else (p, p.pop("cel"))


def evaluator(B: dict, model: str, folds: list[int]):
    """`evaluate(params, seed, on_first)` dla ghml.tuning; B: słownik ze stage_d.base (zbiór, cechy, maski, etykiety)."""
    ds, X, M, lab = B["ds"], B["X"], B["masks"], B["lab"]
    cgm = ds["cgm"].to_numpy(float)

    def evaluate(params: dict, seed: int, on_first) -> dict:
        ov, cel = split_params(model, params)
        if model == "A":
            head, target, mask = "p10_30", "y_d30", "wiersz_treningowy_45"
        else:
            head, (target, mask) = forecast.CLASSIFIER[0], K_TARGETS[cel]
        y = ds[target].to_numpy(float)
        ok = ds[mask].to_numpy(bool) & np.isfinite(y)

        def fold(i: int) -> dict:
            tr, va = np.flatnonzero(M["train"][i] & ok), np.flatnonzero(M["val"][i] & ok)
            m, best, _secs = forecast.fit_stopped(X, y, tr, va, head, seed, B["threads"], ov)
            rows = np.flatnonzero(M["val"][i] & lab["m75"])
            pred = forecast.predict(m, X, rows, best)
            score = -(cgm[rows] + 50.0 * pred) if model == "A" else pred
            return {"wartosc": float(average_precision_score(lab["y_low"][rows], np.nan_to_num(score, nan=-np.inf))), "drzewa": int(best)}

        return tuning.fold_loop(folds, fold, on_first)

    return evaluate
