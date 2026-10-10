"""Podział w czasie (ml/PLAN.md 2.6, wersja 4): miesiące rozwojowe do granicy dziennej, fałdy na trzech poziomach
i potwierdzenie prospektywne.

Fałd: uczenie na wszystkich wcześniejszych danych, przerwa 1 dzień, ocena na miesiącu fałdu (przycięta do granicy
dziennej części rozwojowej). Poziomy fałdów (TRENING.md 1.2): strojenia (Optuna, E*/N*, wybór konfiguracji),
czyste (wynik główny karty) i opisowe. Reguła progu i fałdy liczą „ostatnie 90 dni z danymi” (dni bez odczytów CGM się
nie liczą), więc przerwa w danych nie skraca okna kalibracji (PLAN 12 pkt 4). Dane od `potwierdzenie.od_dnia` to
potwierdzenie prospektywne: `assign` tylko je oznacza, zbiór rozwojowy kończy się na `data_end_ms` (po czasie zdarzenia).

Druga osoba (TRENING.md 11, J0): część rozwojowa to miesiące `kalibracja` (zamiast `rozwojowe`), fałdy tylko
kalibracyjne, a po niej `potwierdzenie_wsteczne` (od dnia po kalibracji do dnia przed potwierdzeniem prospektywnym).
`assign` oznacza je jako „potwierdzenie_wsteczne”; maski fałdów (uczenie, ocena, walidacja wewnętrzna) biorą tylko
część rozwojową, więc nic z okna wstecznego nie trafia ani do uczenia, ani do oceny.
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
DAY_MS = 86_400_000
LEVELS = ("strojenia", "czyste", "opisowe", "kalibracyjne")
RETRO = "potwierdzenie_wsteczne"


def load_config(person: str) -> dict:
    return yaml.safe_load((CONFIG_DIR / f"{person}.yaml").read_text(encoding="utf-8"))


def _month(ms: np.ndarray) -> np.ndarray:
    return pd.to_datetime(np.asarray(ms, dtype="int64"), unit="ms", utc=True).tz_convert(TZ).strftime("%Y-%m").to_numpy()


def day_start_ms(day: dt.date | str) -> int:
    """Początek dnia (00:00) w Europe/Warsaw, w ms UTC; poprawny także w dni zmiany czasu."""
    d = dt.date.fromisoformat(day) if isinstance(day, str) else day
    return int(dt.datetime(d.year, d.month, d.day, tzinfo=TZ).timestamp() * 1000)


def day_end_ms(day: dt.date | str) -> int:
    """Ostatnia milisekunda dnia (23:59:59.999) w Europe/Warsaw."""
    d = dt.date.fromisoformat(day) if isinstance(day, str) else day
    return day_start_ms(d + dt.timedelta(days=1)) - 1


def month_start_ms(month: str) -> int:
    y, m = map(int, month.split("-"))
    return day_start_ms(dt.date(y, m, 1))


def month_end_ms(month: str) -> int:
    y, m = map(int, month.split("-"))
    return month_start_ms(f"{y + (m == 12)}-{m % 12 + 1:02d}") - 1


@dataclass(frozen=True)
class Split:
    dev: tuple[str, str]
    folds_tune: tuple[str, ...]
    folds_clean: tuple[str, ...]
    folds_descr: tuple[str, ...] = ()
    dev_to_day: str | None = None  # włącznie; None = do końca miesiąca dev[1]
    confirm_mode: str = "prospektywne"
    confirm_from_day: str | None = None
    partially_seen: tuple[str, ...] = ()
    gap_days: int = 1
    calib_days: int = 90
    inner_val_days: int = 21
    folds_calib: tuple[str, ...] = ()
    retro_from_day: str | None = None  # potwierdzenie wsteczne (osoba 2), włącznie
    retro_to_day: str | None = None

    def __post_init__(self):
        all_f = self.folds_tune + self.folds_clean + self.folds_descr + self.folds_calib
        if len(set(all_f)) != len(all_f):
            raise ValueError("ten sam miesiąc na dwóch poziomach fałdów")
        if any(not (self.dev[0] <= f <= self.dev[1]) for f in all_f):
            raise ValueError("fałd poza miesiącami rozwojowymi")
        if self.dev_to_day is not None and self.dev_to_day[:7] != self.dev[1]:
            raise ValueError("granica dzienna musi leżeć w ostatnim miesiącu rozwojowym")
        if self.confirm_mode != "prospektywne":
            raise ValueError(f"nieznany tryb potwierdzenia: {self.confirm_mode}")
        if (self.retro_from_day is None) != (self.retro_to_day is None):
            raise ValueError("potwierdzenie wsteczne: potrzebne od_dnia i do_dnia")
        if self.has_retro:
            if day_start_ms(self.retro_from_day) != self.data_end_ms + 1:
                raise ValueError("potwierdzenie wsteczne musi zaczynać się dzień po części rozwojowej (bez luki i bez nakładania)")
            if self.retro_to_day < self.retro_from_day:
                raise ValueError("potwierdzenie wsteczne: do_dnia przed od_dnia")
        if self.confirm_from_day is not None and day_start_ms(self.confirm_from_day) != self._before_confirm_ms + 1:
            raise ValueError("potwierdzenie musi zaczynać się dzień po granicy rozwojowej albo po potwierdzeniu wstecznym (bez luki i bez nakładania)")

    @classmethod
    def from_config(cls, cfg: dict) -> "Split":
        p = cfg["podzial"]
        conf = p.get("potwierdzenie") or {}
        if not isinstance(conf, dict):
            raise ValueError("podzial.potwierdzenie: oczekiwano {tryb, od_dnia} (PLAN 2.6 v4)")
        if ("kalibracja" in p) == ("rozwojowe" in p):
            raise ValueError("podzial: podaj albo `rozwojowe`, albo `kalibracja` (druga osoba, TRENING.md 11)")
        retro = p.get(RETRO) or {}
        if not isinstance(retro, dict):
            raise ValueError(f"podzial.{RETRO}: oczekiwano {{od_dnia, do_dnia}} (TRENING.md 11 J0.1)")
        return cls(
            dev=tuple(p.get("kalibracja") or p["rozwojowe"]), folds_tune=tuple(p.get("faldy_strojenia", ())),
            folds_clean=tuple(p.get("faldy_czyste", ())), folds_descr=tuple(p.get("faldy_opisowe", ())), dev_to_day=p.get("rozwojowe_do_dnia"),
            confirm_mode=conf.get("tryb", "prospektywne"), confirm_from_day=conf.get("od_dnia"),
            partially_seen=tuple(p.get("faldy_czesciowo_widziane", ())), gap_days=p.get("przerwa_dni", 1),
            calib_days=p.get("okno_progu_dni_z_danymi", 90), inner_val_days=p.get("walidacja_wewnetrzna_dni", 21),
            folds_calib=tuple(p.get("faldy_kalibracyjne", ())), retro_from_day=retro.get("od_dnia"), retro_to_day=retro.get("do_dnia"),
        )  # fmt: skip

    @property
    def has_retro(self) -> bool:
        return self.retro_from_day is not None

    @property
    def retro_from_ms(self) -> int | None:
        return day_start_ms(self.retro_from_day) if self.has_retro else None

    @property
    def retro_to_ms(self) -> int | None:
        """Ostatnia chwila potwierdzenia wstecznego (koniec dnia `retro_to_day`, Europe/Warsaw)."""
        return day_end_ms(self.retro_to_day) if self.has_retro else None

    @property
    def _before_confirm_ms(self) -> int:
        return self.retro_to_ms if self.has_retro else self.data_end_ms

    @property
    def dev_start_ms(self) -> int:
        return month_start_ms(self.dev[0])

    @property
    def data_end_ms(self) -> int:
        """Ostatnia chwila (czas zdarzenia) części rozwojowej: koniec dnia `dev_to_day` albo miesiąca `dev[1]`."""
        return day_end_ms(self.dev_to_day) if self.dev_to_day else month_end_ms(self.dev[1])

    @property
    def confirm_from_ms(self) -> int:
        return day_start_ms(self.confirm_from_day) if self.confirm_from_day else self._before_confirm_ms + 1

    @property
    def folds(self) -> tuple[str, ...]:
        """Wszystkie fałdy chronologicznie."""
        return tuple(sorted(self.folds_tune + self.folds_clean + self.folds_descr + self.folds_calib))

    def fold_level(self, fold: str) -> str:
        for lvl, fs in zip(LEVELS, (self.folds_tune, self.folds_clean, self.folds_descr, self.folds_calib)):
            if fold in fs:
                return lvl
        raise KeyError(fold)

    def assign(self, t_ms: np.ndarray) -> np.ndarray:
        """'rozwojowe', 'potwierdzenie_wsteczne', 'potwierdzenie' albo '' (poza podziałem) dla każdej chwili (po czasie
        zdarzenia)."""
        t = np.asarray(t_ms, dtype="int64")
        dev = (t >= self.dev_start_ms) & (t <= self.data_end_ms)
        retro = (t >= self.retro_from_ms) & (t <= self.retro_to_ms) if self.has_retro else np.zeros(t.shape, dtype=bool)
        conf = t >= self.confirm_from_ms
        return np.where(dev, "rozwojowe", np.where(retro, RETRO, np.where(conf, "potwierdzenie", "")))

    def fold_masks(self, t_ms: np.ndarray) -> list[tuple[str, np.ndarray, np.ndarray]]:
        """(miesiąc fałdu, maska uczenia, maska oceny) chronologicznie: uczenie na wszystkim przed początkiem miesiąca minus
        przerwa; ocena tylko w części rozwojowej (ostatni miesiąc do granicy dziennej)."""
        t = np.asarray(t_ms, dtype="int64")
        m = _month(t)
        dev = self.assign(t) == "rozwojowe"
        out = []
        for f in self.folds:
            train = t < month_start_ms(f) - self.gap_days * DAY_MS
            out.append((f, train & dev, (m == f) & dev))
        return out

    def inner_validation_masks(self, t_ms: np.ndarray, fold: str, days_with_data) -> tuple[np.ndarray, np.ndarray]:
        """(uczenie, walidacja wewnętrzna) w oknie uczenia fałdu (TRENING.md 1.3): walidacja = ostatnie `inner_val_days` dni
        z danymi przed przerwą fałdu, z 1 dniem przerwy po obu stronach. Służy tylko do wyboru E*/N* i Platt."""
        t = np.asarray(t_ms, dtype="int64")
        fold_train = (t < month_start_ms(fold) - self.gap_days * DAY_MS) & (self.assign(t) == "rozwojowe")
        before = (dt.datetime.fromtimestamp((month_start_ms(fold) - self.gap_days * DAY_MS) / 1000, TZ)).date()
        val_days = last_days_with_data(days_with_data, before, self.inner_val_days)
        if not val_days:
            return fold_train, np.zeros_like(fold_train)
        lo = day_start_ms(val_days[0])
        local_day = pd.to_datetime(t, unit="ms", utc=True).tz_convert(TZ).date
        val = fold_train & np.isin(local_day, np.array(val_days, dtype=object))
        train = fold_train & (t < lo - self.gap_days * DAY_MS)
        return train, val


def last_days_with_data(days_with_data, before: dt.date, n: int = 90) -> list[dt.date]:
    """Ostatnie `n` dni z danymi przed dniem `before` (okno kalibracji progu i krzywej uczenia)."""
    d = sorted(x for x in days_with_data if x < before)
    return d[-n:]
