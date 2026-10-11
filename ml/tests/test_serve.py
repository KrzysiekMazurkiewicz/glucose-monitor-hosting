"""Podgląd prognozy na serwerze (ghml/serve.py): z dokumentów w formacie API Nightscouta i z okien, które wysyła orchestrator,
powstają te same cechy co przy uczeniu (pseudonimizacja eksportu, normalize, build.features); prognoza z modelem testowym; serwer
HTTP. Tylko dane syntetyczne."""

import json
import threading
import urllib.request

import numpy as np
import pandas as pd
from synth_ns import HOUR, T0, make_docs

from ghml import serve
from ghml.build import features, prepare
from ghml.export import Pseudonymizer
from ghml.models import forecast
from ghml.normalize import MIN_MS, KnownAtPolicy, known_at_raw_ms

DEVICES = {"dev-aaaaaaaaaa": "AndroidAPS-DexcomG6", "dev-bbbbbbbbbb": "xDrip-DexcomG6", "openaps://x": "openaps://AndroidAPS"}


def api_docs() -> dict:
    """Dokumenty syntetyczne tak, jak zwraca je API Nightscouta: `_id` jako tekst, surowe nazwy urządzeń, bez pól eksportu."""
    out = {}
    for c, docs in make_docs().items():
        if c not in serve.COLLECTIONS:
            continue
        rows = []
        for d in docs:
            x = {k: v for k, v in d.items() if k != "_ghml"}
            if isinstance(x.get("_id"), dict):
                x["_id"] = x["_id"]["$oid"]
            if isinstance(x.get("device"), str):
                x["device"] = DEVICES.get(x["device"], x["device"])
            rows.append(x)
        out[c] = rows
    return out


def known_by(docs: dict, now: int) -> dict:
    """To, co Nightscout ma w chwili `now` (dokumenty wstawione do tej chwili)."""
    return {c: [d for d in v if (known_at_raw_ms(d)[0] or 0) <= now] for c, v in docs.items()}


def training_features(docs: dict, t: int) -> pd.DataFrame:
    """Droga uczenia: pseudonimizacja eksportu z inną solą, normalize i build.features w chwili `t`."""
    pz = Pseudonymizer(b"sol-uczenia-testowa", None)
    d = {c: [pz.scrub(x, c) for x in v] for c, v in docs.items()}
    return features(prepare(d["entries"], d["treatments"], d["devicestatus"], KnownAtPolicy()), np.array([t], dtype="int64"))


def test_serving_features_equal_training_features_from_the_orchestrator_windows():
    docs = api_docs()
    cols = list(forecast.FEATURES) + ["cgm"]
    checked = 0
    for t in range(T0 + 30 * HOUR, T0 + 47 * HOUR, 95 * MIN_MS):
        now = t + 2 * MIN_MS + 13_000  # zapytanie trochę po chwili siatki
        have = known_by(docs, now)
        full = training_features(have, t)  # pełna historia znana w tej chwili
        tt, served = serve.features_at(serve.limit_docs(have, now), now)
        assert tt == t
        a, b = full[cols].to_numpy(dtype=float), served[cols].to_numpy(dtype=float)
        same = (a == b) | (np.isnan(a) & np.isnan(b))
        assert same.all(), [c for c, ok in zip(cols, same[0]) if not ok]
        checked += 1
    assert checked >= 10


def test_limit_docs_keeps_old_device_changes_and_profile_notes():
    docs = api_docs()
    now = T0 + 47 * HOUR
    lim = serve.limit_docs(docs, now)
    ev = [d.get("eventType") for d in lim["treatments"]]
    assert "Site Change" in ev and "Sensor Change" in ev  # starsze niż 26 h, a potrzebne do wieku wkłucia i sensora
    assert sum(1 for d in lim["treatments"] if d.get("profileJson")) == 2
    assert len(lim["entries"]) < len(docs["entries"]) and all(d["date"] >= now - serve.WINDOWS_MS["entries"] for d in lim["entries"])


def _tiny_model(tmp_path) -> serve.Model:
    import lightgbm as lgb

    rng = np.random.default_rng(0)
    X = rng.normal(size=(400, len(forecast.FEATURES))).astype(np.float32)
    files = {}
    for h in serve.HEADS:
        files[h] = []
        for s in (0, 1):
            y = rng.normal(scale=0.2, size=400) + (-0.3 if h.startswith("p10") else 0.3 if h.startswith("p90") else 0.0)
            m = lgb.train({"objective": "regression", "verbose": -1, "num_leaves": 4, "seed": s}, lgb.Dataset(X, y), num_boost_round=5)
            name = f"{h}-z{s}.txt"
            (tmp_path / name).write_text(m.model_to_string())
            files[h].append(name)
    manifest = {"wersja": "A-test", "cechy": list(forecast.FEATURES), "pliki": files, "prog": {"dzien": 62.0, "noc": 64.0}}
    (tmp_path / "manifest.json").write_text(json.dumps(manifest))
    return serve.Model(tmp_path)


def test_forecast_in_mgdl_with_threshold_and_missing_cgm(tmp_path):
    model = _tiny_model(tmp_path)
    docs = api_docs()
    now = T0 + 40 * HOUR + 2 * MIN_MS
    out = serve.forecast(model, serve.limit_docs(known_by(docs, now), now), now)
    assert out["ok"] and out["model"] == "A-test" and out["t"] == T0 + 40 * HOUR
    p = out["prognoza"]
    assert p["30"]["p10"] <= p["30"]["p90"] and p["60"]["p10"] <= p["60"]["p90"]
    assert out["prog"] == (64.0 if out["noc"] else 62.0) and out["ponizej_progu"] == (p["30"]["p10"] < out["prog"])
    later = now + 3 * HOUR  # 3 h bez nowych odczytów: brak świeżego CGM, bez prognozy
    stale = {"entries": [d for d in docs["entries"] if d["date"] <= now], "treatments": [], "devicestatus": []}
    assert serve.forecast(model, stale, later) == {"ok": False, "t": (later // serve.GRID_MS) * serve.GRID_MS, "powod": "brak świeżego odczytu CGM"}


def test_http_server_health_forecast_and_bad_input(tmp_path):
    from http.server import ThreadingHTTPServer

    model = _tiny_model(tmp_path)
    logs: list[str] = []
    srv = ThreadingHTTPServer(("127.0.0.1", 0), serve.make_handler(model, logs.append))
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    try:
        assert json.loads(urllib.request.urlopen(base + "/zdrowie", timeout=10).read()) == {"ok": True, "model": "A-test"}
        docs = api_docs()
        now = T0 + 40 * HOUR + 2 * MIN_MS
        body = json.dumps({"now": now, **serve.limit_docs(known_by(docs, now), now)}).encode()
        r = urllib.request.urlopen(urllib.request.Request(base + "/prognoza", data=body, headers={"Content-Type": "application/json"}), timeout=60)
        out = json.loads(r.read())
        assert out["ok"] and set(out["prognoza"]) == {"30", "60"}
        bad = urllib.request.Request(base + "/prognoza", data=b"{not json", headers={"Content-Type": "application/json"})
        try:
            urllib.request.urlopen(bad, timeout=10)
            raise AssertionError("powinno być 422")
        except urllib.error.HTTPError as e:
            assert e.code == 422
        assert any(m.startswith("prognoza: ok") for m in logs) and any("błąd" in m for m in logs)
        assert not any(str(T0)[:6] in m for m in logs)  # w logu bez czasów ani wartości
    finally:
        srv.shutdown()
