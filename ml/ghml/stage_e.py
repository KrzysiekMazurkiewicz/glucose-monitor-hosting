"""Etap E (TRENING.md 6.3, 7; PROMPT-AGENT.md E): strojenie A, K i B, wybór jednej konfiguracji na model na fałdach
strojenia, potem uczenie wybranych konfiguracji z 5 ziarnami na wszystkich fałdach tym samym potokiem co etap D (wersje
zatrzymana, douczona i pomocnicza, E*/N*, Platt, OOF) i ocena z regułą progu po etapie D (TRENING.md 5.4, PLAN 13.19).

Strojenie (mechanika: ghml/tuning.py; ustawienia: `strojenie` w konfiguracji osoby, budżet godzin na model od właściciela):
- A: LightGBM P10 zmiany cukru za 30 min, miara PR-AUC wyniku −(cgm_t + 50·P10_30) na walidacji wewnętrznej fałdów
  strojenia; parametry przenoszone na P50/P90 i 60 min (ghml/models/lgbm_tuning.py).
- K: klasyfikator LightGBM (kandydat po etapie D), ta sama przestrzeń i miara plus cel {y_z1, y_h1 ∨ y_h2}.
- B: detektor (ghml/models/detector_tuning.py) w osobnym procesie na MPS, w tym czasie A i K po kolei na procesorze;
  miara CE głowicy softmax na walidacji wewnętrznej, dylatacje 1-2-4-8-16 (pole widzenia ≥ okno), najwyżej 20 epok.
Wersja zatrzymana sieci w uczeniu końcowym ma najwyżej tyle samo epok (TRENING.md 6.2 po etapie D).

Zapis: studia Optuny (sqlite) i dosiew w ml/data/<osoba>/cache/etap-e-strojenie-<klucz>/ (wznawialne), uczenie końcowe
w cache/etap-e-<klucz>/, OOF w oof/etap-e/, wyniki w wyniki/etap-e.{json,md}, MLflow eksperyment etap-E (próby strojenia
i zadania uczenia). Tylko podsumowania.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
from pathlib import Path

import numpy as np

from ghml import stage_c as sc
from ghml import stage_d as sd
from ghml import tuning
from ghml.export import DATA_ROOT
from ghml.inventory import fnum, md_table
from ghml.models import lgbm_tuning, tcn_run

ROOT = Path(__file__).resolve().parents[1]
TUNE_CODE = ("ghml/tuning.py", "ghml/models/lgbm_tuning.py", "ghml/models/detector_tuning.py", "ghml/models/detector.py", "ghml/models/forecast.py",
             "ghml/models/tcn_run.py")  # fmt: skip
MODELS = ("A", "K", "B")
NAMES = {"A": "A: prognoza LightGBM (P10, 30 min)", "K": "K: klasyfikator LightGBM", "B": "B: detektor TCN"}
MEASURE = {"A": "PR-AUC (więcej = lepiej)", "K": "PR-AUC (więcej = lepiej)", "B": "CE softmaxu (mniej = lepiej)"}


def settings(B: dict) -> dict:
    st = B["cfg"]["strojenie"]
    return {"godziny_na_model": float(st["godziny_na_model"]), "budzet_s": 3600.0 * float(st["godziny_na_model"]), "proby": int(st["proby"]),
            "udzial_prob": float(st["udzial_prob"]), "najlepsze": int(st["najlepsze"]), "ziarno": int(st["ziarno"]),
            "dodatkowe_ziarna": [int(x) for x in st["dodatkowe_ziarna"]], "epoki": int(st["epoki_tcn"]), "ziarno_tpe": int(st["ziarno_tpe"]),
            "faldy": [int(i) for i in B["tuning"]], "faldy_nazwy": [B["names"][i] for i in B["tuning"]]}  # fmt: skip


def tune_dir(B: dict, win_path: Path, sett: dict) -> Path:
    """Katalog strojenia: klucz ze skrótu zbioru, okien, masek okresów, ustawień i kodu, od którego zależą wyniki prób."""
    src = b"".join((ROOT / f).read_bytes() for f in TUNE_CODE)
    m = B["masks"]
    key = hashlib.sha256(B["data_sha"].encode() + win_path.name.encode() + src + json.dumps([sett, B["threads"], tcn_run.DEVICE], sort_keys=True).encode()
                         + b"".join(np.ascontiguousarray(m[k]).tobytes() for k in ("train", "val"))).hexdigest()[:12]  # fmt: skip
    return B["pdir"] / "cache" / f"etap-e-strojenie-{key}"


def tune_lgbm(B: dict, model: str, tdir: Path, sett: dict, log=print) -> dict:
    evaluate = lgbm_tuning.evaluator(B, model, sett["faldy"])
    s = tuning.open_study(tdir / f"optuna-{model}.sqlite3", f"E-{model}", "maximize", sett["ziarno_tpe"], lgbm_tuning.start(model))
    space = lgbm_tuning.space if model == "A" else lgbm_tuning.k_space
    spent = tuning.run_trials(s, tuning.objective(evaluate, space, sett["ziarno"]), max_trials=sett["proby"], budget_s=sett["budzet_s"],
                              share=sett["udzial_prob"], log=log)  # fmt: skip
    state = tuning.reseed(s, evaluate, sett["dodatkowe_ziarna"], top=sett["najlepsze"], budget_s=sett["budzet_s"], spent_s=spent,
                          path=tdir / f"dosiew-{model}.json", log=log)  # fmt: skip
    return tuning.summary(s, state, sett["ziarno"])


def tune_all(B: dict, win_path: Path, tdir: Path, sett: dict, log=print) -> dict:
    """B w osobnym procesie na MPS, w tym czasie A i K po kolei na procesorze. Gotowe strojenie (strojenie.json) się nie
    powtarza; przerwane wznawia się ze studiów Optuny i plików dosiewu."""
    done = tdir / "strojenie.json"
    if done.exists():
        return json.loads(done.read_text())
    tdir.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    job = {"okna": str(win_path), "wyjscie": str(tdir), "watki": B["threads"], "skala_cgm": B["scale"]["cgm"][1], "strojenie": sett}
    proc = tcn_run.start("strojenie_detektora", sd.detector_inputs(B), B["per"], tdir / "praca", extra=job)
    out: dict = {}
    try:
        for model in ("A", "K"):
            t1 = time.time()
            out[model] = tune_lgbm(B, model, tdir, sett, log) | {"czas_min": (time.time() - t1) / 60}
            log(f"  strojenie {model}: {out[model]['proby']} prób, dosiew {out[model]['k_dosiew']}, {out[model]['czas_min']:.0f} min")
        res_b = tcn_run.finish(proc, tdir / "praca", "strojenie_detektora")
    except BaseException:
        proc.terminate()
        proc.wait()
        raise
    out["B"] = json.loads(str(res_b["json"])) | {"czas_min": (time.time() - t0) / 60}
    log(f"  strojenie B: {out['B']['proby']} prób, dosiew {out['B']['k_dosiew']}")
    out["czas_min"] = (time.time() - t0) / 60
    tmp = done.with_suffix(".tmp")
    tmp.write_text(json.dumps(out, ensure_ascii=False, indent=1, default=float))
    tmp.replace(done)
    return out


def chosen_conf(tun: dict) -> dict:
    """Konfiguracja uczenia końcowego (stage_d.train_all): parametry A, K, cel K i nadpisania konfiguracji detektora."""
    k_params, k_cel = lgbm_tuning.split_params("K", tun["K"]["wybrana"]["parametry"])
    return {"A": dict(tun["A"]["wybrana"]["parametry"]), "K": k_params, "K_cel": k_cel, "B": dict(tun["B"]["wybrana_konfiguracja"])}


def log_tuning_mlflow(B: dict, tdir: Path, tun: dict, log=print) -> int:
    """Próby strojenia w MLflow (eksperyment etap-E, nazwa E/strojenie-<model>/proba-<n>); raz na katalog strojenia."""
    os.environ.setdefault("MLFLOW_TRACKING_URI", f"file:{ROOT / 'mlruns'}")
    os.environ["MLFLOW_ALLOW_FILE_STORE"] = "true"
    os.environ.setdefault("MLFLOW_DISABLE_AGENT_HINT", "1")
    import mlflow
    import optuna

    mlflow.set_experiment("etap-E")
    if mlflow.search_runs(experiment_names=["etap-E"], output_format="list", filter_string=f"tags.katalog_strojenia = '{tdir.name}'"):
        return 0
    tags = {"etap": "E", "dane_sha": B["data_sha"][:16], "kod": sd.code_version(), "osoba": B["person"], "katalog_strojenia": tdir.name}
    n = 0
    for model in MODELS:
        s = optuna.load_study(study_name=f"E-{model}", storage=f"sqlite:///{tdir / f'optuna-{model}.sqlite3'}")
        reseed = json.loads((tdir / f"dosiew-{model}.json").read_text())["wyniki"]
        for t in s.trials:
            with mlflow.start_run(run_name=f"E/strojenie-{model}/proba-{t.number}", tags=tags | {"model": model, "stan": t.state.name}):
                mlflow.log_params(dict(t.params))
                met = {"sekundy": tuning.duration(t)}
                if t.value is not None:
                    met["wartosc"] = float(t.value)
                for j, v in enumerate(t.user_attrs.get("faldy") or []):
                    met[f"fald_{j}"] = float(v)
                for r in (x for x in reseed if x["proba"] == t.number):
                    met[f"wartosc_ziarno_{r['ziarno']}"] = float(r["wartosc"])
                mlflow.log_metrics(met)
            n += 1
    log(f"  MLflow: {n} prób strojenia (eksperyment etap-E)")
    return n


def run(person: str, data_root: Path = DATA_ROOT, log=print, tune_only: bool = False) -> dict:
    t_start = time.time()
    B = sd.base(person, data_root, log)
    win = sd.windows(B, lambda: sd.load_prep(B), log)
    sett = settings(B)
    tdir = tune_dir(B, win, sett)
    log(f"  strojenie: {tdir.name}, {sett['godziny_na_model']:g} h na model, fałdy {', '.join(sett['faldy_nazwy'])}")
    tun = tune_all(B, win, tdir, sett, log)
    n_mlflow = log_tuning_mlflow(B, tdir, tun, log)
    if tune_only:
        return {"strojenie": tun, "ustawienia_strojenia": sett, "katalog_strojenia": tdir.name}
    conf = chosen_conf(tun)
    rdir = sd.run_dir(B, win, prefix="etap-e", conf=conf)
    t1 = time.time()
    st = sd.train_all(B, win, rdir, log, conf=conf, stopped_epochs=sett["epoki"])
    st["czas_min"] = (time.time() - t1) / 60
    (rdir / "uczenie.json").write_text(json.dumps(st, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    S = sc.setup(person, data_root, log)
    assert np.array_equal(S["ds"]["t"].to_numpy(), B["ds"]["t"].to_numpy())
    res = sd.evaluate(B, S, rdir, st, B["pdir"] / "oof" / "etap-e", log=log, t_start=t1, t_train=time.time() - t1, conf=conf, stage="E")
    return res | {"strojenie": tun, "ustawienia_strojenia": sett, "katalog_strojenia": tdir.name, "mlflow_proby": n_mlflow,
                  "czas_calosci_min": (time.time() - t_start) / 60}  # fmt: skip


def _params_text(model: str, p: dict) -> str:
    keys = {"A": ("num_leaves", "min_data_in_leaf", "learning_rate", "feature_fraction", "lambda_l2", "min_gain_to_split"),
            "B": ("c", "drop", "lr", "wd", "p", "w", "noise_mgdl", "hide_p")}.get(model, ("cel", "num_leaves", "min_data_in_leaf", "learning_rate",
                                                                                     "feature_fraction", "lambda_l2", "min_gain_to_split"))  # fmt: skip
    out = []
    for k in keys:
        v = p.get(k)
        out.append(f"{k} {v}" if isinstance(v, (int, str)) else f"{k} {v:.3g}")
    return ", ".join(out)


def tuning_lines(res: dict) -> list[str]:
    tun, sett = res["strojenie"], res["ustawienia_strojenia"]
    w = ["## Strojenie (fałdy strojenia, walidacja wewnętrzna)\n"]
    w.append(f"Budżet {sett['godziny_na_model']:g} h na model (decyzja właściciela), najwyżej {sett['proby']} prób, {fnum(100 * sett['udzial_prob'], 0)}% "
             f"budżetu na próby, reszta na dosiew najlepszych (najwyżej {sett['najlepsze']}) ziarnami {', '.join(map(str, sett['dodatkowe_ziarna']))}; "
             f"wspólne ziarno prób {sett['ziarno']}; przerywanie po pierwszym fałdzie poniżej mediany (od 6. próby); fałdy {', '.join(sett['faldy_nazwy'])}; "
             "pierwsza próba = ustawienia startowe z etapu D; wybór: średnia po ziarnach pogorszona o odchylenie między ziarnami.\n")  # fmt: skip
    rows = []
    for m in MODELS:
        t = tun[m]
        ch = t["wybrana"]
        rows.append([NAMES[m], MEASURE[m], t["proby"], t["ukonczone"], t["przerwane"], t["k_dosiew"], fnum(t["czas_prob_s"] / 60, 0),
                     fnum(t["czas_dosiewu_s"] / 60, 0), fnum(t["start"], 4), fnum(ch["srednia"], 4) if ch else "–",
                     fnum(ch["odchylenie"], 4) if ch and ch["odchylenie"] is not None else "–"])  # fmt: skip
    w.append(md_table(["model", "miara", "próby", "ukończone", "przerwane", "dosiane", "próby (min)", "dosiew (min)", "start (ziarno 0)", "wybrana: średnia",
                       "odchylenie"], rows))  # fmt: skip
    for m in MODELS:
        t = tun[m]
        w.append(f"### {NAMES[m]}: 10 najlepszych prób\n")
        seeds = [str(sett["ziarno"])] + [str(x) for x in sett["dodatkowe_ziarna"]]
        rows = []
        for r in t["najlepsze"][:10]:
            vals = [fnum(r["wartosci"].get(sd_), 4) if sd_ in r["wartosci"] else "–" for sd_ in seeds]
            mark = " (wybrana)" if t["wybrana"] and r["proba"] == t["wybrana"]["proba"] else ""
            rows.append([f"{r['miejsce']}{mark}", r["proba"], *vals, fnum(r["srednia"], 4), fnum(r["odchylenie"], 4) if r["odchylenie"] is not None else "–",
                         _params_text(m, r["parametry"])])  # fmt: skip
        w.append(md_table(["miejsce", "próba", *[f"ziarno {x}" for x in seeds], "średnia", "odchylenie", "parametry"], rows))
    b = tun["B"]
    if b.get("parametry_modelu_wybranej"):
        w.append(f"Wybrana sieć: {fnum(b['parametry_modelu_wybranej'])} parametrów, dylatacje {'-'.join(map(str, b['staly']['dil']))}.\n")
    return w


def write(res: dict, pdir: Path) -> Path:
    wdir = pdir / "wyniki"
    wdir.mkdir(exist_ok=True)
    (wdir / "etap-e.json").write_text(json.dumps(res, ensure_ascii=False, indent=1, default=float) + "\n", encoding="utf-8")
    w = [f"# Etap E: strojenie i wybrane konfiguracje ({res['osoba']})\n"] + tuning_lines(res)
    w += ["## Wybrane konfiguracje: 5 ziaren na wszystkich fałdach\n"] + sd.report_lines(res, "Konfiguracje wybrane w strojeniu")
    (wdir / "etap-e.md").write_text("\n".join(w) + "\n", encoding="utf-8")
    return wdir / "etap-e.md"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--osoba", required=True)
    ap.add_argument("--dane", type=Path, default=DATA_ROOT)
    ap.add_argument("--tylko-strojenie", action="store_true", help="tylko strojenie (wznawialne), bez uczenia końcowego i oceny")
    args = ap.parse_args(argv)
    res = run(args.osoba, args.dane, tune_only=args.tylko_strojenie)
    if args.tylko_strojenie:
        t = res["strojenie"]
        print("Strojenie gotowe: " + "; ".join(f"{m} {t[m]['proby']} prób, dosiew {t[m]['k_dosiew']}" for m in MODELS))
        return 0
    path = write(res, args.dane / args.osoba)
    print(f"Gotowe: {path} ({res['czas_calosci_min']:.0f} min)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
