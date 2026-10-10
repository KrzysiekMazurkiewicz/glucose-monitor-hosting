"""Modele toru 1 (ml/PLAN.md 5): regresja logistyczna i LightGBM z ustawieniami domyślnymi, mocno uregulowane (duży
`min_data_in_leaf`, monotoniczność względem cukru i nachylenia), oraz wariant „alarm z prognozy”: regresja zmiany cukru na
30 min, alarm, gdy prognoza spada poniżej strojonego progu. Cechy MVP: CGM, czas i stan pętli; wpisy terapii nie są cechą.
Wynik każdej funkcji: większy = bardziej alarmowy (prawdopodobieństwo albo minus prognozowany cukier)."""

from __future__ import annotations

import numpy as np
import pandas as pd
from lightgbm import LGBMClassifier, LGBMRegressor
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

from ghml.features import CGM_KEYS, LOOP_KEYS, TIME_KEYS

# sensor (G6/G7) nie jest cechą, tylko podziałem wyników (TRENING.md 4: `sensor_g7` usunięta w etapie B)
MVP_FEATURES = TIME_KEYS + tuple(k for k in CGM_KEYS if k != "cgm_age_min") + ("cgm_age_min",) + LOOP_KEYS
MIN_LEAF = 200
L2 = 5.0


def matrix(df: pd.DataFrame) -> pd.DataFrame:
    return df.reindex(columns=list(MVP_FEATURES)).astype(float)


def _monotone(cols, signs: dict) -> list[int]:
    return [signs.get(c, 0) for c in cols]


def fit_predict(kind: str, train: pd.DataFrame, pred: pd.DataFrame, *, seed: int = 20261010) -> np.ndarray:
    """Uczy na `train` (wiersze treningowe z etykietą) i zwraca wynik alarmowy dla `pred`."""
    xtr, xpr = matrix(train), matrix(pred)
    if kind == "logistyczna":
        m = Pipeline([("imp", SimpleImputer(strategy="median", add_indicator=True, keep_empty_features=True)), ("sc", StandardScaler()),
                      ("lr", LogisticRegression(C=0.1, max_iter=3000))])  # fmt: skip
        m.fit(xtr, train["z1"].astype(int))
        return m.predict_proba(xpr)[:, 1]
    if kind == "lightgbm":
        m = LGBMClassifier(min_child_samples=MIN_LEAF, reg_lambda=L2, random_state=seed, verbose=-1, n_jobs=4,
                           monotone_constraints=_monotone(xtr.columns, {"cgm": -1, "slope15": -1, "slope30": -1}))  # fmt: skip
        m.fit(xtr, train["z1"].astype(int))
        return m.predict_proba(xpr)[:, 1]
    if kind == "prognoza":
        y = train["z4_30"] - train["cgm"]
        ok = y.notna() & train["cgm"].notna()
        m = LGBMRegressor(min_child_samples=MIN_LEAF, reg_lambda=L2, random_state=seed, verbose=-1, n_jobs=4,
                          monotone_constraints=_monotone(xtr.columns, {"slope15": 1, "slope30": 1}))  # fmt: skip
        m.fit(xtr[ok.to_numpy()], y[ok])
        return -(pred["cgm"].to_numpy(dtype=float) + m.predict(xpr))
    raise ValueError(kind)
