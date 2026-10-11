"""Etap J1 (TRENING.md 11, PROMPT-AGENT.md J1): druga osoba na miesiącach kalibracji (u osoby 2: 2025-08..2026-03).

1. Punkty odniesienia z regułą progu i histerezą z etapu C (wariant 1, kalibracja na 0,75 budżetu, minimum 30/60 dni;
   po etapie D według TRENING.md 5.4 i PLAN 13.19: koszt z wyraźnie fałszywych powiadomień, próg szukany od strony
   ostrożnej) na fałdach kalibracyjnych, każdy razem z B0-rodzina (ustawienia z konfiguracji osoby).
2. Kontrola `known_at` (J0.3): B3-ULS, B3 i B6 policzone dwa razy, z prawdziwym `known_at` osoby i z syntetycznym według
   reguły osoby odniesienia (czas zdarzenia + jej 95. percentyle opóźnień, osobno na kolekcję). Cały ciąg liczy się od
   nowa: cechy, B0-rodzina, próg z reguły. Różnica wyprzedzenia w parach na epizod (przedział BCa z bootstrapu blokami dób
   od południa) i różnica kosztu.
3. Opóźnienia odczytów CGM (czas wstawienia minus czas zdarzenia) w miesiącach części rozwojowej: mediana, p95, udział
   powyżej 15 min.
Nic po końcu części rozwojowej osoby (u osoby 2: 31.03.2026) nie jest wczytywane. Wynik w ml/data/<osoba>/wyniki/:
j1.json i j1.md, tylko podsumowania.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd

from ghml import evaluate as ev
from ghml import normalize as nz
from ghml import stage_c as sc
from ghml import track1 as t1
from ghml.export import DATA_ROOT
from ghml.inventory import fnum, fpct, md_table

CONTROL = ("b3_uls", "b3", "b6")
ALL_TIME = [0, 2**62]
LATE_MIN = 15


def synthetic_known_at(ref: dict) -> dict:
    """Reguły `known_at` jak u osoby odniesienia (wariant B, PLAN 2.3) zastosowane do wszystkich dokumentów: czas zdarzenia
    + jej 95. percentyl opóźnienia, osobno dla entries, treatments i devicestatus."""
    return {"przedzialy_importu": [ALL_TIME], "opoznienie_ms": dict(ref["opoznienie_ms"]), "percentyl": ref.get("percentyl"),
            "uwaga": "kontrola J0.3: wszystkie dokumenty jak po imporcie osoby odniesienia"}  # fmt: skip


def delay_table(cgm: pd.DataFrame) -> list[dict]:
    """Opóźnienie odczytów CGM (minuty, wstawienie minus zdarzenie) na miesiąc lokalny."""
    d = cgm[cgm["known_raw"].notna()]
    lat = (d["known_raw"].astype("int64") - d["t"].astype("int64")) / nz.MIN_MS
    month = pd.to_datetime(d["t"].astype("int64"), unit="ms", utc=True).dt.tz_convert(nz.TZ).dt.strftime("%Y-%m")
    rows = []
    for m, x in lat.groupby(month.to_numpy()):
        rows.append({"miesiac": m, "odczyty": int(x.size), "mediana_min": float(x.median()), "p95_min": float(x.quantile(0.95)),
                     "ponad_15_min": float((x > LATE_MIN).mean())})  # fmt: skip
    rows.append({"miesiac": "razem", "odczyty": int(lat.size), "mediana_min": float(lat.median()), "p95_min": float(lat.quantile(0.95)),
                 "ponad_15_min": float((lat > LATE_MIN).mean())})  # fmt: skip
    return rows


def control(S: dict, R: dict, pol: dict) -> dict:
    """Prawdziwe kontra syntetyczne `known_at` dla polityk z CONTROL: te same epizody, wyprzedzenie w parach i koszt."""
    a, b = S["epf"]["start"].to_numpy(dtype="int64"), R["epf"]["start"].to_numpy(dtype="int64")
    if not np.array_equal(a, b):
        raise RuntimeError("epizody różnią się między wersjami known_at: etykiety nie mogą zależeć od known_at")
    blocks = ev.noon_block(a)
    out = {}
    for k in CONTROL:
        real, syn = pol[k], sc.policy(R, k, "etap_c")
        lr, ls = real["leads"] / 60_000, syn["leads"] / 60_000
        est, lo, hi = ev.bca_ci(ls - lr, blocks)
        cr, cs = t1.cost_on(real, S["folds"]), t1.cost_on(syn, S["folds"])
        out[k] = {"epizody": int(a.size), "ostrzezone_prawdziwe": float((lr > 0).mean()), "ostrzezone_syntetyczne": float((ls > 0).mean()),
                  "wyprzedzenie_prawdziwe_min": float(lr.mean()), "wyprzedzenie_syntetyczne_min": float(ls.mean()),
                  "roznica_wyprzedzenia_min": {"est": est, "lo": lo, "hi": hi}, "koszt_prawdziwe": cr, "koszt_syntetyczne": cs,
                  "progi_prawdziwe": {f: [real["progi"][f]["dzien"], real["progi"][f]["noc"]] for f in S["folds"]},
                  "progi_syntetyczne": {f: [syn["progi"][f]["dzien"], syn["progi"][f]["noc"]] for f in S["folds"]}}  # fmt: skip
    return out


def run(person: str, ref_person: str = "osoba-testowa-1", data_root: Path = DATA_ROOT, log=print) -> dict:
    t0 = time.time()
    S = sc.setup(person, data_root, log)
    log(f"  dane i wyniki punktów odniesienia (prawdziwe known_at): {time.time() - t0:.0f} s")
    pol, out_pol = {}, {}
    for k in t1.BASELINES:
        pol[k] = sc.policy(S, k, "etap_c")
        out_pol[k] = sc.level_summary(pol[k], S)
    out_pol["b0_rodzina"], out_pol["b0_70"] = sc.b0_policy(S, S["b0"]), sc.b0_policy(S, S["b0_70"])
    log(f"  punkty odniesienia: {time.time() - t0:.0f} s")
    ref_ka = json.loads((data_root / ref_person / "known_at.json").read_text(encoding="utf-8"))
    R = sc.setup(person, data_root, log, ka=synthetic_known_at(ref_ka))
    ctl = control(S, R, pol)
    log(f"  kontrola known_at: {time.time() - t0:.0f} s")
    return {"osoba": person, "osoba_odniesienia": ref_person, "foldy": S["folds"], "poziomy": S["levels"],
            "koniec_czesci_rozwojowej": pd.Timestamp(S["dev_end"], unit="ms", tz="UTC").tz_convert(nz.TZ).isoformat(),
            "epizody": len(S["epf"]), "epizody_na_fald": {f: int((S["epf"]["fald"] == f).sum()) for f in S["folds"]},
            "dni_kalibracji": {f: int(len(set(pd.to_datetime(S["ctx"].t[S["cal"][f]], unit="ms", utc=True).tz_convert(nz.TZ).date))) for f in S["folds"]},
            "ustawienia": {"wariant_progu": "1 (90 dni)", "kalibracja": ev.CAL_FACTOR, "minimum_dni": list(ev.MIN_OOF_DAYS),
                           "kierunek_szukania": sc.SETTINGS["etap_c"]["scan"], "jednostka_kosztu": sc.SETTINGS["etap_c"]["cost"],
                           "b0_rodzina": S["cfg"]["b0_rodzina"], "budzety": S["cfg"]["budzety"]},
            "polityki": out_pol, "kontrola_known_at": ctl, "opoznienie_odniesienia_ms": ref_ka["opoznienie_ms"],
            "opoznienia_cgm": delay_table(S["prep"].cgm), "czas_s": round(time.time() - t0)}  # fmt: skip


def write(res: dict, pdir: Path) -> Path:
    wdir = pdir / "wyniki"
    wdir.mkdir(exist_ok=True)
    (wdir / "j1.json").write_text(json.dumps(res, ensure_ascii=False, indent=1, default=float) + "\n", encoding="utf-8")
    w: list[str] = [f"# J1: {res['osoba']} na miesiącach kalibracji\n"]
    w.append(f"Część rozwojowa do {res['koniec_czesci_rozwojowej'][:10]} (nic później nie jest wczytywane). Fałdy kalibracyjne: "
             + ", ".join(f"{f} ({res['epizody_na_fald'][f]} epizodów, {res['dni_kalibracji'][f]} dni kalibracji)" for f in res["foldy"])
             + f". Ustawienia etapu C: wariant 1, kalibracja na {fnum(res['ustawienia']['kalibracja'], 2)} budżetu, minimum "
             f"{res['ustawienia']['minimum_dni'][0]}/{res['ustawienia']['minimum_dni'][1]} dni, histereza, koszt do budżetu = wyraźnie fałszywe "
             "powiadomienia (włączenie i ponowienia co 30 min), próg szukany od strony ostrożnej (TRENING.md 5.4, PLAN 13.19); B0-rodzina: "
             f"low {res['ustawienia']['b0_rodzina']['low']}, urgent_low {res['ustawienia']['b0_rodzina']['urgent_low']}.\n")  # fmt: skip
    w.append("## Punkty odniesienia na fałdach kalibracyjnych\n")
    rows = []
    for k in ("b0_rodzina", "b0_70") + t1.BASELINES:
        p = res["polityki"][k]
        cst = p.get("koszt", {}).get("wszystkie", {})
        bad = cst.get("zdegenerowane_faldy", [])
        name = sc.SHORT.get(k, k) + (f" (NIEWAŻNA: alarm > {fpct(ev.DEGENERATE_SHARE, 0)} czasu w {', '.join(bad)})" if bad else "")
        rows.append([name, fpct(p["wszystkie"]["ostrzezone"], 0), fpct(p["wszystkie: dzień"]["ostrzezone"], 0), fpct(p["wszystkie: noc"]["ostrzezone"], 0),
                     fnum(p["wszystkie"]["wyprzedzenie_min"], 1), fnum(cst.get("falszywe_dzien_na_dobe"), 2), fnum(cst.get("falszywe_noc_na_tydzien"), 2),
                     fnum(cst.get("powiadomienia_dzien_na_dobe"), 2), fpct(cst.get("czas_wlaczony_max"), 0)])  # fmt: skip
    w.append("Koszt: wyraźnie fałszywe powiadomienia (dzień na dobę, noc na tydzień); obok wszystkie powiadomienia sygnału w dzień i najdłuższa "
             "część czasu z danymi z włączonym alarmem polityki w jednym fałdzie.\n")  # fmt: skip
    w.append(md_table(["polityka", "ostrzeżone ≥ 15 min", "dzień", "noc", "wyprz. (min)", "fałsz. pow. dzień/dobę", "fałsz. pow. noc/tydz.", "powiad. dzień/dobę",
                       "alarm wł. (maks.)"], rows))  # fmt: skip
    w.append("## Kontrola known_at (J0.3)\n")
    w.append("Te same epizody; wersja syntetyczna: każdy dokument „wiadomo od” = czas zdarzenia + 95. percentyl opóźnienia osoby "
             f"odniesienia ({', '.join(f'{c} {fnum(v / 60_000, 2)} min' for c, v in res['opoznienie_odniesienia_ms'].items())}). "
             "Różnica = syntetyczne − prawdziwe, w parach na epizod, przedział BCa 95% z bootstrapu blokami dób.\n")  # fmt: skip
    rows = []
    for k, c in res["kontrola_known_at"].items():
        d = c["roznica_wyprzedzenia_min"]
        rows.append([sc.SHORT.get(k, k), c["epizody"], f"{fpct(c['ostrzezone_prawdziwe'], 0)} → {fpct(c['ostrzezone_syntetyczne'], 0)}",
                     f"{fnum(c['wyprzedzenie_prawdziwe_min'], 2)} → {fnum(c['wyprzedzenie_syntetyczne_min'], 2)}",
                     f"{fnum(d['est'], 2)} [{fnum(d['lo'], 2)}; {fnum(d['hi'], 2)}]",
                     f"{fnum(c['koszt_prawdziwe']['falszywe_dzien_na_dobe'], 2)} → {fnum(c['koszt_syntetyczne']['falszywe_dzien_na_dobe'], 2)}",
                     f"{fnum(c['koszt_prawdziwe']['falszywe_noc_na_tydzien'], 2)} → {fnum(c['koszt_syntetyczne']['falszywe_noc_na_tydzien'], 2)}"])  # fmt: skip
    w.append(md_table(["polityka", "epizody", "ostrzeżone", "wyprzedzenie (min)", "różnica wyprzedzenia (min)", "fałsz. pow. dzień/dobę", "fałsz. pow. noc/tydz."], rows))
    w.append("## Opóźnienia odczytów CGM w miesiącach kalibracji\n")
    w.append(md_table(["miesiąc", "odczyty", "mediana (min)", "p95 (min)", "powyżej 15 min"],
                      [[r["miesiac"], fnum(r["odczyty"]), fnum(r["mediana_min"], 1), fnum(r["p95_min"], 1), fpct(r["ponad_15_min"], 1)] for r in res["opoznienia_cgm"]]))  # fmt: skip
    (wdir / "j1.md").write_text("\n".join(w) + "\n", encoding="utf-8")
    return wdir / "j1.md"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--osoba", required=True)
    ap.add_argument("--odniesienie", default="osoba-testowa-1")
    ap.add_argument("--dane", type=Path, default=DATA_ROOT)
    args = ap.parse_args(argv)
    res = run(args.osoba, args.odniesienie, args.dane)
    print(f"Gotowe: {write(res, args.dane / args.osoba)} ({res['czas_s']} s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
