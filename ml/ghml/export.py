"""Eksport kopii bazy Nightscouta do surowego JSONL z pseudonimizacją i manifestem (ml/PLAN.md 2.1).

Czyta wyłącznie odtworzoną kopię (mongorestore na osobnej maszynie), nigdy działającą instancję: kontener Nightscouta ma około
192 MB pamięci i duże zapytanie o devicestatus może go zabić. Dlatego domyślnie odmawia adresu innego niż localhost.

Wynik w ml/data/<osoba>/ (katalog w .gitignore):
  raw/<kolekcja>.jsonl  jeden dokument na linię, rozszerzony JSON MongoDB (tryb relaxed); _id, srvCreated i srvModified bez zmian
  manifest.json         liczby na dzień i miesiąc, min/max pól czasu, uzgodnienie źródło–eksport, sumy kontrolne, pseudonimizacja

Pseudonimizacja (PLAN 2.1):
- usuwa `notes`, `note` i `enteredBy`; z `enteredBy` zostaje tylko klasa źródła z zamkniętej listy (`_ghml.enteredBy_class`);
- nazwy urządzeń, numery seryjne i `subject` zamienia na skróty HMAC z lokalną solą (sól w ml/data/_lokalne/, poza eksportem);
  klasa urządzenia z zamkniętej listy zostaje w `_ghml.device_class` (potrzebna do typu sensora i uploadera);
- nazwy profili zamienia na skróty (klucze `store` i `defaultProfile` w kolekcji profile, `profile` w treatments,
  `ActiveProfile` w devicestatus, także w tekstach JSON jak `profileJson` i `bolusCalculatorResult`);
- usuwa pola z sekretami (token, hasło, klucz API, e-mail, telefon); powód celu tymczasowego spoza listy zamienia na „[inny]”;
- każdy tekst i klucz z subdomeną albo innym zakazanym słowem zamienia na „[usunięto]”. Subdomena nie trafia do wyników.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import hmac
import json
import platform
import re
import secrets
import subprocess
import sys
import time
import unicodedata
from collections import Counter, defaultdict
from collections.abc import Iterable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from bson import json_util
from bson.json_util import RELAXED_JSON_OPTIONS

from ghml import normalize as nz

ML_DIR = Path(__file__).resolve().parents[1]
DATA_ROOT = ML_DIR / "data"
COLLECTIONS = ("entries", "treatments", "devicestatus", "profile", "settings")
OPTIONAL = frozenset({"settings"})
LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
PERSON_RE = re.compile(r"^[a-z0-9][a-z0-9-]{2,40}$")
TIME_FIELDS = ("date", "dateString", "sysTime", "created_at", "mills", "timestamp", "startDate", "srvCreated", "srvModified")
BATCH = 1000

REMOVED = "[usunięto]"
OTHER_REASON = "[inny]"
SETTINGS_TEXT = "[tekst]"

DROP_KEYS = frozenset({"notes", "note", "enteredby"})
SECRET_KEY = re.compile(r"token|secret|passw|apikey|api_key|api-key|e-?mail|^phone$|phone_?number|^tel(efon)?$|allowednumbers")
DEVICE_KEYS = frozenset({"device", "devicename", "uploadername"})
DEVICE_PARENTS = frozenset({"uploader", "device"})  # `name` w tych obiektach to nazwa telefonu
ID_KEYS = frozenset({"uniqueid", "unique id", "podid", "pumpid", "lot", "tid", "mac", "macaddress", "address", "bleaddress", "imei"})
PROFILE_KEYS = frozenset({"profile", "profilename", "originalprofilename", "originalcustomizedname", "activeprofile", "defaultprofile"})
TT_REASONS = frozenset(
    {
        "activity", "eating soon", "hypo", "automation", "custom", "wear", "manual", "meal", "exercise", "sport",
        "sick", "sickness", "too high", "too low", "hypoglycemia", "hypoglycaemia", "snack", "pre-meal", "pre meal",
    }
)  # fmt: skip
SETTINGS_TEXT_OK = frozenset({"units", "version", "app", "type", "eventtype", "algorithm", "aps", "insulin", "sensitivity", "smoothing", "pump", "bgsource", "key", "identifier"})
VERSION_KEY = re.compile(r"^(version|appversion|aapsversion)$", re.IGNORECASE)
_PROFILE_SUFFIX = re.compile(r"^(?P<base>.*?)(?P<suffix>\s*\((?:\s*[-+]?\d+(?:[.,]\d+)?\s*(?:%|h|min)?\s*,?)+\))$")

# klasa źródła i urządzenia: tylko etykiety z tej listy, nic z oryginalnego tekstu
_APP_LABELS = (
    ("aaps", r"androidaps|\baaps\b|openaps"),
    ("xdrip", r"xdrip"),
    ("juggluco", r"juggluco"),
    ("trio", r"\btrio\b|freeaps|\biaps\b"),
    ("loop", r"\bloop\b"),
    ("diabox", r"diabox"),
    ("glimp", r"glimp"),
    ("spike", r"\bspike\b"),
    ("tomato", r"tomato"),
    ("librelink", r"librelink|linkup|\bllu\b"),
    ("share", r"\bshare\b|dexcomshare"),
    ("careportal", r"careportal"),
    ("glucarehub", r"glucarehub|glucohost"),
    ("nightscout", r"nightscout"),
    ("medtrum", r"medtrum"),
    ("minimed", r"minimed|medtronic|600series|guardian"),
    ("eversense", r"eversense"),
)
_SENSOR_LABELS = (
    ("dexcom-g7", r"dexcom.?g7|\bg7\b"),
    ("dexcom-g6", r"dexcom.?g6|\bg6\b"),
    ("dexcom-g5", r"dexcom.?g5|\bg5\b"),
    ("dexcom-one", r"dexcom.?one"),
    ("libre3", r"libre.?3"),
    ("libre2", r"libre.?2"),
    ("libre1", r"libre.?1|libre.?pro"),
    ("dexcom", r"dexcom"),
    ("libre", r"libre"),
    ("sibionics", r"sibionic"),
    ("ottai", r"ottai"),
    ("syai", r"syai"),
    ("ican", r"\bican\b"),
    ("miaomiao", r"miaomiao"),
    ("bubble", r"bubble"),
    ("blucon", r"blucon"),
)
_APP_RE = [(label, re.compile(p)) for label, p in _APP_LABELS]
_SENSOR_RE = [(label, re.compile(p)) for label, p in _SENSOR_LABELS]


def classify_source(text: str) -> str:
    """Klasa uploadera i sensora z zamkniętej listy, np. „xdrip/dexcom-g6”, „aaps/libre2”, „aaps”; inaczej „nieznane”."""
    s = text.lower()
    apps = [label for label, rx in _APP_RE if rx.search(s)]
    sensor = next((label for label, rx in _SENSOR_RE if rx.search(s)), None)
    if not apps and sensor is None:
        return "nieznane"
    return "+".join(apps) + (f"/{sensor}" if sensor else "") if apps else sensor


def _fold(s: str) -> str:
    s = s.replace("ł", "l").replace("Ł", "L")
    return "".join(c for c in unicodedata.normalize("NFKD", s) if not unicodedata.combining(c))


def forbidden_terms_from_db(db_name: str) -> list[str]:
    """Subdomena z nazwy bazy `ns_<subdomena>` (sama nazwa i nazwa z przedrostkiem)."""
    base = db_name[3:] if db_name.lower().startswith("ns_") else db_name
    return [db_name, base]


def forbidden_pattern(terms: Iterable[str]) -> re.Pattern[str] | None:
    """Wzorzec zakazanych słów: całe słowo (podkreślnik też dzieli słowa), a słowa od 6 znaków także wewnątrz tekstu."""
    variants: set[str] = set()
    for term in terms:
        t = term.strip().lower()
        for x in {t, t.replace("_", "-"), t.replace("-", "_"), t.replace("_", "").replace("-", ""), _fold(t)}:
            if len(x) >= 3:
                variants.add(x)
    if not variants:
        return None
    word = "|".join(re.escape(x) for x in sorted(variants, key=len, reverse=True))
    inner = "|".join(re.escape(x) for x in sorted(variants, key=len, reverse=True) if len(x) >= 6)
    alts = [rf"(?<![^\W_])(?:{word})(?![^\W_])"] + ([rf"(?:{inner})"] if inner else [])
    return re.compile("|".join(alts), re.IGNORECASE)


@dataclass
class PseudoStats:
    dropped: Counter = field(default_factory=Counter)  # usunięte pola: nazwa -> liczba
    secrets: Counter = field(default_factory=Counter)  # usunięte pola z sekretami: ścieżka -> liczba
    forbidden: Counter = field(default_factory=Counter)  # teksty z zakazanym słowem: ścieżka -> liczba
    json_texts: Counter = field(default_factory=Counter)  # teksty JSON oczyszczone w środku: ścieżka -> liczba
    other_reasons: int = 0
    settings_texts: int = 0
    entered_by: Counter = field(default_factory=Counter)  # klasa enteredBy -> liczba
    devices: dict[str, dict[str, Any]] = field(default_factory=dict)  # skrót -> {"klasa", "kolekcje"}
    profiles: set[str] = field(default_factory=set)
    idents: Counter = field(default_factory=Counter)  # przedrostek -> liczba zamian

    def summary(self) -> dict[str, Any]:
        return {
            "usuniete_pola": dict(self.dropped),
            "usuniete_sekrety": dict(self.secrets),
            "teksty_z_zakazanym_slowem": dict(self.forbidden),
            "teksty_json_oczyszczone": dict(self.json_texts),
            "powod_celu_spoza_listy": self.other_reasons,
            "teksty_ustawien_zamienione": self.settings_texts,
            "enteredBy_klasy": dict(self.entered_by),
            "urzadzenia": {
                h: {"klasa": d["klasa"], "kolekcje": dict(d["kolekcje"])} for h, d in sorted(self.devices.items())
            },
            "profile_liczba_nazw": len(self.profiles),
            "identyfikatory_zamienione": dict(self.idents),
        }


class Pseudonymizer:
    def __init__(self, salt: bytes, forbidden: re.Pattern[str] | None):
        self.salt = salt
        self.forbidden = forbidden
        self.stats = PseudoStats()

    def _h(self, value: str, n: int) -> str:
        return hmac.new(self.salt, value.encode("utf-8"), hashlib.sha256).hexdigest()[:n]

    def device(self, value: str, collection: str) -> str:
        h = "dev-" + self._h(value, 10)
        d = self.stats.devices.setdefault(h, {"klasa": classify_source(value), "kolekcje": Counter()})
        d["kolekcje"][collection] += 1
        return h

    def ident(self, value: str, prefix: str = "id") -> str:
        self.stats.idents[prefix] += 1
        return f"{prefix}-" + self._h(value, 10)

    def profile_name(self, value: str) -> str:
        m = _PROFILE_SUFFIX.match(value)
        base, suffix = (m["base"], m["suffix"]) if m and m["base"].strip() else (value, "")
        h = "profil-" + self._h(base.strip(), 8)
        self.stats.profiles.add(h)
        return h + suffix

    def has_forbidden(self, s: str) -> bool:
        return bool(self.forbidden and self.forbidden.search(s))

    def scrub(self, doc: dict, collection: str) -> dict:
        out = self._walk(doc, (), collection)
        extra: dict[str, str] = {}
        eb = doc.get("enteredBy")
        if isinstance(eb, str) and eb.strip():
            extra["enteredBy_class"] = classify_source(eb)
            self.stats.entered_by[extra["enteredBy_class"]] += 1
        dev = doc.get("device")
        if isinstance(dev, str) and dev.strip():
            extra["device_class"] = classify_source(dev)
        _id = out.get("_id")
        if isinstance(_id, str) and self.has_forbidden(_id):  # tekstowe _id z zakazanym słowem: skrót, żeby zostało unikalne
            out["_id"] = self.ident(_id, "id")
        if extra:
            out["_ghml"] = extra
        return out

    def _walk(self, value: Any, path: tuple[str, ...], collection: str) -> Any:
        if isinstance(value, dict):
            return self._dict(value, path, collection)
        if isinstance(value, list):
            return [self._walk(x, path + ("[]",), collection) for x in value]
        if isinstance(value, str):
            return self._text(value, path, collection)
        return value

    def _dict(self, value: dict, path: tuple[str, ...], collection: str) -> dict:
        out: dict[str, Any] = {}
        top = not path
        for k, v in value.items():
            kl = k.lower()
            p = path + (k,)
            if kl in DROP_KEYS:
                self.stats.dropped[k] += 1
                continue
            if SECRET_KEY.search(kl):
                self.stats.secrets[_p(p)] += 1
                continue
            if top and k == "_id":
                out[k] = v
                continue
            if isinstance(v, str) and (kl in DEVICE_KEYS or (kl == "name" and path and path[-1].lower() in DEVICE_PARENTS)):
                out[k] = self.device(v, collection)
                continue
            if "serial" in kl and isinstance(v, (str, int, float)) and not isinstance(v, bool):
                out[k] = self.ident(str(v), "ser")
                continue
            if kl in ID_KEYS and isinstance(v, str):
                out[k] = self.ident(v, "id")
                continue
            if top and kl == "subject" and isinstance(v, str):
                out[k] = self.ident(v, "subj")
                continue
            if kl in PROFILE_KEYS and isinstance(v, str):
                out[k] = self.profile_name(v)
                continue
            if collection == "profile" and kl == "store" and isinstance(v, dict):
                out[k] = {self.profile_name(name): self._walk(sub, p + ("<profil>",), collection) for name, sub in v.items()}
                continue
            if collection == "treatments" and top and kl == "reason" and isinstance(v, str):
                if v.strip().lower() in TT_REASONS:
                    out[k] = v
                else:
                    self.stats.other_reasons += 1
                    out[k] = OTHER_REASON
                continue
            key = k
            if self.has_forbidden(k):
                self.stats.forbidden[_p(p) + " (klucz)"] += 1
                key = f"{REMOVED}-{self._h(k, 6)}"
            out[key] = self._walk(v, p, collection)
        return out

    def _text(self, s: str, path: tuple[str, ...], collection: str) -> str:
        if len(s) >= 2 and s[0] in "{[" and s[-1] in "}]":
            try:
                parsed = json.loads(s)
            except ValueError:
                parsed = None
            if isinstance(parsed, (dict, list)):
                self.stats.json_texts[_p(path)] += 1
                cleaned = self._walk(parsed, path + ("{json}",), collection)
                return json.dumps(cleaned, ensure_ascii=False, separators=(",", ":"))
        if collection == "settings" and (not path or path[-1].lower() not in SETTINGS_TEXT_OK):
            self.stats.settings_texts += 1
            return SETTINGS_TEXT
        if self.has_forbidden(s):
            self.stats.forbidden[_p(path)] += 1
            return REMOVED
        return s


def _p(path: tuple[str, ...]) -> str:
    return ".".join(path).replace(".[]", "[]")


# --- statystyki kolekcji ----------------------------------------------------------------------------------------------

def _iso(ms: int | None) -> str | None:
    if ms is None:
        return None
    return dt.datetime.fromtimestamp(ms / 1000, dt.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _utc_day(ms: int) -> str:
    return dt.datetime.fromtimestamp(ms / 1000, dt.timezone.utc).strftime("%Y-%m-%d")


def _find_versions(value: Any, path: tuple[str, ...], out: list[tuple[str, str]], depth: int = 0) -> None:
    if depth > 4:
        return
    if isinstance(value, dict):
        for k, v in value.items():
            if isinstance(v, str) and VERSION_KEY.match(k):
                out.append((_p(path + (k,)), v))
            elif isinstance(v, dict):
                _find_versions(v, path + (k,), out, depth + 1)


@dataclass
class CollectionStats:
    name: str
    n: int = 0
    per_day_utc: Counter = field(default_factory=Counter)
    per_month_oid: Counter = field(default_factory=Counter)
    time_fields: dict[str, list] = field(default_factory=dict)  # pole -> [min, max, liczba]
    versions: dict[tuple[str, str], list] = field(default_factory=dict)  # (ścieżka, wartość) -> [liczba, pierwszy, ostatni]

    def _seen(self, key: str, ms: int | None) -> None:
        if ms is None:
            return
        cur = self.time_fields.get(key)
        if cur is None:
            self.time_fields[key] = [ms, ms, 1]
        else:
            cur[0], cur[1], cur[2] = min(cur[0], ms), max(cur[1], ms), cur[2] + 1

    def add(self, doc: dict) -> None:
        self.n += 1
        t = nz.event_time_ms(doc, self.name)
        self.per_day_utc[_utc_day(t) if t is not None else "bez_czasu"] += 1
        oid = nz.oid_time_ms(doc.get("_id"))
        self.per_month_oid[_utc_day(oid)[:7] if oid is not None else "bez_oid"] += 1
        self._seen("_id", oid)
        for f in TIME_FIELDS:
            if f in doc:
                self._seen(f, nz.parse_time_ms(doc[f]))
        if self.name in ("devicestatus", "treatments"):
            found: list[tuple[str, str]] = []
            _find_versions(doc, (), found)
            for key in found:
                cur = self.versions.get(key)
                if cur is None:
                    self.versions[key] = [1, t, t]
                else:
                    cur[0] += 1
                    if t is not None:
                        cur[1] = t if cur[1] is None else min(cur[1], t)
                        cur[2] = t if cur[2] is None else max(cur[2], t)

    def summary(self) -> dict[str, Any]:
        return {
            "dokumenty": self.n,
            "pola_czasu": {f: {"min": _iso(a), "max": _iso(b), "liczba": c} for f, (a, b, c) in sorted(self.time_fields.items())},
            "na_dzien_utc": dict(sorted(self.per_day_utc.items())),
        }


def _dumps(doc: dict, *, ascii_only: bool) -> str:
    return json_util.dumps(doc, json_options=RELAXED_JSON_OPTIONS, ensure_ascii=ascii_only, separators=(",", ":")) + "\n"


def export_collection(docs: Iterable[dict], collection: str, out_path: Path, pz: Pseudonymizer) -> tuple[CollectionStats, dict]:
    """Zapisuje dokumenty po pseudonimizacji do JSONL (najpierw plik .tmp, potem zmiana nazwy). Zwraca statystyki i opis pliku."""
    stats = CollectionStats(collection)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = out_path.with_name(out_path.name + ".tmp")
    digest = hashlib.sha256()
    with tmp.open("wb") as f:
        for doc in docs:
            clean = pz.scrub(doc, collection)
            try:
                line = _dumps(clean, ascii_only=False).encode("utf-8")
            except UnicodeEncodeError:  # samotny surogat (np. z tekstu JSON w polu): zapis z ucieczkami \\uXXXX, nadal poprawny JSON
                line = _dumps(clean, ascii_only=True).encode("ascii")
            f.write(line)
            digest.update(line)
            stats.add(clean)
    tmp.replace(out_path)
    return stats, {"plik": f"raw/{out_path.name}", "bajty": out_path.stat().st_size, "sha256": digest.hexdigest()}


# --- Mongo ------------------------------------------------------------------------------------------------------------

def check_local_uri(uri: str) -> list[str]:
    """Hosty z adresu Mongo. Rzuca SystemExit, gdy którykolwiek nie jest lokalny (PLAN 2.1: nigdy działająca instancja)."""
    from pymongo.uri_parser import parse_uri

    hosts = [h for h, _port in parse_uri(uri)["nodelist"]]
    bad = [h for h in hosts if h not in LOCAL_HOSTS]
    if bad:
        raise SystemExit("Odmowa: eksport czyta tylko lokalną, odtworzoną kopię bazy (localhost). Użyj --pozwol-zdalny tylko świadomie.")
    return hosts


MONTH_PIPELINE = [
    {
        "$project": {
            "m": {
                "$cond": [
                    {"$eq": [{"$type": "$_id"}, "objectId"]},
                    {"$dateToString": {"format": "%Y-%m", "date": {"$toDate": "$_id"}}},
                    "bez_oid",
                ]
            }
        }
    },
    {"$group": {"_id": "$m", "n": {"$sum": 1}}},
]


def _git_commit() -> str | None:
    try:
        sha = subprocess.run(["git", "-C", str(ML_DIR), "rev-parse", "--short=12", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
        dirty = subprocess.run(["git", "-C", str(ML_DIR), "status", "--porcelain", "--", "ghml"], capture_output=True, text=True, check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return None
    return sha + ("+zmiany" if dirty else "")


def read_env_file(path: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        out[k.strip()] = v.strip().strip("'\"")
    return out


def load_salt(path: Path) -> bytes:
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(secrets.token_hex(32) + "\n", encoding="utf-8")
        path.chmod(0o600)
    return bytes.fromhex(path.read_text(encoding="utf-8").strip())


def file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def run_export(
    db,
    *,
    person: str,
    out_dir: Path,
    pz: Pseudonymizer,
    source: dict[str, Any],
    server_version: str | None = None,
    log=print,
) -> dict[str, Any]:
    """Eksport kolekcji z bazy `db` (pymongo Database albo zgodny obiekt) do `out_dir`; zwraca zapisany manifest."""
    t_start = time.time()
    names = set(db.list_collection_names())
    manifest_cols: dict[str, Any] = {}
    warnings: list[str] = []
    versions: list[dict[str, Any]] = []
    for c in COLLECTIONS:
        if c not in names:
            if c not in OPTIONAL:
                warnings.append(f"brak kolekcji {c} w kopii")
            manifest_cols[c] = {"w_zrodle": False}
            continue
        coll = db[c]
        t0 = time.time()
        src_n = coll.count_documents({})
        src_months = {r["_id"]: r["n"] for r in coll.aggregate(MONTH_PIPELINE)}
        cursor = coll.find({}, sort=[("_id", 1)], batch_size=BATCH)
        stats, file_info = export_collection(cursor, c, out_dir / "raw" / f"{c}.jsonl", pz)
        months = sorted(set(src_months) | set(stats.per_month_oid))
        reconcile = {m: {"zrodlo": src_months.get(m, 0), "eksport": stats.per_month_oid.get(m, 0)} for m in months}
        bad = [m for m, r in reconcile.items() if r["zrodlo"] != r["eksport"]]
        if src_n != stats.n:
            warnings.append(f"{c}: w źródle {src_n} dokumentów, w eksporcie {stats.n}")
        if bad:
            warnings.append(f"{c}: liczby źródło–eksport różnią się w miesiącach {', '.join(bad)}")
        if stats.per_day_utc.get("bez_czasu"):
            warnings.append(f"{c}: {stats.per_day_utc['bez_czasu']} dokumentów bez czytelnego czasu zdarzenia")
        manifest_cols[c] = {
            "w_zrodle": True,
            "dokumenty_w_zrodle": src_n,
            **file_info,
            **stats.summary(),
            "uzgodnienie_miesieczne_po_id": reconcile,
        }
        for (path, value), (n, first, last) in sorted(stats.versions.items()):
            versions.append({"kolekcja": c, "pole": path, "wartosc": value, "dokumenty": n, "od": _iso(first), "do": _iso(last)})
        log(f"  {c}: {stats.n} dokumentów, {file_info['bajty'] / 1e6:.1f} MB, {time.time() - t0:.0f} s")

    other = {}
    for n in sorted(names - set(COLLECTIONS)):
        label = REMOVED if pz.has_forbidden(n) else n
        other[label] = db[n].estimated_document_count()

    manifest = {
        "osoba": person,
        "utworzono_utc": _iso(int(time.time() * 1000)),
        "eksport": {
            "narzedzie": "ghml.export",
            "commit_kodu": _git_commit(),
            "python": platform.python_version(),
            "mongo_serwer": server_version,
            "zrodlo": source,
            "zapytanie": {"filtr": {}, "sortowanie": [["_id", 1]], "batch_size": BATCH, "projekcja": None},
            "dni_i_miesiace": "UTC; miesiące w uzgodnieniu według czasu z _id (czas wstawienia do bazy)",
            "czas_s": round(time.time() - t_start, 1),
        },
        "pseudonimizacja": {
            "zasady": __doc__.split("Pseudonimizacja (PLAN 2.1):", 1)[1].strip(),
            **pz.stats.summary(),
        },
        "kolekcje": manifest_cols,
        "inne_kolekcje_w_zrodle": other,
        "wersje": {
            "nightscout": None,
            "nightscout_uwaga": "Nightscout nie zapisuje swojej wersji w Mongo; w GlucareHub wersję wyznacza obraz NS_IMAGE z .env.testmode",
            "z_dokumentow": versions,
        },
        "ostrzezenia": warnings,
    }
    text = json.dumps(manifest, ensure_ascii=False, indent=1)
    if pz.has_forbidden(text):
        raise RuntimeError("manifest zawiera zakazane słowo; nic nie zapisano")
    (out_dir / "manifest.json").write_text(text + "\n", encoding="utf-8")
    return manifest


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--osoba", required=True, help="pseudonim, np. osoba-testowa-1 (nazwa katalogu w ml/data)")
    ap.add_argument("--mongo-uri", default="mongodb://localhost:27017")
    ap.add_argument("--baza", help="nazwa bazy w lokalnej kopii (domyślnie taka jak pseudonim)")
    ap.add_argument("--zrodlo-env", type=Path, help="plik z GHML_SOURCE_DB (i opcjonalnie GHML_FORBIDDEN_TERMS); domyślnie ml/data/_lokalne/<osoba>.env")
    ap.add_argument("--opis-zrodla", default="", help="np. snapshot restic, z którego odtworzono kopię (trafia do manifestu)")
    ap.add_argument("--archiwum", type=Path, help="archiwum mongodump, z którego odtworzono kopię (rozmiar i sha256 do manifestu)")
    ap.add_argument("--dane", type=Path, default=DATA_ROOT)
    ap.add_argument("--pozwol-zdalny", action="store_true", help="pozwala na adres inny niż localhost (tylko kopia, nigdy działająca instancja)")
    args = ap.parse_args(argv)

    if not PERSON_RE.match(args.osoba):
        raise SystemExit("pseudonim: małe litery, cyfry i myślniki, np. osoba-testowa-1")
    if not args.pozwol_zdalny:
        check_local_uri(args.mongo_uri)
    env_path = args.zrodlo_env or (args.dane / "_lokalne" / f"{args.osoba}.env")
    if not env_path.exists():
        raise SystemExit(f"brak {env_path}: bez nazwy bazy źródłowej nie da się sprawdzić, czy subdomena nie przecieka do eksportu")
    env = read_env_file(env_path)
    terms = forbidden_terms_from_db(env["GHML_SOURCE_DB"]) if env.get("GHML_SOURCE_DB") else []
    terms += [t for t in env.get("GHML_FORBIDDEN_TERMS", "").split(",") if t.strip()]
    pattern = forbidden_pattern(terms)
    if pattern is None:
        raise SystemExit(f"{env_path}: brak GHML_SOURCE_DB i GHML_FORBIDDEN_TERMS")
    pz = Pseudonymizer(load_salt(args.dane / "_lokalne" / f"{args.osoba}.salt"), pattern)

    db_name = args.baza or args.osoba
    out_dir = args.dane / args.osoba
    source: dict[str, Any] = {
        "rodzaj": "lokalna kopia Mongo odtworzona z archiwum mongodump (mongorestore); skąd archiwum: opis",
        "baza": REMOVED if pz.has_forbidden(db_name) else db_name,
        "opis": REMOVED if pz.has_forbidden(args.opis_zrodla) else args.opis_zrodla,
    }
    if args.archiwum:
        a = args.archiwum.resolve()
        rel = a.relative_to(out_dir.resolve()) if a.is_relative_to(out_dir.resolve()) else a.name
        source["archiwum"] = {"plik": REMOVED if pz.has_forbidden(str(rel)) else str(rel), "bajty": a.stat().st_size, "sha256": file_sha256(a)}

    from pymongo import MongoClient

    client = MongoClient(args.mongo_uri, serverSelectionTimeoutMS=5000, appname="ghml-export", unicode_decode_error_handler="replace")
    try:
        version = client.server_info().get("version")
        if db_name not in client.list_database_names():
            raise SystemExit("brak bazy o podanej nazwie w lokalnym Mongo")
        print(f"Eksport {args.osoba} (Mongo {version})")
        manifest = run_export(client[db_name], person=args.osoba, out_dir=out_dir, pz=pz, source=source, server_version=version)
    finally:
        client.close()
    for w in manifest["ostrzezenia"]:
        print(f"  UWAGA: {w}")
    p = manifest["pseudonimizacja"]
    print(
        f"  pseudonimizacja: usunięte pola {p['usuniete_pola']}, urządzenia {len(p['urzadzenia'])}, "
        f"nazwy profili {p['profile_liczba_nazw']}, teksty z zakazanym słowem {sum(p['teksty_z_zakazanym_slowem'].values())}"
    )
    print(f"Gotowe: {out_dir / 'manifest.json'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
