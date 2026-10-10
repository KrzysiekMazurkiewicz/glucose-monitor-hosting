"""Podział w czasie (ml/PLAN.md 2.6): miesiące rozwojowe z fałdami zewnętrznymi i miesiące potwierdzenia.

Fałd: uczenie na wszystkich wcześniejszych danych, przerwa 1 dzień, ocena na miesiącu fałdu. Reguła progu i fałdy liczą
„ostatnie 90 dni z danymi” (dni bez odczytów CGM się nie liczą), więc przerwa w danych nie skraca okna kalibracji
(PLAN 12 pkt 4). Miesiące potwierdzenia nie są dotykane do etapu 5 (PLAN 1.1): `assign` tylko je oznacza.
"""

from __future__ import annotations

import datetime as dt
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd
import yaml

from ghml.normalize import TZ

CONFIG_DIR = Path(__file__).resolve().parents[1] / "config"


def load_config(person: str) -> dict:
    return yaml.safe_load((CONFIG_DIR / f"{person}.yaml").read_text(encoding="utf-8"))


def _month(ms: np.ndarray) -> np.ndarray:
    return pd.to_datetime(np.asarray(ms, dtype="int64"), unit="ms", utc=True).tz_convert(TZ).strftime("%Y-%m").to_numpy()


@dataclass(frozen=True)
class Split:
    dev: tuple[str, str]
    folds: tuple[str, ...]
    confirm: tuple[str, str]
    gap_days: int = 1
    calib_days: int = 90

    @classmethod
    def from_config(cls, cfg: dict) -> "Split":
        p = cfg["podzial"]
        return cls(tuple(p["rozwojowe"]), tuple(p["faldy"]), tuple(p["potwierdzenie"]), p.get("przerwa_dni", 1), p.get("okno_progu_dni_z_danymi", 90))

    def assign(self, t_ms: np.ndarray) -> np.ndarray:
        """'rozwojowe', 'potwierdzenie' albo '' (poza podziałem) dla każdej chwili."""
        m = _month(t_ms)
        dev = (m >= self.dev[0]) & (m <= self.dev[1])
        conf = (m >= self.confirm[0]) & (m <= self.confirm[1])
        return np.where(dev, "rozwojowe", np.where(conf, "potwierdzenie", ""))

    def fold_masks(self, t_ms: np.ndarray) -> list[tuple[str, np.ndarray, np.ndarray]]:
        """(miesiąc fałdu, maska uczenia, maska oceny): uczenie na wszystkim przed początkiem miesiąca minus przerwa."""
        t = np.asarray(t_ms, dtype="int64")
        m = _month(t)
        out = []
        for f in self.folds:
            y, mo = map(int, f.split("-"))
            start = int(dt.datetime(y, mo, 1, tzinfo=TZ).timestamp() * 1000)
            train = t < start - self.gap_days * 86_400_000
            out.append((f, train & (self.assign(t) == "rozwojowe"), m == f))
        return out


def last_days_with_data(days_with_data, before: dt.date, n: int = 90) -> list[dt.date]:
    """Ostatnie `n` dni z danymi przed dniem `before` (okno kalibracji progu i krzywej uczenia)."""
    d = sorted(x for x in days_with_data if x < before)
    return d[-n:]
