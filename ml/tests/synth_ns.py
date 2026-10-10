"""Syntetyczny Nightscout do testów 1 i 2 (PLAN 9): dwie doby z pułapkami, na których łatwo o podglądanie przyszłości."""

import datetime as dt
import math
import random

from ghml.normalize import KnownAtPolicy, MIN_MS, TZ

T0 = int(dt.datetime(2026, 2, 10, 6, 0, tzinfo=TZ).timestamp() * 1000)
HOUR = 3_600_000
IMPORT = (T0 + 20 * HOUR, T0 + 20 * HOUR + 10 * MIN_MS)  # przedział czasu wstawienia „importu”
POLICY = KnownAtPolicy(import_windows=(IMPORT,), synthetic_delay_ms={"entries": 3 * MIN_MS, "treatments": 4 * MIN_MS, "devicestatus": 3 * MIN_MS})


def oid(ms: int, n: int) -> dict:
    return {"$oid": format(ms // 1000, "08x") + format(n, "016x")}


def iso(ms: int) -> str:
    return dt.datetime.fromtimestamp(ms / 1000, dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def make_docs(seed: int = 7) -> dict[str, list[dict]]:
    rng = random.Random(seed)
    n = iter(range(10**9))
    entries, treatments, ds = [], [], []
    for i in range(48 * 12):
        t = T0 + i * 5 * MIN_MS
        v = 130 + 60 * math.sin(i / 25) - (55 if 100 <= i < 112 or 400 <= i < 410 else 0) + rng.uniform(-4, 4)
        known = t + rng.randint(20, 90) * 1000
        if 200 <= i < 208:
            known = T0 + 208 * 5 * MIN_MS + 2 * HOUR  # zaległa wysyłka: 40 min odczytów dociera 2 h później
        if i < 12 * 12:
            known = IMPORT[0] + i * 1000  # pierwsze 12 h przyszło importem
        entries.append({"_id": oid(known, next(n)), "type": "sgv", "sgv": round(v), "date": t, "dateString": iso(t), "device": "dev-aaaaaaaaaa",
                        "_ghml": {"device_class": "aaps/dexcom-g6"}})  # fmt: skip
        if 300 <= i < 360:  # drugi uploader: ten sam odczyt przesunięty o 60 s, czasem znany wcześniej, czasem później
            k2 = t + (10_000 if i % 2 else 200_000)
            entries.append({"_id": oid(k2, next(n)), "type": "sgv", "sgv": round(v) + rng.choice([-1, 0, 1]), "date": t + 60_000, "device": "dev-bbbbbbbbbb",
                            "_ghml": {"device_class": "xdrip/dexcom-g6"}})  # fmt: skip
        if i % 3 == 0:  # SMB co 15 min, z identyfikatorem pompy; co ósmy wysłany drugi raz (ponowna synchronizacja)
            pid = 10_000 + i
            doc = {"eventType": "Correction Bolus", "insulin": 0.2, "date": t, "created_at": iso(t), "type": "SMB", "pumpId": pid, "pumpType": "ACCU_CHEK_COMBO", "pumpSerial": "ser-1"}
            treatments.append({"_id": oid(t + 30_000, next(n)), **doc})
            if i % 24 == 0:
                treatments.append({"_id": oid(t + 3 * HOUR, next(n)), **doc, "isSMB": True})
        if i % 48 == 10:  # posiłek: węglowodany wpisane 40 min po fakcie, bolus od razu
            treatments.append({"_id": oid(t + 40 * MIN_MS, next(n)), "eventType": "Meal Bolus", "carbs": 40, "created_at": iso(t), "isSMB": False})
            treatments.append({"_id": oid(t + 60_000, next(n)), "eventType": "Correction Bolus", "insulin": 3.0, "created_at": iso(t), "type": "NORMAL"})
        if i % 96 == 50:
            treatments.append({"_id": oid(t + 2 * MIN_MS, next(n)), "eventType": "Temporary Target", "reason": "Activity", "targetBottom": 140, "targetTop": 140,
                               "duration": 60, "created_at": iso(t)})  # fmt: skip
        if i == 105:
            treatments.append({"_id": oid(t + 20 * MIN_MS, next(n)), "eventType": "Carb Correction", "carbs": 15, "created_at": iso(t)})
        if i in (150, 300):  # profil obowiązujący z AAPS; drugi wysłany 3 h po zmianie
            sens, ic, b = (50, 10, 0.8) if i == 150 else (40, 8, 1.1)
            prof = {"units": "mg/dl", "dia": 9, "timezone": "Europe/Warsaw",
                    "sens": [{"time": "00:00", "timeAsSeconds": 0, "value": sens}, {"time": "12:00", "timeAsSeconds": 43200, "value": sens + 5}],
                    "carbratio": [{"time": "00:00", "timeAsSeconds": 0, "value": ic}],
                    "basal": [{"time": "00:00", "timeAsSeconds": 0, "value": b}, {"time": "06:00", "timeAsSeconds": 21600, "value": b + 0.2}],
                    "target_low": [{"time": "00:00", "timeAsSeconds": 0, "value": 100}], "target_high": [{"time": "00:00", "timeAsSeconds": 0, "value": 100}]}  # fmt: skip
            treatments.append({"_id": oid(t + (3 * HOUR if i == 300 else 30_000), next(n)), "eventType": "Note", "date": t, "created_at": iso(t),
                               "profileJson": __import__("json").dumps(prof), "originalPercentage": 100})  # fmt: skip
        sug = {"timestamp": iso(t + 20_000), "bg": round(v), "eventualBG": round(v) - 10, "IOB": 1.1, "COB": 5, "sensitivityRatio": 1.0,
               "predBGs": {"IOB": [round(v) - k for k in range(13)], "UAM": [round(v) - 2 * k for k in range(8)]}}  # fmt: skip
        dk = t + 40_000 if i >= 12 * 12 else IMPORT[0] + 600 + i
        ds.append({"_id": oid(dk, next(n)), "created_at": iso(t + 20_000), "device": "openaps://x", "openaps": {"suggested": sug, "iob": {"iob": 1.0}},
                   "pump": {"reservoir": 100}})  # fmt: skip
        if i % 10 == 0 and i >= 12 * 12:  # duplikat decyzji pętli z dodatkowym polem, docierający 3 min później
            ds.append({"_id": oid(t + 4 * MIN_MS, next(n)), "created_at": iso(t + 20_000), "device": "openaps://x",
                       "openaps": {"suggested": {**sug, "carbsReq": 12, "carbsReqWithin": 30}}})  # fmt: skip
        if i % 12 == 0:
            ds.append({"_id": oid(t + 50_000, next(n)), "created_at": iso(t + 50_000), "device": "openaps://x", "uploaderBattery": 77})
        # etap B (TRENING.md 4): bazy tymczasowe co 30 min (co czwarta zerowa, jedna wysłana 2 h później), wymiany wkłucia
        # i sensora (sensor zgłoszony 3 h po fakcie), konfiguracja AAPS co godzinę (od i = 400 Ultra-Rapid, pierwsza taka
        # wysłana 2 h później) i bolus z `icfg` (AAPS 4.0+)
        if i % 6 == 0 and i >= 12 * 12:
            zero = i % 24 == 0
            tb_known = t + (2 * HOUR if i == 300 else 30_000)
            treatments.append({"_id": oid(tb_known, next(n)), "eventType": "Temp Basal", "created_at": iso(t), "duration": 30,
                               "absolute": 0 if zero else 0.4, "rate": 0 if zero else 0.4, "percent": -100 if zero else -50})  # fmt: skip
        if i in (180, 260):
            ev = "Site Change" if i == 180 else "Sensor Change"
            treatments.append({"_id": oid(t + (3 * HOUR if i == 260 else 60_000), next(n)), "eventType": ev, "created_at": iso(t)})
        if i % 12 == 6:
            model = 3 if i >= 400 else 2
            ck = t + (2 * HOUR if i == 402 else 45_000)
            ds.append({"_id": oid(ck, next(n)), "created_at": iso(t), "device": "openaps://x",
                       "configuration": {"insulin": model, "insulinConfiguration": {}, "version": "3.3.1.2"}})  # fmt: skip
        if i == 500:
            treatments.append({"_id": oid(t + 30_000, next(n)), "eventType": "Correction Bolus", "insulin": 1.0, "created_at": iso(t), "type": "NORMAL",
                               "icfg": {"insulinLabel": "Lyumjev", "insulinPeakTime": 45 * MIN_MS, "insulinEndTime": 6 * HOUR}})  # fmt: skip
    return {"entries": entries, "treatments": treatments, "devicestatus": ds}
