"""Normalizacja surowych dokumentów Nightscouta: wycinek potrzebny w etapie 0 (eksport i inwentaryzacja).

Czas zdarzenia liczymy tak jak backend (backend/src/services/glucose.ts: `entryTime`, `treatmentTime`, `buildReadings`),
żeby inwentaryzacja widziała te same odczyty co silnik alarmów. Pełna lista pułapek AAPS v1/v3, deduplikacja treatments
i devicestatus oraz strefy czasowe dochodzą w etapie 1 (ml/PLAN.md 2.3).
"""

from __future__ import annotations

import bisect
import datetime as dt
import json
import math
import re
import warnings
from collections.abc import Iterator
from dataclasses import dataclass
from dataclasses import field as dataclass_field
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
from dateutil import parser as dateutil_parser

TZ = ZoneInfo("Europe/Warsaw")
MIN_MS = 60_000
CGM_MIN, CGM_MAX = 20, 600  # granice jak w buildReadings (włącznie); 39/40 („LOW”) zostają, czyli liczą się jako poniżej 54
# czyszczenie strumienia CGM dla modeli (TRENING.md 11 J0.2): etykiety, inwentaryzacja i cechy (asof.py); B0 działa na surowych
SAME_SOURCE_WINDOW_MS = 150_000  # reguła A, sensory co 5 min (Dexcom): odczyt tego samego źródła bliżej niż 2,5 min od przyjętego odpada
SAME_SOURCE_WINDOW_1MIN_MS = 30_000  # reguła A dla pozostałych (Libre co 1 min, klasa nieznana): połowa odstępu 1 min
SECONDARY_WINDOW_MS = 150_000  # między źródłami: odczyt innego źródła w ±2,5 min od przyjętego to duplikat
MAIN_GAP_FILL_MS = 450_000  # poboczne dopełniają tylko przerwy głównego od 7,5 min = 1,5 odstępu (brak co najmniej jednego odczytu)
# AAPS `configuration.insulin` (InsulinType) → nazwa i szczyt działania w min (TRENING.md 4); Free-Peak: szczyt z ustawienia
INSULIN_MODELS = {-1: ("nieznany", None), 0: ("Fast-Acting (stary model)", None), 1: ("Fast-Acting Prolonged (stary model)", None),
                  2: ("Rapid-Acting Oref", 75.0), 3: ("Ultra-Rapid Oref", 55.0), 4: ("Free-Peak Oref", None), 5: ("Lyumjev", 45.0)}  # fmt: skip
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


def _in_main_gap(main_t: np.ndarray, t: np.ndarray, gap_ms: int) -> np.ndarray:
    """Dla każdego czasu z `t`: czy leży w przerwie głównego źródła trwającej co najmniej `gap_ms` (między sąsiednimi
    odczytami głównego, przed pierwszym albo po ostatnim)."""
    if main_t.size == 0:
        return np.ones(t.shape, dtype=bool)
    i = np.searchsorted(main_t, t, side="right")
    prev = main_t[np.maximum(i - 1, 0)]
    nxt = main_t[np.minimum(i, main_t.size - 1)]
    return (i == 0) | (i == main_t.size) | (nxt - prev >= gap_ms)


_FIVE_MIN_SENSOR = re.compile(r"(?:^|/)dexcom")


def same_source_window_ms(src_class) -> np.ndarray:
    """Próg reguły A dla każdego odczytu: połowa nominalnego odstępu sensora z klasy źródła (`_ghml.device_class`).
    Dexcom (co 5 min): 2,5 min; pozostałe, w tym Libre co 1 min i klasa nieznana: 30 s, żeby reguła nie przerzedzała
    źródeł co 1 min."""
    cls = pd.Series(np.asarray(src_class, dtype=object)).fillna("").astype(str)
    return np.where(cls.str.contains(_FIVE_MIN_SENSOR).to_numpy(), SAME_SOURCE_WINDOW_MS, SAME_SOURCE_WINDOW_1MIN_MS).astype("int64")


def same_source_keep(t: np.ndarray, src: np.ndarray, order: np.ndarray | None = None, window_ms=SAME_SOURCE_WINDOW_1MIN_MS) -> np.ndarray:
    """Reguła A (TRENING.md 11 J0.2): w obrębie jednego źródła odczyt bliżej niż `window_ms` (liczba albo próg na odczyt,
    zob. `same_source_window_ms`) od odczytu już przyjętego odpada, zostaje wcześniejszy. Odczyty rozpatrujemy w kolejności
    `order` (czas „wiadomo od”; bez niego czas zdarzenia), przy remisie wcześniejszy w czasie, a decyzja jest ostateczna.
    Zależy więc tylko od odczytów znanych wcześniej: reguła jest przyczynowa i daje ten sam strumień w cechach (asof.py)
    i w etykietach. Ten sam czas: zostaje pierwszy."""
    t = np.asarray(t, dtype="int64")
    src = np.asarray(src).astype(str)
    w = np.broadcast_to(np.asarray(window_ms, dtype="int64"), t.shape)
    keep = np.zeros(t.size, dtype=bool)
    o = t if order is None else np.asarray(order, dtype=float)
    for s in np.unique(src):
        idx = np.flatnonzero(src == s)
        idx = idx[np.lexsort((t[idx], o[idx]))]
        acc: list[int] = []  # czasy przyjętych, rosnąco
        for i in idx.tolist():
            ti, wi = int(t[i]), int(w[i])
            j = bisect.bisect_left(acc, ti)
            if (j < len(acc) and acc[j] - ti < wi) or (j > 0 and ti - acc[j - 1] < wi):
                continue
            acc.insert(j, ti)
            keep[i] = True
    return keep


def dedup_cgm(df: pd.DataFrame, window_ms: int = SECONDARY_WINDOW_MS, gap_ms: int = MAIN_GAP_FILL_MS) -> pd.DataFrame:
    """Strumień CGM dla modeli: czyszczenie według TRENING.md 11 J0.2 (PLAN 2.3), jedno główne źródło na dobę lokalną.

    Wejście: kolumny `t` (ms), `sgv`, `src` (skrót urządzenia albo "brak"), opcjonalnie `known` (czas „wiadomo od”)
    i `src_class` (klasa źródła; bez niej próg reguły A to 30 s). Ten sam czas z tego samego źródła: zostaje ostatni
    dokument, jak Map w buildReadings. Potem reguła A w obrębie źródła (`same_source_keep`, w kolejności `known`, próg
    z klasy sensora: Dexcom 2,5 min, reszta 30 s). Główne źródło doby ma najwięcej odczytów i zostaje w całości. Odczyt
    źródła pobocznego zostaje tylko wtedy, gdy leży w przerwie głównego trwającej co najmniej 7,5 min (brakuje co
    najmniej jednego odczytu co 5 min) i w ±2,5 min nie ma odczytu już przyjętego; dosłowne „ponad 10 min” pomijałoby
    pojedyncze braki (598–600 s), a ich łaty z drugiego uploadera zmieniłyby etykiety osoby 1. Wyjście posortowane po
    `t`, z kolumnami `main` (odczyt głównego źródła) i `day` (data lokalna).
    """
    cols = ["t", "sgv", "src"] + [c for c in ("known", "src_class") if c in df]
    if df.empty:
        return pd.DataFrame({c: pd.Series(dtype=df[c].dtype) for c in cols} | {"main": pd.Series(dtype=bool), "day": pd.Series(dtype=object)})
    d = df[cols].sort_values("t", kind="stable").drop_duplicates(["src", "t"], keep="last").copy()
    order = pd.to_numeric(d["known"], errors="coerce").fillna(np.inf).to_numpy(dtype=float) if "known" in d else None
    win = same_source_window_ms(d["src_class"]) if "src_class" in d else SAME_SOURCE_WINDOW_1MIN_MS
    d = d[same_source_keep(d["t"].to_numpy(dtype="int64"), d["src"].to_numpy(), order, win)].copy()
    d["day"] = local_times(d["t"]).date
    counts = d.groupby(["day", "src"]).size().rename("n").reset_index()
    counts = counts.sort_values(["day", "n", "src"], ascending=[True, False, True])
    main_src = counts.drop_duplicates("day").set_index("day")["src"]
    d["main"] = d["src"].to_numpy() == d["day"].map(main_src).to_numpy()

    kept = [d[d["main"]]]
    main_t = np.sort(d.loc[d["main"], "t"].to_numpy(dtype="int64"))
    accepted = main_t
    others = d[~d["main"]]
    for src in others.groupby("src").size().sort_values(ascending=False, kind="stable").index:
        g = others[others["src"] == src]
        tt = g["t"].to_numpy(dtype="int64")
        keep = _in_main_gap(main_t, tt, gap_ms) & ~_near(accepted, tt, window_ms)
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


# =====================================================================================================================
# Etap 1: pełna normalizacja (ml/PLAN.md 2.3)
# =====================================================================================================================

MMOL_TO_MGDL = 18.0182
BOLUS_EVENTS = frozenset({"meal bolus", "correction bolus", "bolus", "snack bolus", "combo bolus"})
BOLUS_TYPES = frozenset({"NORMAL", "SMB", "PRIMING"})
EDITED_MS = 5 * MIN_MS  # srvModified − srvCreated powyżej 5 min: dokument edytowany (PLAN 2.3)
DUP_TOLERANCE_MS = 1_000  # duplikat wpisu terapii bez pumpId: ten sam rodzaj i ilość w ±1 s


def event_type_norm(v: Any) -> str:
    """`eventType`: puste, brak i `<none>` to to samo (Nightscout 15.0.8 zamienia `<none>` na '')."""
    if not isinstance(v, str):
        return ""
    v = v.strip()
    return "" if v in ("", "<none>") else v


def to_mgdl(value: float | None, units: Any) -> float | None:
    if value is None:
        return None
    if isinstance(units, str) and units.lower().startswith("mmol"):
        return value * MMOL_TO_MGDL
    return value


# --- known_at -----------------------------------------------------------------------------------------------------

@dataclass(frozen=True)
class KnownAtPolicy:
    """Jak liczyć `known_at` (PLAN 2.3; dla osoba-testowa-1 wariant B z sekcji 12).

    `import_windows`: przedziały czasu wstawienia [od, do] (ms) paczek importu. Dokument wstawiony w takim przedziale ma
    `known_at` syntetyczne: czas zdarzenia + `synthetic_delay_ms[kolekcja]` (95. percentyl opóźnienia po imporcie).
    `extra_delay_ms`: dodatkowe opóźnienie na kolekcję (analiza czułości, np. treatments +15 albo +30 min).
    Wartości są zamrożone w konfiguracji, a nie liczone z danych w trakcie, żeby `known_at` w chwili t nie zależało od przyszłości."""

    import_windows: tuple[tuple[int, int], ...] = ()
    synthetic_delay_ms: dict[str, int] = dataclass_field(default_factory=dict)
    extra_delay_ms: dict[str, int] = dataclass_field(default_factory=dict)

    def resolve(self, collection: str, event_ms: int | None, known_raw_ms: int | None) -> tuple[int | None, bool]:
        """(`known_at`, czy syntetyczne). Nigdy wcześniej niż czas zdarzenia."""
        synthetic = known_raw_ms is not None and any(lo <= known_raw_ms <= hi for lo, hi in self.import_windows)
        if synthetic and event_ms is not None:
            k = event_ms + self.synthetic_delay_ms.get(collection, 0)
        else:
            k = known_raw_ms
        if k is None:
            return None, synthetic
        k += self.extra_delay_ms.get(collection, 0)
        return (max(k, event_ms) if event_ms is not None else k), synthetic


def simulate_offline(event_ms: np.ndarray, known_ms: np.ndarray, rng: np.random.Generator, *, share=(0.01, 0.02), delay_min=(15, 60)) -> np.ndarray:
    """Test odporności z PLAN 2.3: losowe 1–2% godzin „telefon offline”; dokumenty ze zdarzeniem w takiej godzinie docierają
    z opóźnieniem 15–60 min (losowanym na godzinę), we wszystkich kolekcjach naraz. Wołający podaje ten sam `rng`."""
    hours = np.asarray(event_ms, dtype="int64") // 3_600_000
    uniq = np.unique(hours)
    p = rng.uniform(*share)
    chosen = uniq[rng.random(uniq.size) < p]
    delays = dict(zip(chosen.tolist(), (rng.uniform(*delay_min, chosen.size) * MIN_MS).astype("int64").tolist()))
    extra = np.array([delays.get(h, 0) for h in hours.tolist()], dtype="int64")
    out = np.asarray(known_ms, dtype="int64").copy()
    hit = extra > 0
    out[hit] = np.maximum(out[hit], np.asarray(event_ms, dtype="int64")[hit] + extra[hit])
    return out


def _doc_id(doc: dict) -> str:
    v = doc.get("_id")
    if isinstance(v, dict):
        v = v.get("$oid")
    return str(v)


def _known(doc: dict, collection: str, t: int | None, policy: KnownAtPolicy) -> tuple[int | None, int | None, bool]:
    raw, _src = known_at_raw_ms(doc)
    k, synthetic = policy.resolve(collection, t, raw)
    return raw, k, synthetic


def _edited(doc: dict) -> bool:
    c, m = parse_time_ms(doc.get("srvCreated")), parse_time_ms(doc.get("srvModified"))
    return c is not None and m is not None and m - c > EDITED_MS


# --- entries --------------------------------------------------------------------------------------------------------

def normalize_entries(docs, policy: KnownAtPolicy = KnownAtPolicy()) -> pd.DataFrame:
    """Odczyty CGM (jak buildReadings) z `known_at`: kolumny id, t, sgv, src, src_class, known_raw, known, synthetic."""
    rows = []
    for d in docs:
        r = cgm_reading(d)
        if r is None:
            continue
        t, v = r
        raw, k, syn = _known(d, "entries", t, policy)
        if k is None:
            continue
        src = d.get("device") if isinstance(d.get("device"), str) else "brak"
        cls = (d.get("_ghml") or {}).get("device_class", "brak")
        rows.append((_doc_id(d), t, v, src, cls, raw, k, syn))
    df = pd.DataFrame(rows, columns=["id", "t", "sgv", "src", "src_class", "known_raw", "known", "synthetic"])
    return df.sort_values(["t", "known"], kind="stable").reset_index(drop=True)


# --- treatments -----------------------------------------------------------------------------------------------------

def _kind(event: str) -> str:
    e = event.lower()
    table = {
        "temp basal": "temp_basal", "temporary target": "temp_target", "profile switch": "profile_switch", "site change": "site_change",
        "sensor change": "sensor_change", "sensor start": "sensor_change", "insulin change": "insulin_change", "exercise": "exercise",
        "openaps offline": "openaps_offline", "note": "note", "announcement": "announcement", "bg check": "bg_check", "bolus wizard": "bolus_wizard",
        "carb correction": "carbs", "pump battery change": "pump_battery_change",
    }  # fmt: skip
    if "suspend" in e:
        return "suspend"
    if e in table:
        return table[e]
    if e in BOLUS_EVENTS:
        return "bolus"
    return "other" if e else "empty"


def _bolus_split(d: dict, event: str, insulin: float | None) -> tuple[float, float, float]:
    """Insulina bolusa jako (NORMAL, SMB, PRIMING): typ z pola `type`, w dokumentach v1 z `isSMB`; nigdy z `eventType` (PLAN 2.3).
    Wyniki kalkulatora (`Bolus Wizard`) nie są podaniem insuliny."""
    if not insulin or insulin <= 0 or event.lower() == "bolus wizard":
        return 0.0, 0.0, 0.0
    btype = d.get("type")
    if btype in BOLUS_TYPES:
        return (insulin, 0.0, 0.0) if btype == "NORMAL" else ((0.0, insulin, 0.0) if btype == "SMB" else (0.0, 0.0, insulin))
    if d.get("isSMB") is True:
        return 0.0, insulin, 0.0
    if isinstance(d.get("isSMB"), bool) or event.lower() in BOLUS_EVENTS:
        return insulin, 0.0, 0.0
    return 0.0, 0.0, 0.0


def _icfg_min(d: dict, key: str) -> float | None:
    """Szczyt albo czas działania insuliny z `icfg` bolusa (AAPS 4.0+, w ms) w minutach."""
    c = d.get("icfg") if isinstance(d.get("icfg"), dict) else {}
    v = as_number(c.get(key))
    return None if v is None else v / MIN_MS


def profile_from_json(text: Any) -> dict | None:
    """Profil obowiązujący z `profileJson` (tekst JSON z AAPS). Zwraca słownik albo None."""
    if not isinstance(text, str):
        return None
    try:
        p = json.loads(text)
    except ValueError:
        return None
    return p if isinstance(p, dict) else None


def normalize_treatments(docs, policy: KnownAtPolicy = KnownAtPolicy()) -> pd.DataFrame:
    """Wpisy terapii po pułapkach z PLAN 2.3: bez `isValid: false`, typ bolusa z `type`/`isSMB`, PRIMING osobno (nie liczy się
    jako insulina), `eventType` '' = `<none>`, mg/dL, profil z `Note`+`profileJson` (przesunięcia w ms), znacznik edycji
    i duplikatów (po `pumpId`+`pumpType`+`pumpSerial`, a bez nich: ten sam rodzaj i ilość w ±1 s, zostaje najwcześniej znany)."""
    rows = []
    for d in docs:
        if d.get("isValid") is False:
            continue
        t = event_time_ms(d, "treatments")
        if t is None:
            continue
        raw, k, syn = _known(d, "treatments", t, policy)
        if k is None:
            continue
        event = event_type_norm(d.get("eventType"))
        kind = _kind(event)
        insulin = as_number(d.get("insulin"))
        normal, smb, priming = _bolus_split(d, event, insulin)
        if normal or smb or priming:
            kind = "bolus"
        carbs = as_number(d.get("carbs"))
        carbs = carbs if carbs and carbs > 0 and event.lower() != "bolus wizard" else 0.0
        units = d.get("units")
        prof = profile_from_json(d.get("profileJson"))
        if prof is not None and kind in ("note", "other", "empty"):
            kind = "effective_profile"
        ts = as_number(d.get("timeshift"))
        rows.append({
            "id": _doc_id(d), "t": t, "known_raw": raw, "known": k, "synthetic": syn, "edited": _edited(d), "event": event, "kind": kind,
            "bolus_normal": normal, "bolus_smb": smb, "priming": priming, "carbs": carbs,
            "duration_min": as_number(d.get("duration")), "absolute": as_number(d.get("absolute")) if d.get("absolute") is not None else as_number(d.get("rate")),
            "percent": as_number(d.get("percent")),
            "target_low": to_mgdl(as_number(d.get("targetBottom")), units), "target_high": to_mgdl(as_number(d.get("targetTop")), units),
            "reason": d.get("reason") if isinstance(d.get("reason"), str) else None,
            "percentage": as_number(d.get("percentage")) if d.get("percentage") is not None else as_number(d.get("originalPercentage")),
            "timeshift_h": (ts / 3_600_000 if ts is not None and abs(ts) >= 1000 else ts) if ts is not None else None,
            "profile": prof,
            "icfg_peak_min": _icfg_min(d, "insulinPeakTime"), "icfg_dia_min": _icfg_min(d, "insulinEndTime"),
            "pump_id": d.get("pumpId"), "pump_type": d.get("pumpType"), "pump_serial": d.get("pumpSerial"),
            "src_class": (d.get("_ghml") or {}).get("enteredBy_class", "brak"),
        })  # fmt: skip
    df = pd.DataFrame(rows)
    if df.empty:
        return df
    for c in ("bolus_normal", "bolus_smb", "priming", "carbs", "duration_min", "absolute", "percent", "target_low", "target_high", "percentage", "timeshift_h",
              "icfg_peak_min", "icfg_dia_min"):
        df[c] = pd.to_numeric(df[c], errors="coerce")
    df = df.sort_values(["known", "t"], kind="stable").reset_index(drop=True)
    df["dup"] = _treatment_duplicates(df)
    return df.sort_values(["t", "known"], kind="stable").reset_index(drop=True)


def _treatment_duplicates(df: pd.DataFrame) -> np.ndarray:
    """Duplikaty (prawda dla kopii, zostaje najwcześniej znany dokument). Wejście posortowane po `known`."""
    dup = np.zeros(len(df), dtype=bool)
    has_pump = df["pump_id"].notna() & df["pump_type"].notna() & df["pump_serial"].notna()
    key_pump = df["pump_id"].astype(str) + "|" + df["pump_type"].astype(str) + "|" + df["pump_serial"].astype(str)
    dup[has_pump.to_numpy()] = key_pump[has_pump].duplicated(keep="first").to_numpy()
    amount = df["bolus_normal"] + df["bolus_smb"] + df["priming"] + df["carbs"] + df["absolute"].fillna(0)
    sig = df["kind"] + "|" + amount.round(3).astype(str)
    seen: dict[str, list[int]] = {}
    for i in np.flatnonzero(~has_pump.to_numpy()):
        lst = seen.setdefault(sig.iat[i], [])
        t = int(df["t"].iat[i])
        if any(abs(t - s) <= DUP_TOLERANCE_MS for s in lst):
            dup[i] = True
        else:
            lst.append(t)
    return dup


# --- devicestatus ---------------------------------------------------------------------------------------------------

PRED_CURVES = ("IOB", "COB", "UAM", "ZT")


def _pred_stats(arr: Any) -> dict[str, float]:
    """Minimum krzywej w 30 i 60 min (kroki 1–6 i 1–12) i wartości po 30 i 60 min; przycięte krzywe dopełnione ostatnią wartością."""
    if not isinstance(arr, list) or not arr:
        return {}
    v = [as_number(x) for x in arr]
    v = [x for x in v if x is not None]
    if not v:
        return {}
    pad = v + [v[-1]] * max(0, 13 - len(v))
    return {"min30": float(min(pad[1:7])), "min60": float(min(pad[1:13])), "at30": float(pad[6]), "at60": float(pad[12])}


CURVE_POINTS = 16  # 75 min krzywej predBGs wystarcza na horyzont 30 min także przy decyzji sprzed 10 min


def _curve(arr: Any) -> np.ndarray | None:
    """Pierwsze 16 punktów krzywej predBGs (co 5 min, punkt 0 = teraz); przycięta krzywa dopełniona ostatnią wartością (PLAN 4, B5)."""
    if not isinstance(arr, list) or not arr:
        return None
    v = [as_number(x) for x in arr[:CURVE_POINTS]]
    v = [x for x in v if x is not None]
    if not v:
        return None
    return np.array(v + [v[-1]] * (CURVE_POINTS - len(v)), dtype="float32")


def _insulin_config(cfg: Any) -> tuple[float, float]:
    """(model insuliny AAPS z `configuration.insulin`, szczyt w min z `insulinConfiguration` przy Free-Peak); NaN, gdy brak."""
    if not isinstance(cfg, dict) or as_number(cfg.get("insulin")) is None:
        return np.nan, np.nan
    ic = cfg.get("insulinConfiguration") if isinstance(cfg.get("insulinConfiguration"), dict) else {}
    peak = next((as_number(v) for k, v in ic.items() if "peak" in str(k).lower() and as_number(v) is not None), None)
    return float(as_number(cfg.get("insulin"))), (np.nan if peak is None else float(peak))


def normalize_devicestatus(docs, policy: KnownAtPolicy = KnownAtPolicy()) -> tuple[pd.DataFrame, pd.DataFrame]:
    """(pętla, sprzęt). Pętla: dokumenty z `openaps.suggested`, klucz grupy (urządzenie, `suggested.timestamp`) do scalania
    duplikatów w chwili zapytania (asof), żeby pole z późniejszego duplikatu nie było widoczne przed jego `known_at`.
    Sprzęt: bateria telefonu, pompa i zbiornik ze wszystkich dokumentów (osobny strumień, PLAN 2.3)."""
    loop, other = [], []
    for d in docs:
        t = event_time_ms(d, "devicestatus")
        if t is None:
            continue
        raw, k, syn = _known(d, "devicestatus", t, policy)
        if k is None:
            continue
        dev = d.get("device") if isinstance(d.get("device"), str) else "brak"
        pump = d.get("pump") if isinstance(d.get("pump"), dict) else {}
        battery = pump.get("battery") if isinstance(pump.get("battery"), dict) else {}
        ins_model, ins_peak = _insulin_config(d.get("configuration"))
        other.append({"t": t, "known": k, "synthetic": syn, "uploader_battery": as_number(d.get("uploaderBattery")),
                      "pump_battery": as_number(battery.get("percent")), "reservoir": as_number(pump.get("reservoir")),
                      "ins_model": ins_model, "ins_peak_cfg": ins_peak})  # fmt: skip
        op = d.get("openaps") if isinstance(d.get("openaps"), dict) else None
        sug = op.get("suggested") if op and isinstance(op.get("suggested"), dict) else None
        if sug is None:
            continue
        sug_ts = parse_time_ms(sug.get("timestamp"))
        if sug_ts is None:
            continue
        iob = op.get("iob")
        iob = iob[0] if isinstance(iob, list) and iob else iob
        iob = iob if isinstance(iob, dict) else {}
        enacted = op.get("enacted") if isinstance(op.get("enacted"), dict) else {}
        row = {
            "id": _doc_id(d), "t": t, "sug_ts": sug_ts, "known_raw": raw, "known": max(k, sug_ts), "synthetic": syn, "device": dev,
            "bg": as_number(sug.get("bg")), "eventual_bg": as_number(sug.get("eventualBG")), "target_bg": as_number(sug.get("targetBG")),
            "iob_sug": as_number(sug.get("IOB")), "cob": as_number(sug.get("COB")), "insulin_req": as_number(sug.get("insulinReq")),
            "carbs_req": as_number(sug.get("carbsReq")), "carbs_req_within": as_number(sug.get("carbsReqWithin")),
            "sens_ratio": as_number(sug.get("sensitivityRatio")), "variable_sens": as_number(sug.get("variable_sens")),
            "iob": as_number(iob.get("iob")), "basaliob": as_number(iob.get("basaliob")), "iob_activity": as_number(iob.get("activity")),
            "enacted_rate": as_number(enacted.get("rate")), "enacted_duration": as_number(enacted.get("duration")),
            "enacted_ts": parse_time_ms(enacted.get("timestamp")),
        }  # fmt: skip
        pred = sug.get("predBGs") if isinstance(sug.get("predBGs"), dict) else {}
        for c in PRED_CURVES:
            for kname, val in _pred_stats(pred.get(c)).items():
                row[f"pred_{c.lower()}_{kname}"] = val
            if c != "ZT":
                row[f"curve_{c.lower()}"] = _curve(pred.get(c))
        loop.append(row)
    lp = pd.DataFrame(loop)
    if not lp.empty:
        lp["group"] = lp["device"] + "|" + lp["sug_ts"].astype(str)
        lp = lp.sort_values(["known", "sug_ts"], kind="stable").reset_index(drop=True)
    ot = pd.DataFrame(other)
    if not ot.empty:
        ot = ot.sort_values(["known", "t"], kind="stable").reset_index(drop=True)
    return lp, ot


def import_windows_from_clusters(known_ms: np.ndarray, event_ms: np.ndarray, *, gap_ms: int = 5_000, min_docs: int = 50,
                                 min_span_ms: int = 86_400_000) -> list[tuple[int, int]]:  # fmt: skip
    """Przedziały czasu wstawienia importów (te same progi co inwentaryzacja), połączone w jeden od pierwszej do ostatniej
    paczki tego samego dnia: dokumenty wstawione w trakcie importu, także w mniejszych paczkach, dostają `known_at` syntetyczne."""
    k = np.asarray(known_ms, dtype="float64")
    e = np.asarray(event_ms, dtype="float64")
    ok = ~(np.isnan(k) | np.isnan(e))
    k, e = k[ok], e[ok]
    if k.size == 0:
        return []
    order = np.argsort(k, kind="stable")
    k, e = k[order], e[order]
    cid = np.concatenate([[0], np.cumsum(np.diff(k) > gap_ms)])
    out = []
    for c in np.unique(cid):
        m = cid == c
        if m.sum() >= min_docs and e[m].max() - e[m].min() >= min_span_ms:
            out.append((int(k[m].min()), int(k[m].max())))
    if not out:
        return []
    out.sort()
    merged = [out[0]]
    for lo, hi in out[1:]:
        if lo - merged[-1][1] <= 6 * 3_600_000:  # paczki importu w odstępie do 6 h to jeden import
            merged[-1] = (merged[-1][0], max(merged[-1][1], hi))
        else:
            merged.append((lo, hi))
    return merged


def doc_known_at(doc: dict, collection: str, policy: KnownAtPolicy) -> int | None:
    """`known_at` jednego surowego dokumentu, tak jak liczy go normalizacja (dla devicestatus nie wcześniej niż decyzja pętli)."""
    if collection == "entries":
        r = cgm_reading(doc)
        t = r[0] if r else event_time_ms(doc, "entries")
    else:
        t = event_time_ms(doc, collection)
    k = _known(doc, collection, t, policy)[1]
    if collection == "devicestatus" and k is not None:
        op = doc.get("openaps") if isinstance(doc.get("openaps"), dict) else {}
        sug = op.get("suggested") if isinstance(op.get("suggested"), dict) else {}
        s = parse_time_ms(sug.get("timestamp"))
        if s is not None:
            k = max(k, s)
    return k
