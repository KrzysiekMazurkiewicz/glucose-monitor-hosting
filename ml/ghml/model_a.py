"""Model A do podglądu na serwerze (ghml/serve.py): konfiguracja z etapu E, uczony na całej części rozwojowej (do 9.10.2026)
tak jak wersja douczona (N* drzew, 5 ziaren, wszystkie wyjścia P10/P50/P90 za 30 i 60 min), próg reguły (wariant 3: dzień z
ostatnich 14 dni wyników poza próbą, noc z 90 dni) z ostatniego dnia części rozwojowej. Pliki w ml/data/<osoba>/model-a/
(pochodne z danych osoby: tylko lokalnie i na serwerze właściciela, nigdy w gicie). To nie jest zamrożenie z etapu H.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
import time
from pathlib import Path

import numpy as np

from ghml import stage_d as sd
from ghml import stage_f as sf
from ghml import stage_g as sg
from ghml.export import DATA_ROOT
from ghml.models import forecast

HEADS = tuple(h for h, _t, _m in forecast.heads(False))


def thresholds(person: str, data_root: Path, log=print) -> dict:
    """Progi wariantu wybranego po etapie F na ostatni dzień części rozwojowej (fałd 2026-10), w mg/dL prognozy."""
    G = sg.setup(person, data_root, log)
    last = G["S"]["folds"][-1]
    r = sg.simulate(G, "A", [last])
    thd, thn = r["_th"][last]
    i = np.flatnonzero(np.isfinite(thd))[-1]
    return {"dzien": float(-thd[i]), "noc": float(-thn[i]), "fald": last, "data": str(r["_tab"].dates[i]), "wariant": G["wariant"]}


def build(person: str, data_root: Path = DATA_ROOT, log=print) -> Path:
    t0 = time.time()
    B = sd.base(person, data_root, log)
    rdir, conf, st = sf.e_run(B)
    out = B["pdir"] / "model-a"
    out.mkdir(parents=True, exist_ok=True)
    ds, X = B["ds"], B["X"]
    files: dict[str, list[str]] = {}
    rows_n = {}
    for head, target, mask in forecast.heads(False):
        y = ds[target].to_numpy(float)
        rows = np.flatnonzero(ds[mask].to_numpy(bool) & np.isfinite(y))
        rows_n[head] = int(rows.size)
        files[head] = []
        for s in B["seeds"]:
            m, _secs = forecast.fit_rounds(X, y, rows, head, s, B["threads"], st["N"][head], conf["A"])
            name = f"{head}-z{s}.txt"
            (out / name).write_text(m.model_to_string())
            files[head].append(name)
        log(f"  {head}: {rows.size} wierszy, {st['N'][head]} drzew × {len(B['seeds'])} ziaren")
    prog = thresholds(person, data_root, log)
    manifest = {"wersja": f"A-{sd.code_version()}-{B['data_sha'][:8]}", "osoba": person, "cechy": list(forecast.FEATURES), "pliki": files,
                "parametry": conf["A"], "N_gwiazdka": {h: st["N"][h] for h in HEADS}, "ziarna": B["seeds"], "wiersze": rows_n, "prog": prog,
                "dane_sha": B["data_sha"], "kod": sd.code_version(), "katalog_uczenia_e": rdir.name,
                "zbudowano": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
                "uwaga": "podgląd przed zamrożeniem (etap H); próg stały z 9.10.2026, bez histerezy i bez codziennej aktualizacji"}  # fmt: skip
    (out / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    log(f"  model A: {out} ({time.time() - t0:.0f} s), próg dzień {prog['dzien']:.0f} / noc {prog['noc']:.0f} mg/dL")
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--osoba", required=True)
    ap.add_argument("--dane", type=Path, default=DATA_ROOT)
    args = ap.parse_args(argv)
    build(args.osoba, args.dane)
    return 0


if __name__ == "__main__":
    sys.exit(main())
