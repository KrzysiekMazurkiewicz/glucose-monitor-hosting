"""Podgląd prognozy modelu A na serwerze GlucareHub (prośba właściciela 11.10.2026: zobaczyć przewidywania w aplikacji przed
zamrożeniem; nie jest to tryb cichy ani alarm). Mały serwer HTTP w osobnym kontenerze: orchestrator GlucareHub wysyła dokumenty
Nightscouta jednej osoby (odczyty z ostatniej doby, wpisy, devicestatus), serwer liczy cechy tym samym kodem co przy uczeniu
(pseudonimizacja eksportu → normalize → build.features, `known_at` z `srvCreated`/`_id`) i zwraca prognozę A: zmianę cukru za
30 i 60 min jako P10/P50/P90 (średnia z 5 ziaren), wartości w mg/dL i to, czy prognoza P10 za 30 min jest poniżej progu reguły
(wariant 3, wartości z chwili zbudowania modelu, bez histerezy). Model (pliki LightGBM i manifest) z katalogu GHML_MODEL_DIR,
poza obrazem i poza gitem.

POST /prognoza   {"now": ms, "entries": [...], "treatments": [...], "devicestatus": [...]} → prognoza albo {"ok": false, "powod": ...}
GET  /zdrowie    {"ok": true, "model": wersja}
Bez uwierzytelnienia: kontener nie publikuje portu, słucha tylko w sieci stosu.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np

GRID_MS = 5 * 60_000
HOUR_MS = 3_600_000
MAX_BODY = 30 * 1024 * 1024
COLLECTIONS = ("entries", "treatments", "devicestatus")
HEADS = ("p10_30", "p50_30", "p90_30", "p10_60", "p50_60", "p90_60")
# umowa z orchestratorem GlucareHub (backend/src/services/ml-preview.ts): które dokumenty wysyła; cechy sięgają najwyżej 24,5 h
# wstecz (wpisy: węglowodany i bazy z doby), bez limitu tylko wiek wkłucia i sensora, profil i model insuliny (test zgodności)
WINDOWS_MS = {"entries": 26 * HOUR_MS, "treatments": 26 * HOUR_MS, "devicestatus": 3 * HOUR_MS}
LATEST_EVENTS = ("Site Change", "Sensor Change", "Sensor Start", "Insulin Change", "Profile Switch")
PROFILE_NOTE_DAYS = 30


class Model:
    """Manifest i modele LightGBM (głowica × ziarno) z katalogu modelu."""

    def __init__(self, path: Path):
        import lightgbm as lgb

        self.path = Path(path)
        self.manifest = json.loads((self.path / "manifest.json").read_text(encoding="utf-8"))
        self.features = list(self.manifest["cechy"])
        self.boosters = {h: [lgb.Booster(model_file=str(self.path / f)) for f in self.manifest["pliki"][h]] for h in HEADS}

    def predict(self, X: np.ndarray) -> dict[str, float]:
        return {h: float(np.mean([b.predict(X)[0] for b in bs])) for h, bs in self.boosters.items()}


def limit_docs(docs: dict, now_ms: int) -> dict:
    """Dokumenty, które orchestrator wysyła w chwili `now_ms` (z tych, które Nightscout już ma): odczyty i wpisy ze zdarzeniem
    w ostatnich 26 h, devicestatus z 3 h, do tego ostatni wpis każdego rodzaju z LATEST_EVENTS i notatki z `profileJson`
    z 30 dni (profil obowiązujący z AAPS)."""
    from ghml.normalize import event_time_ms

    out: dict = {}
    for c in COLLECTIONS:
        lo = now_ms - WINDOWS_MS[c]
        out[c] = [d for d in docs.get(c) or [] if (event_time_ms(d, c) or 0) >= lo]
    tr = docs.get("treatments") or []
    have = {id(d) for d in out["treatments"]}
    for ev in LATEST_EVENTS:
        cand = [d for d in tr if d.get("eventType") == ev and event_time_ms(d, "treatments") is not None]
        if cand:
            last = max(cand, key=lambda d: event_time_ms(d, "treatments"))
            if id(last) not in have:
                out["treatments"].append(last)
                have.add(id(last))
    lo_note = now_ms - PROFILE_NOTE_DAYS * 24 * HOUR_MS
    for d in tr:
        if d.get("eventType") == "Note" and d.get("profileJson") and (event_time_ms(d, "treatments") or 0) >= lo_note and id(d) not in have:
            out["treatments"].append(d)
            have.add(id(d))
    return out


def scrub(docs: dict) -> dict:
    """Ta sama pseudonimizacja co w eksporcie do uczenia (klasy urządzeń i źródeł, skróty nazw), z solą tylko na to zapytanie:
    cechy zależą od klas i od równości skrótów, nie od ich wartości."""
    from ghml.export import Pseudonymizer

    pz = Pseudonymizer(os.urandom(16), None)
    return {c: [pz.scrub(d, c) for d in docs.get(c) or [] if isinstance(d, dict)] for c in COLLECTIONS}


def features_at(docs: dict, now_ms: int):
    """Cechy w ostatniej chwili siatki 5 min ≤ `now_ms` (wszystkie kolumny build.features), z `known_at` z dokumentów."""
    from ghml.build import features, prepare
    from ghml.normalize import KnownAtPolicy

    d = scrub(docs)
    prep = prepare(d["entries"], d["treatments"], d["devicestatus"], KnownAtPolicy())
    t = (int(now_ms) // GRID_MS) * GRID_MS
    f = features(prep, np.array([t], dtype="int64"))
    return t, f


def forecast(model: Model, docs: dict, now_ms: int) -> dict:
    from ghml.normalize import TZ, is_night_hour

    t, f = features_at(docs, now_ms)
    cgm = float(f["cgm"].iloc[0]) if "cgm" in f and np.isfinite(f["cgm"].iloc[0]) else None
    if cgm is None:
        return {"ok": False, "t": t, "powod": "brak świeżego odczytu CGM"}
    X = f[model.features].to_numpy(dtype=np.float32)
    p = model.predict(X)
    import datetime as dt

    night = bool(is_night_hour(np.array([dt.datetime.fromtimestamp(t / 1000, TZ).hour]))[0])
    theta = model.manifest["prog"]["noc" if night else "dzien"]
    p10_30 = cgm + 50.0 * p["p10_30"]
    return {"ok": True, "t": t, "cgm": cgm, "noc": night,
            "prognoza": {h: {q: round(cgm + 50.0 * p[f"{q}_{h}"], 1) for q in ("p10", "p50", "p90")} for h in ("30", "60")},
            "prog": theta, "ponizej_progu": bool(p10_30 < theta), "model": model.manifest["wersja"]}  # fmt: skip


def make_handler(model: Model, log=print):
    class Handler(BaseHTTPRequestHandler):
        def _send(self, code: int, body: dict) -> None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):  # noqa: N802
            if self.path == "/zdrowie":
                self._send(200, {"ok": True, "model": model.manifest["wersja"]})
            else:
                self._send(404, {"ok": False})

        def do_POST(self):  # noqa: N802
            if self.path != "/prognoza":
                self._send(404, {"ok": False})
                return
            n = int(self.headers.get("Content-Length") or 0)
            if n <= 0 or n > MAX_BODY:
                self._send(413 if n > MAX_BODY else 400, {"ok": False, "powod": "rozmiar"})
                return
            t0 = time.time()
            try:
                body = json.loads(self.rfile.read(n))
                out = forecast(model, body, int(body.get("now") or time.time() * 1000))
            except Exception as e:  # zły dokument nie może zatrzymać serwera; w logu tylko rodzaj błędu, bez danych
                log(f"prognoza: błąd {type(e).__name__}")
                self._send(422, {"ok": False, "powod": type(e).__name__})
                return
            log(f"prognoza: {'ok' if out['ok'] else out['powod']} ({(time.time() - t0) * 1000:.0f} ms)")
            self._send(200, out)

        def log_message(self, *_a):  # bez logowania adresów i ścieżek przez serwer bazowy
            return

    return Handler


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--model", type=Path, default=Path(os.environ.get("GHML_MODEL_DIR", "/model")))
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--host", default="0.0.0.0")
    args = ap.parse_args(argv)
    model = Model(args.model)

    def log(m: str) -> None:
        print(m, flush=True)

    log(f"model {model.manifest['wersja']}: {sum(len(v) for v in model.boosters.values())} modeli LightGBM, port {args.port}")
    ThreadingHTTPServer((args.host, args.port), make_handler(model, log)).serve_forever()
    return 0


if __name__ == "__main__":
    sys.exit(main())
