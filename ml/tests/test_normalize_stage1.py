"""Test 4 z PLAN 9: normalizacja na przykładowych dokumentach AAPS v1 i v3 (bolus, SMB, PRIMING, Carb Correction,
Note z profileJson), zdublowany devicestatus i devicestatus bez openaps, duplikaty po przejściu v1→v3, edytowany dokument."""

import json

import numpy as np
import pytest

from ghml import normalize as nz
from ghml.asof import LoopView

MIN = 60_000
T = 1_770_000_000_000  # luty 2026


def oid(ms: int, n: int = 0) -> dict:
    return {"$oid": format(ms // 1000, "08x") + format(n, "016x")}


def iso(ms: int) -> str:
    import datetime as dt

    return dt.datetime.fromtimestamp(ms / 1000, dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


V3 = {"app": "AAPS", "utcOffset": 60}


def v3(ms: int, n: int, **kw) -> dict:
    return {"_id": oid(ms + 5_000, n), "date": ms, "created_at": iso(ms), "identifier": f"id-{n}", "srvCreated": ms + 5_000, "srvModified": ms + 5_000, **V3, **kw}


def v1(ms: int, n: int, **kw) -> dict:
    return {"_id": oid(ms + 30_000, n), "created_at": iso(ms), **kw}


def tr(docs, policy=nz.KnownAtPolicy()):
    return nz.normalize_treatments(docs, policy).set_index("id")


def test_bolus_types_from_type_field_and_isSMB():
    docs = [
        v3(T, 1, eventType="Meal Bolus", insulin=2.0, type="NORMAL", carbs=30, pumpId=1, pumpType="ACCU_CHEK_COMBO", pumpSerial="ser-1"),
        v3(T + MIN, 2, eventType="Correction Bolus", insulin=0.3, type="SMB", pumpId=2, pumpType="ACCU_CHEK_COMBO", pumpSerial="ser-1"),
        v3(T + 2 * MIN, 3, eventType="Correction Bolus", insulin=0.7, type="PRIMING", pumpId=3, pumpType="ACCU_CHEK_COMBO", pumpSerial="ser-1"),
        v1(T + 3 * MIN, 4, eventType="Meal Bolus", insulin=1.5, isSMB=False),  # korekta też ma eventType Meal Bolus
        v1(T + 4 * MIN, 5, eventType="Correction Bolus", insulin=0.2, isSMB=True),
        v1(T + 5 * MIN, 6, eventType="Bolus Wizard", insulin=2.0, carbs=30, bolusCalculatorResult="{}"),
    ]
    d = tr(docs)
    row = {i: d.loc[d.index.str.endswith(format(i, "016x"))].iloc[0] for i in range(1, 7)}
    assert (row[1]["bolus_normal"], row[1]["carbs"], row[1]["kind"]) == (2.0, 30.0, "bolus")
    assert (row[2]["bolus_smb"], row[2]["bolus_normal"]) == (0.3, 0.0)
    assert (row[3]["priming"], row[3]["bolus_normal"], row[3]["bolus_smb"]) == (0.7, 0.0, 0.0)  # PRIMING nie jest insuliną w organizmie
    assert row[4]["bolus_normal"] == 1.5 and row[5]["bolus_smb"] == 0.2
    assert (row[6]["kind"], row[6]["bolus_normal"], row[6]["carbs"]) == ("bolus_wizard", 0.0, 0.0)  # kalkulator to nie podanie


def test_carb_correction_note_profile_and_event_type_none():
    pj = {"units": "mg/dl", "dia": 5, "basal": [{"time": "00:00", "value": 0.5, "timeAsSeconds": 0}], "sens": [{"time": "00:00", "value": 90}]}
    docs = [
        v1(T, 1, eventType="Carb Correction", carbs=8),
        v3(T + MIN, 2, eventType="Note", profileJson=json.dumps(pj), originalPercentage=110, timeshift=3_600_000),
        v1(T + 2 * MIN, 3, eventType="<none>", carbs=10),
        v1(T + 3 * MIN, 4, eventType="", carbs=12),
        v1(T + 4 * MIN, 5, eventType="Temporary Target", targetBottom=5.5, targetTop=5.5, units="mmol", reason="Activity", duration=60),
    ]
    d = tr(docs).sort_values("t")
    assert d["kind"].tolist() == ["carbs", "effective_profile", "empty", "empty", "temp_target"]
    assert d["event"].iloc[2] == d["event"].iloc[3] == ""  # <none> i '' to to samo
    prof = d.iloc[1]
    assert prof["profile"]["dia"] == 5 and prof["percentage"] == 110 and prof["timeshift_h"] == 1.0  # przesunięcie w ms
    assert d.iloc[4]["target_low"] == pytest.approx(99.1, abs=0.1)


def test_invalid_and_edited_documents():
    docs = [
        v1(T, 1, eventType="Meal Bolus", insulin=1.0, isValid=False),
        {**v3(T + MIN, 2, eventType="Meal Bolus", insulin=1.0, type="NORMAL"), "srvModified": T + MIN + 5_000 + 10 * MIN},
        v3(T + 2 * MIN, 3, eventType="Meal Bolus", insulin=1.0, type="NORMAL"),
    ]
    d = tr(docs).sort_values("t")
    assert len(d) == 2 and d["edited"].tolist() == [True, False]


def test_duplicates_after_v1_to_v3_switch_and_resync():
    smb = dict(eventType="Correction Bolus", insulin=0.25, pumpId=777, pumpType="ACCU_CHEK_COMBO", pumpSerial="ser-1")
    docs = [
        v1(T, 1, **smb, isSMB=True),  # wysłany przez v1
        v3(T, 2, **smb, type="SMB"),  # ten sam po przejściu na v3: ten sam identyfikator pompy
        v1(T + 10 * MIN, 3, eventType="Meal Bolus", carbs=20),
        {**v1(T + 10 * MIN + 800, 4, eventType="Meal Bolus", carbs=20), "_id": oid(T + 20 * MIN, 4)},  # bez pumpId, ±1 s, później znany
        v1(T + 10 * MIN + 5_000, 5, eventType="Meal Bolus", carbs=20),  # 5 s później: inny wpis
    ]
    d = tr(docs).sort_values(["t", "known"])
    assert d["dup"].tolist() == [False, True, False, True, False]  # zostaje najwcześniej znany: v3 (po 5 s) przed v1 (po 30 s)
    assert d.loc[~d["dup"], "bolus_smb"].sum() == 0.25


def loop_doc(ms: int, n: int, known: int, **extra) -> dict:
    sug = {"timestamp": iso(ms), "bg": 120, "eventualBG": 110, "IOB": 1.2, "predBGs": {"IOB": [120, 118, 115], "ZT": [120, 110]}, **extra}
    return {"_id": oid(known, n), "created_at": iso(ms), "device": "openaps://phone", "openaps": {"suggested": sug, "iob": {"iob": 1.1, "basaliob": 0.2}}}


def test_devicestatus_duplicates_merge_only_when_known_and_streams_split():
    docs = [
        loop_doc(T, 1, T + 10_000),
        loop_doc(T, 2, T + 4 * MIN, carbsReq=15, carbsReqWithin=25),  # duplikat decyzji, wysłany później, z dodatkowym polem
        {"_id": oid(T + 20_000, 3), "created_at": iso(T + 20_000), "device": "openaps://phone", "uploaderBattery": 55, "pump": {"reservoir": 90}},
    ]
    loop, other = nz.normalize_devicestatus(docs)
    assert len(loop) == 2 and loop["group"].nunique() == 1  # dokument bez openaps nie jest decyzją pętli
    assert other["uploader_battery"].dropna().tolist() == [55.0] and len(other) == 3
    view = LoopView.from_frame(loop)
    early, late = view.at(T + 2 * MIN), view.at(T + 5 * MIN)
    assert early["carbs_req"] is None or np.isnan(early["carbs_req"])
    assert late["carbs_req"] == 15 and late["iob"] == 1.1 and late["pred_iob_min30"] == 115  # krzywa dopełniona ostatnią wartością
    assert view.at(T + 11 * MIN) is None  # decyzja starsza niż 10 min to brak


def test_known_at_policy_synthetic_and_extra_delay():
    pol = nz.KnownAtPolicy(import_windows=((T + 10 * 86_400_000, T + 10 * 86_400_000 + 60_000),), synthetic_delay_ms={"treatments": 3 * MIN},
                           extra_delay_ms={"treatments": 15 * MIN})  # fmt: skip
    imported = {"_id": oid(T + 10 * 86_400_000 + 30_000, 1), "eventType": "Meal Bolus", "carbs": 20, "created_at": iso(T)}
    native = {"_id": oid(T + 2 * MIN, 2), "eventType": "Meal Bolus", "carbs": 20, "created_at": iso(T + MIN)}
    d = nz.normalize_treatments([imported, native], pol).sort_values("t")
    assert d["synthetic"].tolist() == [True, False]
    assert d["known"].tolist() == [T + 3 * MIN + 15 * MIN, T + 2 * MIN + 15 * MIN]


def test_simulate_offline_only_delays():
    rng = np.random.default_rng(1)
    ev = np.arange(0, 400 * 3_600_000, 5 * MIN, dtype="int64")
    k = ev + 30_000
    out = nz.simulate_offline(ev, k, rng)
    hit = out > k
    assert hit.any() and (out >= k).all()
    delay = (out[hit] - ev[hit]) / MIN
    assert delay.min() >= 15 and delay.max() <= 60
    hours = np.unique(ev[hit] // 3_600_000).size / np.unique(ev // 3_600_000).size
    assert 0.0 < hours < 0.05
