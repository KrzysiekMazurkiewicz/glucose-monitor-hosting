"""Mapa Platta (TRENING.md 5.3): wspólna skala wyników klasyfikatorów. Dla każdego modelu fałdu dwa parametry (a, b):
p' = σ(a·logit(p) + b), dopasowane metodą największej wiarygodności na walidacji wewnętrznej, która dla tego modelu jest
poza próbą. Bez regularyzacji i bez torcha czy LightGBM (sam numpy), żeby działało w każdym procesie."""

from __future__ import annotations

import numpy as np

EPS = 1e-6


def logit(p: np.ndarray) -> np.ndarray:
    p = np.clip(np.asarray(p, dtype=float), EPS, 1 - EPS)
    return np.log(p) - np.log1p(-p)


def _sigmoid(z: np.ndarray) -> np.ndarray:
    return 0.5 * (1 + np.tanh(0.5 * z))


def fit(p: np.ndarray, y: np.ndarray, iters: int = 100) -> tuple[float, float]:
    """(a, b) z regresji logistycznej `y` na logit(`p`) metodą Newtona. Bez dodatnich albo bez ujemnych: mapa tożsamościowa
    (1, 0), bo dwóch parametrów nie da się wtedy oszacować."""
    x = logit(p)
    y = np.asarray(y, dtype=float)
    ok = np.isfinite(x) & np.isfinite(y)
    x, y = x[ok], y[ok]
    if not x.size or y.min() == y.max():
        return 1.0, 0.0
    a, b = 1.0, 0.0
    for _ in range(iters):
        q = _sigmoid(a * x + b)
        w = q * (1 - q)
        g = np.array([((q - y) * x).sum(), (q - y).sum()])
        H = np.array([[(w * x * x).sum(), (w * x).sum()], [(w * x).sum(), w.sum()]]) + 1e-9 * np.eye(2)
        step = np.linalg.solve(H, g)
        a, b = a - step[0], b - step[1]
        if np.abs(step).max() < 1e-10:
            break
    return float(a), float(b)


def apply(p: np.ndarray, a: float, b: float) -> np.ndarray:
    """Skalibrowane prawdopodobieństwo; NaN zostaje NaN."""
    p = np.asarray(p, dtype=float)
    out = _sigmoid(a * logit(p) + b)
    return np.where(np.isfinite(p), out, np.nan)
