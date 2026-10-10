"""Normalizacja surowych dokumentów Nightscouta: wycinek potrzebny w etapie 0 (eksport i inwentaryzacja).

Czas zdarzenia liczymy tak jak backend (backend/src/services/glucose.ts: `entryTime`, `treatmentTime`, `buildReadings`),
żeby inwentaryzacja widziała te same odczyty co silnik alarmów. Pełna lista pułapek AAPS v1/v3, deduplikacja treatments
i devicestatus oraz strefy czasowe dochodzą w etapie 1 (ml/PLAN.md 2.3).
"""

from __future__ import annotations

import datetime as dt
import json
import math
import re
import warnings
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
from dateutil import parser as dateutil_parser

TZ = ZoneInfo("Europe/Warsaw")
MIN_MS = 60_000
CGM_MIN, CGM_MAX = 20, 600  # granice jak w buildReadings (włącznie); 39/40 („LOW”) zostają, czyli liczą się jako poniżej 54
DEDUP_WINDOW_MS = 2 * MIN_MS  # odczyt innego uploadera w ±2 min od przyjętego to duplikat (PLAN 2.3)
NIGHT_START_H, NIGHT_END_H = 22, 7  # noc 22:00–07:00 jak godziny ciszy (PLAN 2.5)

# kolejność pól czasu zdarzenia; entries i treatments dokładnie jak entryTime / treatmentTime w backendzie
EVENT_TIME_FIELDS: dict[str, tuple[str, ...]] = {
    "entries": ("date", "dateString"),
    "treatments": ("created_at", "date", "mills"),
    "devicestatus": ("created_at", "date", "mills"),
    "profile": ("startDate", "created_at", "date", "mills"),
    "settings": ("date", "created_at", "srvModified"),
}

_HEX24 = re.compile(r"^[0-9a-fA-F]{24}$")
_DIGITS = re.compile(r"^\s*[+-]?\d+\s*$")


def as_number(v: Any) -> float | None:
    """Liczba jak `num` w glucose.ts: liczba skończona albo niepusty tekst z liczbą. Rozumie liczby z rozszerzonego JSON."""
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v) if math.isfinite(v) else None
    if isinstance(v, dict) and len(v) == 1:
        ((k, x),) = v.items()
        if k in ("$numberDouble", "$numberLong", "$numberInt", "$numberDecimal"):
            return as_number(str(x))
        return None
    if isinstance(v, str) and v.strip() and "_" not in v:
        try:
            x = float(v)
        except ValueError:
            return None
        return x if math.isfinite(x) else None
    return None


def js_round(x: float) -> int:
    """Math.round z JS (połówki w górę), nie zaokrąglanie bankierskie Pythona."""
    return math.floor(x + 0.5)


def parse_time_ms(v: Any) -> int | None:
    """Czas w ms jak `time` w glucose.ts (liczba albo tekst daty), do tego daty BSON z eksportu ({"$date": ...})."""
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return js_round(v) if math.isfinite(v) else None
    if isinstance(v, dt.datetime):
        if v.tzinfo is None:
            v = v.replace(tzinfo=dt.timezone.utc)
        return js_round(v.timestamp() * 1000)
    if isinstance(v, dict):
        if "$date" in v:
            x = v["$date"]
            return parse_time_ms(as_number(x) if isinstance(x, dict) else x)
        x = as_number(v)
        return js_round(x) if x is not None else None
    if isinstance(v, str):
        return _parse_date_text(v)
    return None


def _parse_date_text(s: str) -> int | None:
    s = s.strip()
    if not s or _DIGITS.match(s):  # Date.parse("1700000000000") daje NaN, więc tekst z samych cyfr to brak czasu
        return None
    try:
        d = dt.datetime.fromisoformat(s)
    except ValueError:
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                d = dateutil_parser.parse(s)
        except (ValueError, OverflowError):
            return None
    if d.tzinfo is None:  # tekst bez strefy: backend działa w UTC
        d = d.replace(tzinfo=dt.timezone.utc)
    try:
        return js_round(d.timestamp() * 1000)
    except (OverflowError, OSError, ValueError):
        return None


def oid_time_ms(v: Any) -> int | None:
    """Czas utworzenia zapisany w ObjectId (`_id`), z dokładnością do sekundy."""
    if isinstance(v, dict):
        v = v.get("$oid")
    if hasattr(v, "generation_time"):  # bson.ObjectId prosto z pymongo
        return int(v.generation_time.timestamp()) * 1000
    if isinstance(v, str) and _HEX24.match(v):
        return int(v[:8], 16) * 1000
    return None


def event_time_ms(doc: dict, collection: str) -> int | None:
    """Czas zdarzenia dokumentu (ms UTC) z pierwszego pola, które da się odczytać."""
    for f in EVENT_TIME_FIELDS.get(collection, ("date", "created_at")):
        t = parse_time_ms(doc.get(f))
        if t is not None:
            return t
    return None


def known_at_raw_ms(doc: dict) -> tuple[int | None, str]:
    """Kiedy dokument trafił do Nightscouta: `srvCreated` (API v3, ms), a bez niego czas z `_id`. Bez przycinania."""
    t = parse_time_ms(doc.get("srvCreated"))
    if t is not None:
        return t, "srvCreated"
    t = oid_time_ms(doc.get("_id"))
    if t is not None:
        return t, "_id"
    return None, "brak"


def known_at_ms(doc: dict, collection: str) -> int | None:
    """`known_at` z PLAN 2.3: srvCreated albo czas z `_id`, nie wcześniej niż czas zdarzenia."""
    k, _ = known_at_raw_ms(doc)
    if k is None:
        return None
    e = event_time_ms(doc, collection)
    return max(k, e) if e is not None else k


def iter_raw(path: Path) -> Iterator[dict]:
    """Dokumenty z pliku JSONL eksportu (rozszerzony JSON zostaje słownikami: {"$oid": ...}, {"$date": ...})."""
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            if line.strip():
                yield json.loads(line)


# --- czas lokalny ------------------------------------------------------------------------------------------------------

def local_times(ms: pd.Series | np.ndarray) -> pd.DatetimeIndex:
    return pd.to_datetime(np.asarray(ms, dtype="int64"), unit="ms", utc=True).tz_convert(TZ)


def is_night_hour(hour: np.ndarray | pd.Index) -> np.ndarray:
    h = np.asarray(hour)
    return (h >= NIGHT_START_H) | (h < NIGHT_END_H)


# --- odczyty CGM -------------------------------------------------------------------------------------------------------

def cgm_reading(doc: dict) -> tuple[int, int] | None:
    """(czas ms, mg/dL) jak w buildReadings: tylko `sgv` albo dokument bez `type`, wartości 20–600, zaokrąglone.

    Dokumenty z `isValid: false` (miękko usunięte) pomijamy (PLAN 2.3)."""
    if "type" in doc and doc["type"] != "sgv":
        return None
    if doc.get("isValid") is False:
        return None
    v = as_number(doc.get("sgv"))
    t = event_time_ms(doc, "entries")
    if v is None or t is None or v < CGM_MIN or v > CGM_MAX:
        return None
    return t, js_round(v)


def _near(sorted_ref: np.ndarray, t: np.ndarray, window_ms: int) -> np.ndarray:
    """Dla każdego czasu z `t`: czy w `sorted_ref` jest czas odległy najwyżej o `window_ms`."""
    if sorted_ref.size == 0 or t.size == 0:
        return np.zeros(t.shape, dtype=bool)
    i = np.searchsorted(sorted_ref, t)
    right = sorted_ref[np.minimum(i, sorted_ref.size - 1)] - t
    left = t - sorted_ref[np.maximum(i - 1, 0)]
    return ((i < sorted_ref.size) & (right <= window_ms)) | ((i > 0) & (left <= window_ms))


def dedup_cgm(df: pd.DataFrame, window_ms: int = DEDUP_WINDOW_MS) -> pd.DataFrame:
    """Jedno główne źródło na dobę lokalną, duplikaty innych uploaderów w ±2 min odrzucone (PLAN 2.3).

    Wejście: kolumny `t` (ms), `sgv`, `src` (skrót urządzenia albo "brak"). Ten sam czas z tego samego źródła: zostaje
    ostatni dokument, jak Map w buildReadings. Główne źródło doby ma najwięcej odczytów; odczyt innego źródła zostaje tylko
    wtedy, gdy w ±2 min nie ma odczytu już przyjętego (wypełnia lukę). Wyjście posortowane po `t`, z kolumnami `main`
    (odczyt głównego źródła) i `day` (data lokalna).
    """
    cols = ["t", "sgv", "src"]
    if df.empty:
        return pd.DataFrame({c: pd.Series(dtype=df[c].dtype) for c in cols} | {"main": pd.Series(dtype=bool), "day": pd.Series(dtype=object)})
    d = df[cols].sort_values("t", kind="stable").drop_duplicates(["src", "t"], keep="last").copy()
    d["day"] = local_times(d["t"]).date
    counts = d.groupby(["day", "src"]).size().rename("n").reset_index()
    counts = counts.sort_values(["day", "n", "src"], ascending=[True, False, True])
    main_src = counts.drop_duplicates("day").set_index("day")["src"]
    d["main"] = d["src"].to_numpy() == d["day"].map(main_src).to_numpy()

    kept = [d[d["main"]]]
    accepted = np.sort(d.loc[d["main"], "t"].to_numpy(dtype="int64"))
    others = d[~d["main"]]
    for src in others.groupby("src").size().sort_values(ascending=False, kind="stable").index:
        g = others[others["src"] == src]
        tt = g["t"].to_numpy(dtype="int64")
        keep = ~_near(accepted, tt, window_ms)
        if keep.any():
            kept.append(g[keep])
            accepted = np.sort(np.concatenate([accepted, tt[keep]]))
    return pd.concat(kept).sort_values("t", kind="stable").reset_index(drop=True)


def cadence_minutes(dedup: pd.DataFrame) -> np.ndarray:
    """Nominalny odstęp odczytów (1–5 min) dla każdego odczytu: mediana odstępów głównego źródła w jego dobie."""
    if dedup.empty:
        return np.zeros(0, dtype="int64")
    main = dedup[dedup["main"]]

    def med(s: pd.Series) -> float:
        x = np.diff(s.to_numpy(dtype="int64"))
        return float(np.median(x)) / MIN_MS if x.size >= 2 else np.nan

    per_day = main.groupby("day")["t"].apply(med).round().clip(1, 5)
    return dedup["day"].map(per_day).fillna(5).astype("int64").to_numpy()
