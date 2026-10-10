"""Polski kalendarz szkolny: wakacje, ferie zimowe według województw i przerwy świąteczne (PLAN 2.2 pkt 7 i 2.6).

Daty według rozporządzenia MEN z 11.08.2017 w sprawie organizacji roku szkolnego i komunikatów MEN o feriach,
sprawdzone 10.10.2026 w kalendarzach szkół. Pełny zakres: od roku szkolnego 2024/2025 do 20.12.2026; poza nim
kalendarz zwraca „nieznany”, a nie zgaduje. Ferie 2025 miały cztery tury, ferie 2026 trzy.
"""

from __future__ import annotations

import calendar
import datetime as dt
from dataclasses import dataclass

D = dt.date
COVERED = (D(2024, 9, 1), D(2026, 12, 20))

VOIVODESHIPS = (
    "dolnośląskie", "kujawsko-pomorskie", "lubelskie", "lubuskie", "łódzkie", "małopolskie", "mazowieckie", "opolskie",
    "podkarpackie", "podlaskie", "pomorskie", "śląskie", "świętokrzyskie", "warmińsko-mazurskie", "wielkopolskie",
    "zachodniopomorskie",
)  # fmt: skip


@dataclass(frozen=True)
class Break:
    kind: str  # "wakacje" | "ferie" | "przerwa świąteczna"
    start: dt.date
    end: dt.date  # włącznie
    regions: frozenset[str] | None = None  # None: cały kraj
    label: str = ""

    def days_in(self, first: dt.date, last: dt.date) -> int:
        lo, hi = max(first, self.start), min(last, self.end)
        return max(0, (hi - lo).days + 1)


def _ferie(start, end, regions, label):
    return Break("ferie", start, end, frozenset(regions), label)


BREAKS: tuple[Break, ...] = (
    Break("przerwa świąteczna", D(2024, 12, 23), D(2024, 12, 31), label="Boże Narodzenie"),
    _ferie(D(2025, 1, 20), D(2025, 2, 2), {"kujawsko-pomorskie", "lubuskie", "małopolskie", "świętokrzyskie", "wielkopolskie"}, "ferie 2025, tura 1"),
    _ferie(D(2025, 1, 27), D(2025, 2, 9), {"podlaskie", "warmińsko-mazurskie"}, "ferie 2025, tura 2"),
    _ferie(D(2025, 2, 3), D(2025, 2, 16), {"dolnośląskie", "mazowieckie", "opolskie", "zachodniopomorskie"}, "ferie 2025, tura 3"),
    _ferie(D(2025, 2, 17), D(2025, 3, 2), {"lubelskie", "łódzkie", "podkarpackie", "pomorskie", "śląskie"}, "ferie 2025, tura 4"),
    Break("przerwa świąteczna", D(2025, 4, 17), D(2025, 4, 22), label="Wielkanoc"),
    Break("wakacje", D(2025, 6, 28), D(2025, 8, 31), label="wakacje 2025"),
    Break("przerwa świąteczna", D(2025, 12, 22), D(2025, 12, 31), label="Boże Narodzenie"),
    _ferie(D(2026, 1, 19), D(2026, 2, 1), {"mazowieckie", "pomorskie", "podlaskie", "świętokrzyskie", "warmińsko-mazurskie"}, "ferie 2026, tura 1"),
    _ferie(D(2026, 2, 2), D(2026, 2, 15), {"dolnośląskie", "kujawsko-pomorskie", "łódzkie", "zachodniopomorskie", "małopolskie", "opolskie"}, "ferie 2026, tura 2"),
    _ferie(D(2026, 2, 16), D(2026, 3, 1), {"podkarpackie", "lubelskie", "wielkopolskie", "lubuskie", "śląskie"}, "ferie 2026, tura 3"),
    Break("przerwa świąteczna", D(2026, 4, 2), D(2026, 4, 7), label="Wielkanoc"),
    Break("wakacje", D(2026, 6, 27), D(2026, 8, 31), label="wakacje 2026"),
)


def month_bounds(month: str) -> tuple[dt.date, dt.date]:
    y, m = map(int, month.split("-"))
    return D(y, m, 1), D(y, m, calendar.monthrange(y, m)[1])


def month_summary(month: str, voivodeship: str | None = None) -> dict:
    """Dni wolne od szkoły w miesiącu: wakacje, przerwy świąteczne i ferie (dla województwa albo każda tura osobno)."""
    first, last = month_bounds(month)
    known = first >= COVERED[0] and last <= COVERED[1]
    out = {"miesiac": month, "kalendarz_znany": known, "dni": (last - first).days + 1, "wakacje": 0, "przerwy": 0, "ferie": None, "ferie_tury": {}}
    if not known:
        return out | {"etykieta": "nieznany"}
    for b in BREAKS:
        n = b.days_in(first, last)
        if not n:
            continue
        if b.kind == "wakacje":
            out["wakacje"] += n
        elif b.kind == "przerwa świąteczna":
            out["przerwy"] += n
        else:
            out["ferie_tury"][b.label] = n
            if voivodeship and voivodeship in b.regions:
                out["ferie"] = (out["ferie"] or 0) + n
    if voivodeship and out["ferie"] is None:
        out["ferie"] = 0
    out["etykieta"] = label_month(out, voivodeship)
    return out


def label_month(s: dict, voivodeship: str | None) -> str:
    if not s["kalendarz_znany"]:
        return "nieznany"
    if s["wakacje"] >= s["dni"] / 2:
        return "wakacje"
    parts = []
    if s["wakacje"]:
        parts.append(f"wakacje {s['wakacje']} dni")
    if voivodeship and s["ferie"]:
        parts.append(f"ferie {s['ferie']} dni")
    elif not voivodeship and s["ferie_tury"]:
        parts.append("ferie (zależnie od województwa)")
    if s["przerwy"]:
        parts.append(f"przerwa świąteczna {s['przerwy']} dni")
    return "szkoła" + (": " + ", ".join(parts) if parts else "")
