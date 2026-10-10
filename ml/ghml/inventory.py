"""Inwentaryzacja danych jednej osoby (ml/PLAN.md 2.2, punkty 1–8), przed jakimkolwiek modelem.

Czyta wyłącznie eksport z ml/data/<osoba>/ (raw/*.jsonl i manifest.json) i zapisuje ml/data/<osoba>/inventory.md
z wykresami PNG obok. W raporcie są tylko podsumowania: liczby, rozkłady, miesiące. Strukturę dokumentów pokazuje
jako nazwy pól i typy, bez wartości. Na miesiącach potwierdzenia niczego nie ocenia (PLAN 1.1): liczy tylko
pokrycie, opóźnienia i epizody.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import re
import sys
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from ghml import normalize as nz
from ghml.export import DATA_ROOT, VERSION_KEY, forbidden_pattern, forbidden_terms_from_db, read_env_file
from ghml.labels import LEVEL1, LEVEL2, episodes_frame, find_episodes
from ghml.school_calendar import VOIVODESHIPS, month_summary
from ghml.splits import day_end_ms

MIN = 60_000
HOUR = 60 * MIN
DAY = 24 * HOUR
SLOT = 5 * MIN
SLOTS_PER_DAY = 288

IMPORT_GAP_MS = 5_000  # dokumenty wstawione w odstępach do 5 s to jedna paczka
IMPORT_MIN_DOCS, IMPORT_MIN_SPAN = 50, DAY  # paczka z czasami zdarzeń rozrzuconymi na dobę i więcej: import
BACKLOG_MIN_DOCS, BACKLOG_MIN_SPAN = 20, HOUR  # od godziny do doby: zaległa wysyłka (prawdziwe opóźnienie)
LATE_MONTH_MEDIAN_MIN = 60  # miesiąc z medianą opóźnienia powyżej 1 h (PLAN 2.2 pkt 2)
CHANGE_PERSIST_DAYS = 3  # zmiana reżimu liczy się, gdy nowa wartość trzyma się co najmniej 3 dni
# AAPS `configuration.insulin` (InsulinType) → nazwa i szczyt działania w min (TRENING.md 4); Free-Peak: szczyt z ustawienia
INSULIN_MODELS = {-1: ("nieznany", None), 0: ("Fast-Acting (stary model)", None), 1: ("Fast-Acting Prolonged (stary model)", None),
                  2: ("Rapid-Acting Oref", 75.0), 3: ("Ultra-Rapid Oref", 55.0), 4: ("Free-Peak Oref", None), 5: ("Lyumjev", 45.0)}  # fmt: skip
INSULIN_FILL_DAYS = 7  # dni bez `configuration` dziedziczą model z poprzedniego dnia najwyżej przez tydzień

CUT_MIN_CONFIRM_MONTHS, CUT_MIN_CONFIRM_L1, CUT_MIN_DEV_MONTHS = 6, 50, 6
CUT_FALLBACK_DEV_MONTHS = 4  # mniej rozwojowych dopuszczamy tylko po to, żeby potwierdzenie miało 6 miesięcy
FULL_MONTH_MIN_COVERAGE = 0.5  # miesiąc z pokryciem CGM poniżej 50% nie jest „pełny”
Z_SUM = 2.8  # 1,96 + 0,84: test dwustronny 5%, moc 80%

BOLUS_EVENTS = {"meal bolus", "correction bolus", "bolus", "snack bolus", "combo bolus", "bolus wizard"}

# kolory z palety referencyjnej (kolejność stała, nigdy cyklicznie)
C1, C2, C3, C4 = "#2a78d6", "#eb6834", "#1baf7a", "#eda100"
INK, INK2, MUTED, GRID, BASE, SURFACE = "#0b0b0b", "#52514e", "#898781", "#e1e0d9", "#c3c2b7", "#fcfcfb"


# --- pomocnicze ---------------------------------------------------------------------------------------------------------

def fnum(x: Any, nd: int = 1) -> str:
    """Liczba po polsku (przecinek dziesiętny); brak jako „–”."""
    if x is None or (isinstance(x, float) and not math.isfinite(x)):
        return "–"
    if isinstance(x, (int, np.integer)):
        return f"{int(x):,}".replace(",", " ")
    return f"{x:,.{nd}f}".replace(",", " ").replace(".", ",")


def fpct(x: Any, nd: int = 0) -> str:
    return "–" if x is None or (isinstance(x, float) and not math.isfinite(x)) else fnum(100 * x, nd) + "%"


def md_table(headers: list[str], rows: list[list[Any]]) -> str:
    if not rows:
        return "_(brak danych)_\n"
    out = ["| " + " | ".join(headers) + " |", "|" + "|".join("---" for _ in headers) + "|"]
    for r in rows:
        out.append("| " + " | ".join(str(c) for c in r) + " |")
    return "\n".join(out) + "\n"


def month_of(ms: int | None) -> str | None:
    return None if ms is None else dt.datetime.fromtimestamp(ms / 1000, nz.TZ).strftime("%Y-%m")


def local_day_series(ms: pd.Series) -> pd.Series:
    return pd.Series(nz.local_times(ms).date, index=ms.index)


def local_month_series(ms: pd.Series) -> pd.Series:
    return pd.Series(nz.local_times(ms).strftime("%Y-%m"), index=ms.index)


_OFFSET = re.compile(r"T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?([+-])(\d{2}):?(\d{2})$")


def text_offset_min(s: Any) -> float | None:
    """Przesunięcie strefy z tekstu daty ISO (np. „…T12:00:00+0100” → 60). „Z” to zapis w UTC, a nie strefa osoby: None."""
    if not isinstance(s, str):
        return None
    m = _OFFSET.search(s.strip())
    if not m:
        return None
    v = int(m.group(2)) * 60 + int(m.group(3))
    return float(v if m.group(1) == "+" else -v)


def fdur(minutes: float) -> str:
    """Czas w czytelnej jednostce: minuty, godziny albo doby."""
    if minutes is None or not math.isfinite(minutes):
        return "–"
    if abs(minutes) < 120:
        return fnum(minutes) + " min"
    if abs(minutes) < 48 * 60:
        return fnum(minutes / 60) + " h"
    return fnum(minutes / 1440) + " d"


def plural(n: int, one: str, few: str, many: str) -> str:
    """Odmiana po polsku: 1 paczka, 2–4 paczki, 5 paczek (12–14 też „paczek”)."""
    if n == 1:
        return f"{n} {one}"
    if n % 10 in (2, 3, 4) and n % 100 not in (12, 13, 14):
        return f"{n} {few}"
    return f"{n} {many}"


LANE_NAMES = {"zrodlo_cgm": "źródło CGM", "odstep_min": "odstęp odczytów (min)", "petla": "pętla", "klient": "klient NS",
              "wersja_aaps": "wersja AAPS", "dynamic_isf": "Dynamic ISF"}  # fmt: skip


def lane_name(col: str) -> str:
    return LANE_NAMES.get(col, col.replace("cfg_", "configuration."))


# --- struktura dokumentów (nazwy pól i typy, bez wartości) ------------------------------------------------------------

_DYNAMIC_KEY = re.compile(r"^(profil-[0-9a-f]{8}.*|dev-[0-9a-f]{10}|\d+|\[usunięto\]-.*)$")


def _type_name(v: Any) -> str:
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "logiczna"
    if isinstance(v, (int, float)):
        return "liczba"
    if isinstance(v, str):
        return "tekst"
    if isinstance(v, list):
        return "lista"
    if isinstance(v, dict):
        if "$oid" in v:
            return "ObjectId"
        if "$date" in v:
            return "data"
        if len(v) == 1 and next(iter(v)).startswith("$number"):
            return "liczba"
        return "obiekt"
    return type(v).__name__


@dataclass
class Schema:
    docs: int = 0
    paths: dict[str, dict[str, Any]] = field(default_factory=dict)

    def add(self, doc: dict, month: str | None) -> None:
        self.docs += 1
        seen: dict[str, str] = {}
        self._walk(doc, "", seen, 0)
        for p, t in seen.items():
            e = self.paths.get(p)
            if e is None:
                e = self.paths[p] = {"types": Counter(), "docs": 0, "first": month, "last": month}
            e["types"][t] += 1
            e["docs"] += 1
            if month:
                e["first"] = month if e["first"] is None else min(e["first"], month)
                e["last"] = month if e["last"] is None else max(e["last"], month)

    def _walk(self, v: Any, prefix: str, seen: dict[str, str], depth: int) -> None:
        if depth > 6:
            return
        if isinstance(v, dict) and _type_name(v) == "obiekt":
            for k, x in v.items():
                key = "<klucz>" if _DYNAMIC_KEY.match(k) else k
                p = f"{prefix}.{key}" if prefix else key
                seen.setdefault(p, _type_name(x))
                self._walk(x, p, seen, depth + 1)
        elif isinstance(v, list) and v:
            p = prefix + "[]"
            seen.setdefault(p, _type_name(v[0]))
            self._walk(v[0], p, seen, depth + 1)

    def rows(self, min_share: float = 0.001) -> tuple[list[list[Any]], int]:
        rows, hidden = [], 0
        for p in sorted(self.paths):
            e = self.paths[p]
            share = e["docs"] / self.docs if self.docs else 0
            if share < min_share:
                hidden += 1
                continue
            types = ", ".join(t for t, _ in e["types"].most_common())
            rows.append([f"`{p}`", types, fpct(share, 1), e["first"] or "–", e["last"] or "–"])
        return rows, hidden


# --- wczytanie eksportu -------------------------------------------------------------------------------------------------

def _num(v: Any) -> float:
    x = nz.as_number(v)
    return np.nan if x is None else x


def _str(v: Any) -> str | None:
    return v if isinstance(v, str) else None


def _event_type(v: Any) -> str:
    return "<brak>" if v is None or v in ("", "<none>") else str(v)


def _profile_summary(p: Any) -> dict[str, float] | None:
    """Suma bazy na dobę, średnie ISF i CR, średni cel i DIA z profilu Nightscouta (jeden wpis `store`) albo `profileJson`."""
    if not isinstance(p, dict):
        return None

    def sched(key: str) -> list[tuple[float, float]]:
        out = []
        for e in p.get(key) or []:
            if not isinstance(e, dict):
                continue
            secs = nz.as_number(e.get("timeAsSeconds"))
            if secs is None and isinstance(e.get("time"), str) and re.match(r"^\d{1,2}:\d{2}$", e["time"]):
                h, m = e["time"].split(":")
                secs = int(h) * 3600 + int(m) * 60
            val = nz.as_number(e.get("value"))
            if secs is not None and val is not None:
                out.append((secs, val))
        return sorted(out)

    def time_weighted(s: list[tuple[float, float]]) -> float:
        if not s:
            return np.nan
        total = 0.0
        for i, (secs, val) in enumerate(s):
            end = s[i + 1][0] if i + 1 < len(s) else 86400
            total += val * max(0.0, end - secs)
        return total / 86400

    basal = sched("basal")
    lo, hi = time_weighted(sched("target_low")), time_weighted(sched("target_high"))
    return {
        "baza_na_dobe": time_weighted(basal) * 24 if basal else np.nan,
        "isf": time_weighted(sched("sens")),
        "cr": time_weighted(sched("carbratio")),
        "cel": np.nanmean([lo, hi]) if not (np.isnan(lo) and np.isnan(hi)) else np.nan,
        "dia": _num(p.get("dia")),
        "jednostki": p.get("units") if isinstance(p.get("units"), str) else None,
    }


def _icfg(doc: dict) -> tuple[float, float]:
    """(szczyt w min, DIA w h) z `icfg` bolusa (AAPS 4.0+: `insulinPeakTime`, `insulinEndTime` w ms); NaN, gdy brak."""
    c = doc.get("icfg") if isinstance(doc.get("icfg"), dict) else {}
    peak, end = nz.as_number(c.get("insulinPeakTime")), nz.as_number(c.get("insulinEndTime"))
    return (peak / MIN if peak is not None else np.nan, end / HOUR if end is not None else np.nan)


def _versions(doc: dict) -> list[tuple[str, str]]:
    found: list[tuple[str, str]] = []

    def walk(v: Any, path: tuple[str, ...], depth: int) -> None:
        if depth > 4 or not isinstance(v, dict):
            return
        for k, x in v.items():
            if isinstance(x, str) and VERSION_KEY.match(k):
                found.append((".".join(path + (k,)), x))
            elif isinstance(x, dict):
                walk(x, path + (k,), depth + 1)

    walk(doc, (), 0)
    return found


def _flat_scalars(v: Any, prefix: str = "", depth: int = 0) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if not isinstance(v, dict) or depth > 1:
        return out
    for k, x in v.items():
        key = f"{prefix}{k}"
        if isinstance(x, (str, bool, int, float)):
            out[key] = x
        elif isinstance(x, dict):
            out.update(_flat_scalars(x, key + ".", depth + 1))
    return out


@dataclass
class Loaded:
    manifest: dict
    entries: pd.DataFrame
    treatments: pd.DataFrame
    devicestatus: pd.DataFrame
    config: pd.DataFrame
    profiles: pd.DataFrame
    schema: dict[str, Schema]


def load(person_dir: Path, until_ms: int | None = None) -> Loaded:
    """Wczytanie eksportu; z `until_ms` tylko dokumenty ze zdarzeniem najpóźniej w tej chwili (bez czasu zdarzenia
    zostają), np. inwentaryzacja samych miesięcy kalibracji osoby 2 (TRENING.md 11)."""
    manifest = json.loads((person_dir / "manifest.json").read_text(encoding="utf-8"))
    schema: dict[str, Schema] = {}
    rows: dict[str, list] = {"entries": [], "treatments": [], "devicestatus": [], "config": [], "profiles": []}
    for c in ("entries", "treatments", "devicestatus", "profile", "settings"):
        path = person_dir / "raw" / f"{c}.jsonl"
        if not path.exists():
            continue
        sch = schema[c] = Schema()
        for doc in nz.iter_raw(path):
            t = nz.event_time_ms(doc, c)
            if until_ms is not None and t is not None and t > until_ms:
                continue
            k, ksrc = nz.known_at_raw_ms(doc)
            sch.add(doc, month_of(t if t is not None else k))
            g = doc.get("_ghml") or {}
            v3 = "srvCreated" in doc
            if c == "entries":
                r = nz.cgm_reading(doc)
                rows["entries"].append(
                    (t, k, ksrc, r[1] if r else np.nan, _str(doc.get("type")), _str(doc.get("device")) or "brak",
                     g.get("device_class", "brak"), v3, _num(doc.get("utcOffset")), text_offset_min(doc.get("dateString")))
                )  # fmt: skip
            elif c == "treatments":
                pj = doc.get("profileJson")
                prof = None
                if isinstance(pj, str):
                    try:
                        prof = _profile_summary(json.loads(pj))
                    except ValueError:
                        prof = None
                rows["treatments"].append(
                    (t, k, ksrc, _event_type(doc.get("eventType")), _num(doc.get("insulin")), _num(doc.get("carbs")),
                     _str(doc.get("type")), doc.get("isSMB") if isinstance(doc.get("isSMB"), bool) else None,
                     _str(doc.get("reason")), _num(doc.get("duration")), _num(doc.get("percentage")),
                     g.get("enteredBy_class", "brak"), _str(doc.get("app")), v3, "identifier" in doc, "pumpId" in doc,
                     _str(doc.get("pumpType")), _num(doc.get("utcOffset")), doc.get("isValid") is False, prof, *_icfg(doc))
                )  # fmt: skip
            elif c == "devicestatus":
                op = doc.get("openaps") if isinstance(doc.get("openaps"), dict) else None
                sug = op.get("suggested") if op and isinstance(op.get("suggested"), dict) else None
                pred = sug.get("predBGs") if sug and isinstance(sug.get("predBGs"), dict) else None
                curves = ",".join(sorted(x for x in pred if isinstance(pred[x], list))) if pred else ""
                vers = _versions(doc)
                rows["devicestatus"].append(
                    (t, k, ksrc, _str(doc.get("device")) or "brak", g.get("device_class", "brak"), op is not None,
                     sug is not None, bool(op and isinstance(op.get("enacted"), dict)), bool(op and op.get("iob") is not None),
                     curves, nz.as_number(sug.get("carbsReq")) if sug else None, nz.parse_time_ms(sug.get("timestamp")) if sug else None,
                     bool(sug and "variable_sens" in sug), bool(sug and ("consoleLog" in sug or "consoleError" in sug)),
                     isinstance(doc.get("configuration"), dict), "loop" in doc, isinstance(doc.get("pump"), dict), v3,
                     json.dumps(vers, ensure_ascii=False) if vers else "")
                )  # fmt: skip
                if isinstance(doc.get("configuration"), dict) and t is not None:
                    rows["config"].append({"t": t, **_flat_scalars(doc["configuration"])})
            elif c == "profile":
                store = doc.get("store") if isinstance(doc.get("store"), dict) else {}
                default = doc.get("defaultProfile")
                summ = _profile_summary(store.get(default)) if isinstance(default, str) else None
                rows["profiles"].append({"t": t, "k": k, "profili_w_store": len(store), **(summ or {})})

    entries = pd.DataFrame(rows["entries"], columns=["t", "known", "known_src", "sgv", "type", "src", "src_class", "v3", "utc_offset", "text_offset"])
    treatments = pd.DataFrame(
        rows["treatments"],
        columns=["t", "known", "known_src", "event", "insulin", "carbs", "btype", "is_smb", "reason", "duration", "percentage",
                 "src_class", "app", "v3", "identifier", "pump_id", "pump_type", "utc_offset", "invalid", "profile_json", "icfg_peak_min", "icfg_dia_h"],
    )  # fmt: skip
    devicestatus = pd.DataFrame(
        rows["devicestatus"],
        columns=["t", "known", "known_src", "src", "src_class", "openaps", "suggested", "enacted", "iob", "curves", "carbs_req",
                 "sug_ts", "variable_sens", "console", "configuration", "loop", "pump", "v3", "versions"],
    )  # fmt: skip
    for df in (entries, treatments, devicestatus):
        for col in ("t", "known"):
            df[col] = pd.array(df[col], dtype="Int64")
    return Loaded(manifest, entries, treatments, devicestatus, pd.DataFrame(rows["config"]), pd.DataFrame(rows["profiles"]), schema)


# --- analizy ------------------------------------------------------------------------------------------------------------

@dataclass
class Months:
    """Miesiące lokalne od pierwszego do ostatniego dnia z odczytami CGM; częściowe: pierwszy i ostatni, jeśli ucięte."""
    first_day: dt.date
    last_day: dt.date
    names: list[str]

    @classmethod
    def from_days(cls, first: dt.date, last: dt.date) -> "Months":
        names = [str(p) for p in pd.period_range(first, last, freq="M")]
        return cls(first, last, names)

    def days_in(self, month: str) -> int:
        p = pd.Period(month, "M")
        lo = max(p.start_time.date(), self.first_day)
        hi = min(p.end_time.date(), self.last_day)
        return max(0, (hi - lo).days + 1)

    def partial(self, month: str) -> bool:
        return self.days_in(month) < pd.Period(month, "M").days_in_month


def _cgm_frame(entries: pd.DataFrame) -> pd.DataFrame:
    x = entries[entries["sgv"].notna() & entries["t"].notna()]
    return pd.DataFrame({"t": x["t"].astype("int64").to_numpy(), "sgv": x["sgv"].to_numpy(), "src": x["src"].to_numpy(),
                         "known": x["known"].to_numpy(dtype="float64", na_value=np.nan), "src_class": x["src_class"].to_numpy()})  # fmt: skip


def cgm_cleaning(entries: pd.DataFrame) -> pd.DataFrame:
    """Odczyty CGM odrzucone przy czyszczeniu strumienia (TRENING.md 11 J0.2), na miesiąc lokalny: duplikaty (ten sam czas
    i źródło), reguła A (to samo źródło bliżej niż połowa odstępu sensora od przyjętego) i reguła między źródłami; reszta zostaje."""
    x = _cgm_frame(entries)
    if x.empty:
        return pd.DataFrame(columns=["miesiac", "odczyty", "duplikaty", "regula_a", "miedzy_zrodlami", "zostaje"])
    d0 = x.sort_values("t", kind="stable").drop_duplicates(["src", "t"], keep="last")
    order = pd.to_numeric(d0["known"], errors="coerce").fillna(np.inf).to_numpy(dtype=float)
    d1 = d0[nz.same_source_keep(d0["t"].to_numpy(dtype="int64"), d0["src"].to_numpy(), order, nz.same_source_window_ms(d0["src_class"]))]
    d2 = nz.dedup_cgm(x)

    def per_month(frame: pd.DataFrame) -> pd.Series:
        return local_month_series(frame["t"].astype("int64")).value_counts()

    out = pd.DataFrame({"odczyty": per_month(x), "po0": per_month(d0), "po1": per_month(d1), "zostaje": per_month(d2)}).fillna(0).astype(int)
    out["duplikaty"] = out["odczyty"] - out["po0"]
    out["regula_a"] = out["po0"] - out["po1"]
    out["miedzy_zrodlami"] = out["po1"] - out["zostaje"]
    out.index.name = "miesiac"
    return out.sort_index().reset_index()[["miesiac", "odczyty", "duplikaty", "regula_a", "miedzy_zrodlami", "zostaje"]]


def cgm_series(entries: pd.DataFrame) -> pd.DataFrame:
    d = nz.dedup_cgm(_cgm_frame(entries))
    cls = entries.drop_duplicates("src").set_index("src")["src_class"]
    d["src_class"] = d["src"].map(cls).fillna("brak")
    d["month"] = local_month_series(d["t"])
    d["cadence"] = nz.cadence_minutes(d)
    return d


def cgm_coverage(d: pd.DataFrame, months: Months) -> pd.DataFrame:
    rows = []
    gaps = np.diff(d["t"].to_numpy())
    gap_month = d["month"].to_numpy()[:-1]
    for m in months.names:
        days = months.days_in(m)
        g = d[d["month"] == m]
        slots = (g["t"] // SLOT).nunique()
        gm = gaps[gap_month == m] if gaps.size else np.zeros(0)
        main = g[g["main"]]
        cls = main["src_class"].value_counts(normalize=True)
        day_cad = g.groupby("day")["cadence"].first()
        rows.append({
            "miesiac": m, "dni": days, "czesciowy": months.partial(m), "odczyty": len(g),
            "pokrycie": slots / (days * SLOTS_PER_DAY) if days else np.nan,
            "odczyty_na_dobe": len(g) / days if days else np.nan,
            "przerwy_15min": int((gm > 15 * MIN).sum()), "przerwy_1h": int((gm > HOUR).sum()), "przerwy_6h": int((gm > 6 * HOUR).sum()),
            "najdluzsza_h": float(gm.max() / HOUR) if gm.size else np.nan,
            "dni_co_1_min": float((day_cad == 1).mean()) if len(day_cad) else np.nan,
            "zrodlo": cls.index[0] if len(cls) else "–", "zrodlo_udzial": float(cls.iloc[0]) if len(cls) else np.nan,
            "zrodel": int(g["src"].nunique()),
        })  # fmt: skip
    return pd.DataFrame(rows)


def devicestatus_coverage(ds: pd.DataFrame, months: Months) -> pd.DataFrame:
    x = ds[ds["t"].notna()].copy()
    if x.empty:
        return pd.DataFrame({"miesiac": months.names})
    x["day"] = local_day_series(x["t"].astype("int64"))
    x["month"] = local_month_series(x["t"].astype("int64"))
    x["pred"] = x["curves"] != ""
    x["carbs_req_present"] = x["carbs_req"].notna()
    x["uam"] = x["curves"].str.contains("UAM")
    rows = []
    for m in months.names:
        days = months.days_in(m)
        g = x[x["month"] == m]
        sug = g[g["suggested"]]
        slots = (sug["sug_ts"].dropna().astype("int64") // SLOT).nunique() if len(sug) else 0

        def share(col: str) -> float:
            return g.loc[g[col], "day"].nunique() / days if days else np.nan

        rows.append({
            "miesiac": m, "dokumenty": len(g), "na_dobe": len(g) / days if days else np.nan,
            "dni_suggested": share("suggested"), "dni_predBGs": share("pred"), "dni_carbsReq": share("carbs_req_present"),
            "dni_iob": share("iob"), "dni_configuration": share("configuration"), "dni_loop": share("loop"),
            "petla_pokrycie_5min": slots / (days * SLOTS_PER_DAY) if days else np.nan,
            "uam_w_suggested": float(sug["uam"].mean()) if len(sug) else np.nan,
            "variable_sens_w_suggested": float(sug["variable_sens"].mean()) if len(sug) else np.nan,
            "consoleLog": float(sug["console"].mean()) if len(sug) else np.nan,
        })  # fmt: skip
    return pd.DataFrame(rows)


def latency_table(df: pd.DataFrame, src_col: str = "src_class") -> pd.DataFrame:
    """Opóźnienie (known_at − czas zdarzenia, minuty) na źródło i miesiąc: liczba, mediana, p95, maksimum, udziały."""
    x = df[df["t"].notna() & df["known"].notna()]
    if x.empty:
        return pd.DataFrame(columns=["zrodlo", "miesiac", "n", "mediana", "p95", "max", "ujemne", "ponad_1h", "srvCreated"])
    lat = (x["known"].astype("int64") - x["t"].astype("int64")) / MIN
    g = pd.DataFrame({"zrodlo": x[src_col].to_numpy(), "miesiac": local_month_series(x["t"].astype("int64")).to_numpy(),
                      "lat": lat.to_numpy(), "srv": (x["known_src"] == "srvCreated").to_numpy()})  # fmt: skip
    out = g.groupby(["zrodlo", "miesiac"]).agg(
        n=("lat", "size"), mediana=("lat", "median"), p95=("lat", lambda s: float(np.percentile(s, 95))), max=("lat", "max"),
        ujemne=("lat", lambda s: float((s < -1).mean())), ponad_1h=("lat", lambda s: float((s > 60).mean())), srvCreated=("srv", "mean"),
    )  # fmt: skip
    return out.reset_index()


def insertion_clusters(known_ms: np.ndarray, event_ms: np.ndarray, gap_ms: int = IMPORT_GAP_MS) -> pd.DataFrame:
    """Paczki dokumentów wstawionych tuż po sobie (odstęp ≤ gap_ms) z rozrzutem czasów zdarzeń w środku paczki."""
    cols = ["start", "end", "n", "ev_min", "ev_max", "span", "rodzaj"]
    ok = ~(pd.isna(known_ms) | pd.isna(event_ms))
    k = np.asarray(known_ms, dtype="float64")[ok]
    e = np.asarray(event_ms, dtype="float64")[ok]
    if k.size == 0:
        return pd.DataFrame(columns=cols)
    order = np.argsort(k, kind="stable")
    k, e = k[order], e[order]
    cid = np.concatenate([[0], np.cumsum(np.diff(k) > gap_ms)])
    g = pd.DataFrame({"cid": cid, "k": k, "e": e}).groupby("cid").agg(start=("k", "min"), end=("k", "max"), n=("k", "size"), ev_min=("e", "min"), ev_max=("e", "max"))
    g["span"] = g["ev_max"] - g["ev_min"]
    g["rodzaj"] = np.where((g["n"] >= IMPORT_MIN_DOCS) & (g["span"] >= IMPORT_MIN_SPAN), "import",
                           np.where((g["n"] >= BACKLOG_MIN_DOCS) & (g["span"] >= BACKLOG_MIN_SPAN), "zaległa wysyłka", ""))  # fmt: skip
    return g[g["rodzaj"] != ""].reset_index(drop=True)[cols]


def episodes(d: pd.DataFrame) -> dict[str, pd.DataFrame]:
    t, v, cad = d["t"].to_numpy(), d["sgv"].to_numpy(), d["cadence"].to_numpy()
    return {
        "l1": episodes_frame(find_episodes(t, v, cad, threshold=LEVEL1), 1),
        "l2": episodes_frame(find_episodes(t, v, cad, threshold=LEVEL2), 2),
        "l1_strict": episodes_frame(find_episodes(t, v, cad, threshold=LEVEL1, last_reading_counts=False), 1),
    }


def episodes_by_month(ep: dict[str, pd.DataFrame], cov: pd.DataFrame) -> pd.DataFrame:
    rows = []
    for _, c in cov.iterrows():
        m = c["miesiac"]
        e1, e2 = ep["l1"][ep["l1"]["month"] == m], ep["l2"][ep["l2"]["month"] == m]
        hours = c["pokrycie"] * c["dni"] * 24 if c["dni"] else np.nan
        dur = e1.loc[~e1["censored"].astype(bool), "duration_min"].astype(float)
        rows.append({
            "miesiac": m, "l1": len(e1), "l1_dzien": int((~e1["night"].astype(bool)).sum()), "l1_noc": int(e1["night"].astype(bool).sum()),
            "l2": len(e2), "l2_dzien": int((~e2["night"].astype(bool)).sum()), "l2_noc": int(e2["night"].astype(bool).sum()),
            "l1_bez_konca": int(e1["censored"].astype(bool).sum()), "l1_mediana_min": float(dur.median()) if len(dur) else np.nan,
            "l1_na_100h": len(e1) / hours * 100 if hours else np.nan,
            "l1_wariant_ostry": int((ep["l1_strict"]["month"] == m).sum()),
            "dni_z_epizodem": int(e1["start_ms"].map(lambda s: dt.datetime.fromtimestamp(s / 1000, nz.TZ).date()).nunique()) if len(e1) else 0,
        })  # fmt: skip
    return pd.DataFrame(rows)


def bolus_kind(row) -> str | None:
    """NORMAL / SMB / PRIMING z pola `type` (PLAN 2.3), a w starszych dokumentach v1 z `isSMB` i rodzaju wpisu."""
    if not (isinstance(row.insulin, float) and row.insulin > 0):
        return None
    if row.btype in ("NORMAL", "SMB", "PRIMING"):
        return row.btype
    if row.is_smb is True:
        return "SMB"
    if row.event.lower() in BOLUS_EVENTS:
        return "NORMAL?"
    return None


def therapy_by_month(tr: pd.DataFrame, d: pd.DataFrame, months: Months) -> pd.DataFrame:
    x = tr[tr["t"].notna() & ~tr["invalid"]].copy()
    if x.empty:
        return pd.DataFrame({"miesiac": months.names})
    x["month"] = local_month_series(x["t"].astype("int64"))
    x["kind"] = [bolus_kind(r) for r in x.itertuples()]
    carbs = x[x["carbs"].fillna(0) > 0]
    # prawdopodobne leczenie niskiego: węglowodany w oknie [−30, +10] min od odczytu poniżej 70
    low_t = np.sort(d.loc[d["sgv"] < 70, "t"].to_numpy())
    ct = carbs["t"].astype("int64").to_numpy()
    if low_t.size and ct.size:
        i = np.searchsorted(low_t, ct - 30 * MIN)
        hypo = (i < low_t.size) & (low_t[np.minimum(i, low_t.size - 1)] <= ct + 10 * MIN)
    else:
        hypo = np.zeros(ct.size, bool)
    carbs = carbs.assign(hypo=hypo)
    ev = x["event"].str.lower()
    rows = []
    for m in months.names:
        days = months.days_in(m)
        g, cg = x[x["month"] == m], carbs[carbs["month"] == m]
        e = ev[x["month"] == m]
        tt = g[e.isin(["temporary target", "temp target"])]
        k = g["kind"].value_counts()
        ins = g.groupby("kind")["insulin"].sum()
        bolus_total = ins.get("NORMAL", 0) + ins.get("NORMAL?", 0)
        rows.append({
            "miesiac": m, "dni": days,
            "bolus_normal_na_dobe": (k.get("NORMAL", 0) + k.get("NORMAL?", 0)) / days if days else np.nan,
            "bolus_bez_typu": int(k.get("NORMAL?", 0)), "smb_na_dobe": k.get("SMB", 0) / days if days else np.nan,
            "priming": int(k.get("PRIMING", 0)),
            "smb_udzial_insuliny": ins.get("SMB", 0) / (ins.get("SMB", 0) + bolus_total) if (ins.get("SMB", 0) + bolus_total) > 0 else np.nan,
            "wegle_wpisy_na_dobe": len(cg) / days if days else np.nan, "wegle_g_na_dobe": cg["carbs"].sum() / days if days else np.nan,
            "carb_correction": int((e == "carb correction").sum()), "wegle_do_20g": int((cg["carbs"] <= 20).sum()),
            "wegle_przy_niskim": int(cg["hypo"].sum()),
            "cel_tymczasowy": len(tt), "cel_activity": int((tt["reason"].str.lower() == "activity").sum()),
            "cel_hypo": int((tt["reason"].str.lower() == "hypo").sum()), "cel_eating_soon": int((tt["reason"].str.lower() == "eating soon").sum()),
            "cel_inny": int((~tt["reason"].str.lower().isin(["activity", "hypo", "eating soon"])).sum()),
            "exercise": int((e == "exercise").sum()), "site_change": int((e == "site change").sum()),
            "sensor": int(e.isin(["sensor change", "sensor start"]).sum()), "insulin_change": int((e == "insulin change").sum()),
            "profile_switch": int((e == "profile switch").sum()), "temp_basal": int((e == "temp basal").sum()),
            "openaps_offline": int((e == "openaps offline").sum()), "note_profileJson": int(g["profile_json"].notna().sum()),
        })  # fmt: skip
    return pd.DataFrame(rows)


def event_types(tr: pd.DataFrame) -> pd.DataFrame:
    x = tr[tr["t"].notna()].copy()
    x["month"] = local_month_series(x["t"].astype("int64"))
    return x.pivot_table(index="event", columns="month", values="t", aggfunc="size", fill_value=0)


def client_by_month(df: pd.DataFrame, months: Months) -> pd.Series:
    x = df[df["t"].notna()]
    if x.empty:
        return pd.Series(np.nan, index=months.names)
    m = local_month_series(x["t"].astype("int64"))
    return x.groupby(m)["v3"].mean().reindex(months.names)


def versions_daily(ds: pd.DataFrame) -> pd.DataFrame:
    """Wersja AAPS na dobę: najczęstsza wartość pola z wersją w devicestatus (pierwsze znalezione pole w dokumencie)."""
    x = ds[(ds["versions"] != "") & ds["t"].notna()]
    if x.empty:
        return pd.DataFrame(columns=["day", "pole", "wersja"])
    first = x["versions"].map(lambda s: json.loads(s)[0])
    out = pd.DataFrame({"day": local_day_series(x["t"].astype("int64")).to_numpy(), "pole": [p for p, _ in first], "wersja": [v for _, v in first]})
    return out.groupby("day").agg(pole=("pole", lambda s: s.mode().iloc[0]), wersja=("wersja", lambda s: s.mode().iloc[0])).reset_index()


def daily_regimes(d: pd.DataFrame, ds: pd.DataFrame, cfg: pd.DataFrame) -> pd.DataFrame:
    """Wartości kategorii reżimu na dobę lokalną: sensor, odstęp odczytów, wersja AAPS, Dynamic ISF, klient, pętla, algorytm."""
    main = d[d["main"]]
    by_day = pd.DataFrame({
        "zrodlo_cgm": main.groupby("day")["src_class"].agg(lambda s: s.mode().iloc[0]),
        "odstep_min": d.groupby("day")["cadence"].first(),
    })  # fmt: skip
    x = ds[ds["t"].notna()].copy()
    if not x.empty:
        x["day"] = local_day_series(x["t"].astype("int64"))
        g = x.groupby("day")
        sug = x[x["suggested"]].groupby("day")
        by_day = by_day.join(pd.DataFrame({
            "petla": g["suggested"].any().map({True: "tak", False: "nie"}),
            "dynamic_isf": sug["variable_sens"].mean().map(lambda s: "tak" if s > 0.5 else "nie"),
            "klient": g["v3"].mean().map(lambda s: "v3" if s > 0.5 else "v1"),
        }), how="outer")  # fmt: skip
        v = versions_daily(ds)
        if not v.empty:
            by_day = by_day.join(v.set_index("day")["wersja"].rename("wersja_aaps"), how="outer")
    if not cfg.empty:
        c = cfg.copy()
        c["day"] = local_day_series(c["t"].astype("int64"))
        for col in [k for k in c.columns if k.lower() in ("aps", "algorithm", "smoothing", "sensitivity", "insulin", "bgsource", "pump")]:
            by_day = by_day.join(c.groupby("day")[col].agg(lambda s: s.dropna().astype(str).mode().iloc[0] if s.notna().any() else None).rename(f"cfg_{col}"), how="outer")
    by_day.index.name = "day"
    return by_day.sort_index()


def regime_changes(daily: pd.DataFrame, persist: int = CHANGE_PERSIST_DAYS) -> pd.DataFrame:
    """Zmiany kategorii, które utrzymały się co najmniej `persist` dni z danymi."""
    rows = []
    for col in daily.columns:
        s = daily[col].dropna()
        if s.empty:
            continue
        runs = (s != s.shift()).cumsum()
        segs = s.groupby(runs).agg(["first", "size"])
        segs["start"] = s.groupby(runs).apply(lambda r: r.index[0]).to_numpy()
        stable = segs[segs["size"] >= persist]
        prev = None
        for _, r in stable.iterrows():
            if prev is not None and r["first"] != prev:
                rows.append({"dzien": r["start"], "co": col, "z": prev, "na": r["first"]})
            prev = r["first"]
    return pd.DataFrame(rows, columns=["dzien", "co", "z", "na"]).sort_values("dzien").reset_index(drop=True)


def profile_changes(profiles: pd.DataFrame, tr: pd.DataFrame, threshold: float = 0.15) -> pd.DataFrame:
    """Duże zmiany profilu: baza na dobę, średnie ISF lub CR różne o więcej niż 15% od poprzedniego profilu."""
    items = []
    if not profiles.empty and "t" in profiles:
        for r in profiles.dropna(subset=["t"]).sort_values("t").itertuples():
            items.append(("profil Nightscouta", int(r.t), {k: getattr(r, k, np.nan) for k in ("baza_na_dobe", "isf", "cr")}))
    x = tr[tr["profile_json"].notna() & tr["t"].notna()]
    for r in x.sort_values("t").itertuples():
        items.append(("profil obowiązujący AAPS", int(r.t), {k: r.profile_json.get(k, np.nan) for k in ("baza_na_dobe", "isf", "cr")}))
    rows = []
    for source in ("profil Nightscouta", "profil obowiązujący AAPS"):
        prev = None
        for s, t, vals in sorted((i for i in items if i[0] == source), key=lambda i: i[1]):
            if prev is not None:
                diffs = {k: (vals[k] - prev[k]) / prev[k] for k in vals if prev.get(k) and np.isfinite(prev[k]) and np.isfinite(vals[k]) and prev[k] != 0}
                big = {k: v for k, v in diffs.items() if abs(v) > threshold}
                if big:
                    rows.append({"dzien": dt.datetime.fromtimestamp(t / 1000, nz.TZ).date(), "zrodlo": s, **{f"zmiana_{k}": v for k, v in big.items()}})
            prev = vals
    return pd.DataFrame(rows)


def native_latency(frames: dict[str, pd.DataFrame], import_end: int | None) -> dict[str, dict[str, Any]]:
    """Opóźnienie tylko dla dokumentów wstawionych po ostatnim imporcie (prawdziwe `known_at`): liczba, mediana, p95, maksimum, okres."""
    out = {}
    for c, df in frames.items():
        x = df[df["known"].notna() & df["t"].notna()]
        if import_end is not None:
            x = x[x["known"].astype("int64") > import_end]
        if x.empty:
            out[c] = {"n": 0}
            continue
        k = x["known"].astype("int64")
        lat = (k - x["t"].astype("int64")) / MIN
        out[c] = {"n": int(len(x)), "mediana": float(lat.median()), "p95": float(np.percentile(lat, 95)), "max": float(lat.max()),
                  "ponad_15min": float((lat > 15).mean()), "od": dt.datetime.fromtimestamp(int(k.min()) / 1000, nz.TZ).date().isoformat(),
                  "do": dt.datetime.fromtimestamp(int(k.max()) / 1000, nz.TZ).date().isoformat(),
                  "dni": (int(k.max()) - int(k.min())) / DAY}  # fmt: skip
    return out


def mde_proportion(n: float, p_disc: float) -> float:
    """Minimalny wykrywalny efekt dla różnicy odsetków w parach (PLAN 2.2): około 2,8 × √(p_niezgodnych / n)."""
    return Z_SUM * math.sqrt(p_disc / n) if n > 0 else math.inf


def mde_mean(n: float, sd: float) -> float:
    """Minimalna wykrywalna średnia różnica w parach (minuty wyprzedzenia): 2,8 × SD / √n."""
    return Z_SUM * sd / math.sqrt(n) if n > 0 else math.inf


def propose_cut(per_month: pd.DataFrame) -> dict[str, Any]:
    """Najpóźniejsze cięcie, przy którym potwierdzenie ma ≥ 6 pełnych miesięcy i ≥ 50 epizodów poziomu 1 (PLAN 2.2).

    `per_month`: kolumny miesiac, czesciowy, l1, l1_dzien, l1_noc, l2 (miesiące rosnąco), opcjonalnie pokrycie i dni.
    Pełny miesiąc: nieucięty i z pokryciem CGM co najmniej 50%. „Miesiące danych”: dni × pokrycie / 30,44.
    Gdy rozwojowych pełnych miesięcy jest mniej niż 6, pierwszeństwo ma potwierdzenie (PLAN), byle rozwojowych było ≥ 4."""
    m = per_month.reset_index(drop=True).copy()
    cov = (m["pokrycie"] if "pokrycie" in m else pd.Series(1.0, index=m.index)).fillna(0)
    days = m["dni"] if "dni" in m else pd.Series(30.44, index=m.index)
    m["pelny"] = ~m["czesciowy"].astype(bool) & (cov >= FULL_MONTH_MIN_COVERAGE)
    m["mies_danych"] = days * cov / 30.44
    cands = []
    for k in range(len(m) - 1):
        dev, conf = m.iloc[: k + 1], m.iloc[k + 1 :]
        cands.append({
            "ostatni_rozwojowy": m.loc[k, "miesiac"], "rozwojowe": int(dev["pelny"].sum()), "rozwojowe_danych": float(dev["mies_danych"].sum()),
            "potwierdzenie": int(conf["pelny"].sum()), "potwierdzenie_danych": float(conf["mies_danych"].sum()),
            "l1_rozwojowe": int(dev["l1"].sum()), "l1_potw": int(conf["l1"].sum()), "l1_potw_dzien": int(conf["l1_dzien"].sum()),
            "l1_potw_noc": int(conf["l1_noc"].sum()), "l2_potw": int(conf["l2"].sum()),
        })  # fmt: skip
    c = pd.DataFrame(cands)
    if c.empty:
        return {"wybrane": None, "kandydaci": c, "powod": "za mało miesięcy"}
    conf_ok = (c["potwierdzenie"] >= CUT_MIN_CONFIRM_MONTHS) & (c["l1_potw"] >= CUT_MIN_CONFIRM_L1)
    ok = c[conf_ok & (c["rozwojowe"] >= CUT_MIN_DEV_MONTHS)]
    if not ok.empty:
        return {"wybrane": ok.iloc[-1].to_dict(), "kandydaci": c, "powod": "spełnia warunki PLAN 2.2"}
    ok = c[conf_ok & (c["rozwojowe"] >= CUT_FALLBACK_DEV_MONTHS)]
    if not ok.empty:
        r = ok.iloc[-1]
        return {"wybrane": r.to_dict(), "kandydaci": c,
                "powod": f"potwierdzenie spełnia PLAN 2.2, ale pełnych miesięcy rozwojowych jest tylko {int(r['rozwojowe'])} (mniej niż {CUT_MIN_DEV_MONTHS}), więc mniej fałdów"}  # fmt: skip
    six = c[(c["potwierdzenie"] >= CUT_MIN_CONFIRM_MONTHS) & (c["rozwojowe"] >= CUT_FALLBACK_DEV_MONTHS)]
    if not six.empty:
        return {"wybrane": six.iloc[-1].to_dict(), "kandydaci": c, "powod": "za mało epizodów na 50 w potwierdzeniu; 6 miesięcy potwierdzenia"}
    half = c.iloc[(c["rozwojowe"] - c["potwierdzenie"]).abs().argmin()]
    return {"wybrane": half.to_dict(), "kandydaci": c, "powod": "za mało miesięcy na 6 + 6; podział mniej więcej po połowie"}


# --- wykresy ------------------------------------------------------------------------------------------------------------

def _style(ax, title: str | None = None) -> None:
    ax.set_facecolor(SURFACE)
    for s in ("top", "right"):
        ax.spines[s].set_visible(False)
    for s in ("left", "bottom"):
        ax.spines[s].set_color(BASE)
    ax.tick_params(colors=INK2, labelsize=8, length=0)
    ax.grid(axis="y", color=GRID, linewidth=0.8)
    ax.set_axisbelow(True)
    if title:
        ax.set_title(title, loc="left", fontsize=10, color=INK, pad=8)


def _month_ticks(ax, months: list[str]) -> None:
    step = max(1, len(months) // 14)
    ax.set_xticks(range(0, len(months), step))
    ax.set_xticklabels(months[::step], rotation=45, ha="right")


def _cut_line(ax, months: list[str], cut_month: str | None, label: bool = True) -> None:
    if cut_month in months:
        x = months.index(cut_month) + 0.5
        ax.axvline(x, color=INK2, linewidth=1, linestyle=(0, (4, 3)))
        if label:
            ax.annotate("cięcie", (x, 1), xycoords=("data", "axes fraction"), xytext=(4, 2), textcoords="offset points", fontsize=8, color=INK2, va="bottom")


def chart_coverage(cov: pd.DataFrame, dsc: pd.DataFrame, path: Path, cut_month: str | None) -> None:
    import matplotlib.pyplot as plt

    months = cov["miesiac"].tolist()
    fig, axes = plt.subplots(2, 1, figsize=(9, 5.6), sharex=True, facecolor=SURFACE)
    alpha = np.where(cov["czesciowy"], 0.45, 1.0)
    for ax, values, title in (
        (axes[0], cov["pokrycie"].to_numpy() * 100, "CGM: odsetek 5-minutowych okien z odczytem (%)"),
        (axes[1], dsc.get("dni_suggested", pd.Series(np.nan, index=cov.index)).to_numpy() * 100, "Pętla: odsetek dni z openaps.suggested (%)"),
    ):
        _style(ax, title)
        for i, (v, a) in enumerate(zip(values, alpha)):
            if np.isfinite(v):
                ax.bar(i, v, width=0.72, color=C1, alpha=a, linewidth=0)
        ax.axhline(80, color=MUTED, linewidth=0.8, linestyle=(0, (2, 2)))
        ax.set_ylim(0, 105)
        _cut_line(ax, months, cut_month, label=ax is axes[0])
    _month_ticks(axes[1], months)
    fig.text(0.01, 0.005, "Jaśniejsze słupki: miesiące częściowe. Linia przerywana: 80%.", fontsize=7.5, color=MUTED)
    fig.tight_layout(rect=(0, 0.02, 1, 1))
    fig.savefig(path, dpi=150, facecolor=SURFACE)
    plt.close(fig)


def chart_episodes(per: pd.DataFrame, path: Path, cut_month: str | None) -> None:
    import matplotlib.pyplot as plt
    from matplotlib.ticker import MaxNLocator

    months = per["miesiac"].tolist()
    fig, axes = plt.subplots(2, 1, figsize=(9, 5.6), sharex=True, facecolor=SURFACE)
    for ax, lvl, title in ((axes[0], "l1", "Epizody poziomu 1 (< 70 mg/dL) na miesiąc"), (axes[1], "l2", "Epizody poziomu 2 (< 54 mg/dL) na miesiąc")):
        _style(ax, title)
        x = np.arange(len(months))
        day, night = per[f"{lvl}_dzien"].to_numpy(), per[f"{lvl}_noc"].to_numpy()
        ax.bar(x, day, width=0.72, color=C1, label="dzień 07–22", linewidth=0)
        ax.bar(x, night, width=0.72, bottom=day, color=C2, label="noc 22–07", linewidth=1.5, edgecolor=SURFACE)
        ax.yaxis.set_major_locator(MaxNLocator(integer=True))
        _cut_line(ax, months, cut_month, label=ax is axes[0])
    axes[0].legend(loc="upper left", fontsize=8, frameon=False, ncol=2, labelcolor=INK2)
    _month_ticks(axes[1], months)
    fig.tight_layout()
    fig.savefig(path, dpi=150, facecolor=SURFACE)
    plt.close(fig)


def chart_latency(lat: dict[str, pd.DataFrame], months: list[str], path: Path) -> None:
    import matplotlib.pyplot as plt

    names = [c for c in ("entries", "treatments", "devicestatus") if c in lat and not lat[c].empty]
    if not names:
        return
    fig, axes = plt.subplots(len(names), 1, figsize=(9, 2.2 * len(names) + 0.6), sharex=True, facecolor=SURFACE, squeeze=False)
    from matplotlib.ticker import FuncFormatter

    for ax, c in zip(axes[:, 0], names):
        s = lat[c].set_index("miesiac").reindex(months)
        _style(ax, f"{c}: opóźnienie zapisu w Nightscoucie, wszystkie źródła (min, skala logarytmiczna)")
        x = np.arange(len(months))
        ax.plot(x, s["mediana"].clip(lower=0.05), color=C1, linewidth=2, label="mediana")
        ax.plot(x, s["p95"].clip(lower=0.05), color=C2, linewidth=2, label="95. percentyl")
        ax.set_yscale("log")
        ax.yaxis.set_major_formatter(FuncFormatter(lambda v, _pos: fnum(v, 0) if v >= 1 else fnum(v, 1)))
        ax.axhline(60, color=MUTED, linewidth=0.8, linestyle=(0, (2, 2)))
    axes[0, 0].legend(loc="upper right", fontsize=8, frameon=False, ncol=2, labelcolor=INK2)
    _month_ticks(axes[-1, 0], months)
    fig.text(0.01, 0.005, "Linia przerywana: 60 min (próg miesiąca z importem według PLAN 2.2).", fontsize=7.5, color=MUTED)
    fig.tight_layout(rect=(0, 0.02, 1, 1))
    fig.savefig(path, dpi=150, facecolor=SURFACE)
    plt.close(fig)


def chart_regimes(daily: pd.DataFrame, path: Path, cut_month: str | None, holidays: list[tuple[dt.date, dt.date]]) -> None:
    import matplotlib.dates as mdates
    import matplotlib.pyplot as plt

    lanes = [c for c in ("zrodlo_cgm", "odstep_min", "petla", "klient", "wersja_aaps", "dynamic_isf") if c in daily and daily[c].notna().any()]
    lanes += [c for c in daily.columns if c.startswith("cfg_") and daily[c].notna().any()]
    if not lanes:
        return
    full = pd.date_range(min(daily.index), max(daily.index), freq="D").date
    daily = daily.reindex(full)  # dni bez danych jako puste: przerwa widoczna w każdym pasie
    fig, ax = plt.subplots(figsize=(10, 0.55 * len(lanes) + 1.4), facecolor=SURFACE)
    _style(ax, "Reżim na osi czasu (kolor: wartość w danym pasie; szare tło: wakacje i ferie)")
    ax.grid(False)
    days = pd.to_datetime(pd.Series(daily.index))
    x0, x1 = days.min(), days.max() + pd.Timedelta(days=1)
    for lo, hi in holidays:
        lo_, hi_ = max(pd.Timestamp(lo), x0), min(pd.Timestamp(hi) + pd.Timedelta(days=1), x1)
        if lo_ < hi_:
            ax.axvspan(lo_, hi_, color=GRID, alpha=0.6, linewidth=0)
    ax.set_xlim(x0, x1)
    palette = [C1, C2, C3, C4]
    for li, col in enumerate(lanes):
        s = daily[col].reset_index(drop=True)
        cats = [c for c in pd.unique(s.dropna().astype(str))]
        color = {c: (palette[i] if i < len(palette) else MUTED) for i, c in enumerate(cats)}
        runs = (s.astype(str) != s.astype(str).shift()).cumsum()
        for _, seg in s.groupby(runs):
            val = seg.iloc[0]
            if pd.isna(val):
                continue
            a, b = days.iloc[seg.index[0]], days.iloc[seg.index[-1]] + pd.Timedelta(days=1)
            ax.barh(li, b - a, left=a, height=0.62, color=color[str(val)], linewidth=0)
            if (b - a).days >= 25:
                ax.text(a + (b - a) / 2, li, str(val)[:28], ha="center", va="center", fontsize=7, color="white")
    ax.set_yticks(range(len(lanes)))
    ax.set_yticklabels([lane_name(c) for c in lanes])
    ax.invert_yaxis()
    if cut_month:
        x = pd.Period(cut_month, "M").end_time.normalize() + pd.Timedelta(days=1)
        ax.axvline(x, color=INK2, linewidth=1, linestyle=(0, (4, 3)))
        ax.annotate("cięcie", (x, 0), xycoords=("data", "axes fraction"), xytext=(4, 4), textcoords="offset points", fontsize=8, color=INK2)
    ax.xaxis.set_major_locator(mdates.MonthLocator(interval=max(1, len(days) // 400 + 1)))
    ax.xaxis.set_major_formatter(mdates.DateFormatter("%Y-%m"))
    plt.setp(ax.get_xticklabels(), rotation=45, ha="right")
    fig.tight_layout()
    fig.savefig(path, dpi=150, facecolor=SURFACE)
    plt.close(fig)


# --- raport -------------------------------------------------------------------------------------------------------------

def latency_overall(df: pd.DataFrame, src_col: str = "src_class") -> pd.DataFrame:
    x = df[df["t"].notna() & df["known"].notna()]
    if x.empty:
        return pd.DataFrame()
    lat = (x["known"].astype("int64") - x["t"].astype("int64")) / MIN
    g = pd.DataFrame({"zrodlo": x[src_col].to_numpy(), "lat": lat.to_numpy(), "srv": (x["known_src"] == "srvCreated").to_numpy()})
    return g.groupby("zrodlo").agg(
        n=("lat", "size"), mediana=("lat", "median"), p95=("lat", lambda s: float(np.percentile(s, 95))), max=("lat", "max"),
        ujemne=("lat", lambda s: float((s < -1).mean())), ponad_1h=("lat", lambda s: float((s > 60).mean())), srvCreated=("srv", "mean"),
    ).reset_index().sort_values("n", ascending=False)  # fmt: skip


def runs_text(s: pd.Series) -> str:
    """Kolejne wartości w czasie jako „od…do: wartość”; indeks to miesiące albo dni."""
    s = s.dropna().astype(str)
    if s.empty:
        return "–"
    parts, start, prev, val = [], s.index[0], s.index[0], s.iloc[0]
    for idx, v in s.iloc[1:].items():
        if v != val:
            parts.append(f"{start}…{prev}: {val}")
            start, val = idx, v
        prev = idx
    parts.append(f"{start}…{prev}: {val}")
    return "; ".join(parts)


def warsaw_offset_min(ms: pd.Series) -> np.ndarray:
    lt = nz.local_times(ms)
    return np.array([o.total_seconds() / 60 for o in lt.map(lambda x: x.utcoffset())])


def mode_label(r: pd.Series, loop_share: float) -> str:
    if not np.isfinite(loop_share) or loop_share < 0.5:
        return "bez pętli w większości dni"
    nb, smb = r.get("bolus_normal_na_dobe", np.nan), r.get("smb_na_dobe", np.nan)
    if np.isfinite(nb) and np.isfinite(smb) and nb < 0.5 and smb > 10:
        return "Full Closed Loop / UAM (prawie bez bolusów)"
    if np.isfinite(nb) and nb >= 1.5:
        return "hybrydowy (bolusy do posiłków)"
    return "mieszany / niejasny"


# --- kolejne osoby (etap 0 osoby 2): prawdziwość known_at, opóźnienia wobec osoby odniesienia, grupa A/B/C, zestawienie

LIVE_MAX_IMPORT_SHARE, IMPORTED_MIN_SHARE = 0.05, 0.5
GROUP_WINDOW_DAYS, GROUP_MIN_DAYS = 14, 7


def known_at_verdict(frames: dict[str, pd.DataFrame], clusters: dict[str, pd.DataFrame]) -> dict[str, dict[str, Any]]:
    """Czy czasy wstawienia są prawdziwe: udział dokumentów z paczek importu i z `srvCreated` na kolekcję."""
    out = {}
    for c, df in frames.items():
        n = int(df["known"].notna().sum())
        cl = clusters[c]
        imp = int(cl.loc[cl["rodzaj"] == "import", "n"].sum()) if len(cl) else 0
        share = imp / n if n else float("nan")
        verdict = ("brak dokumentów" if not n else "prawdziwe (dane na żywo)" if share < LIVE_MAX_IMPORT_SHARE
                   else "po imporcie" if share >= IMPORTED_MIN_SHARE else "mieszane: część po imporcie")  # fmt: skip
        out[c] = {"dokumenty": n, "z_importu": imp, "udzial_importu": share, "srvCreated": float((df["known_src"] == "srvCreated").mean()) if n else float("nan"),
                  "werdykt": verdict}  # fmt: skip
    return out


def delay_vs_reference(frames: dict[str, pd.DataFrame], import_end: int | None, ref_ms: dict[str, Any]) -> list[dict[str, Any]]:
    """Rozkład opóźnień dokumentów z prawdziwym `known_at` (po ostatnim imporcie albo wszystkich, gdy importu nie było)
    obok 95. percentyla przyjętego dla osoby odniesienia (`known_at.json`, wariant B z PLAN 2.3)."""
    rows = []
    for c, df in frames.items():
        x = df[df["known"].notna() & df["t"].notna()]
        if import_end is not None:
            x = x[x["known"].astype("int64") > import_end]
        lat = ((x["known"].astype("int64") - x["t"].astype("int64")) / MIN).to_numpy(dtype=float)
        ref = ref_ms.get(c)
        ref_min = float(ref) / MIN if ref is not None else float("nan")
        q = np.percentile(lat, [50, 90, 95, 99]) if lat.size else [float("nan")] * 4
        rows.append({"kolekcja": c, "n": int(lat.size), "p50": float(q[0]), "p90": float(q[1]), "p95": float(q[2]), "p99": float(q[3]),
                     "p95_odniesienia": ref_min, "ponad_p95_odniesienia": float((lat > ref_min).mean()) if lat.size and np.isfinite(ref_min) else float("nan"),
                     "ponad_15min": float((lat > 15).mean()) if lat.size else float("nan")})  # fmt: skip
    return rows


def group_abc(d: pd.DataFrame, L: Loaded, months: Months, window: int = GROUP_WINDOW_DAYS, min_days: int = GROUP_MIN_DAYS) -> pd.DataFrame:
    """Grupa A/B/C (research/ml-podpowiedzi.md 4) na każdy dzień z ostatnich `window` dni, jak w produkcie: C, gdy decyzje pętli
    (devicestatus z `openaps.suggested` albo `loop`) były w co najmniej `min_days` dniach; inaczej B, gdy tyle dni miało ręczne
    wpisy terapii (insulina inna niż SMB albo węglowodany); inaczej A, gdy tyle dni miało odczyty CGM. Miesięcznie: udział dni."""
    days = pd.date_range(months.first_day, months.last_day, freq="D").date
    idx = {x: i for i, x in enumerate(days)}

    def flags(ts: pd.Series) -> np.ndarray:
        f = np.zeros(len(days), dtype=bool)
        for x in set(local_day_series(ts.astype("int64"))) if len(ts) else ():
            if x in idx:
                f[idx[x]] = True
        return f

    ds, tr = L.devicestatus, L.treatments
    loop = ds.loc[(ds["openaps"].eq(True) & ds["suggested"].eq(True)) | ds["loop"].eq(True), "t"].dropna() if len(ds) else pd.Series(dtype="int64")
    ins = pd.to_numeric(tr["insulin"], errors="coerce") if len(tr) else pd.Series(dtype=float)
    manual_ins = tr.loc[(ins > 0) & ~tr["is_smb"].eq(True), "t"].dropna() if len(tr) else pd.Series(dtype="int64")
    carbs = tr.loc[pd.to_numeric(tr["carbs"], errors="coerce") > 0, "t"].dropna() if len(tr) else pd.Series(dtype="int64")
    f_cgm, f_loop, f_ins, f_carbs = flags(d["t"]), flags(loop), flags(manual_ins), flags(carbs)
    f_ther = f_ins | f_carbs

    def roll(f: np.ndarray) -> np.ndarray:
        c = np.r_[0, np.cumsum(f)]
        i = np.arange(len(f))
        return c[i + 1] - c[np.maximum(i + 1 - window, 0)]

    rl, rt, rc = roll(f_loop), roll(f_ther), roll(f_cgm)
    grp = np.where(rl >= min_days, "C", np.where(rt >= min_days, "B", np.where(rc >= min_days, "A", "-")))
    df = pd.DataFrame({"miesiac": [x.strftime("%Y-%m") for x in days], "grupa": grp, "cgm": f_cgm, "petla": f_loop, "insulina_reczna": f_ins, "wegle": f_carbs})
    out = df.groupby("miesiac").agg(dni=("grupa", "size"), C=("grupa", lambda g: float((g == "C").mean())), B=("grupa", lambda g: float((g == "B").mean())),
                                    A=("grupa", lambda g: float((g == "A").mean())), brak=("grupa", lambda g: float((g == "-").mean())),
                                    dni_petla=("petla", "mean"), dni_insulina_reczna=("insulina_reczna", "mean"), dni_wegle=("wegle", "mean"))  # fmt: skip
    return out.reset_index()


def insulin_model(L: Loaded, months: Months) -> dict[str, Any]:
    """Model insuliny na doby lokalne (TRENING.md 4 i 11 J0.7). Rodzaj i szczyt z `devicestatus.configuration` (`insulin`;
    przy Free-Peak szczyt z `insulinConfiguration`), DIA z profilu obowiązującego AAPS (`Note` z `profileJson`), a przed
    pierwszym takim profilem z profilu Nightscouta z okresu danych; `icfg` bolusa (AAPS 4.0+) ma pierwszeństwo w swojej
    dobie. Zwraca okresy o stałych wartościach, zmiany między nimi i pokrycie."""
    days = list(pd.date_range(months.first_day, months.last_day, freq="D").date)
    end_ms = np.array([int(dt.datetime(d.year, d.month, d.day, tzinfo=nz.TZ).timestamp() * 1000) + DAY - 1 for d in days], dtype="int64")
    model = pd.Series(np.nan, index=days)
    peak_cfg = pd.Series(np.nan, index=days)
    cfg = L.config
    n_cfg = 0
    if not cfg.empty and "insulin" in cfg:
        c = cfg[cfg["insulin"].notna() & cfg["t"].notna()]
        n_cfg = len(c)
        if n_cfg:
            day = local_day_series(c["t"].astype("int64")).to_numpy()
            ids = pd.Series([int(x) if (x := nz.as_number(v)) is not None else -1 for v in c["insulin"]], index=day, dtype=float)
            model = ids.groupby(level=0).agg(lambda s: s.mode().iloc[0]).reindex(days)
            pk = [k for k in c.columns if k.startswith("insulinConfiguration.") and "peak" in k.lower()]
            if pk:
                peak_cfg = pd.Series([nz.as_number(v) for v in c[pk[0]]], index=day, dtype=float).groupby(level=0).median().reindex(days)
    known_model = model.notna()
    model = model.ffill(limit=INSULIN_FILL_DAYS)
    peak_cfg = peak_cfg.ffill(limit=INSULIN_FILL_DAYS)
    fixed = pd.Series([INSULIN_MODELS.get(int(m), ("", None))[1] if np.isfinite(m) else None for m in model], index=days, dtype=float)
    peak = fixed.where(fixed.notna(), peak_cfg)

    def last_at(ev_t: np.ndarray, ev_v: np.ndarray) -> np.ndarray:
        o = np.argsort(ev_t, kind="stable")
        i = np.searchsorted(ev_t[o], end_ms, side="right") - 1
        return np.where(i >= 0, ev_v[o][np.maximum(i, 0)], np.nan) if ev_t.size else np.full(end_ms.size, np.nan)

    tr = L.treatments[L.treatments["t"].notna()] if "t" in L.treatments else L.treatments
    aaps = [(int(t), float(p["dia"])) for t, p in zip(tr.get("t", []), tr.get("profile_json", [])) if isinstance(p, dict) and np.isfinite(p.get("dia", np.nan))]
    first_ms = int(end_ms[0]) - DAY + 1
    ns = ([(int(r.t), float(r.dia)) for r in L.profiles.dropna(subset=["t", "dia"]).itertuples() if int(r.t) >= first_ms - 365 * DAY]
          if not L.profiles.empty and {"t", "dia"} <= set(L.profiles.columns) else [])  # fmt: skip
    dia_aaps = last_at(np.array([a for a, _ in aaps], dtype="int64"), np.array([b for _, b in aaps], dtype=float))
    dia_ns = last_at(np.array([a for a, _ in ns], dtype="int64"), np.array([b for _, b in ns], dtype=float))
    dia = pd.Series(np.where(np.isfinite(dia_aaps), dia_aaps, dia_ns), index=days)
    n_icfg = 0
    if "icfg_dia_h" in tr:
        ic = tr[tr["icfg_dia_h"].notna() | tr["icfg_peak_min"].notna()]
        n_icfg = len(ic)
        if n_icfg:
            day = local_day_series(ic["t"].astype("int64")).to_numpy()
            dia = pd.Series(ic["icfg_dia_h"].to_numpy(dtype=float), index=day).groupby(level=0).median().reindex(days).combine_first(dia)
            peak = pd.Series(ic["icfg_peak_min"].to_numpy(dtype=float), index=day).groupby(level=0).median().reindex(days).combine_first(peak)

    daily = pd.DataFrame({"model_id": model, "szczyt_min": peak, "dia_h": dia})
    key = daily.apply(lambda r: tuple(None if not np.isfinite(x) else float(x) for x in r), axis=1)
    periods, changes = [], []
    for _, g in daily.groupby((key != key.shift()).cumsum(), sort=False):
        mid, pk_, dh = (None if not np.isfinite(x) else x for x in g.iloc[0])
        periods.append({"od": g.index[0].isoformat(), "do": g.index[-1].isoformat(), "dni": len(g), "model_id": None if mid is None else int(mid),
                        "model": INSULIN_MODELS.get(int(mid), ("nieznany", None))[0] if mid is not None else None,
                        "szczyt_min": pk_, "dia_h": dh})  # fmt: skip
    known = [p for p in periods if p["model_id"] is not None or p["dia_h"] is not None]
    for a, b in zip(known, known[1:]):
        for col, name in (("model", "model"), ("szczyt_min", "szczyt (min)"), ("dia_h", "DIA (h)")):
            if a[col] is not None and b[col] is not None and a[col] != b[col]:
                changes.append({"dzien": b["od"], "co": name, "z": a[col], "na": b[col]})
    return {"okresy": periods, "zmiany": changes, "dni_z_modelem": float(known_model.mean()) if len(days) else float("nan"),
            "dokumenty_configuration_insulin": n_cfg, "bolusy_z_icfg": n_icfg, "profile_aaps_z_dia": len(aaps)}  # fmt: skip


def insulin_text(mi: dict | None) -> str:
    """Jedna linia do zestawienia osób: ostatni znany model, szczyt i DIA oraz liczba zmian."""
    ps = [p for p in (mi or {}).get("okresy", []) if p.get("model_id") is not None]
    if not ps:
        return "–"
    p = ps[-1]
    n = len((mi or {}).get("zmiany", []))
    return f"{p['model']}, szczyt {fnum(p['szczyt_min'], 0)} min, DIA {fnum(p['dia_h'])} h" + (f" (zmian: {n})" if n else ", bez zmian")


def reference_summary(ref_dir: Path) -> dict[str, Any] | None:
    """Zagregowane liczby osoby odniesienia z jej `inventory.json` i `known_at.json` (bez danych surowych)."""
    inv_path = ref_dir / "inventory.json"
    if not inv_path.exists():
        return None
    inv = json.loads(inv_path.read_text(encoding="utf-8"))
    ka_path = ref_dir / "known_at.json"
    ka = json.loads(ka_path.read_text(encoding="utf-8")) if ka_path.exists() else {}
    ms = inv.get("miesiace", [])
    full = [x for x in ms if not x.get("czesciowy")]
    l1 = sum(x.get("l1", 0) for x in ms)
    hours = sum((x.get("pokrycie_x") or 0) * (x.get("dni_x") or 0) * 24 for x in ms)
    src = pd.Series({x["miesiac"]: x.get("zrodlo") for x in ms})
    return {"osoba": inv.get("osoba"), "okres": inv.get("okres"), "miesiecy": len(ms), "pelnych": len(full), "l1": l1, "l2": sum(x.get("l2", 0) for x in ms),
            "l1_noc": sum(x.get("l1_noc", 0) for x in ms), "l1_na_miesiac_pelny": float(np.mean([x.get("l1", 0) for x in full])) if full else float("nan"),
            "l1_na_100h": l1 / hours * 100 if hours else float("nan"), "zrodla": runs_text(src) if len(src) else "–",
            "importy": inv.get("importy"), "opoznienie_ms": ka.get("opoznienie_ms", {}), "grupa_abc": inv.get("grupa_abc"), "model_insuliny": inv.get("model_insuliny"),
            "pokrycie_cgm": float(np.mean([x.get("pokrycie_x") or 0 for x in full])) if full else float("nan")}  # fmt: skip


def build_report(person: str, L: Loaded, out_dir: Path, voivodeship: str | None, charts: bool = True, reference: Path | None = None,
                 prefix: str = "inventory", until_day: str | None = None) -> tuple[str, dict]:  # fmt: skip
    m = L.manifest
    d = cgm_series(L.entries)
    if d.empty:
        raise SystemExit("brak odczytów CGM w eksporcie")
    months = Months.from_days(d["day"].min(), d["day"].max())
    cov = cgm_coverage(d, months)
    dsc = devicestatus_coverage(L.devicestatus, months)
    ep = episodes(d)
    per = episodes_by_month(ep, cov).assign(czesciowy=cov["czesciowy"].to_numpy(), pokrycie=cov["pokrycie"].to_numpy(), dni=cov["dni"].to_numpy())
    therapy = therapy_by_month(L.treatments, d, months)
    cut = propose_cut(per)
    chosen = cut["wybrane"]
    cut_month = chosen["ostatni_rozwojowy"] if chosen else None
    lat = {"entries": latency_table(L.entries), "treatments": latency_table(L.treatments), "devicestatus": latency_table(L.devicestatus)}
    lat_all = {"entries": latency_overall(L.entries), "treatments": latency_overall(L.treatments), "devicestatus": latency_overall(L.devicestatus)}
    clusters = {c: insertion_clusters(df["known"].to_numpy(dtype="float64", na_value=np.nan), df["t"].to_numpy(dtype="float64", na_value=np.nan))
                for c, df in (("entries", L.entries), ("treatments", L.treatments), ("devicestatus", L.devicestatus))}  # fmt: skip
    imp_ends = [int(cl.loc[cl["rodzaj"] == "import", "end"].max()) for cl in clusters.values() if (cl["rodzaj"] == "import").any()]
    import_end = max(imp_ends) if imp_ends else None
    native = native_latency({"entries": L.entries, "treatments": L.treatments, "devicestatus": L.devicestatus}, import_end)
    daily = daily_regimes(d, L.devicestatus, L.config)
    changes = regime_changes(daily)
    pchanges = profile_changes(L.profiles, L.treatments)
    cal = [month_summary(mm, voivodeship) for mm in months.names]
    loop_by_month = dsc.set_index("miesiac")["dni_suggested"] if "dni_suggested" in dsc else pd.Series(np.nan, index=months.names)

    if charts:
        chart_coverage(cov, dsc, out_dir / f"{prefix}-pokrycie.png", cut_month)
        chart_episodes(per, out_dir / f"{prefix}-epizody.png", cut_month)
        chart_latency({c: latency_table(df.assign(_wszystkie="wszystkie"), "_wszystkie") for c, df in (("entries", L.entries), ("treatments", L.treatments), ("devicestatus", L.devicestatus))},
                      months.names, out_dir / f"{prefix}-opoznienia.png")
        hol = [(b.start, b.end) for b in __import__("ghml.school_calendar", fromlist=["BREAKS"]).BREAKS
               if b.kind == "wakacje" or (b.kind == "ferie" and (voivodeship is None or voivodeship in b.regions))]  # fmt: skip
        chart_regimes(daily, out_dir / f"{prefix}-rezim.png", cut_month, hol)

    L1, L2 = ep["l1"], ep["l2"]
    out: list[str] = []
    w = out.append
    full_months = [mm for mm in months.names if not months.partial(mm)]
    loop_days = float(dsc["dni_suggested"].mean()) if "dni_suggested" in dsc else 0.0
    w(f"# Inwentaryzacja danych: {person}\n")
    w(f"Raport etapu 0 według ml/PLAN.md 2.2. Wygenerowany {dt.date.today().isoformat()} z eksportu z {m.get('utworzono_utc', '–')} "
      f"({m['eksport']['zrodlo'].get('opis') or 'opis źródła nie podany'}). Zawiera tylko podsumowania: liczby, rozkłady i miesiące. "
      f"Dni i miesiące w czasie lokalnym Europe/Warsaw.\n")  # fmt: skip
    if until_day:
        w(f"**Tylko dane do {until_day} włącznie** (po czasie zdarzenia; późniejsze dokumenty nie są wczytywane ani liczone).\n")

    # --- najważniejsze liczby
    imp = {c: cl[cl["rodzaj"] == "import"] for c, cl in clusters.items()}
    w("## Najważniejsze liczby\n")
    w(f"- **Okres CGM:** {months.first_day} – {months.last_day}: {len(months.names)} miesięcy kalendarzowych, w tym pełnych {len(full_months)}"
      f" (częściowe: {', '.join(mm for mm in months.names if months.partial(mm)) or 'brak'}).")  # fmt: skip
    w(f"- **Odczyty CGM po deduplikacji:** {fnum(len(d))}; średnie pokrycie 5-minutowych okien {fpct(cov['pokrycie'].mean())}; "
      f"główne źródło: {cov['zrodlo'].mode().iloc[0]}; odstęp co 1 min w {fpct(np.nanmean(cov['dni_co_1_min']))} dni.")  # fmt: skip
    w(f"- **devicestatus:** {fnum(len(L.devicestatus))} dokumentów; dni z `openaps.suggested`: średnio {fpct(loop_days)} na miesiąc.")
    w(f"- **Epizody poziomu 1:** {fnum(len(L1))} (dzień {fnum(int((~L1['night'].astype(bool)).sum()))}, noc {fnum(int(L1['night'].astype(bool).sum()))}); "
      f"**poziomu 2:** {fnum(len(L2))} (dzień {fnum(int((~L2['night'].astype(bool)).sum()))}, noc {fnum(int(L2['night'].astype(bool).sum()))}).")  # fmt: skip
    ent = lat_all["entries"]
    if not ent.empty:
        w(f"- **Opóźnienie odczytów CGM** (główne źródło {ent.iloc[0]['zrodlo']}): mediana {fnum(ent.iloc[0]['mediana'])} min, "
          f"95. percentyl {fnum(ent.iloc[0]['p95'])} min.")  # fmt: skip
    w("- **Importy historii:** " + ("; ".join(f"{c}: {plural(len(v), 'paczka', 'paczki', 'paczek')}, {fnum(int(v['n'].sum()))} dokumentów "
      f"({fpct(v['n'].sum() / max(1, len(df)))} kolekcji)" for (c, v), df in zip(imp.items(), (L.entries, L.treatments, L.devicestatus)) if len(v)) or "nie wykryto") + ".")
    if import_end is not None:
        ne = native.get("entries", {})
        w(f"- **Dane z prawdziwym `known_at`** (wstawione po ostatnim imporcie, {dt.datetime.fromtimestamp(import_end / 1000, nz.TZ):%Y-%m-%d %H:%M}): "
          + ", ".join(f"{c} {fnum(v['n'])}" for c, v in native.items()) + (f"; to {fnum(ne.get('dni', 0))} dni" if ne.get("n") else "") + ".")
    if chosen:
        w(f"- **Proponowane cięcie:** rozwojowe do {chosen['ostatni_rozwojowy']} włącznie ({chosen['rozwojowe']} pełnych miesięcy), "
          f"potwierdzenie {chosen['potwierdzenie']} pełnych miesięcy z {chosen['l1_potw']} epizodami poziomu 1 ({cut['powod']}).")  # fmt: skip
    w("")

    # --- 1. pokrycie
    w("## 1. Pokrycie miesięczne\n")
    w("### CGM\n")
    w("Pokrycie: odsetek 5-minutowych okien z co najmniej jednym odczytem po czyszczeniu strumienia (TRENING.md 11 J0.2, aneks B). "
      "Przerwy: odstępy między kolejnymi odczytami.\n")  # fmt: skip
    w(md_table(
        ["miesiąc", "dni", "pokrycie", "odczyty/dobę", "przerwy >15 min", ">1 h", ">6 h", "najdłuższa (h)", "dni co 1 min", "główne źródło (udział)", "źródeł"],
        [[r.miesiac + (" *" if r.czesciowy else ""), r.dni, fpct(r.pokrycie, 1), fnum(r.odczyty_na_dobe, 0), r.przerwy_15min, r.przerwy_1h, r.przerwy_6h,
          fnum(r.najdluzsza_h), fpct(r.dni_co_1_min), f"{r.zrodlo} ({fpct(r.zrodlo_udzial)})", r.zrodel] for r in cov.itertuples()],
    ))  # fmt: skip
    w("\\* miesiąc częściowy\n")
    cleaning = cgm_cleaning(L.entries)
    w("### Czyszczenie odczytów CGM (TRENING.md 11 J0.2)\n")
    w("Odczyty odrzucone na miesiąc: duplikaty (ten sam czas i źródło), reguła A (to samo źródło bliżej niż połowa odstępu sensora od odczytu "
      "przyjętego: Dexcom 2,5 min, pozostałe 30 s), reguła między źródłami (poboczne w ±2,5 min od przyjętego albo poza przerwą głównego od 7,5 min).\n")  # fmt: skip
    w(md_table(["miesiąc", "odczyty", "duplikaty", "reguła A", "między źródłami", "zostaje"],
               [[r.miesiac, fnum(r.odczyty), fnum(r.duplikaty), fnum(r.regula_a), fnum(r.miedzy_zrodlami), fnum(r.zostaje)] for r in cleaning.itertuples()]))  # fmt: skip
    w("### devicestatus\n")
    w("Odsetek dni miesiąca, w których jest co najmniej jeden dokument z danym polem. „Pętla 5 min”: odsetek 5-minutowych okien z decyzją pętli "
      "(`suggested.timestamp`). UAM, `variable_sens` (Dynamic ISF) i `consoleLog`: odsetek dokumentów z `suggested`.\n")  # fmt: skip
    if "dni_suggested" in dsc:
        w(md_table(
            ["miesiąc", "dok./dobę", "suggested", "predBGs", "carbsReq", "iob", "configuration", "loop", "pętla 5 min", "UAM", "variable_sens", "consoleLog"],
            [[r.miesiac, fnum(r.na_dobe, 0), fpct(r.dni_suggested), fpct(r.dni_predBGs), fpct(r.dni_carbsReq), fpct(r.dni_iob),
              fpct(r.dni_configuration), fpct(r.dni_loop), fpct(r.petla_pokrycie_5min), fpct(r.uam_w_suggested), fpct(r.variable_sens_w_suggested),
              fpct(r.consoleLog)] for r in dsc.itertuples()],
        ))  # fmt: skip
    w("### Czy kiedyś wyczyszczono devicestatus\n")
    firsts = {}
    for name, ser in (("pierwszy odczyt CGM", d["t"]), ("pierwszy devicestatus", L.devicestatus["t"].dropna()),
                      ("pierwszy devicestatus z suggested", L.devicestatus.loc[L.devicestatus["suggested"], "t"].dropna())):  # fmt: skip
        firsts[name] = month_of(int(ser.min())) if len(ser) else None
    tr = L.treatments[L.treatments["t"].notna()]
    smb = tr[[bolus_kind(r) == "SMB" for r in tr.itertuples()]]
    tb = tr[tr["event"].str.lower() == "temp basal"]
    firsts["pierwszy SMB w treatments"] = month_of(int(smb["t"].min())) if len(smb) else None
    firsts["pierwsza baza tymczasowa w treatments"] = month_of(int(tb["t"].min())) if len(tb) else None
    for k, v in firsts.items():
        w(f"- {k}: {v or 'brak'}")
    loop_tr_months = set(local_month_series(pd.concat([smb["t"], tb["t"]]).astype("int64"))) if len(smb) or len(tb) else set()
    gaps_ds = [mm for mm in months.names if mm in loop_tr_months and not (loop_by_month.get(mm, 0) or 0) > 0]
    w(f"- miesiące z SMB albo bazami tymczasowymi w treatments, ale bez żadnego `suggested` w devicestatus: {', '.join(gaps_ds) or 'brak'}")
    w("")
    if charts:
        w(f"![Pokrycie CGM i pętli]({prefix}-pokrycie.png)\n")

    # --- 2. opóźnienia i importy
    w("## 2. Opóźnienia danych i importy\n")
    w("Opóźnienie = czas wstawienia do Nightscouta (`srvCreated`, a bez niego czas z `_id`) minus czas zdarzenia. Ujemne: zegar urządzenia "
      "do przodu albo zaokrąglenie `_id` do sekundy (liczone tylko poniżej −1 min). Pełna tabela kolekcja × źródło × miesiąc: aneks D.\n")  # fmt: skip
    rows = []
    for c, t in lat_all.items():
        for r in t.itertuples():
            rows.append([c, r.zrodlo, fnum(int(r.n)), fnum(r.mediana), fnum(r.p95), fdur(r.max), fpct(r.ujemne, 1), fpct(r.ponad_1h, 1), fpct(r.srvCreated)])
    w(md_table(["kolekcja", "źródło", "dokumenty", "mediana (min)", "p95 (min)", "maksimum", "ujemne", "> 1 h", "z srvCreated"], rows))
    late = []
    for c, t in lat.items():
        for r in t[(t["mediana"] > LATE_MONTH_MEDIAN_MIN) & (t["n"] >= 20)].itertuples():
            late.append([c, r.zrodlo, r.miesiac, fnum(int(r.n)), fnum(r.mediana, 0), fnum(r.p95, 0)])
    w("**Miesiące z medianą opóźnienia powyżej 1 h** (co najmniej 20 dokumentów):\n")
    w(md_table(["kolekcja", "źródło", "miesiąc", "dokumenty", "mediana (min)", "p95 (min)"], late) if late else "_brak_\n")
    w(f"**Paczki wstawień** (dokumenty wstawione w odstępach do {IMPORT_GAP_MS // 1000} s). Import: co najmniej {IMPORT_MIN_DOCS} dokumentów "
      f"z czasami zdarzeń rozrzuconymi na co najmniej dobę. Zaległa wysyłka: co najmniej {BACKLOG_MIN_DOCS} dokumentów z rozrzutem od 1 h do doby "
      "(telefon wrócił do sieci; to prawdziwe opóźnienie, `known_at` zostaje).\n")  # fmt: skip
    rows = []
    for c, cl in clusters.items():
        for kind in ("import", "zaległa wysyłka"):
            k = cl[cl["rodzaj"] == kind]
            if k.empty:
                rows.append([c, kind, 0, "–", "–", "–"])
                continue
            ev_months = sorted({month_of(int(x)) for x in np.concatenate([k["ev_min"], k["ev_max"]])})
            ins_days = sorted({dt.datetime.fromtimestamp(x / 1000, nz.TZ).date().isoformat() for x in k["start"]})
            rows.append([c, kind, len(k), fnum(int(k["n"].sum())), f"{ev_months[0]} … {ev_months[-1]}",
                         (", ".join(ins_days[:6]) + (f" (+{len(ins_days) - 6})" if len(ins_days) > 6 else ""))])  # fmt: skip
    w(md_table(["kolekcja", "rodzaj", "paczek", "dokumentów", "czasy zdarzeń", "dni wstawienia"], rows))
    if charts:
        w(f"![Opóźnienia]({prefix}-opoznienia.png)\n")

    # --- 3. epizody
    w("## 3. Epizody niskich\n")
    w("Definicja z PLAN 2.5, liczona w czasie (aneks B). Dzień 07–22, noc 22–07 według początku epizodu. „Bez końca”: zamknięte przerwą w danych "
      "dłuższą niż 30 min albo końcem danych. Liczba na 100 h odczytów CGM pozwala porównać miesiące o różnym pokryciu.\n")  # fmt: skip
    rows = [[r.miesiac + (" *" if r.czesciowy else ""), r.l1, r.l1_dzien, r.l1_noc, r.l2, r.l2_dzien, r.l2_noc, r.l1_bez_konca,
             fnum(r.l1_mediana_min, 0), fnum(r.l1_na_100h, 2), r.dni_z_epizodem] for r in per.itertuples()]  # fmt: skip
    rows.append(["**razem**", per["l1"].sum(), per["l1_dzien"].sum(), per["l1_noc"].sum(), per["l2"].sum(), per["l2_dzien"].sum(), per["l2_noc"].sum(),
                 per["l1_bez_konca"].sum(), fnum(float(L1.loc[~L1["censored"].astype(bool), "duration_min"].astype(float).median()) if len(L1) else np.nan, 0),
                 fnum(len(L1) / (cov["pokrycie"] * cov["dni"] * 24).sum() * 100, 2), per["dni_z_epizodem"].sum()])  # fmt: skip
    w(md_table(["miesiąc", "poz. 1", "dzień", "noc", "poz. 2", "dzień", "noc", "bez końca", "mediana czasu (min)", "na 100 h CGM", "dni z epizodem"], rows))
    w(f"Wariant ostrzejszy definicji (odczyt co najmniej 15 min po początku zamiast 3 kolejnych odczytów co 5 min): {fnum(len(ep['l1_strict']))} "
      f"epizodów poziomu 1 zamiast {fnum(len(L1))}.\n")  # fmt: skip
    if charts:
        w(f"![Epizody]({prefix}-epizody.png)\n")

    # --- 4. grupa i tryb
    w("## 4. Grupa i tryb\n")
    w(f"**Pętla:** dokumenty `openaps` w devicestatus: {fnum(int(L.devicestatus['openaps'].sum()))}, `loop` (Loop): {fnum(int(L.devicestatus['loop'].sum()))}. "
      f"Dni z decyzją pętli (`suggested`) w miesiącu: od {fpct(np.nanmin(dsc['dni_suggested']) if 'dni_suggested' in dsc else np.nan)} "
      f"do {fpct(np.nanmax(dsc['dni_suggested']) if 'dni_suggested' in dsc else np.nan)}.\n")  # fmt: skip
    w("**Tryb na miesiąc** (heurystyka: Full Closed Loop / UAM, gdy bolusów NORMAL poniżej 0,5 na dobę i SMB powyżej 10 na dobę; hybrydowy przy co "
      "najmniej 1,5 bolusa NORMAL na dobę). Bolus NORMAL bez pola `type` (starsze dokumenty v1) liczony z rodzaju wpisu.\n")  # fmt: skip
    rows = []
    tb_idx = therapy.set_index("miesiac")
    for mm in months.names:
        r = tb_idx.loc[mm] if mm in tb_idx.index else pd.Series(dtype=float)
        ls = float(loop_by_month.get(mm, np.nan))
        uam = dsc.set_index("miesiac")["uam_w_suggested"].get(mm, np.nan) if "uam_w_suggested" in dsc else np.nan
        rows.append([mm, fnum(r.get("bolus_normal_na_dobe", np.nan)), fnum(r.get("smb_na_dobe", np.nan)), fpct(r.get("smb_udzial_insuliny", np.nan)),
                     fnum(r.get("wegle_wpisy_na_dobe", np.nan)), fnum(r.get("wegle_g_na_dobe", np.nan), 0), fpct(uam), mode_label(r, ls)])  # fmt: skip
    w(md_table(["miesiąc", "bolusy NORMAL/dobę", "SMB/dobę", "SMB w insulinie bolusowej", "wpisy węgli/dobę", "g węgli/dobę", "UAM w suggested", "ocena"], rows))
    w("**Klient Nightscouta** (odsetek dokumentów z `srvCreated`, czyli zapisanych przez API v3; reszta przez v1):\n")
    cl_rows = []
    cls = {c: client_by_month(df, months) for c, df in (("entries", L.entries), ("treatments", L.treatments), ("devicestatus", L.devicestatus))}
    for mm in months.names:
        cl_rows.append([mm] + [fpct(cls[c].get(mm, np.nan)) for c in cls])
    w(md_table(["miesiąc", "entries v3", "treatments v3", "devicestatus v3"], cl_rows))
    vers = m.get("wersje", {}).get("z_dokumentow", [])
    w("**Wersje z dokumentów** (pola o nazwie `version`, z manifestu eksportu; najwyżej 20 najczęstszych):\n")
    w(md_table(["kolekcja", "pole", "wartość", "dokumenty", "od", "do"],
               [[v["kolekcja"], f"`{v['pole']}`", v["wartosc"], fnum(v["dokumenty"]), (v["od"] or "–")[:10], (v["do"] or "–")[:10]]
                for v in sorted(vers, key=lambda v: -v["dokumenty"])[:20]]))  # fmt: skip
    if not L.config.empty:
        c = L.config.copy()
        c["month"] = local_month_series(c["t"].astype("int64"))
        rows = []
        for col in sorted(k for k in c.columns if k not in ("t", "month")):
            s = c.groupby("month")[col].agg(lambda x: x.dropna().astype(str).mode().iloc[0] if x.notna().any() else None)
            if s.dropna().nunique() <= 12:
                rows.append([f"`configuration.{col}`", runs_text(s)])
        w("**Ustawienia z `devicestatus.configuration`** (najczęstsza wartość w miesiącu, połączone w okresy):\n")
        w(md_table(["pole", "okresy"], rows))
    else:
        w("**Ustawienia:** brak `devicestatus.configuration` w danych.\n")
    w("**Główne źródło CGM w miesiącu:** " + runs_text(cov.set_index("miesiac")["zrodlo"]) + "\n")
    tz_rows = []
    for name, df in (("entries", L.entries), ("treatments", L.treatments)):
        x = df[df["t"].notna()]
        off = x["utc_offset"].astype(float)
        if name == "entries":
            off = off.fillna(x["text_offset"].astype(float))
        y = x[off.notna()]
        if y.empty:
            tz_rows.append([name, 0, "–", "–"])
            continue
        exp = warsaw_offset_min(y["t"].astype("int64"))
        bad = np.abs(off[y.index].to_numpy() - exp) > 1
        days_bad = pd.Series(local_day_series(y["t"].astype("int64"))[bad]).nunique()
        top = ", ".join(f"{fnum(float(v), 0)}: {fnum(int(n))}" for v, n in off[y.index].value_counts().head(3).items())
        tz_rows.append([name, fnum(len(y)), fpct(bad.mean(), 2), fnum(int(days_bad)), top])
    w("**Strefa czasowa** (przesunięcie z `utcOffset` albo z tekstu daty względem czasu polskiego; inne przesunięcie to możliwy wyjazd):\n")
    w(md_table(["kolekcja", "dokumenty z przesunięciem", "inne niż Polska", "dni z innym", "najczęstsze przesunięcia (min: dokumenty)"], tz_rows))

    # --- 5. zmiany reżimu
    w("## 5. Zmiany reżimu na osi czasu\n")
    w(f"Zmiana kategorii (źródło CGM, odstęp odczytów, pętla, klient v1/v3, wersja AAPS, Dynamic ISF, ustawienia z `configuration`), która "
      f"utrzymała się co najmniej {CHANGE_PERSIST_DAYS} dni z danymi.\n")  # fmt: skip
    w(md_table(["dzień", "co", "z", "na"], [[r.dzien, lane_name(r.co), r.z, r.na] for r in changes.itertuples()]))
    w("**Duże zmiany profilu** (baza na dobę, średnie ISF lub CR różne o ponad 15% od poprzedniego profilu; „profil obowiązujący AAPS” z "
      "dokumentów `Note` z `profileJson`):\n")  # fmt: skip
    if pchanges.empty:
        w("_brak_\n")
    else:
        cols = [k for k in pchanges.columns if k.startswith("zmiana_")]
        w(md_table(["dzień", "źródło"] + [k.replace("zmiana_", "") for k in cols],
                   [[r["dzien"], r["zrodlo"]] + [fpct(r[k]) if pd.notna(r[k]) else "" for k in cols] for _, r in pchanges.iterrows()]))  # fmt: skip
    if charts:
        w(f"![Reżim]({prefix}-rezim.png)\n")

    # --- 6. pokrycie wpisów
    w("## 6. Pokrycie wpisów\n")
    w("Węgle „przy niskim”: wpis węglowodanów od 30 min po do 10 min przed odczytem poniżej 70 (prawdopodobne leczenie niskiego).\n")
    w(md_table(
        ["miesiąc", "bolusy NORMAL/dobę", "SMB/dobę", "PRIMING", "węgle wpisy/dobę", "g/dobę", "Carb Correction", "węgle ≤ 20 g", "węgle przy niskim"],
        [[r.miesiac, fnum(r.bolus_normal_na_dobe), fnum(r.smb_na_dobe), r.priming, fnum(r.wegle_wpisy_na_dobe), fnum(r.wegle_g_na_dobe, 0),
          r.carb_correction, r.wegle_do_20g, r.wegle_przy_niskim] for r in therapy.itertuples()] if "priming" in therapy else [],
    ))  # fmt: skip
    w(md_table(
        ["miesiąc", "cele tymcz.", "Activity", "Hypo", "Eating Soon", "inny powód", "Exercise", "Site Change", "sensor", "Insulin Change", "Profile Switch",
         "Temp Basal", "OpenAPS Offline", "Note z profileJson"],
        [[r.miesiac, r.cel_tymczasowy, r.cel_activity, r.cel_hypo, r.cel_eating_soon, r.cel_inny, r.exercise, r.site_change, r.sensor, r.insulin_change,
          r.profile_switch, r.temp_basal, r.openaps_offline, r.note_profileJson] for r in therapy.itertuples()] if "priming" in therapy else [],
    ))  # fmt: skip
    et = event_types(L.treatments)
    if not et.empty:
        tot = et.sum(axis=1).sort_values(ascending=False)
        w("**Rodzaje wpisów** (`eventType`; puste i `<none>` razem jako `<brak>`):\n")
        w(md_table(["eventType", "wpisy", "miesięcy z wpisami", "od", "do"],
                   [[f"`{e}`", fnum(int(n)), int((et.loc[e] > 0).sum()), et.columns[et.loc[e] > 0][0], et.columns[et.loc[e] > 0][-1]] for e, n in tot.items()]))  # fmt: skip

    # --- 7. kalendarz
    w("## 7. Kalendarz szkolny\n")
    w(f"Województwo: {voivodeship or 'nieznane (ferie pokazane dla każdej tury)'}. Źródło dat: ghml/school_calendar.py.\n")
    w(md_table(["miesiąc", "status", "dni wakacji", "przerwy świąteczne", "ferie (tura: dni)", "epizody poz. 1"],
               [[s["miesiac"], s["etykieta"], s["wakacje"], s["przerwy"], ", ".join(f"{k}: {v}" for k, v in s["ferie_tury"].items()) or "–",
                 int(per.set_index("miesiac")["l1"].get(s["miesiac"], 0))] for s in cal]))  # fmt: skip
    summer_dev = chosen and any(s["wakacje"] >= 28 and s["miesiac"] <= chosen["ostatni_rozwojowy"] for s in cal)
    w(f"Wakacje w miesiącach rozwojowych (cecha „wakacje” ma przykłady w uczeniu): {'tak' if summer_dev else 'nie'}.\n")

    # --- 8. opóźnienie dostarczenia
    w("## 8. Opóźnienie dostarczenia (sensor → uploader → Nightscout)\n")
    w(f"Mediana opóźnienia odczytów CGM na źródło, z miesięcy bez importu (mediana miesiąca do {LATE_MONTH_MEDIAN_MIN} min). To opóźnienie odejmujemy "
      "od wyprzedzenia w karcie przewagi (PLAN 2.2 pkt 8), osobno dla każdego sensora.\n")  # fmt: skip
    delivery = {}
    rows = []
    for src_name, e in lat["entries"].groupby("zrodlo"):
        ok = e[e["mediana"] <= LATE_MONTH_MEDIAN_MIN].sort_values("miesiac")
        if ok.empty:
            continue
        med = float(np.average(ok["mediana"], weights=ok["n"]))
        delivery[src_name] = med
        rows.append([src_name, f"{ok['miesiac'].iloc[0]} … {ok['miesiac'].iloc[-1]}", fnum(int(ok["n"].sum())), fnum(med), fnum(float(ok["p95"].max())),
                     ", ".join(f"{r.miesiac} {fnum(r.mediana)}" for r in ok.tail(3).itertuples())])  # fmt: skip
    w(md_table(["źródło", "miesiące", "odczyty", "mediana (min)", "najwyższe p95 miesiąca (min)", "ostatnie 3 miesiące"], rows))
    w("**Tylko dokumenty wstawione po ostatnim imporcie** (prawdziwe opóźnienie zapisu w Nightscoucie):\n")
    w(md_table(["kolekcja", "dokumenty", "od", "do", "mediana (min)", "p95 (min)", "maksimum", "> 15 min"],
               [[c, fnum(v["n"]), v.get("od", "–"), v.get("do", "–"), fnum(v.get("mediana", np.nan)), fnum(v.get("p95", np.nan)),
                 fdur(v.get("max", np.nan)), fpct(v.get("ponad_15min", np.nan), 1)] for c, v in native.items()]))  # fmt: skip

    # --- 9.
    w("## 9. Konfiguracja alarmów rodziny\n")
    w("Poza zakresem kopii Mongo (to dane GlucareHub w Postgresie). Do uzupełnienia przed etapem 2: progi `low` / `urgent_low`, aktywne tryby, "
      "godziny ciszy, `muteLow`, `fast_drop` i alarmy predykcyjne z innych aplikacji.\n")  # fmt: skip

    # --- 10. cięcie i wykrywalny efekt
    w("## 10. Punkt cięcia i wykrywalny efekt (propozycja do zatwierdzenia)\n")
    w(f"Reguła (PLAN 2.2): najpóźniejsze cięcie, przy którym potwierdzenie ma co najmniej {CUT_MIN_CONFIRM_MONTHS} pełnych miesięcy i "
      f"{CUT_MIN_CONFIRM_L1} epizodów poziomu 1, a rozwojowych zostaje co najmniej {CUT_MIN_DEV_MONTHS} pełnych miesięcy "
      f"(3 na pierwsze uczenie i co najmniej 3 fałdy; przy braku danych pierwszeństwo ma potwierdzenie, byle rozwojowych było co najmniej "
      f"{CUT_FALLBACK_DEV_MONTHS}). Pełny miesiąc: nieucięty i z pokryciem CGM co najmniej {fpct(FULL_MONTH_MIN_COVERAGE)}. Miesiące częściowe "
      "i bez danych liczą się do epizodów, ale nie do liczby miesięcy.\n")  # fmt: skip
    c = cut["kandydaci"]
    w(md_table(["ostatni rozwojowy", "rozwojowe (pełne / miesięcy danych)", "potwierdzenie (pełne / miesięcy danych)", "poz. 1 rozwojowe", "poz. 1 potw.",
                "dzień", "noc", "poz. 2 potw.", "MDE odsetek (p=0,3)", "MDE min (SD=15)"],
               [[r.ostatni_rozwojowy + (" ←" if chosen and r.ostatni_rozwojowy == chosen["ostatni_rozwojowy"] else ""),
                 f"{r.rozwojowe} / {fnum(r.rozwojowe_danych)}", f"{r.potwierdzenie} / {fnum(r.potwierdzenie_danych)}",
                 r.l1_rozwojowe, r.l1_potw, r.l1_potw_dzien, r.l1_potw_noc, r.l2_potw, fpct(mde_proportion(r.l1_potw, 0.3)),
                 fnum(mde_mean(r.l1_potw, 15))] for r in c.itertuples()]))  # fmt: skip
    mde_out = {}
    if chosen:
        conf_months = [mm for mm in months.names if mm > chosen["ostatni_rozwojowy"]]
        dev_months = [mm for mm in months.names if mm <= chosen["ostatni_rozwojowy"]]
        conf_ep = L1[L1["month"].isin(conf_months)]
        n_days = int(conf_ep["start_ms"].map(lambda s: dt.datetime.fromtimestamp(s / 1000, nz.TZ).date()).nunique()) if len(conf_ep) else 0
        ns = {"wszystkie": chosen["l1_potw"], "dzień": chosen["l1_potw_dzien"], "noc": chosen["l1_potw_noc"], "dni z epizodem (ostrożnie)": n_days}
        w(f"**Wybrane:** rozwojowe {dev_months[0]} … {dev_months[-1]} ({chosen['rozwojowe']} pełnych, {fnum(chosen['rozwojowe_danych'])} miesięcy danych), "
          f"potwierdzenie {conf_months[0]} … {conf_months[-1]} ({chosen['potwierdzenie']} pełnych, {fnum(chosen['potwierdzenie_danych'])} miesięcy danych). "
          f"Powód: {cut['powod']}.\n")  # fmt: skip
        w("**Minimalny wykrywalny efekt** (test dwustronny 5%, moc 80%, czyli 2,8 × błąd standardowy). Odsetek ostrzeżonych epizodów w parach: "
          "2,8 × √(p_niezgodnych / n), w punktach procentowych. Średnia różnica wyprzedzenia w parach: 2,8 × SD / √n, w minutach. "
          "Epizody z tej samej doby nie są niezależne, więc wiersz „dni z epizodem” to ostrożne przybliżenie bootstrapu blokami dobowymi.\n")  # fmt: skip
        rows = []
        for label, n in ns.items():
            rows.append([label, n] + [fnum(100 * mde_proportion(n, p), 0) for p in (0.1, 0.2, 0.3)] + [fnum(mde_mean(n, s)) for s in (10, 15, 20)])
            mde_out[label] = {"n": n, "odsetek_pp": {str(p): 100 * mde_proportion(n, p) for p in (0.1, 0.2, 0.3)}, "minuty": {str(s): mde_mean(n, s) for s in (10, 15, 20)}}
        w(md_table(["n epizodów poz. 1", "n", "p=0,1 (pp)", "p=0,2 (pp)", "p=0,3 (pp)", "SD=10 (min)", "SD=15 (min)", "SD=20 (min)"], rows))
        dev_loop = loop_by_month.reindex(dev_months)
        conf_loop = loop_by_month.reindex(conf_months)
        w(f"**Bramka dla cech pętli** (PLAN 2.2): dni z `suggested` w miesiącach rozwojowych średnio {fpct(dev_loop.mean())} "
          f"(najmniej {fpct(dev_loop.min())}), w potwierdzeniu {fpct(conf_loop.mean())} (najmniej {fpct(conf_loop.min())}).\n")  # fmt: skip
        inside = changes[changes["dzien"].map(lambda x: x.strftime("%Y-%m") in conf_months)] if not changes.empty else changes
        w(f"**Zmiany reżimu wewnątrz potwierdzenia:** {', '.join(f'{r.dzien} {lane_name(r.co)}' for r in inside.itertuples()) or 'brak'}.\n")
        warn, rows = [], []
        day_month = pd.Series([d_.strftime("%Y-%m") for d_ in daily.index], index=daily.index)
        for col in [c_ for c_ in daily.columns if daily[c_].notna().any()]:
            dv = daily.loc[day_month.isin(dev_months), col].dropna().astype(str)
            cv = daily.loc[day_month.isin(conf_months), col].dropna().astype(str)
            if cv.empty:
                continue
            top = cv.value_counts()
            in_dev = int((dv == top.index[0]).sum())
            rows.append([lane_name(col), f"{top.index[0]} ({fpct(top.iloc[0] / len(cv))} dni)",
                         (f"{dv.value_counts().index[0]} ({fpct(dv.value_counts().iloc[0] / len(dv))} dni)" if len(dv) else "–"), in_dev])  # fmt: skip
            if in_dev < 30 and col in ("zrodlo_cgm", "odstep_min", "petla", "klient", "dynamic_isf"):
                warn.append(f"{lane_name(col)}: w potwierdzeniu przeważa „{top.index[0]}”, a w miesiącach rozwojowych jest tylko {in_dev} takich dni")
        w("**Reżim w miesiącach rozwojowych i w potwierdzeniu** (najczęstsza wartość dnia; ostatnia kolumna: ile dni rozwojowych ma wartość "
          "przeważającą w potwierdzeniu):\n")  # fmt: skip
        w(md_table(["kategoria", "potwierdzenie", "rozwojowe", "dni rozwojowych z wartością z potwierdzenia"], rows))
        for x in warn:
            w(f"- **UWAGA:** {x}. Model uczony na miesiącach rozwojowych prawie nie widział tego reżimu (PLAN 11).")
        if warn:
            w("")

    # --- aneksy
    frames = {"entries": L.entries, "treatments": L.treatments, "devicestatus": L.devicestatus}
    verdict = known_at_verdict(frames, clusters)
    ref = reference_summary(reference) if reference is not None else None
    delays = delay_vs_reference(frames, import_end, (ref or {}).get("opoznienie_ms", {}))
    groups = group_abc(d, L, months)
    w("## 11. Czy czasy wstawienia (`known_at`) są prawdziwe\n")
    w(f"Prawdziwe, gdy z paczek importu pochodzi mniej niż {fpct(LIVE_MAX_IMPORT_SHARE)} dokumentów kolekcji; „po imporcie”, gdy co najmniej "
      f"{fpct(IMPORTED_MIN_SHARE)} (wtedy `known_at` trzeba przyjąć wariantem z PLAN 2.3).\n")  # fmt: skip
    w(md_table(["kolekcja", "dokumenty", "z paczek importu", "udział importu", "z `srvCreated`", "werdykt"],
               [[c, fnum(v["dokumenty"]), fnum(v["z_importu"]), fpct(v["udzial_importu"], 1), fpct(v["srvCreated"]), v["werdykt"]] for c, v in verdict.items()]))  # fmt: skip
    who = (ref or {}).get("osoba") or "osoby odniesienia"
    w(f"**Opóźnienia dokumentów z prawdziwym `known_at`** ({'po ostatnim imporcie' if import_end is not None else 'wszystkie'}) obok 95. percentyla przyjętego "
      f"dla {who} (wariant B, `known_at.json`):\n")  # fmt: skip
    w(md_table(["kolekcja", "dokumenty", "mediana (min)", "p90", "p95", "p99", f"p95 {who}", f"ponad p95 {who}", "ponad 15 min"],
               [[r["kolekcja"], fnum(r["n"]), fnum(r["p50"]), fnum(r["p90"]), fnum(r["p95"]), fnum(r["p99"]), fnum(r["p95_odniesienia"]),
                 fpct(r["ponad_p95_odniesienia"], 1), fpct(r["ponad_15min"], 1)] for r in delays]))  # fmt: skip
    w("## 12. Grupa A/B/C (research/ml-podpowiedzi.md 4)\n")
    w(f"Grupa na każdy dzień z ostatnich {GROUP_WINDOW_DAYS} dni, jak w produkcie: C (pętla), gdy decyzje pętli były w co najmniej {GROUP_MIN_DAYS} dniach; "
      f"inaczej B (peny albo pompa bez pętli), gdy tyle dni miało ręczne wpisy terapii (insulina inna niż SMB albo węglowodany); inaczej A (sam sensor), "
      "gdy tyle dni miało odczyty CGM. Obok: odsetek dni miesiąca z decyzją pętli, z ręczną insuliną i z wpisanymi węglowodanami.\n")  # fmt: skip
    w(md_table(["miesiąc", "dni", "C", "B", "A", "bez danych", "dni z pętlą", "dni z ręczną insuliną", "dni z węglowodanami"],
               [[r.miesiac, r.dni, fpct(r.C), fpct(r.B), fpct(r.A), fpct(r.brak), fpct(r.dni_petla), fpct(r.dni_insulina_reczna), fpct(r.dni_wegle)]
                for r in groups.itertuples()]))  # fmt: skip
    gsum = {g: float((groups[g] * groups["dni"]).sum() / groups["dni"].sum()) for g in ("C", "B", "A", "brak")} if len(groups) else {}
    main_group = max(("C", "B", "A"), key=lambda g: gsum.get(g, 0)) if gsum else "–"
    w(f"Cały okres: C {fpct(gsum.get('C', np.nan))}, B {fpct(gsum.get('B', np.nan))}, A {fpct(gsum.get('A', np.nan))}; główna grupa: **{main_group}**.\n")
    mi = insulin_model(L, months)
    w("## 13. Model insuliny\n")
    w("Rodzaj modelu z `devicestatus.configuration.insulin` (AAPS 3.x wysyła konfigurację mniej więcej co godzinę; przy Free-Peak szczyt z "
      "`insulinConfiguration`), DIA z profilu obowiązującego AAPS (`Note` z `profileJson`), a przed pierwszym takim profilem z profilu Nightscouta; "
      "od AAPS 4.0 pierwszeństwo w swojej dobie ma `icfg` przy bolusie. Szczyty modeli AAPS: Rapid-Acting Oref 75 min, Ultra-Rapid Oref 55 min, "
      f"Lyumjev 45 min, Free-Peak według ustawienia. Dzień bez konfiguracji dziedziczy model najwyżej przez {INSULIN_FILL_DAYS} dni. Zmiana modelu "
      "albo DIA to zmiana reżimu (TRENING.md 4).\n")  # fmt: skip
    w(md_table(["od", "do", "dni", "model (`insulin`)", "szczyt (min)", "DIA (h)"],
               [[p["od"], p["do"], p["dni"], f"{p['model']} ({p['model_id']})" if p["model_id"] is not None else "–", fnum(p["szczyt_min"], 0), fnum(p["dia_h"])]
                for p in mi["okresy"]]))  # fmt: skip
    if mi["zmiany"]:
        w("**Zmiany modelu, szczytu albo DIA:**\n")
        w(md_table(["dzień", "co", "z", "na"], [[z["dzien"], z["co"], z["z"] if isinstance(z["z"], str) else fnum(z["z"]),
                                                 z["na"] if isinstance(z["na"], str) else fnum(z["na"])] for z in mi["zmiany"]]))  # fmt: skip
    else:
        w("**Zmiany modelu, szczytu albo DIA:** brak.\n")
    w(f"Dni z `configuration.insulin`: {fpct(mi['dni_z_modelem'])} (dokumentów {fnum(mi['dokumenty_configuration_insulin'])}); profili AAPS z DIA: "
      f"{fnum(mi['profile_aaps_z_dia'])}; bolusów z `icfg`: {fnum(mi['bolusy_z_icfg'])}.\n")  # fmt: skip
    if ref is not None:
        w(f"## 14. Zestawienie z {who}\n")
        w(f"Z zagregowanych plików {who} (`inventory.json`, `known_at.json`); dane surowe obu osób nie są łączone.\n")
        hours = float((cov["pokrycie"] * cov["dni"] * 24).sum())
        full_l1 = per.loc[~per["czesciowy"].astype(bool), "l1"]
        me = {"okres": f"{months.first_day} – {months.last_day}", "miesiecy": f"{len(months.names)} (pełnych {len(full_months)})", "l1": len(L1), "l2": len(L2),
              "noc": fpct(int(L1["night"].astype(bool).sum()) / max(1, len(L1))), "na_miesiac": fnum(float(full_l1.mean()) if len(full_l1) else np.nan),
              "na_100h": fnum(len(L1) / hours * 100 if hours else np.nan, 2), "zrodla": runs_text(cov.set_index("miesiac")["zrodlo"]),
              "petla": f"grupa {main_group} (C {fpct(gsum.get('C', np.nan))})", "pokrycie": fpct(float(cov.loc[~cov["czesciowy"].astype(bool), "pokrycie"].mean())),
              "import": "; ".join(f"{c}: {v['werdykt']}" for c, v in verdict.items())}  # fmt: skip
        rg = ref.get("grupa_abc")
        ref_loop = (f"grupa {rg.get('glowna')} (C {fpct(rg.get('udzialy', {}).get('C', np.nan))})" if isinstance(rg, dict)
                    else "pętla AAPS przez cały okres (PLAN 2.2; brak grup w jej inventory.json)")  # fmt: skip
        ref_imp = ref.get("importy") or {}
        rows = [["okres CGM", me["okres"], f"{ref['okres'][0]} – {ref['okres'][1]}" if ref.get("okres") else "–"],
                ["miesiące", me["miesiecy"], f"{ref['miesiecy']} (pełnych {ref['pelnych']})"],
                ["pokrycie CGM (pełne miesiące)", me["pokrycie"], fpct(ref["pokrycie_cgm"])],
                ["epizody poziomu 1 / 2", f"{me['l1']} / {me['l2']}", f"{ref['l1']} / {ref['l2']}"],
                ["epizody poziomu 1 na pełny miesiąc", me["na_miesiac"], fnum(ref["l1_na_miesiac_pelny"])],
                ["epizody poziomu 1 na 100 h CGM", me["na_100h"], fnum(ref["l1_na_100h"], 2)],
                ["udział nocnych (poziom 1)", me["noc"], fpct(ref["l1_noc"] / max(1, ref["l1"]))],
                ["sensor (główne źródło)", me["zrodla"], ref["zrodla"]],
                ["pętla", me["petla"], ref_loop],
                ["model insuliny", insulin_text(mi), insulin_text(ref.get("model_insuliny"))],
                ["czasy wstawienia", me["import"], "; ".join(f"{c}: {'import' if n else 'bez importu'}" for c, n in ref_imp.items()) or "–"]]  # fmt: skip
        w(md_table(["", person, who], rows))
    w("## Aneks A. Struktura dokumentów (pola i typy, bez wartości)\n")
    for cname, sch in L.schema.items():
        rows, hidden = sch.rows()
        w(f"### {cname} ({fnum(sch.docs)} dokumentów)\n")
        w(md_table(["pole", "typy", "w dokumentach", "od", "do"], rows))
        if hidden:
            w(f"Pominięto {hidden} rzadkich pól (w mniej niż 0,1% dokumentów).\n")
    w("## Aneks B. Definicje i parametry\n")
    w("- Odczyty CGM jak `buildReadings` w backendzie: `type` = `sgv` albo brak pola, wartości 20–600 mg/dL (39/40 „LOW” zostają), bez `isValid: false`; "
      "czas z `date`, a bez niego z `dateString`.")
    w("- Deduplikacja (TRENING.md 11 J0.2): ten sam czas i to samo urządzenie raz; główne źródło doby to urządzenie z największą liczbą odczytów i "
      "zostaje w całości; odczyt innego urządzenia zostaje tylko w przerwie głównego od 7,5 min (brak co najmniej jednego odczytu) i dalej niż ±2,5 min "
      "od odczytu już przyjętego. Wcześniej reguła A: odczyt tego samego urządzenia bliżej niż połowa odstępu sensora (Dexcom 2,5 min, pozostałe "
      "30 s) od odczytu już przyjętego odpada, zostaje wcześniejszy (w kolejności czasu „wiadomo od”).")
    w("- Epizod (poziom 1 < 70, poziom 2 < 54 mg/dL): początek przy pierwszym odczycie poniżej progu, po którym odczyty zostają poniżej przez co najmniej "
      "15 min bez przerwy dłuższej niż 10 min; każdy odczyt reprezentuje swój nominalny odstęp (przy co 5 min wystarczą 3 kolejne odczyty); przy danych "
      "co 1 min co najmniej 12 z 15 minut ma odczyt. Koniec: pierwszy odczyt na poziomie progu, po którym tak samo zostają 15 min. Przerwa dłuższa niż "
      "30 min w trakcie epizodu zamyka go z nieznanym końcem.")
    w("- Odstęp nominalny: mediana odstępów głównego źródła w dobie, zaokrąglona do pełnych minut, od 1 do 5.")
    w("- Opóźnienie: `srvCreated` albo czas z `_id` minus czas zdarzenia (entries: `date`; treatments: `created_at`, `date`, `mills`; "
      "devicestatus: `created_at`, `date`, `mills`).")
    w(f"- Import: paczka co najmniej {IMPORT_MIN_DOCS} dokumentów wstawionych w odstępach do {IMPORT_GAP_MS // 1000} s z czasami zdarzeń rozrzuconymi "
      f"na co najmniej dobę; miesiąc z medianą opóźnienia powyżej {LATE_MONTH_MEDIAN_MIN} min.")
    w("- Czas lokalny: Europe/Warsaw. Noc 22:00–07:00.\n")
    w("## Aneks C. Eksport\n")
    rows = [[cn, fnum(ci["dokumenty_w_zrodle"]) if "dokumenty_w_zrodle" in ci else "–", fnum(ci["dokumenty"]) if "dokumenty" in ci else "–",
             "zgodne" if ci.get("w_zrodle") and all(v["zrodlo"] == v["eksport"] for v in ci.get("uzgodnienie_miesieczne_po_id", {}).values()) else ("brak kolekcji" if not ci.get("w_zrodle") else "RÓŻNICE"),
             (ci.get("sha256") or "–")[:12]] for cn, ci in m["kolekcje"].items()]  # fmt: skip
    w(md_table(["kolekcja", "w źródle", "w eksporcie", "uzgodnienie po miesiącach", "sha256"], rows))
    p = m.get("pseudonimizacja", {})
    w(f"Pseudonimizacja: usunięte pola {p.get('usuniete_pola', {})}; urządzeń zamienionych na skróty {len(p.get('urzadzenia', {}))}; nazw profili "
      f"{p.get('profile_liczba_nazw', 0)}; tekstów z zakazanym słowem {sum(p.get('teksty_z_zakazanym_slowem', {}).values())}; powodów celu spoza listy "
      f"{p.get('powod_celu_spoza_listy', 0)}. Ostrzeżenia eksportu: {'; '.join(m.get('ostrzezenia', [])) or 'brak'}.\n")  # fmt: skip
    w("## Aneks D. Opóźnienia: kolekcja × źródło × miesiąc\n")
    rows = []
    for cn, t in lat.items():
        for r in t.itertuples():
            rows.append([cn, r.zrodlo, r.miesiac, fnum(int(r.n)), fnum(r.mediana), fnum(r.p95), fdur(r.max), fpct(r.ujemne, 1), fpct(r.ponad_1h, 1)])
    w(md_table(["kolekcja", "źródło", "miesiąc", "n", "mediana (min)", "p95 (min)", "maksimum", "ujemne", "> 1 h"], rows))

    summary = {
        "osoba": person,
        "okres": [months.first_day.isoformat(), months.last_day.isoformat()],
        "miesiace": [{**{k: (None if isinstance(v, float) and not math.isfinite(v) else v) for k, v in r.items()}} for r in
                     cov.merge(per.drop(columns=["czesciowy", "pokrycie", "dni"]), on="miesiac").to_dict("records")],  # fmt: skip
        "epizody": {"l1": len(L1), "l2": len(L2), "l1_wariant_ostry": len(ep["l1_strict"])},
        "ciecie": {k: (int(v) if isinstance(v, (np.integer,)) else v) for k, v in (chosen or {}).items()} | {"powod": cut["powod"]},
        "mde": mde_out,
        "importy": {c: int(len(v)) for c, v in imp.items()},
        "opoznienie_dostarczenia_min": delivery,
        "koniec_importu": dt.datetime.fromtimestamp(import_end / 1000, nz.TZ).isoformat() if import_end else None,
        "po_imporcie": native,
        "known_at_werdykt": verdict,
        "opoznienia_wzgledem_odniesienia": delays,
        "grupa_abc": {"glowna": main_group, "udzialy": gsum, "miesiace": groups.to_dict("records")},
        "model_insuliny": mi,
        "czyszczenie_cgm": cleaning.to_dict("records"),
        "do_dnia": until_day,
        "odniesienie": (ref or {}).get("osoba"),
    }
    return "\n".join(out) + "\n", summary


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--osoba", required=True)
    ap.add_argument("--dane", type=Path, default=DATA_ROOT)
    ap.add_argument("--wojewodztwo", choices=VOIVODESHIPS, help="do ferii zimowych; bez niego raport pokazuje każdą turę")
    ap.add_argument("--zrodlo-env", type=Path, help="plik z GHML_SOURCE_DB do kontroli, że raport nie zawiera subdomeny")
    ap.add_argument("--bez-wykresow", action="store_true")
    ap.add_argument("--porownaj-z", help="pseudonim osoby odniesienia (jej inventory.json i known_at.json, bez danych surowych)")
    ap.add_argument("--do-dnia", help="tylko dane do tego dnia włącznie (RRRR-MM-DD, Europe/Warsaw, po czasie zdarzenia); wynik do inventory-do-<dzień>.*")
    args = ap.parse_args(argv)

    person_dir = args.dane / args.osoba
    until = day_end_ms(args.do_dnia) if args.do_dnia else None
    prefix = f"inventory-do-{args.do_dnia}" if args.do_dnia else "inventory"
    L = load(person_dir, until)
    md, summary = build_report(args.osoba, L, person_dir, args.wojewodztwo, charts=not args.bez_wykresow,
                               reference=(args.dane / args.porownaj_z) if args.porownaj_z else None, prefix=prefix, until_day=args.do_dnia)  # fmt: skip
    env_path = args.zrodlo_env or (args.dane / "_lokalne" / f"{args.osoba}.env")
    if env_path.exists():
        env = read_env_file(env_path)
        terms = (forbidden_terms_from_db(env["GHML_SOURCE_DB"]) if env.get("GHML_SOURCE_DB") else []) + [t for t in env.get("GHML_FORBIDDEN_TERMS", "").split(",") if t.strip()]
        pat = forbidden_pattern(terms)
        text = md + json.dumps(summary, ensure_ascii=False, default=str)
        if pat and pat.search(text):
            raise SystemExit("raport zawiera zakazane słowo (subdomenę albo imię); nic nie zapisano")
    else:
        print("UWAGA: brak pliku z nazwą bazy źródłowej, raport nie został sprawdzony pod kątem subdomeny")
    (person_dir / f"{prefix}.md").write_text(md, encoding="utf-8")
    (person_dir / f"{prefix}.json").write_text(json.dumps(summary, ensure_ascii=False, indent=1, default=str) + "\n", encoding="utf-8")
    e = summary["epizody"]
    print(f"Gotowe: {person_dir / (prefix + '.md')} (okres {summary['okres'][0]} – {summary['okres'][1]}, epizody poziomu 1: {e['l1']}, poziomu 2: {e['l2']})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
