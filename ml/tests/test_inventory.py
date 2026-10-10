"""Inwentaryzacja: importy, opóźnienia, cięcie, wykrywalny efekt, struktura bez wartości, kalendarz i cały raport na małych danych."""

import datetime as dt
import json
from collections import Counter

import numpy as np
import pandas as pd
import pytest
from bson import ObjectId

from ghml import export as ex
from ghml import inventory as inv
from ghml.normalize import MIN_MS, TZ
from ghml.school_calendar import month_summary

T0 = int(dt.datetime(2025, 10, 1, 8, 0, tzinfo=TZ).timestamp() * 1000)


def test_text_offset_only_from_explicit_offsets():
    assert inv.text_offset_min("2025-01-01T12:00:00.000+0100") == 60
    assert inv.text_offset_min("2025-07-01T12:00:00-05:00") == -300
    assert inv.text_offset_min("2025-01-01T12:00:00.000Z") is None  # zapis w UTC, nie strefa osoby
    assert inv.text_offset_min("Sun Mar 08 15:21:41 CET 2015") is None and inv.text_offset_min(None) is None


def test_insertion_clusters_import_backlog_and_normal_flow():
    normal_e = T0 + np.arange(500) * MIN_MS
    normal_k = normal_e + 30_000
    imp_e = T0 - 10 * 24 * 3600_000 + np.arange(200) * 20 * MIN_MS  # trzy doby historii
    imp_k = np.full(200, T0 + 3 * 24 * 3600_000) + np.arange(200) * 20  # wstawione w 4 s
    back_e = T0 + 600 * MIN_MS + np.arange(30) * 4 * MIN_MS  # dwie godziny zaległych odczytów
    back_k = np.full(30, T0 + 900 * MIN_MS) + np.arange(30) * 100
    k = np.concatenate([normal_k, imp_k, back_k]).astype(float)
    e = np.concatenate([normal_e, imp_e, back_e]).astype(float)
    cl = inv.insertion_clusters(k, e)
    assert Counter(cl["rodzaj"]) == {"import": 1, "zaległa wysyłka": 1}
    assert cl.loc[cl["rodzaj"] == "import", "n"].item() == 200
    assert inv.insertion_clusters(normal_k.astype(float), normal_e.astype(float)).empty


def test_latency_table_statistics():
    df = pd.DataFrame({"t": pd.array([T0, T0 + 1, T0 + 2, None], dtype="Int64"), "known": pd.array([T0 + 60_000, T0 + 1 + 120_000, T0 + 2 - 180_000, T0], dtype="Int64"),
                       "known_src": ["srvCreated", "_id", "_id", "_id"], "src_class": "xdrip/dexcom-g6"})  # fmt: skip
    t = inv.latency_table(df)
    (r,) = t.itertuples()
    assert r.n == 3 and r.mediana == 1 and r.max == 2 and r.ujemne == pytest.approx(1 / 3) and r.srvCreated == pytest.approx(1 / 3)


def test_mde_formulas_from_plan():
    assert inv.mde_proportion(100, 0.25) == pytest.approx(0.14)
    assert inv.mde_mean(49, 14) == pytest.approx(5.6)
    assert inv.mde_mean(0, 10) == float("inf")


def months_table(n: int, l1_per_month: int, partial_last: bool = False) -> pd.DataFrame:
    months = [str(p) for p in pd.period_range("2025-01", periods=n, freq="M")]
    return pd.DataFrame({"miesiac": months, "czesciowy": [partial_last and i == n - 1 for i in range(n)],
                         "l1": l1_per_month, "l1_dzien": l1_per_month // 2, "l1_noc": l1_per_month - l1_per_month // 2, "l2": 1})  # fmt: skip


def test_cut_latest_with_six_months_and_fifty_episodes():
    cut = inv.propose_cut(months_table(14, 10))
    assert cut["wybrane"]["ostatni_rozwojowy"] == "2025-08" and cut["wybrane"]["potwierdzenie"] == 6 and cut["wybrane"]["l1_potw"] == 60
    # częściowy ostatni miesiąc nie liczy się do sześciu miesięcy potwierdzenia
    cut = inv.propose_cut(months_table(14, 10, partial_last=True))
    assert cut["wybrane"]["ostatni_rozwojowy"] == "2025-07" and cut["wybrane"]["potwierdzenie"] == 6


def test_cut_without_enough_episodes_says_so():
    cut = inv.propose_cut(months_table(14, 3))
    assert cut["wybrane"]["potwierdzenie"] == 6 and cut["wybrane"]["l1_potw"] == 18
    assert "za mało epizodów" in cut["powod"]
    short = inv.propose_cut(months_table(8, 20))
    assert "za mało miesięcy" in short["powod"]


def test_regime_changes_need_three_days():
    days = pd.date_range("2026-01-01", periods=12, freq="D").date
    daily = pd.DataFrame({"zrodlo_cgm": ["a"] * 4 + ["b"] + ["a"] * 3 + ["b"] * 4}, index=pd.Index(days, name="day"))
    ch = inv.regime_changes(daily)
    assert ch[["co", "z", "na"]].values.tolist() == [["zrodlo_cgm", "a", "b"]]
    assert ch["dzien"].item() == dt.date(2026, 1, 9)


def test_schema_has_names_and_types_but_no_values():
    s = inv.Schema()
    s.add({"_id": {"$oid": "6501a2b3c4d5e6f708192a3b"}, "sgv": 87, "device": "dev-0123456789", "secret": "wartość-tajna",
           "store": {"profil-0123abcd": {"dia": 5}}, "predBGs": {"IOB": [100, 99]}}, "2025-10")  # fmt: skip
    rows, hidden = s.rows()
    text = str(rows)
    assert "wartość-tajna" not in text and "87" not in text and "profil-0123abcd" not in text
    paths = {r[0]: r[1] for r in rows}
    assert paths["`store.<klucz>.dia`"] == "liczba" and paths["`predBGs.IOB[]`"] == "liczba" and paths["`_id`"] == "ObjectId"


def test_profile_summary_time_weighted():
    p = {"dia": 5, "basal": [{"time": "00:00", "value": 0.4, "timeAsSeconds": 0}, {"time": "12:00", "value": 0.6, "timeAsSeconds": 43200}],
         "sens": [{"time": "00:00", "value": 90}], "carbratio": [{"time": "00:00", "value": 15}],
         "target_low": [{"time": "00:00", "value": 100}], "target_high": [{"time": "00:00", "value": 120}]}  # fmt: skip
    s = inv._profile_summary(p)
    assert s["baza_na_dobe"] == pytest.approx(12.0) and s["isf"] == 90 and s["cr"] == 15 and s["cel"] == 110 and s["dia"] == 5


def test_school_calendar_months():
    assert month_summary("2025-07")["etykieta"] == "wakacje"
    assert month_summary("2026-02", "mazowieckie")["ferie"] == 1  # tura 1: 19.01–1.02.2026
    assert month_summary("2026-02", "śląskie")["ferie"] == 13  # tura 3: od 16.02.2026
    assert month_summary("2025-04")["przerwy"] == 6  # Wielkanoc 17–22.04.2025
    assert month_summary("2024-05")["etykieta"] == "nieznany"


def test_plural_and_duration_formatting():
    assert inv.plural(1, "paczka", "paczki", "paczek") == "1 paczka"
    assert inv.plural(3, "paczka", "paczki", "paczek") == "3 paczki"
    assert inv.plural(12, "paczka", "paczki", "paczek") == "12 paczek"
    assert inv.plural(22, "paczka", "paczki", "paczek") == "22 paczki"
    assert inv.fdur(5.5) == "5,5 min" and inv.fdur(180) == "3,0 h" and inv.fdur(4320) == "3,0 d"


# --- cały raport na małym eksporcie ------------------------------------------------------------------------------------

class Coll:
    def __init__(self, docs):
        self.docs = docs

    def count_documents(self, _f):
        return len(self.docs)

    def estimated_document_count(self):
        return len(self.docs)

    def aggregate(self, _p):
        c = Counter(ex._utc_day(int(d["_id"].generation_time.timestamp()) * 1000)[:7] for d in self.docs)
        return [{"_id": k, "n": v} for k, v in c.items()]

    def find(self, _f, sort, batch_size):
        return iter(sorted(self.docs, key=lambda d: str(d["_id"])))


class Db(dict):
    def list_collection_names(self):
        return list(self.keys())


def tiny_db():
    rng = np.random.default_rng(1)
    entries, ds, tr = [], [], []
    for i in range(3 * 288):
        t = T0 + i * 5 * MIN_MS
        sgv = 60 if 100 <= i < 106 else int(130 + 30 * np.sin(i / 40) + rng.normal(0, 3))
        oid = ObjectId(format(t // 1000 + 45, "08x") + format(i, "016x"))
        entries.append({"_id": oid, "type": "sgv", "sgv": sgv, "date": t, "device": "xDrip-DexcomG6"})
        ds.append({"_id": ObjectId(format(t // 1000 + 50, "08x") + format(10**6 + i, "016x")), "created_at": ex._iso(t), "device": "openaps://x",
                   "openaps": {"suggested": {"timestamp": ex._iso(t), "predBGs": {"IOB": [sgv]}}, "iob": {"iob": 1}}})  # fmt: skip
        if i % 12 == 0:  # konfiguracja AAPS co godzinę: model insuliny Rapid-Acting Oref
            ds[-1]["configuration"] = {"insulin": 2, "insulinConfiguration": {}}
        if i % 48 == 0:
            tr.append({"_id": ObjectId(format(t // 1000 + 60, "08x") + format(2 * 10**6 + i, "016x")), "eventType": "Meal Bolus", "insulin": 2,
                       "carbs": 30, "created_at": ex._iso(t), "type": "NORMAL", "enteredBy": "openaps://AndroidAPS"})  # fmt: skip
    tr.append({"_id": ObjectId(format(T0 // 1000 + 70, "08x") + format(3 * 10**6, "016x")), "eventType": "Note", "created_at": ex._iso(T0),
               "profileJson": json.dumps({"dia": 5, "basal": [{"time": "00:00", "timeAsSeconds": 0, "value": 0.8}]})})  # fmt: skip
    return Db(entries=Coll(entries), devicestatus=Coll(ds), treatments=Coll(tr), profile=Coll([]))


def test_build_report_end_to_end(tmp_path):
    pz = ex.Pseudonymizer(b"\x03" * 32, ex.forbidden_pattern(["ns_zuzia"]))
    person_dir = tmp_path / "osoba-test"
    ex.run_export(tiny_db(), person="osoba-test", out_dir=person_dir, pz=pz, source={"opis": "test"}, log=lambda _m: None)
    md, summary = inv.build_report("osoba-test", inv.load(person_dir), person_dir, "mazowieckie", charts=False)
    for h in ("## 1.", "## 2.", "## 3.", "## 4.", "## 5.", "## 6.", "## 7.", "## 8.", "## 9.", "## 10.", "## Aneks A."):
        assert h in md, h
    assert summary["epizody"]["l1"] == 1 and summary["epizody"]["l2"] == 0
    assert summary["okres"] == ["2025-10-01", "2025-10-04"]
    assert "60" not in md.split("## Aneks A.")[1].split("## Aneks B.")[0]  # struktura bez wartości odczytów
    assert "## 11." in md and "## 12." in md and "## 13. Model insuliny" in md and "## 14." not in md  # bez osoby odniesienia nie ma zestawienia
    (p,) = summary["model_insuliny"]["okresy"]
    assert (p["model"], p["szczyt_min"], p["dia_h"], p["dni"]) == ("Rapid-Acting Oref", 75.0, 5.0, 4) and summary["model_insuliny"]["zmiany"] == []
    assert "Rapid-Acting Oref (2)" in md.split("## 13.")[1].split("## Aneks A.")[0]
    assert all(v["werdykt"].startswith("prawdziwe") for v in summary["known_at_werdykt"].values())  # dane „na żywo”, bez importu


def test_report_compares_with_reference_person(tmp_path):
    """Zestawienie z osobą odniesienia tylko z jej zagregowanych plików; opóźnienia obok jej p95."""
    pz = ex.Pseudonymizer(b"\x03" * 32, ex.forbidden_pattern(["ns_zuzia"]))
    person_dir = tmp_path / "osoba-test"
    ex.run_export(tiny_db(), person="osoba-test", out_dir=person_dir, pz=pz, source={"opis": "test"}, log=lambda _m: None)
    ref = tmp_path / "osoba-ref"
    ref.mkdir()
    (ref / "inventory.json").write_text(json.dumps({
        "osoba": "osoba-ref", "okres": ["2025-08-01", "2025-09-30"], "importy": {"entries": 1, "treatments": 1, "devicestatus": 0},
        "miesiace": [{"miesiac": "2025-08", "czesciowy": False, "l1": 10, "l1_noc": 4, "l2": 2, "zrodlo": "dexcom-g6", "pokrycie_x": 0.9, "dni_x": 31},
                     {"miesiac": "2025-09", "czesciowy": False, "l1": 20, "l1_noc": 6, "l2": 1, "zrodlo": "dexcom-g6", "pokrycie_x": 0.8, "dni_x": 30}]}))
    (ref / "known_at.json").write_text(json.dumps({"opoznienie_ms": {"entries": 60_000, "treatments": 120_000, "devicestatus": 60_000}}))
    md, summary = inv.build_report("osoba-test", inv.load(person_dir), person_dir, None, charts=False, reference=ref)
    assert "## 14. Zestawienie z osoba-ref" in md
    sec = md.split("## 14.")[1].split("## Aneks A.")[0]
    assert "30 / 3" in sec and "15,0" in sec  # epizody poziomu 1 / 2 i średnio 15 na pełny miesiąc u osoby odniesienia
    d = {r["kolekcja"]: r for r in summary["opoznienia_wzgledem_odniesienia"]}
    assert d["entries"]["p95_odniesienia"] == 1.0 and 0.0 <= d["entries"]["ponad_p95_odniesienia"] <= 1.0
    assert d["entries"]["n"] == 3 * 288 and abs(d["entries"]["p50"] - 0.75) < 1e-9  # w tiny_db każdy odczyt wstawiony 45 s po pomiarze
    assert summary["grupa_abc"]["glowna"] == "C" and summary["odniesienie"] == "osoba-ref"


def _loaded(days: int, loop_days: set, manual_days: set, cgm_days: set):
    t0 = T0
    e = pd.DataFrame({"t": [t0 + d * 86_400_000 + 3_600_000 for d in sorted(cgm_days)]})
    ds = pd.DataFrame({"t": [t0 + d * 86_400_000 + 3_600_000 for d in sorted(loop_days)], "openaps": True, "suggested": True, "loop": False})
    tr = pd.DataFrame({"t": [t0 + d * 86_400_000 + 3_600_000 for d in sorted(manual_days)], "insulin": 2.0, "is_smb": False, "carbs": np.nan})
    months = inv.Months.from_days(dt.datetime.fromtimestamp(t0 / 1000, inv.nz.TZ).date(), dt.datetime.fromtimestamp((t0 + (days - 1) * 86_400_000) / 1000, inv.nz.TZ).date())
    L = inv.Loaded({}, e, tr, ds, pd.DataFrame(), pd.DataFrame(), {})
    return e, L, months


def test_group_abc_uses_last_14_days():
    days = 40
    # pętla przez pierwsze 20 dni, potem tylko ręczne wpisy, CGM cały czas
    e, L, months = _loaded(days, set(range(20)), set(range(20, days)), set(range(days)))
    g = inv.group_abc(e, L, months)
    daily = []
    for r in g.itertuples():
        daily.append((r.miesiac, r.C, r.B, r.A))
    tot_days = g["dni"].sum()
    share = {k: float((g[k] * g["dni"]).sum() / tot_days) for k in ("C", "B", "A", "brak")}
    # dni 0–5: za mało historii (brak); C od 7. dnia z pętlą do dnia, w którym w oknie zostaje < 7 dni pętli; potem B
    assert abs(share["brak"] - 6 / days) < 1e-9
    assert share["C"] > 0.3 and share["B"] > 0.3 and share["A"] == 0.0
    assert abs(sum(share.values()) - 1) < 1e-9


def test_insulin_model_periods_and_changes():
    """TRENING.md 11 J0.7: model z `configuration.insulin` (Free-Peak ze szczytem z ustawienia), DIA z profilu AAPS, zmiany w czasie."""
    day = lambda d, h=12: T0 + d * 86_400_000 + h * 3_600_000  # noqa: E731
    cfg = pd.DataFrame([{"t": day(d), "insulin": 2 if d < 10 else 4, **({"insulinConfiguration.insulin_oref_peak": 60} if d >= 10 else {})}
                        for d in range(20)])  # fmt: skip
    tr = pd.DataFrame({"t": pd.array([day(0, 1), day(15, 9)], dtype="Int64"), "profile_json": [{"dia": 5.0}, {"dia": 6.0}],
                       "icfg_peak_min": np.nan, "icfg_dia_h": np.nan})  # fmt: skip
    first = dt.datetime.fromtimestamp(T0 / 1000, inv.nz.TZ).date()
    months = inv.Months.from_days(first, first + dt.timedelta(days=19))
    mi = inv.insulin_model(inv.Loaded({}, pd.DataFrame(), tr, pd.DataFrame(), cfg, pd.DataFrame(), {}), months)
    got = [(p["dni"], p["model"], p["szczyt_min"], p["dia_h"]) for p in mi["okresy"]]
    assert got == [(10, "Rapid-Acting Oref", 75.0, 5.0), (5, "Free-Peak Oref", 60.0, 5.0), (5, "Free-Peak Oref", 60.0, 6.0)]
    assert [(z["co"], z["z"], z["na"]) for z in mi["zmiany"]] == [("model", "Rapid-Acting Oref", "Free-Peak Oref"), ("szczyt (min)", 75.0, 60.0), ("DIA (h)", 5.0, 6.0)]
    assert mi["dni_z_modelem"] == 1.0 and mi["bolusy_z_icfg"] == 0 and inv.insulin_text(mi) == "Free-Peak Oref, szczyt 60 min, DIA 6,0 h (zmian: 3)"


def test_known_at_verdict_import_share():
    frames = {"entries": pd.DataFrame({"known": np.arange(100.0), "known_src": ["_id"] * 100})}
    clusters = {"entries": pd.DataFrame({"rodzaj": ["import", "zaległa wysyłka"], "n": [80, 5]})}
    v = inv.known_at_verdict(frames, clusters)["entries"]
    assert v["werdykt"] == "po imporcie" and v["udzial_importu"] == 0.8 and v["srvCreated"] == 0.0
    clusters["entries"] = pd.DataFrame({"rodzaj": ["import"], "n": [3]})
    assert inv.known_at_verdict(frames, clusters)["entries"]["werdykt"].startswith("prawdziwe")


def test_cut_ignores_months_without_data():
    m = months_table(14, 10)
    m["pokrycie"] = 0.95
    m["dni"] = 30
    m.loc[[5, 6], "pokrycie"] = [0.08, 0.0]  # dwa miesiące prawie bez danych nie są „pełne”
    cut = inv.propose_cut(m)
    w = cut["wybrane"]
    assert w["ostatni_rozwojowy"] == "2025-08" and w["rozwojowe"] == 6 and w["potwierdzenie"] == 6
    assert w["rozwojowe_danych"] == pytest.approx((6 * 0.95 + 0.08) * 30 / 30.44)
    m.loc[[3, 4], "pokrycie"] = 0.0  # rozwojowych pełnych zostaje 4: pierwszeństwo ma potwierdzenie
    cut = inv.propose_cut(m)
    assert cut["wybrane"]["potwierdzenie"] == 6 and cut["wybrane"]["rozwojowe"] == 4 and "mniej fałdów" in cut["powod"]
