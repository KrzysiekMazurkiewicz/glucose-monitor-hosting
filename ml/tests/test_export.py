"""Eksport: pseudonimizacja (PLAN 2.1), zapis JSONL, manifest i ochrona przed działającą instancją."""

import json
import re
from collections import Counter

import pytest
from bson import ObjectId

from ghml import export as ex
from ghml import normalize as nz

SALT = b"\x01" * 32
TERMS = ex.forbidden_terms_from_db("ns_kasia_k") + ["Kasia"]


@pytest.fixture
def pz():
    return ex.Pseudonymizer(SALT, ex.forbidden_pattern(TERMS))


def leaks(obj) -> bool:
    return bool(re.search(r"kasia", json.dumps(obj, ensure_ascii=False, default=str), re.IGNORECASE))


def test_notes_and_enteredby_removed_but_source_class_kept(pz):
    doc = {"eventType": "Meal Bolus", "insulin": 2, "notes": "Kasia zjadła", "enteredBy": "openaps://AndroidAPS",
           "boluscalc": {"notes": "x", "note": "y", "carbs": 20}}  # fmt: skip
    out = pz.scrub(doc, "treatments")
    assert "notes" not in out and "enteredBy" not in out and set(out["boluscalc"]) == {"carbs"}
    assert out["_ghml"] == {"enteredBy_class": "aaps"}
    assert pz.stats.dropped == Counter({"notes": 2, "enteredBy": 1, "note": 1})
    careportal = pz.scrub({"eventType": "Note", "enteredBy": "Mama"}, "treatments")
    assert careportal["_ghml"]["enteredBy_class"] == "nieznane"


def test_device_hashed_with_class(pz):
    e = pz.scrub({"type": "sgv", "sgv": 100, "device": "xDrip-DexcomG6"}, "entries")
    assert re.fullmatch(r"dev-[0-9a-f]{10}", e["device"]) and e["_ghml"]["device_class"] == "xdrip/dexcom-g6"
    assert pz.scrub({"device": "xDrip-DexcomG6"}, "entries")["device"] == e["device"]  # stały skrót
    other_salt = ex.Pseudonymizer(b"\x02" * 32, None).scrub({"device": "xDrip-DexcomG6"}, "entries")
    assert other_salt["device"] != e["device"]
    phone = pz.scrub({"device": "openaps://samsung SM-G610F"}, "devicestatus")
    assert phone["_ghml"]["device_class"] == "aaps"  # model telefonu nie udaje sensora
    loop = pz.scrub({"device": "loop://Kasia’s iPhone", "uploader": {"name": "Kasia’s iPhone", "battery": 80}}, "devicestatus")
    assert loop["uploader"]["name"].startswith("dev-") and loop["uploader"]["battery"] == 80 and not leaks(loop)
    assert ex.classify_source("AndroidAPS-Libre3") == "aaps/libre3"
    assert ex.classify_source("Juggluco") == "juggluco" and ex.classify_source("coś") == "nieznane"


def test_profile_names_mapped_consistently(pz):
    prof = pz.scrub({"defaultProfile": "Kasia dzień", "store": {"Kasia dzień": {"dia": 5}, "Noc": {"dia": 5}}}, "profile")
    assert prof["defaultProfile"] in prof["store"] and not leaks(prof)
    switch = pz.scrub({"eventType": "Profile Switch", "profile": "Noc(90%,1h)", "percentage": 90}, "treatments")
    noc = pz.profile_name("Noc")
    assert switch["profile"] == noc + "(90%,1h)" and noc in prof["store"]
    ds = pz.scrub({"pump": {"extended": {"ActiveProfile": "Noc", "Version": "3.3.1.3"}}}, "devicestatus")
    assert ds["pump"]["extended"] == {"ActiveProfile": noc, "Version": "3.3.1.3"}


def test_json_text_fields_cleaned_inside(pz):
    calc = json.dumps({"profileName": "Noc", "note": "Kasia po WF", "carbs": 30})
    out = pz.scrub({"eventType": "Bolus Wizard", "bolusCalculatorResult": calc}, "treatments")
    inner = json.loads(out["bolusCalculatorResult"])
    assert inner == {"profileName": pz.profile_name("Noc"), "carbs": 30}
    pj = pz.scrub({"eventType": "Note", "profileJson": json.dumps({"dia": 5, "units": "mg/dl"})}, "treatments")
    assert json.loads(pj["profileJson"]) == {"dia": 5, "units": "mg/dl"}


def test_serials_subject_and_secrets(pz):
    out = pz.scrub(
        {"pumpId": 12345, "pumpType": "OMNIPOD_DASH", "pumpSerial": "ABC123", "subject": "kasia-aaps",
         "loopSettings": {"deviceToken": "abc", "maximumBolus": 5}, "api_secret": "x"},
        "treatments",
    )  # fmt: skip
    assert out["pumpId"] == 12345 and out["pumpType"] == "OMNIPOD_DASH"
    assert out["pumpSerial"].startswith("ser-") and out["subject"].startswith("subj-")
    assert out["loopSettings"] == {"maximumBolus": 5} and "api_secret" not in out
    cfg = pz.scrub({"configuration": {"used_autosens_on_main_phone": True, "phone": "+48 600", "smscommunicator_allowednumbers": "+48 600"}}, "devicestatus")
    assert cfg["configuration"] == {"used_autosens_on_main_phone": True}  # ustawienie AAPS zostaje, numery telefonów nie
    loop_pump = pz.scrub({"pump": {"pumpID": "XYZ"}}, "devicestatus")
    assert loop_pump["pump"]["pumpID"].startswith("id-")


def test_temp_target_reason_whitelist(pz):
    assert pz.scrub({"eventType": "Temporary Target", "reason": "Activity"}, "treatments")["reason"] == "Activity"
    assert pz.scrub({"eventType": "Temporary Target", "reason": "u babci"}, "treatments")["reason"] == ex.OTHER_REASON
    assert pz.stats.other_reasons == 1


def test_forbidden_words_removed_everywhere(pz):
    out = pz.scrub(
        {"a": "https://kasia-k.glucarehub.com", "b": "ns_kasia_k", "c": "kolacja", "d": "Kasiami", "e": ["xx KASIA xx"],
         "kasia_k": 1, "f": "KASIAK1"},
        "devicestatus",
    )  # fmt: skip
    assert out["a"] == ex.REMOVED and out["b"] == ex.REMOVED and out["e"] == [ex.REMOVED]
    assert out["c"] == "kolacja" and out["d"] == "Kasiami"  # słowo krótsze niż 6 znaków tylko jako całe słowo
    assert out["f"] == ex.REMOVED  # „kasiak” (od 6 znaków) wykrywane także wewnątrz tekstu
    assert not any("kasia_k" in k for k in out) and not leaks({k: v for k, v in out.items() if k != "d"})
    assert pz.scrub({"_id": "kasia-1", "x": 1}, "treatments")["_id"].startswith("id-")


def test_ids_and_server_times_kept(pz):
    oid = ObjectId()
    out = pz.scrub({"_id": oid, "srvCreated": 1, "srvModified": 2, "identifier": "u-1", "date": 3}, "treatments")
    assert out == {"_id": oid, "srvCreated": 1, "srvModified": 2, "identifier": "u-1", "date": 3}


def test_settings_texts_replaced(pz):
    out = pz.scrub({"key": "aaps", "value": {"patient_name": "Ala", "use_smb": True, "max_iob": 3, "units": "mg/dl"}}, "settings")
    assert out == {"key": "aaps", "value": {"patient_name": ex.SETTINGS_TEXT, "use_smb": True, "max_iob": 3, "units": "mg/dl"}}


def test_local_uri_guard():
    assert ex.check_local_uri("mongodb://localhost:27017") == ["localhost"]
    assert ex.check_local_uri("mongodb://127.0.0.1:27017/x") == ["127.0.0.1"]
    for uri in ("mongodb://10.0.0.5:27017", "mongodb://u:p@192.168.68.140:27017/?authSource=admin", "mongodb://localhost,10.0.0.1"):
        with pytest.raises(SystemExit):
            ex.check_local_uri(uri)


# --- zapis i manifest na udawanej bazie -------------------------------------------------------------------------------

def oid_at(ms: int, n: int) -> ObjectId:
    return ObjectId(format(ms // 1000, "08x") + format(n, "016x"))


class FakeCollection:
    def __init__(self, docs):
        self.docs = docs

    def count_documents(self, _filter):
        return len(self.docs)

    def estimated_document_count(self):
        return len(self.docs)

    def aggregate(self, _pipeline):
        months = Counter(ex._utc_day(nz.oid_time_ms(d["_id"]))[:7] for d in self.docs)
        return [{"_id": m, "n": n} for m, n in months.items()]

    def find(self, _filter, sort, batch_size):
        assert sort == [("_id", 1)]
        return iter(sorted(self.docs, key=lambda d: str(d["_id"])))


class FakeDb:
    def __init__(self, collections):
        self.collections = collections

    def list_collection_names(self):
        return list(self.collections)

    def __getitem__(self, name):
        return self.collections[name]


MS = 1_740_000_000_000  # 19.02.2025


def fake_db():
    entries = [
        {"_id": oid_at(MS + i * 600_000 + 30_000, i), "type": "sgv", "sgv": 100 + i, "date": MS + i * 600_000,
         "dateString": "x", "device": "xDrip-DexcomG6", "noise": float("nan")}
        for i in range(20)
    ]  # fmt: skip
    treatments = [
        {"_id": oid_at(MS, 100), "eventType": "Meal Bolus", "insulin": 2.5, "created_at": "2025-02-19T21:20:00.000Z",
         "notes": "Kasia", "enteredBy": "Kasia", "srvCreated": MS + 1000},
    ]  # fmt: skip
    devicestatus = [
        {"_id": oid_at(MS + i * 300_000, 200 + i), "created_at": nz_iso(MS + i * 300_000), "device": "openaps://phone",
         "pump": {"extended": {"Version": "3.3.1.3", "ActiveProfile": "Kasia"}}}
        for i in range(5)
    ]  # fmt: skip
    profile = [{"_id": oid_at(MS, 300), "defaultProfile": "Kasia", "store": {"Kasia": {"dia": 5}}, "startDate": "2025-02-19T00:00:00Z"}]
    return FakeDb(
        {
            "entries": FakeCollection(entries),
            "treatments": FakeCollection(treatments),
            "devicestatus": FakeCollection(devicestatus),
            "profile": FakeCollection(profile),
            "auth_subjects": FakeCollection([{"_id": oid_at(MS, 1), "name": "kasia"}]),
            "ns_kasia_k_tmp": FakeCollection([]),
        }
    )


def nz_iso(ms: int) -> str:
    return ex._iso(ms)


def test_run_export_writes_files_and_manifest(tmp_path, pz):
    logs = []
    manifest = ex.run_export(fake_db(), person="osoba-testowa-1", out_dir=tmp_path, pz=pz, source={"opis": "test"}, log=logs.append)
    assert manifest["ostrzezenia"] == []
    assert manifest["kolekcje"]["settings"] == {"w_zrodle": False}
    e = manifest["kolekcje"]["entries"]
    assert e["dokumenty"] == e["dokumenty_w_zrodle"] == 20
    assert all(r["zrodlo"] == r["eksport"] for r in e["uzgodnienie_miesieczne_po_id"].values())
    assert e["pola_czasu"]["date"]["liczba"] == 20 and e["na_dzien_utc"] == {"2025-02-19": 16, "2025-02-20": 4}
    assert manifest["wersje"]["z_dokumentow"][0]["pole"] == "pump.extended.Version"
    assert ex.REMOVED in manifest["inne_kolekcje_w_zrodle"] and "auth_subjects" in manifest["inne_kolekcje_w_zrodle"]
    text = (tmp_path / "manifest.json").read_text(encoding="utf-8")
    assert "kasia" not in text.lower()

    rows = list(nz.iter_raw(tmp_path / "raw" / "entries.jsonl"))
    assert len(rows) == 20 and rows[0]["_id"] == {"$oid": str(oid_at(MS + 30_000, 0))}
    assert rows[0]["noise"] == {"$numberDouble": "NaN"} and rows[0]["_ghml"]["device_class"] == "xdrip/dexcom-g6"
    assert e["sha256"] == ex.file_sha256(tmp_path / "raw" / "entries.jsonl")
    for f in (tmp_path / "raw").iterdir():
        assert "kasia" not in f.read_text(encoding="utf-8").lower(), f.name
    (t,) = list(nz.iter_raw(tmp_path / "raw" / "treatments.jsonl"))
    assert t["srvCreated"] == MS + 1000 and "notes" not in t and "enteredBy" not in t


def test_manifest_with_forbidden_word_is_not_written(tmp_path, pz):
    with pytest.raises(RuntimeError):
        ex.run_export(fake_db(), person="osoba-testowa-1", out_dir=tmp_path, pz=pz, source={"opis": "kasia"}, log=lambda _m: None)
    assert not (tmp_path / "manifest.json").exists()


def test_forbidden_pattern_variants():
    p = ex.forbidden_pattern(ex.forbidden_terms_from_db("ns_ola_nowak") + ["Łucja"])
    for s in ("ola-nowak", "ola_nowak", "olanowak", "x.olanowak.y", "lucja", "Łucja", "NS_OLA_NOWAK"):
        assert p.search(s), s
    for s in ("kolacja", "ola", "nowak"):
        assert not p.search(s), s
    assert ex.forbidden_pattern([]) is None and ex.forbidden_pattern(["ab"]) is None
