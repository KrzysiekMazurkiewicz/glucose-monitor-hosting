"""Składnik A (TRENING.md 6.1): LightGBM przewidujący zmianę cukru za 30 i 60 min (`y_d30`, `y_d60`, w skali /50) jako
kwantyle P10, P50 i P90, osobny model na horyzont i kwantyl; alarm, gdy `cgm_t + 50·P10_30 < θ`. Obok klasyfikator
odniesienia na `y_z1` (6.1, ostatni punkt). Tylko w procesie bez torcha (ghml/models/__init__.py).

Ustawienia startowe z 6.1. Ograniczenia monotoniczności (`cgm −1`, `slope15 −1`) tylko w klasyfikatorze: LightGBM nie
pozwala na nie przy celu kwantylowym („Cannot use monotone_constraints in quantile objective”, LightGBM 4.7.0, sprawdzone
10.10.2026), więc modele P10 z 6.1 uczą się bez nich. Wiersze uczenia: wiersz treningowy głowicy (TRENING.md 3), czyli
`wiersz_treningowy_45` dla 30 min i `y_z1`, `wiersz_treningowy_75` dla 60 min, ze znanym celem.

Dwie wersje (TRENING.md 5.2): zatrzymana (uczenie bez walidacji wewnętrznej, `early_stopping_rounds 200` na stracie
walidacyjnej, czyli stracie kwantylowej albo logistycznej) i douczona (całe okno uczenia, dokładnie N* drzew).
Powtarzalność: `seed`, `deterministic`, stała liczba wątków. `overrides`: parametry z etapu E (strojenie) zamiast
startowych, dla wszystkich wyjść A albo dla K.
"""

from __future__ import annotations

import time

import lightgbm as lgb
import numpy as np

from ghml.features import MODEL_FEATURES

FEATURES = tuple(MODEL_FEATURES)
BASE = {"learning_rate": 0.03, "num_leaves": 31, "min_data_in_leaf": 300, "feature_fraction": 0.8, "bagging_fraction": 0.8,
        "bagging_freq": 1, "lambda_l2": 5.0}  # fmt: skip
MONOTONE = {"cgm": -1, "slope15": -1}  # TRENING.md 6.1; tylko klasyfikator (cel kwantylowy w LightGBM ich nie dopuszcza)
QUANTILES = (0.1, 0.5, 0.9)
HORIZONS = (("30", "y_d30", "wiersz_treningowy_45"), ("60", "y_d60", "wiersz_treningowy_75"))
# kolejność wyjść A: p10_30, p50_30, p90_30, p10_60, p50_60, p90_60
HEADS = tuple((f"p{int(q * 100)}_{h}", target, mask, q) for h, target, mask in HORIZONS for q in QUANTILES)
CLASSIFIER = ("p_z1", "y_z1", "wiersz_treningowy_45")
MAX_ROUNDS = 5000
EARLY_STOP = 200


def params(head: str, seed: int, threads: int, overrides: dict | None = None) -> dict:
    """Parametry LightGBM dla wyjścia `head` (nazwy z HEADS albo CLASSIFIER); `overrides` zastępują startowe z BASE."""
    p = dict(BASE, **(overrides or {}), seed=seed, num_threads=threads, deterministic=True, force_row_wise=True, verbose=-1)
    if head == CLASSIFIER[0]:
        p |= {"objective": "binary", "scale_pos_weight": 3.0, "monotone_constraints": monotone(MONOTONE)}
    else:
        p |= {"objective": "quantile", "alpha": next(h[3] for h in HEADS if h[0] == head)}
    return p


def monotone(signs: dict) -> list[int]:
    return [int(signs.get(c, 0)) for c in FEATURES]


def heads(include_classifier: bool = True) -> list[tuple[str, str, str]]:
    """(wyjście, cel, maska wierszy) dla wszystkich modeli jednego fałdu i ziarna."""
    out = [(h, t, m) for h, t, m, _q in HEADS]
    return out + [CLASSIFIER] if include_classifier else out


def fit_stopped(X: np.ndarray, y: np.ndarray, tr: np.ndarray, va: np.ndarray, head: str, seed: int, threads: int,
                overrides: dict | None = None) -> tuple[lgb.Booster, int, float]:  # fmt: skip
    """Wersja zatrzymana: uczenie na wierszach `tr`, wczesne zatrzymanie na `va`. Zwraca (model, najlepsza liczba drzew, czas)."""
    t0 = time.time()
    p = params(head, seed, threads, overrides)
    dtr = lgb.Dataset(X[tr], y[tr], feature_name=list(FEATURES), free_raw_data=True)
    dva = lgb.Dataset(X[va], y[va], reference=dtr)
    m = lgb.train(p, dtr, num_boost_round=MAX_ROUNDS, valid_sets=[dva], callbacks=[lgb.early_stopping(EARLY_STOP, verbose=False)])
    return m, int(m.best_iteration), time.time() - t0


def fit_rounds(X: np.ndarray, y: np.ndarray, rows: np.ndarray, head: str, seed: int, threads: int, rounds: int,
               overrides: dict | None = None) -> tuple[lgb.Booster, float]:  # fmt: skip
    """Wersja douczona (i model pomocniczy do mapy Platta): dokładnie `rounds` drzew na wierszach `rows`, bez walidacji."""
    t0 = time.time()
    dtr = lgb.Dataset(X[rows], y[rows], feature_name=list(FEATURES), free_raw_data=True)
    m = lgb.train(params(head, seed, threads, overrides), dtr, num_boost_round=int(rounds))
    return m, time.time() - t0


def predict(m: lgb.Booster, X: np.ndarray, rows: np.ndarray, num_iteration: int | None = None) -> np.ndarray:
    """Wyjście modelu dla wierszy `rows` (kwantyl zmiany /50 albo prawdopodobieństwo `y_z1`)."""
    if not rows.size:
        return np.zeros(0, dtype=np.float64)
    return m.predict(X[rows], num_iteration=num_iteration)
