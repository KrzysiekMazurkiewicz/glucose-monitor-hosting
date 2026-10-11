"""Etap D (TRENING.md 7): modele bazowe z ustawieniami startowymi. A: LightGBM, kwantyle zmiany cukru za 30 i 60 min
(6.1), alarm `cgm_t + 50·P10_30 < θ`; B: detektor TCN (6.2) na oknach `window_at(t)`, uczony na GPU Maca (MPS) w osobnym
procesie (ghml/models/tcn_run.py); K: klasyfikator odniesienia LightGBM na `y_z1` (6.1). Okresy jak w torze 1: fałd
wewnętrzny 2025-10 i 10 fałdów; ziarna i liczba wątków z konfiguracji (`uczenie`).

Wersje (TRENING.md 5.2): zatrzymana (uczenie bez walidacji wewnętrznej, czyli bez ostatnich 21 dni z danymi przed fałdem,
z 1 dniem przerwy; najlepsza epoka z 40 albo wczesne zatrzymanie po 200 drzewach bez poprawy na tej walidacji) i douczona
(całe okno uczenia; E* epok / N* drzew = mediana najlepszych wersji zatrzymanej na fałdach strojenia po ziarnach). Mapa
Platta (5.3) dla B i K: wersja zatrzymana na swojej walidacji wewnętrznej; wersja douczona tę walidację widziała, więc jej
mapa pochodzi z modelu pomocniczego z tym samym przepisem (E* epok / N* drzew) uczonego bez walidacji wewnętrznej, dla
którego walidacja jest poza próbą. Zespół: średnia z ziaren (A: kwantyli, B: logitów, K: prawdopodobieństw), mapa Platta
zespołu na jego walidacji. Wyniki B i K tylko przy świeżym odczycie CGM (jak A i B3-ULS).

`--pomiar`: 1 fałd strojenia (2026-09), ziarno 0, wersja zatrzymana A, K i B; przewidywany czas całego etapu z liczby
wierszy uczenia; STOP, gdy przekracza 6 h.

Ocena (nic nie jest wybierane na miesiącach oceny): PR-AUC wyniku alarmowego względem `y_h1 ∨ y_h2` na wierszach
`wiersz_treningowy_75` (TRENING.md 6), MAE prognozy 30 i 60 min, liczba włączeń na dobę przy progu dającym 1 wyraźnie
fałszywy na dobę w miesiącu (5.4), szybka symulacja alarmów przy progu wariantu 1 jak w etapie C (0,75 budżetu, minimum
30/60 dni, histereza; po etapie D według TRENING.md 5.4 i PLAN 13.19: koszt do budżetu z wyraźnie fałszywych powiadomień,
próg szukany od strony ostrożnej, polityka z alarmem włączonym dłużej niż 25% czasu w fałdzie nieważna), z rozrzutem
ziaren; przedziały: bootstrap blokami dób (południe–południe), 1000 losowań.

Zapis: OOF w ml/data/<osoba>/oof/etap-d/, wyniki w ml/data/<osoba>/wyniki/etap-d.{json,md} (albo etap-d-pomiar.json),
przebiegi w MLflow (ml/mlruns, eksperyment „etap-D”). Wyniki uczenia każdego zadania (okres, ziarno, wersja) leżą
w ml/data/<osoba>/cache/etap-d-<klucz>/, więc przerwany przebieg wznawia się od następnego zadania.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd

from ghml import asof
from ghml import evaluate as ev
from ghml import normalize as nz
from ghml import stage_c as sc
from ghml import track1 as t1
from ghml.build import policy_from, prepare
from ghml.export import DATA_ROOT
from ghml.inventory import fnum, fpct, md_table
from ghml.models import forecast, platt, tcn_run
from ghml.splits import Split, load_config

ROOT = Path(__file__).resolve().parents[1]
MIN = 60_000
MEASURE_FOLD = "2026-09"
LIMIT_H = 6.0
STOPPED_EPOCHS = 40  # TRENING.md 5.2: TCN uczony do 40 epok, zapis epoki o najniższej stracie walidacyjnej
MODES = ("zatrzymana", "douczona")
H_LABELS = ("y_h0", "y_h1", "y_h2", "y_h3", "y_brak")
A_HEADS = tuple(h for h, _t, _m in forecast.heads(False))
ALL_HEADS = tuple(h for h, _t, _m in forecast.heads())
N_BOOT = 1000
GROUPS = ("czyste", "strojenia", "wszystkie")
MODEL_NAMES = {"A": "A: prognoza LightGBM (P10, 30 min)", "B": "B: detektor TCN", "K": "K: klasyfikator LightGBM (y_z1, odniesienie)",
               "b3_uls": "B3-ULS (P_darmowa)"}  # fmt: skip


# --- dane i okresy --------------------------------------------------------------------------------------------------

def file_sha(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def code_version() -> str:
    def git(*a):
        return subprocess.run(["git", *a], cwd=ROOT, capture_output=True, text=True).stdout.strip()

    return git("rev-parse", "--short", "HEAD") + ("+zmiany" if git("status", "--porcelain", "--", "ghml", "config") else "")


def labels(ds: pd.DataFrame) -> dict[str, np.ndarray]:
    """Cele i maski wierszy z TRENING.md 3: d30 na `wiersz_treningowy_45`, d60 i softmax na `wiersz_treningowy_75`."""
    y30, y60 = ds["y_d30"].to_numpy(float), ds["y_d60"].to_numpy(float)
    m45, m75 = ds["wiersz_treningowy_45"].to_numpy(bool), ds["wiersz_treningowy_75"].to_numpy(bool)
    oh = ds[list(H_LABELS)].to_numpy(np.int64)
    valid = oh.sum(axis=1) == 1
    mr = np.stack([m45 & np.isfinite(y30), m75 & np.isfinite(y60)], axis=1)
    mc = m75 & valid
    return {"Yr": np.nan_to_num(np.stack([y30, y60], axis=1)).astype(np.float32), "Mr": mr.astype(np.float32),
            "Yc": np.where(valid, oh.argmax(axis=1), len(H_LABELS) - 1).astype(np.int64), "Mc": mc.astype(np.float32), "ok": mr.any(axis=1) | mc,
            "y_low": (oh[:, 1] == 1) | (oh[:, 2] == 1), "m45": m45, "m75": m75, "y30": y30, "y60": y60,
            "y_z1": ds["y_z1"].to_numpy(float), "jedna_klasa_poza_wt75": int((m75 & ~valid).sum())}  # fmt: skip


def period_masks(split: Split, ds: pd.DataFrame, per: list) -> dict[str, np.ndarray]:
    """(okres × wiersze): `train` (wersja zatrzymana), `val` (walidacja wewnętrzna), `full` (całe okno uczenia, wersja
    douczona), `pred` (miesiące przewidywania okresu). Uczenie kończy się dzień przed miesiącem oceny, więc etykiety (do 75 min
    naprzód) nie sięgają miesiąca oceny."""
    t = ds["t"].to_numpy(dtype="int64")
    dev = (ds["czesc"] == "rozwojowe").to_numpy()
    tr, va = t1.inner_masks(split, ds, per)
    full = np.array([(t < train_end) & dev for _n, train_end, _p0, _p1 in per])
    pred = np.array([(t >= p0) & (t < p1) for _n, _e, p0, p1 in per])
    for i, (_n, _e, p0, _p1) in enumerate(per):
        assert not (full[i] & pred[i]).any() and not (tr[i] & va[i]).any(), "uczenie nakłada się na ocenę albo walidację"
        assert (tr[i] <= full[i]).all() and (va[i] <= full[i]).all()
        assert not full[i].any() or t[full[i]].max() + 75 * MIN < p0, "etykiety uczenia sięgają miesiąca oceny"
    return {"train": tr, "val": va, "full": full, "pred": pred}


def base(person: str, data_root: Path, log=print) -> dict:
    cfg = load_config(person)
    split = Split.from_config(cfg)
    pdir = data_root / person
    ds = pd.read_parquet(pdir / "dataset-v2.parquet")
    assert (ds["t"] <= split.data_end_ms).all() and set(ds["czesc"]) <= {"rozwojowe", ""}, "w zbiorze są dane potwierdzenia"
    per = t1.periods(split)
    names = [p[0] for p in per]
    u = cfg["uczenie"]
    lab = labels(ds)
    assert lab["jedna_klasa_poza_wt75"] == 0, "wiersz treningowy 75 bez dokładnie jednej klasy y_h*"
    ds["y_h12"] = lab["y_low"].astype(float)  # cel K w wariancie y_h1 ∨ y_h2 (etap E), uczony na `wiersz_treningowy_75`
    return {"person": person, "cfg": cfg, "split": split, "pdir": pdir, "ds": ds, "per": per, "names": names,
            "masks": period_masks(split, ds, per), "lab": lab, "X": ds[list(forecast.FEATURES)].to_numpy(np.float32),
            "seeds": [int(s) for s in u["ziarna"]], "threads": int(u["watki"]),
            "tuning": [names.index(f) for f in cfg["podzial"]["faldy_strojenia"]], "data_sha": file_sha(pdir / "dataset-v2.parquet"),
            "scale": {k: tuple(v) for k, v in cfg["skalowanie_tcn"].items()}}  # fmt: skip


def load_prep(B: dict):
    dev_end = B["split"].data_end_ms
    raw = {c: [d for d in nz.iter_raw(B["pdir"] / "raw" / f"{c}.jsonl") if (nz.event_time_ms(d, c) or 0) <= dev_end]
           for c in ("entries", "treatments", "devicestatus")}  # fmt: skip
    return prepare(raw["entries"], raw["treatments"], raw["devicestatus"], policy_from(json.loads((B["pdir"] / "known_at.json").read_text())))


def windows(B: dict, prep_fn, log=print) -> Path:
    """Okna `window_at(t)` dla wszystkich chwil siatki jako jeden tensor float32 (TRENING.md 6.2), liczone raz i zapisane
    w ml/data/<osoba>/cache/ pod kluczem ze skrótu zbioru, kodu okna i skalowania."""
    t = B["ds"]["t"].to_numpy(dtype="int64")
    src = b"".join(Path(m.__file__).read_bytes() for m in (asof, nz))
    key = hashlib.sha256(B["data_sha"].encode() + src + json.dumps(B["scale"], sort_keys=True).encode() + t.tobytes()).hexdigest()[:16]
    path = B["pdir"] / "cache" / f"okna-{key}.npy"
    if path.exists():
        return path
    t0 = time.time()
    prep = prep_fn()
    W = np.empty((t.size, asof.WINDOW_STEPS, len(asof.WINDOW_CHANNELS)), dtype=np.float32)
    for i, now in enumerate(t.tolist()):
        W[i] = asof.window_at(now, prep.cgm_view, prep.loop_view, prep.tr_view, B["scale"])
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp.npy")
    np.save(tmp, W)
    tmp.rename(path)
    log(f"  okna TCN: {W.shape}, {time.time() - t0:.0f} s")
    return path


def run_dir(B: dict, win_path: Path, prefix: str = "etap-d", conf: dict | None = None) -> Path:
    """Katalog wyników uczenia: klucz ze skrótu zbioru, okien, masek okresów, ziaren, kodu modeli i konfiguracji `conf`
    (etap E). Zmiana kodu modeli daje nowy klucz; ocenę gotowego uczenia daje `--katalog`."""
    mdir = Path(forecast.__file__).parent
    src = b"".join((mdir / f).read_bytes() for f in ("forecast.py", "detector.py", "tcn_run.py", "platt.py"))
    m = B["masks"]
    cf = b"" if conf is None else json.dumps(conf, sort_keys=True, default=list).encode()
    key = hashlib.sha256(B["data_sha"].encode() + win_path.name.encode() + src + json.dumps([B["seeds"], B["threads"], tcn_run.DEVICE]).encode()
                         + b"".join(np.ascontiguousarray(m[k]).tobytes() for k in ("train", "val", "full", "pred")) + cf).hexdigest()[:12]  # fmt: skip
    return B["pdir"] / "cache" / f"{prefix}-{key}"


def task_path(d: Path, mode: str, name: str, seed: int) -> Path:
    return d / f"{mode}-{name}-{seed}.npz"


# --- uczenie --------------------------------------------------------------------------------------------------------

def k_target(conf: dict | None) -> tuple[str, str]:
    """(kolumna celu, maska wierszy) K: `y_z1` na `wiersz_treningowy_45` albo (etap E) `y_h12` = y_h1 ∨ y_h2 na `_75`."""
    return ("y_h12", "wiersz_treningowy_75") if (conf or {}).get("K_cel") == "y_h12" else forecast.CLASSIFIER[1:]


def lgbm_tasks(B: dict, tasks: list[tuple[int, int, str]], out: Path, nstar: dict | None = None, log=print, conf: dict | None = None) -> None:
    """A i K na procesorze, zadania (okres, ziarno, wersja); `pomocnicza` tylko dla K (mapa Platta douczonej). `conf`
    (etap E): parametry LightGBM `A` (wszystkie wyjścia A) i `K`, cel K `K_cel`."""
    out.mkdir(parents=True, exist_ok=True)
    ds, X, M = B["ds"], B["X"], B["masks"]
    conf = conf or {}
    for i, seed, mode in tasks:
        path = task_path(out, mode, B["names"][i], seed)
        if path.exists():
            continue
        pm = np.flatnonzero(M["pred"][i])
        res: dict = {"pred_idx": pm, "threads": B["threads"]}
        pred = np.full((pm.size, len(ALL_HEADS)), np.nan, dtype=np.float32)
        for j, (head, target, mask) in enumerate(forecast.heads()):
            if mode == "pomocnicza" and head != forecast.CLASSIFIER[0]:
                continue
            is_k = head == forecast.CLASSIFIER[0]
            if is_k:
                target, mask = k_target(conf)
            ov = conf.get("K" if is_k else "A")
            y = ds[target].to_numpy(float)
            ok = ds[mask].to_numpy(bool) & np.isfinite(y)
            va = np.flatnonzero(M["val"][i] & ok)
            if mode == "zatrzymana":
                m, best, secs = forecast.fit_stopped(X, y, np.flatnonzero(M["train"][i] & ok), va, head, seed, B["threads"], ov)
                res[f"best_{head}"], rows = best, int((M["train"][i] & ok).sum())
                pred[:, j] = forecast.predict(m, X, pm, best)
                if head == forecast.CLASSIFIER[0]:
                    res["val_idx"], res["val_pred"] = va, forecast.predict(m, X, va, best)
            else:
                rows_m = M["full"][i] if mode == "douczona" else M["train"][i]
                m, secs = forecast.fit_rounds(X, y, np.flatnonzero(rows_m & ok), head, seed, B["threads"], nstar[head], ov)
                rows = int((rows_m & ok).sum())
                if mode == "douczona":
                    pred[:, j] = forecast.predict(m, X, pm)
                else:
                    res["val_idx"], res["val_pred"] = va, forecast.predict(m, X, va)
            res[f"sec_{head}"], res[f"n_{head}"] = secs, rows
        res["pred"] = pred
        tmp = path.with_suffix(".tmp.npz")
        np.savez(tmp, **res)
        tmp.rename(path)
        secs_all = sum(float(res[k]) for k in res if k.startswith("sec_"))
        trees = ", ".join(f"{h} {int(res['best_' + h])}" for h in ALL_HEADS) if mode == "zatrzymana" else ""
        log(f"    LightGBM {mode} {B['names'][i]} ziarno {seed}: {secs_all:.0f} s" + (f" (drzewa: {trees})" if trees else ""))


def detector_inputs(B: dict) -> dict:
    lab, M = B["lab"], B["masks"]
    ok = lab["ok"]
    return {"Yr": lab["Yr"], "Mr": lab["Mr"], "Yc": lab["Yc"], "Mc": lab["Mc"], "train_masks": M["train"] & ok, "val_masks": M["val"] & ok,
            "full_masks": M["full"] & ok, "pred_masks": M["pred"]}  # fmt: skip


def detector_start(B: dict, win_path: Path, tasks: list[dict], out: Path, workdir: Path, cfg: dict | None = None):
    """Zadania detektora w osobnym procesie; `cfg` (etap E) zastępuje część konfiguracji detector.CFG."""
    extra = {"zadania": tasks, "okna": str(win_path), "wyjscie": str(out), "watki": B["threads"], "skala_cgm": B["scale"]["cgm"][1]}
    if cfg:
        extra["konfiguracja"] = {k: list(v) if isinstance(v, tuple) else v for k, v in cfg.items()}
    return tcn_run.start("detektor", detector_inputs(B), B["per"], workdir, extra=extra)


def stars(B: dict, rdir: Path) -> dict:
    """E* i N* (TRENING.md 5.2): mediana najlepszej epoki / liczby drzew wersji zatrzymanej na fałdach strojenia po ziarnach."""
    names = B["names"]
    out: dict = {"N": {}, "E": None, "najlepsze_drzewa": {}, "najlepsze_epoki": []}
    for h in ALL_HEADS:
        v = [int(np.load(task_path(rdir / "A", "zatrzymana", names[i], s))[f"best_{h}"]) for i in B["tuning"] for s in B["seeds"]]
        out["najlepsze_drzewa"][h] = v
        out["N"][h] = int(np.floor(np.median(v) + 0.5))
    e = [int(np.load(task_path(rdir / "B", "zatrzymana", names[i], s))["best_epoch"]) for i in B["tuning"] for s in B["seeds"]]
    out["najlepsze_epoki"], out["E"] = e, int(np.floor(np.median(e) + 0.5))
    return out


def train_all(B: dict, win_path: Path, rdir: Path, log=print, conf: dict | None = None, stopped_epochs: int = STOPPED_EPOCHS) -> dict:
    """Faza 1: wersje zatrzymane (B na MPS w tle, A i K na procesorze). Faza 2: E*, N*, potem douczone i pomocnicze.
    `conf` (etap E): parametry A i K, cel K, konfiguracja B (`B`); `stopped_epochs`: najwyżej tyle epok wersji zatrzymanej."""
    idx = range(len(B["names"]))
    t0 = time.time()
    cfg_b = (conf or {}).get("B")
    proc = detector_start(B, win_path, [{"okres": i, "ziarno": s, "tryb": "zatrzymana", "epoki": stopped_epochs} for i in idx for s in B["seeds"]],
                          rdir / "B", rdir / "praca-1", cfg_b)  # fmt: skip
    lgbm_tasks(B, [(i, s, "zatrzymana") for i in idx for s in B["seeds"]], rdir / "A", log=log, conf=conf)
    tcn_run.finish(proc, rdir / "praca-1", "detektor")
    t1_ = time.time()
    st = stars(B, rdir)
    log(f"  faza 1 (zatrzymane): {(t1_ - t0) / 60:.0f} min; E* = {st['E']}, N* = {st['N']}")
    tasks_b = [{"okres": i, "ziarno": s, "tryb": m, "epoki": st["E"]} for m in ("douczona", "pomocnicza") for i in idx for s in B["seeds"]]
    proc = detector_start(B, win_path, tasks_b, rdir / "B", rdir / "praca-2", cfg_b)
    lgbm_tasks(B, [(i, s, m) for m in ("douczona", "pomocnicza") for i in idx for s in B["seeds"]], rdir / "A", nstar=st["N"], log=log, conf=conf)
    tcn_run.finish(proc, rdir / "praca-2", "detektor")
    log(f"  faza 2 (douczone i pomocnicze): {(time.time() - t1_) / 60:.0f} min")
    return st | {"czas_fazy_min": [(t1_ - t0) / 60, (time.time() - t1_) / 60]}


# --- wyniki poza próbą i mapa Platta ---------------------------------------------------------------------------------

def softmax(z: np.ndarray) -> np.ndarray:
    z = z - z.max(axis=-1, keepdims=True)
    e = np.exp(z)
    return e / e.sum(axis=-1, keepdims=True)


def detector_scores(logits: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """s = p(h1)+p(h2) do progu, s_on = p(h0)+p(h1)+p(h2) do utrzymania alarmu (TRENING.md 3)."""
    p = softmax(logits)
    return p[..., 1] + p[..., 2], p[..., 0] + p[..., 1] + p[..., 2]


def assemble(B: dict, rdir: Path, mode: str, conf: dict | None = None) -> dict:
    """OOF wersji `mode` po ziarnach i zespół, z mapami Platta dla B i K (douczona: mapa z modelu pomocniczego); mapa K
    na celu, na którym K się uczył (`k_target`)."""
    names, seeds, M, lab = B["names"], B["seeds"], B["masks"], B["lab"]
    k_y = lab["y_low"].astype(float) if k_target(conf)[0] == "y_h12" else lab["y_z1"]
    n, S = len(B["ds"]), len(seeds)
    A = np.full((S, n, len(A_HEADS)), np.nan)
    K = np.full((S, n), np.nan)
    L = np.full((S, n, len(H_LABELS)), np.nan)
    R = np.full((S, n, 2), np.nan)
    Kc, Bs, Bon = np.full((S + 1, n), np.nan), np.full((S + 1, n), np.nan), np.full((S + 1, n), np.nan)  # wiersz S = zespół
    maps: dict = {"K": {}, "B": {}}
    pmode = "zatrzymana" if mode == "zatrzymana" else "pomocnicza"
    for i, name in enumerate(names):
        pm = np.flatnonzero(M["pred"][i])
        kv, bv = [], []
        for si, s in enumerate(seeds):
            a = np.load(task_path(rdir / "A", mode, name, s))
            b = np.load(task_path(rdir / "B", mode, name, s))
            assert np.array_equal(a["pred_idx"], pm) and np.array_equal(b["pred_idx"], pm)
            A[si, pm], K[si, pm] = a["pred"][:, :len(A_HEADS)], a["pred"][:, len(A_HEADS)]
            L[si, pm], R[si, pm] = b["pred"][:, :len(H_LABELS)], b["pred"][:, len(H_LABELS):]
            ka, kb_ = np.load(task_path(rdir / "A", pmode, name, s)), np.load(task_path(rdir / "B", pmode, name, s))
            kv.append((ka["val_idx"], ka["val_pred"].astype(float)))
            bv.append((kb_["val_idx"], kb_["val_pred"][:, :len(H_LABELS)].astype(float)))
        # mapy Platta: każde ziarno osobno i zespół (średnia wyjść z ziaren na tej samej walidacji)
        for si in range(S + 1):
            if si < S:
                (ki, kp), (bi, bl) = kv[si], bv[si]
                k_out, l_out = K[si, pm], L[si, pm]
            else:
                ki, bi = kv[0][0], bv[0][0]
                assert all(np.array_equal(x[0], ki) for x in kv) and all(np.array_equal(x[0], bi) for x in bv)
                kp, bl = np.mean([x[1] for x in kv], axis=0), np.mean([x[1] for x in bv], axis=0)
                k_out, l_out = K[:, pm].mean(axis=0), L[:, pm].mean(axis=0)
            ka_, kb2 = platt.fit(kp, k_y[ki])
            Kc[si, pm] = platt.apply(k_out, ka_, kb2)
            use = lab["Mc"][bi] > 0
            s_val, _ = detector_scores(bl[use])
            ba, bb = platt.fit(s_val, lab["y_low"][bi][use])
            s_raw, son_raw = detector_scores(l_out)
            Bs[si, pm], Bon[si, pm] = platt.apply(s_raw, ba, bb), platt.apply(son_raw, ba, bb)
            key = "zespol" if si == S else str(seeds[si])
            maps["K"].setdefault(name, {})[key] = (ka_, kb2)
            maps["B"].setdefault(name, {})[key] = (ba, bb)
    cgm = B["ds"]["cgm"].to_numpy(float)
    fresh = np.isfinite(cgm)
    for arr in (Kc, Bs, Bon):
        arr[:, ~fresh] = np.nan
    a_score = -(cgm[None, :] + 50.0 * np.concatenate([A[:, :, 0], A[:, :, 0].mean(axis=0, keepdims=True)]))
    return {"A": A, "A_ens": A.mean(axis=0), "R": R, "R_ens": R.mean(axis=0), "K_raw": K, "L": L,
            "wynik": {"A": a_score, "B": Bs, "K": Kc}, "utrzymanie": {"B": Bon}, "platt": maps}  # fmt: skip


def write_oof(B: dict, res: dict, mode: str, out: Path) -> list[Path]:
    """Wyniki poza próbą (TRENING.md 5.3: B i K już po mapie Platta) dla wierszy miesięcy przewidywania."""
    out.mkdir(parents=True, exist_ok=True)
    rows = B["masks"]["pred"].any(axis=0)
    okres = np.full(len(B["ds"]), "", dtype=object)
    for i, name in enumerate(B["names"]):
        okres[B["masks"]["pred"][i]] = name
    base_cols = {"t": B["ds"]["t"].to_numpy(dtype="int64")[rows], "okres": okres[rows]}
    S = len(B["seeds"])
    a = dict(base_cols)
    for j, h in enumerate(A_HEADS):
        a[h] = res["A_ens"][rows, j].astype(np.float32)
        for si, s in enumerate(B["seeds"]):
            a[f"{h}_z{s}"] = res["A"][si, rows, j].astype(np.float32)
    a["wynik"] = res["wynik"]["A"][S, rows].astype(np.float32)
    b = dict(base_cols)
    b["s"], b["s_on"] = res["wynik"]["B"][S, rows].astype(np.float32), res["utrzymanie"]["B"][S, rows].astype(np.float32)
    lens = res["L"].mean(axis=0)
    for j, h in enumerate(H_LABELS):
        b[f"logit_{h[2:]}"] = lens[rows, j].astype(np.float32)
    b["d30"], b["d60"] = res["R_ens"][rows, 0].astype(np.float32), res["R_ens"][rows, 1].astype(np.float32)
    for si, s in enumerate(B["seeds"]):
        b[f"s_z{s}"], b[f"s_on_z{s}"] = res["wynik"]["B"][si, rows].astype(np.float32), res["utrzymanie"]["B"][si, rows].astype(np.float32)
        b[f"d30_z{s}"], b[f"d60_z{s}"] = res["R"][si, rows, 0].astype(np.float32), res["R"][si, rows, 1].astype(np.float32)
    k = dict(base_cols)
    k["p"] = res["wynik"]["K"][S, rows].astype(np.float32)
    k["p_surowe"] = res["K_raw"].mean(axis=0)[rows].astype(np.float32)
    for si, s in enumerate(B["seeds"]):
        k[f"p_z{s}"] = res["wynik"]["K"][si, rows].astype(np.float32)
    paths = []
    for model, cols in (("A", a), ("B", b), ("K", k)):
        p = out / f"{model}-{mode}.parquet"
        pd.DataFrame(cols).to_parquet(p, index=False)
        paths.append(p)
    return paths


# --- miary gęste -----------------------------------------------------------------------------------------------------

def weighted_ap(score: np.ndarray, y: np.ndarray, wb: np.ndarray, inv: np.ndarray) -> np.ndarray:
    """Średnia precyzja (jak sklearn `average_precision_score`: schodkowo, bez interpolacji, remisy jako jeden próg) dla
    każdego wiersza wag bloków `wb` (losowania × bloki); `inv`: blok każdego przykładu. Brak wyniku = najniższy wynik."""
    sc_ = np.where(np.isfinite(score), score, (np.nanmin(score) if np.isfinite(score).any() else 0.0) - 1.0)
    o = np.argsort(-sc_, kind="stable")
    s, yy, bi = sc_[o], y[o].astype(float), inv[o]
    last = np.r_[np.flatnonzero(np.diff(s) != 0), s.size - 1]  # ostatni przykład każdego progu
    out = np.empty(wb.shape[0])
    for a in range(0, wb.shape[0], 50):
        ww = wb[a:a + 50][:, bi]
        tp, fp = np.cumsum(ww * yy, axis=1)[:, last], np.cumsum(ww * (1 - yy), axis=1)[:, last]
        with np.errstate(invalid="ignore", divide="ignore"):
            prec = tp / (tp + fp)
            rec = tp / tp[:, -1:]
        drec = np.diff(np.concatenate([np.zeros((rec.shape[0], 1)), rec], axis=1), axis=1)
        out[a:a + 50] = np.nansum(drec * np.nan_to_num(prec), axis=1)
    return out


def blocks(t: np.ndarray, rows: np.ndarray, n_boot: int = N_BOOT, seed: int = t1.SEED) -> tuple[np.ndarray, np.ndarray]:
    """Wagi bloków dób (południe–południe) w losowaniach (wiersz 0: próba oryginalna) i blok każdego wiersza."""
    from ghml import curves as cv

    _, inv = np.unique(ev.noon_block(t[rows]), return_inverse=True)
    return cv.weights(int(inv.max()) + 1 if inv.size else 0, n_boot, seed), inv


def ci_of(v: np.ndarray) -> dict:
    lo, hi = np.nanquantile(v[1:], [0.025, 0.975]) if np.isfinite(v[1:]).any() else (np.nan, np.nan)
    return {"est": float(v[0]), "lo": float(lo), "hi": float(hi)}


def group_rows(S: dict, group: str) -> np.ndarray:
    folds = [f for f in S["folds"] if group == "wszystkie" or S["levels"][f] == group]
    return np.isin(S["month"], folds)


def dense_metrics(B: dict, S: dict, res: dict, b3: np.ndarray) -> dict:
    """PR-AUC (y_h1 ∨ y_h2, wiersze `wiersz_treningowy_75`, te same dla wszystkich modeli), MAE 30/60 min (mg/dL)
    i pokrycie P10–P90 na grupach fałdów."""
    lab, t = B["lab"], B["ds"]["t"].to_numpy(dtype="int64")
    S_ = len(B["seeds"])
    one = None
    out: dict = {}
    for g in GROUPS:
        gm = group_rows(S, g)
        o: dict = {"pr_auc": {}, "mae": {}, "pokrycie_p10_p90": {}}
        rows = np.flatnonzero(gm & lab["m75"])
        wb, inv = blocks(t, rows)
        one = wb[:1]
        for model, sc_all in (("A", res["wynik"]["A"]), ("B", res["wynik"]["B"]), ("K", res["wynik"]["K"]), ("b3_uls", None)):
            ens = b3 if sc_all is None else sc_all[S_]
            v = weighted_ap(ens[rows], lab["y_low"][rows], wb, inv)
            seeds = [] if sc_all is None else [float(weighted_ap(sc_all[si][rows], lab["y_low"][rows], one, inv)[0]) for si in range(S_)]
            o["pr_auc"][model] = ci_of(v) | {"ziarna": seeds, "wiersze": int(rows.size), "dodatnie": int(lab["y_low"][rows].sum()),
                                             "bez_wyniku": int((~np.isfinite(ens[rows])).sum())}  # fmt: skip
        for h, (yk, mk, ja) in {"30": ("y30", "m45", 1), "60": ("y60", "m75", 4)}.items():
            y = lab[yk]
            hr = np.flatnonzero(gm & lab[mk] & np.isfinite(y))
            wb, inv = blocks(t, hr)
            cnt = np.bincount(inv, minlength=wb.shape[1]).astype(float)
            for model, ens, per_seed in (("A", res["A_ens"][:, ja], res["A"][:, :, ja]), ("B", res["R_ens"][:, int(h == "60")], res["R"][:, :, int(h == "60")]),
                                         ("bez_zmiany", np.zeros_like(y), None)):  # fmt: skip
                assert np.isfinite(ens[hr]).all(), "brak prognozy w wierszu oceny"
                err = 50.0 * np.abs(ens[hr] - y[hr])
                v = (wb @ np.bincount(inv, weights=err, minlength=wb.shape[1])) / (wb @ cnt)
                seeds = [] if per_seed is None else [float(50.0 * np.abs(per_seed[si, hr] - y[hr]).mean()) for si in range(S_)]
                o["mae"].setdefault(model, {})[h] = ci_of(v) | {"ziarna": seeds, "wiersze": int(hr.size)}
            lo, hi = res["A_ens"][hr, ja - 1], res["A_ens"][hr, ja + 1]
            o["pokrycie_p10_p90"][h] = float(((y[hr] >= lo) & (y[hr] <= hi)).mean())
        out[g] = o
    return out


def onsets_at_one_false(S: dict, score: np.ndarray, folds, *, kind: str, score_on=None, cand=None) -> dict:
    """Liczba włączeń w dzień na dobę przy progu dającym ≤ 1 wyraźnie fałszywy na dobę w każdym miesiącu (TRENING.md 5.4,
    miara pomocnicza; próg dobrany na miesiącu, jak krzywe, więc tylko opisowo), z kosztem i kierunkiem szukania jak w regule
    progu (`ev.COST`, `ev.SCAN`); bez progu z ≤ 1: najmniej czuły kandydat."""
    ctx, month = S["ctx"], S["month"]
    n_on = n_false = 0
    hours = 0.0
    for f in folds:
        evm = month == f
        lo, hi = np.flatnonzero(evm)[[0, -1]]
        sl = slice(lo, hi + 1)
        s = score[sl]
        c = np.sort(np.unique(cand if cand is not None else np.quantile(s[np.isfinite(s)], 1 - np.geomspace(0.5, 2e-5, 90))))
        so = None if score_on is None else score_on[sl]

        def alarm(th):
            on = np.zeros(score.size, dtype=bool)
            on[sl] = ev.alarm_mask(s, th, th, ctx.night[sl], kind=kind, score_on=so)
            return on

        (i,) = ev.scan_pick(c.size, lambda i: (ev.false_rates(ctx, alarm(c[i]), evm, ev.MAIN, ev.COST)[0] <= 1.0,), 1, ev.SCAN)
        best = alarm(c[i if i is not None else -1])
        st, en = ev.onsets(best & evm)
        cls = ctx.classify(st, ev.MAIN) if st.size else np.zeros(0, dtype=object)
        n_on += int((~ctx.night[st]).sum())
        n_false += ev.false_counts(ctx, st, en, cls, ev.COST)[0].size
        hours += (ctx.has_data & evm & ~ctx.night).sum() * ev.GRID_MS / 3_600_000
    return {"wlaczenia_na_dobe": n_on / (hours / ev.DAY_H), "falszywe_na_dobe": n_false / (hours / ev.DAY_H)}


# --- symulacja alarmów (wariant 1) -----------------------------------------------------------------------------------

def simulate(B: dict, S: dict, score: np.ndarray, model: str, score_on=None) -> dict:
    kind = "mgdl" if model in ("A", "b3_uls") else "wzgledna"
    cand = t1.FORECAST if kind == "mgdl" else None
    bud = (S["cfg"]["budzety"]["dzien_na_dobe"], S["cfg"]["budzety"]["noc_na_tydzien"])
    return t1.run_policy(S["ctx"], score, S["folds"], S["cal"], cand, ev.MAIN, S["epf"], S["epf2"], S["month"], kind=kind,
                         factor=ev.CAL_FACTOR, min_days=ev.MIN_OOF_DAYS, budgets=bud, score_on=score_on, scan=ev.SCAN, cost=ev.COST)  # fmt: skip


def policy_summary(S: dict, r: dict, ref: dict) -> dict:
    """Ostrzeżone ≥ 15 min, wyprzedzenie, koszt i różnica wyprzedzenia wobec B3-ULS na poziomach fałdów (dzień i noc)."""
    out = sc.level_summary(r, S)
    m = sc.masks(S)
    out["roznica_b3_uls"] = {k: t1.compare(r, ref, S["epf"], m[k]) for k in ("czyste", "czyste: dzień", "czyste: noc", "strojenia", "wszystkie")}
    return out


def seed_row(S: dict, r: dict, ref: dict) -> dict:
    m = sc.masks(S)["czyste"]
    clean = [f for f in S["folds"] if S["levels"][f] == "czyste"]
    c = t1.cost_on(r, clean)
    epf = S["epf"]
    night = epf["noc"].to_numpy()
    lead = r["leads"] / MIN
    d = (r["leads"][m] - ref["leads"][m]) / MIN
    return {"ostrzezone": float((lead[m] > 0).mean()), "ostrzezone_dzien": float((lead[m & ~night] > 0).mean()),
            "ostrzezone_noc": float((lead[m & night] > 0).mean()), "roznica_min": float(d.mean()),
            "falszywe_dzien_na_dobe": c["falszywe_dzien_na_dobe"], "falszywe_noc_na_tydzien": c["falszywe_noc_na_tydzien"]}  # fmt: skip


def spread(rows: list[dict]) -> dict:
    return {k: {"sd": float(np.std([r[k] for r in rows], ddof=1)), "min": float(min(r[k] for r in rows)), "max": float(max(r[k] for r in rows)),
                "wartosci": [float(r[k]) for r in rows]} for k in rows[0]}  # fmt: skip


# --- MLflow ----------------------------------------------------------------------------------------------------------

def log_mlflow(B: dict, rdir: Path, st: dict, summary: dict, log=print, conf: dict | None = None, stage: str = "D") -> int:
    """Przebieg na zadanie (nazwa etap/model-wersja/fałd/ziarno) z parametrami, skrótem danych, wersją kodu i urządzeniem,
    plus przebieg podsumowania oceny. Ponowna ocena tego samego katalogu uczenia dopisuje tylko nowe podsumowanie.
    `conf`/`stage`: etap E (parametry ze strojenia, eksperyment etap-E)."""
    os.environ.setdefault("MLFLOW_TRACKING_URI", f"file:{ROOT / 'mlruns'}")
    os.environ["MLFLOW_ALLOW_FILE_STORE"] = "true"
    os.environ.setdefault("MLFLOW_DISABLE_AGENT_HINT", "1")
    import mlflow

    conf = conf or {}
    exp = f"etap-{stage}"
    mlflow.set_experiment(exp)
    tags = {"etap": stage, "dane_sha": B["data_sha"][:16], "kod": code_version(), "osoba": B["person"], "katalog_uczenia": rdir.name}
    logged = mlflow.search_runs(experiment_names=[exp], output_format="list",
                                filter_string=f"tags.katalog_uczenia = '{rdir.name}' AND attributes.run_name LIKE '{stage}/_-%'")  # fmt: skip
    n = 0
    for mode in ("zatrzymana", "douczona", "pomocnicza") if not logged else ():
        for i, name in enumerate(B["names"]):
            for s in B["seeds"]:
                a = np.load(task_path(rdir / "A", mode, name, s))
                b = np.load(task_path(rdir / "B", mode, name, s))
                lgb_heads = [h for h in ALL_HEADS if f"sec_{h}" in a.files]
                groups = [("A", [h for h in lgb_heads if h in A_HEADS]), ("K", [h for h in lgb_heads if h not in A_HEADS])]
                for model, hs in groups:
                    if not hs:
                        continue
                    with mlflow.start_run(run_name=f"{stage}/{model}-{mode}/{name}/{s}", tags=tags | {"urzadzenie": "cpu"}):
                        mlflow.log_params({"model": model, "wersja": mode, "okres": name, "ziarno": s, "watki": int(a["threads"]),
                                           **{f"lgb_{k}": v for k, v in dict(forecast.BASE, **(conf.get(model) or {})).items()},
                                           **({"cel": k_target(conf)[0]} if model == "K" else {}),
                                           "monotonicznosc": json.dumps(forecast.MONOTONE if model == "K" else {}),  # cel kwantylowy: bez
                                           "wyjscia": ",".join(hs), **({"N_gwiazdka": json.dumps({h: st["N"][h] for h in hs})} if mode != "zatrzymana" else {})})  # fmt: skip
                        mlflow.log_metrics({**{f"sekundy_{h}": float(a[f"sec_{h}"]) for h in hs}, **{f"wiersze_{h}": float(a[f"n_{h}"]) for h in hs},
                                            **({f"drzewa_{h}": float(a[f"best_{h}"]) for h in hs} if mode == "zatrzymana" else {})})  # fmt: skip
                    n += 1
                cfg = json.loads(str(b["cfg"])) if "cfg" in b.files else {}
                with mlflow.start_run(run_name=f"{stage}/B-{mode}/{name}/{s}", tags=tags | {"urzadzenie": str(b["device"])}):
                    mlflow.log_params({"model": "B", "wersja": mode, "okres": name, "ziarno": s, "urzadzenie": str(b["device"]), "epoki": int(b["epochs"]),
                                       **{f"tcn_{k}": v for k, v in cfg.items()}})  # fmt: skip
                    met = {"sekundy": float(b["seconds"]), "wiersze_uczenia": float(b["n_train"])}
                    if mode == "zatrzymana":
                        met["najlepsza_epoka"] = float(b["best_epoch"])
                        for e, v in enumerate(b["val_losses"].tolist()):
                            mlflow.log_metric("strata_walidacji", v, step=e + 1)
                    mlflow.log_metrics(met)
                n += 1
    with mlflow.start_run(run_name=f"{stage}/podsumowanie", tags=tags | {"skan_progu": ev.SCAN, "koszt_progu": ev.COST}):
        mlflow.log_params({"E_gwiazdka": st["E"], **{f"N_gwiazdka_{h}": v for h, v in st["N"].items()}})
        mlflow.log_metrics(summary)
    log(f"  MLflow: {n + 1} przebiegów (eksperyment {exp})" + (f"; przebiegi zadań już były ({len(logged)})" if logged else ""))
    return n + 1


# --- pomiar czasu ----------------------------------------------------------------------------------------------------

def measure(person: str, data_root: Path = DATA_ROOT, log=print) -> dict:
    """1 fałd strojenia, 1 ziarno, wersja zatrzymana A, K i B, po kolei (bez równoległości, żeby czasy były czyste);
    przewidywany czas etapu z liczby wierszy uczenia każdego okresu."""
    t_start = time.time()
    B = base(person, data_root, log)
    t0 = time.time()
    win = windows(B, lambda: load_prep(B), log)
    t_win = time.time() - t0
    rdir = run_dir(B, win)
    i, seed = B["names"].index(MEASURE_FOLD), B["seeds"][0]
    lgbm_tasks(B, [(i, seed, "zatrzymana")], rdir / "A", log=log)
    a = np.load(task_path(rdir / "A", "zatrzymana", MEASURE_FOLD, seed))
    proc = detector_start(B, win, [{"okres": i, "ziarno": seed, "tryb": "zatrzymana", "epoki": STOPPED_EPOCHS}], rdir / "B", rdir / "praca-pomiar")
    tcn_run.finish(proc, rdir / "praca-pomiar", "detektor")
    b = np.load(task_path(rdir / "B", "zatrzymana", MEASURE_FOLD, seed))
    M, lab, ds = B["masks"], B["lab"], B["ds"]
    rows = {}
    for h, target, mask in forecast.heads():
        ok = ds[mask].to_numpy(bool) & np.isfinite(ds[target].to_numpy(float))
        rows[h] = ((M["train"] & ok).sum(axis=1), (M["full"] & ok).sum(axis=1))
    rows["B"] = ((M["train"] & lab["ok"]).sum(axis=1), (M["full"] & lab["ok"]).sum(axis=1))
    # czasy na wiersz uczenia z pomiaru; douczona i pomocnicza: N* ≈ zmierzona najlepsza liczba drzew, E* ≈ najlepsza epoka
    S_ = len(B["seeds"])
    est = {"A": 0.0, "K": 0.0, "B": 0.0}
    for h in ALL_HEADS:
        sec, best, n_meas = float(a[f"sec_{h}"]), int(a[f"best_{h}"]), float(a[f"n_{h}"])
        per_row = sec / n_meas
        frac = best / (best + forecast.EARLY_STOP)
        tr, full = rows[h]
        tot = per_row * (tr.sum() + frac * full.sum() + (frac * tr.sum() if h == forecast.CLASSIFIER[0] else 0.0)) * S_
        est["K" if h == forecast.CLASSIFIER[0] else "A"] += tot
    bsec, bn, be = float(b["seconds"]), float(b["n_train"]), int(b["best_epoch"])
    tr, full = rows["B"]
    est["B"] = bsec / bn * (tr.sum() + be / STOPPED_EPOCHS * (full.sum() + tr.sum())) * S_
    eval_s = 45 * 60  # ocena (symulacje alarmów 2 wersje × 3 modele × 6 przebiegów, bootstrap) – szacunek z etapu C
    seq_h = (t_win + est["A"] + est["K"] + est["B"] + eval_s) / 3600
    par_h = (t_win + max(est["A"] + est["K"], est["B"]) + eval_s) / 3600
    out = {"osoba": person, "fald": MEASURE_FOLD, "ziarno": seed, "urzadzenie": str(b["device"]), "watki": B["threads"],
           "okna_s": t_win, "okna_ksztalt": [len(ds), asof.WINDOW_STEPS, len(asof.WINDOW_CHANNELS)],
           "A": {h: {"sekundy": float(a[f"sec_{h}"]), "drzewa": int(a[f"best_{h}"]), "wiersze": int(a[f"n_{h}"])} for h in ALL_HEADS},
           "B": {"sekundy": bsec, "epoki": STOPPED_EPOCHS, "najlepsza_epoka": be, "wiersze": int(bn), "s_na_epoke": bsec / STOPPED_EPOCHS,
                 "strata_walidacji": [float(x) for x in b["val_losses"]]},
           "przewidywane_h": {"A": est["A"] / 3600, "K": est["K"] / 3600, "B": est["B"] / 3600, "ocena": eval_s / 3600,
                              "razem_po_kolei": seq_h, "razem_rownolegle": par_h},
           "limit_h": LIMIT_H, "STOP": bool(seq_h > LIMIT_H and par_h > LIMIT_H), "czas_pomiaru_s": time.time() - t_start,
           "wiersze_uczenia_okresow": {"B": [int(x) for x in rows["B"][0]], "okresy": B["names"]}}  # fmt: skip
    wdir = B["pdir"] / "wyniki"
    wdir.mkdir(exist_ok=True)
    (wdir / "etap-d-pomiar.json").write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return out


# --- cały etap -------------------------------------------------------------------------------------------------------

def train_only(person: str, data_root: Path = DATA_ROOT, log=print) -> dict:
    """Samo uczenie wszystkich zadań (bez oceny); ocena potem przez `run`, które pominie gotowe zadania."""
    t0 = time.time()
    B = base(person, data_root, log)
    win = windows(B, lambda: load_prep(B), log)
    rdir = run_dir(B, win)
    st = train_all(B, win, rdir, log) | {"czas_min": (time.time() - t0) / 60}
    (rdir / "uczenie.json").write_text(json.dumps(st, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return st


def run(person: str, data_root: Path = DATA_ROOT, log=print, existing: str | None = None) -> dict:
    """Uczenie (wznawialne) i ocena. `existing`: nazwa gotowego katalogu uczenia w cache/ (sama ocena, bez uczenia; po zmianie
    kodu modeli klucz katalogu jest inny, a zadania z etapu D zostają ważne)."""
    t_start = time.time()
    S = sc.setup(person, data_root, log)
    B = base(person, data_root, log)
    assert np.array_equal(S["ds"]["t"].to_numpy(), B["ds"]["t"].to_numpy())
    win = windows(B, lambda: S["prep"], log)
    if existing:
        rdir = B["pdir"] / "cache" / existing
        if not (rdir / "A").is_dir() or not (rdir / "B").is_dir():
            raise FileNotFoundError(f"brak katalogu uczenia {existing}")
        st = stars(B, rdir) | {"czas_fazy_min": [0.0, 0.0]}
        return evaluate(B, S, rdir, st, B["pdir"] / "oof" / "etap-d", log=log, t_start=t_start, t_train=0.0)
    rdir = run_dir(B, win)
    st = train_all(B, win, rdir, log)
    return evaluate(B, S, rdir, st, B["pdir"] / "oof" / "etap-d", log=log, t_start=t_start, t_train=time.time() - t_start)


def evaluate(B: dict, S: dict, rdir: Path, st: dict, oof_dir: Path, *, log=print, t_start: float, t_train: float, mlflow_log: bool = True,
             conf: dict | None = None, stage: str = "D") -> dict:  # fmt: skip
    """OOF, mapy Platta, miary gęste, symulacja alarmów, czasy i MLflow dla gotowych zadań w `rdir` (`conf`, `stage`:
    etap E)."""
    person = B["person"]
    b3 = S["scores"]["b3_uls"].to_numpy()
    ref = sc.policy(S, "b3_uls", "etap_c")
    out: dict = {"osoba": person, "ziarna": B["seeds"], "watki": B["threads"], "urzadzenie": tcn_run.DEVICE, "E_gwiazdka": st["E"],
                 "N_gwiazdka": st["N"], "najlepsze_epoki_strojenia": st["najlepsze_epoki"], "najlepsze_drzewa_strojenia": st["najlepsze_drzewa"],
                 "poziomy": S["levels"], "epizody": len(S["epf"]), "epizody_poziomy": {g: int((S["epf"]["poziom"] == g).sum()) for g in ("czyste", "strojenia", "opisowe")},
                 "wersje": {}, "b3_uls": policy_summary(S, ref, ref), "dane_sha": B["data_sha"], "kod": code_version(), "katalog_uczenia": rdir.name,
                 "konfiguracja": conf}  # fmt: skip
    out["b3_uls_wlaczenia"] = {g: onsets_at_one_false(S, b3, [f for f in S["folds"] if g == "wszystkie" or S["levels"][f] == g], kind="mgdl", cand=t1.FORECAST)
                               for g in GROUPS}  # fmt: skip
    for mode in MODES:
        res = assemble(B, rdir, mode, conf)
        paths = write_oof(B, res, mode, oof_dir)
        o: dict = {"oof": [str(p.relative_to(B["pdir"]) if p.is_relative_to(B["pdir"]) else p.name) for p in paths], "gesto": dense_metrics(B, S, res, b3), "polityki": {}, "ziarna": {},
                   "wlaczenia": {}, "platt": {m: {k: {s: list(v) for s, v in d.items()} for k, d in mp.items()} for m, mp in res["platt"].items()}}  # fmt: skip
        Sn = len(B["seeds"])
        for model in ("A", "B", "K"):
            sc_all, on_all = res["wynik"][model], res["utrzymanie"].get(model)
            r = simulate(B, S, sc_all[Sn], model, None if on_all is None else on_all[Sn])
            o["polityki"][model] = policy_summary(S, r, ref)
            o["ziarna"][model] = spread([seed_row(S, simulate(B, S, sc_all[si], model, None if on_all is None else on_all[si]), ref) for si in range(Sn)])
            kind = "mgdl" if model == "A" else "wzgledna"
            o["wlaczenia"][model] = {g: onsets_at_one_false(S, sc_all[Sn], [f for f in S["folds"] if g == "wszystkie" or S["levels"][f] == g], kind=kind,
                                                             score_on=None if on_all is None else on_all[Sn], cand=t1.FORECAST if model == "A" else None)
                                     for g in GROUPS}  # fmt: skip
            log(f"  {mode} {model}: {time.time() - t_start:.0f} s")
        out["wersje"][mode] = o
    times = {}
    for model in ("A", "K", "B"):
        for mode in ("zatrzymana", "douczona", "pomocnicza"):
            if model == "A" and mode == "pomocnicza":
                continue
            v = []
            for name in B["names"]:
                for s in B["seeds"]:
                    z = np.load(task_path(rdir / ("B" if model == "B" else "A"), mode, name, s))
                    v.append(float(z["seconds"]) if model == "B" else sum(float(z[f"sec_{h}"]) for h in (A_HEADS if model == "A" else ALL_HEADS[-1:])))
            times[f"{model}-{mode}"] = {"mediana_s": float(np.median(v)), "max_s": float(np.max(v)), "razem_min": float(np.sum(v) / 60)}
    done = json.loads((rdir / "uczenie.json").read_text()) if (rdir / "uczenie.json").exists() else {}
    out["czasy"] = times | {"uczenie_min": done.get("czas_min", t_train / 60), "fazy_min": done.get("czas_fazy_min", st["czas_fazy_min"]),
                            "razem_min": (time.time() - t_start) / 60}  # fmt: skip
    c = out["wersje"]["douczona"]
    summary = {f"pr_auc_czyste_{m}": c["gesto"]["czyste"]["pr_auc"][m]["est"] for m in ("A", "B", "K", "b3_uls")}
    summary |= {f"ostrzezone_czyste_{m}": c["polityki"][m]["czyste"]["ostrzezone"] for m in ("A", "B", "K")}
    out["mlflow_przebiegi"] = log_mlflow(B, rdir, st, summary, log, conf, stage) if mlflow_log else 0
    out["czasy"]["razem_min"] = (time.time() - t_start) / 60
    return out


def _fmt_ci(d: dict, nd: int = 2, pct: bool = False) -> str:
    f = (lambda x: fpct(x, nd)) if pct else (lambda x: fnum(x, nd))
    return f"{f(d['est'])} [{f(d['lo'])}; {f(d['hi'])}]"


def write(res: dict, pdir: Path) -> Path:
    wdir = pdir / "wyniki"
    wdir.mkdir(exist_ok=True)
    (wdir / "etap-d.json").write_text(json.dumps(res, ensure_ascii=False, indent=1, default=float) + "\n", encoding="utf-8")
    w = [f"# Etap D: modele bazowe ({res['osoba']})\n"] + report_lines(res, "Ustawienia startowe z TRENING.md 6.1 i 6.2")
    (wdir / "etap-d.md").write_text("\n".join(w) + "\n", encoding="utf-8")
    return wdir / "etap-d.md"


def report_lines(res: dict, settings: str) -> list[str]:
    """Treść raportu oceny (wersje, miary gęste, symulacja, progi, mapy Platta, czasy); `settings`: skąd ustawienia."""
    w: list[str] = []
    w.append(f"{settings}, ziarna {', '.join(map(str, res['ziarna']))}, sieć na {res['urzadzenie']}, LightGBM na "
             f"{res['watki']} wątkach. E* = {res['E_gwiazdka']} epok (najlepsze epoki na fałdach strojenia: {', '.join(map(str, res['najlepsze_epoki_strojenia']))}); "
             f"N* = {', '.join(f'{h} {v}' for h, v in res['N_gwiazdka'].items())}. Epizody: {res['epizody']} (czyste {res['epizody_poziomy']['czyste']}, "
             f"strojenia {res['epizody_poziomy']['strojenia']}, opisowe {res['epizody_poziomy']['opisowe']}).\n")  # fmt: skip
    for mode in MODES:
        o = res["wersje"][mode]
        w.append(f"## Wersja {mode}\n")
        rows = []
        for g in ("czyste", "strojenia"):
            for m in ("A", "B", "K", "b3_uls"):
                p = o["gesto"][g]["pr_auc"][m]
                sp = f"{fnum(float(np.std(p['ziarna'], ddof=1)), 3)}" if p["ziarna"] else "–"
                rows.append([g, MODEL_NAMES[m], _fmt_ci(p, 3), sp, p["wiersze"], p["dodatnie"]])
        w.append("PR-AUC wyniku alarmowego względem początku epizodu za 15–45 min (`y_h1 ∨ y_h2`), wiersze `wiersz_treningowy_75`; przedział: bootstrap "
                 "blokami dób; rozrzut: odchylenie standardowe po 5 ziarnach.\n")  # fmt: skip
        w.append(md_table(["fałdy", "model", "PR-AUC [95%]", "rozrzut ziaren", "wiersze", "dodatnie"], rows))
        rows = []
        for g in ("czyste", "strojenia"):
            for m in ("A", "B", "bez_zmiany"):
                for h in ("30", "60"):
                    e = o["gesto"][g]["mae"][m][h]
                    rows.append([g, {"A": "A: P50", "B": "B: głowica regresji", "bez_zmiany": "bez zmiany (persystencja)"}[m], h, _fmt_ci(e, 1),
                                 fnum(float(np.std(e["ziarna"], ddof=1)), 2) if e["ziarna"] else "–"])  # fmt: skip
        w.append("MAE prognozy zmiany cukru (mg/dL); pokrycie przedziału P10–P90 modelu A (czyste): "
                 f"30 min {fpct(o['gesto']['czyste']['pokrycie_p10_p90']['30'], 0)}, 60 min {fpct(o['gesto']['czyste']['pokrycie_p10_p90']['60'], 0)} (cel 80%).\n")  # fmt: skip
        w.append(md_table(["fałdy", "prognoza", "min", "MAE [95%]", "rozrzut ziaren"], rows))
        for g in ("czyste", "strojenia"):
            rows = []
            for m in ("A", "B", "K", "b3_uls"):
                p = res["b3_uls"] if m == "b3_uls" else o["polityki"][m]
                k = p["koszt"][g]
                bad = sorted(set(k["zdegenerowane_faldy"]) | set(p["koszt"]["wszystkie"]["zdegenerowane_faldy"]))
                name = MODEL_NAMES[m] + (f" (NIEWAŻNA: alarm > {fpct(ev.DEGENERATE_SHARE, 0)} czasu w {', '.join(bad)})" if bad else "")
                if m == "b3_uls":
                    diff, sd = "0", "–"
                else:
                    d, zs = p["roznica_b3_uls"][g], o["ziarna"][m]
                    diff = f"{fnum(d['roznica_min'], 1)} [{fnum(d['ci'][0], 1)}; {fnum(d['ci'][1], 1)}]"
                    sd = f"{fnum(100 * zs['ostrzezone']['sd'], 1)} pp; {fnum(zs['roznica_min']['sd'], 1)} min" if g == "czyste" else "–"
                rows.append([name, fpct(p[g]["ostrzezone"], 0), fpct(p[f"{g}: dzień"]["ostrzezone"], 0), fpct(p[f"{g}: noc"]["ostrzezone"], 0), diff,
                             fnum(k["falszywe_dzien_na_dobe"], 2), fnum(k["falszywe_noc_na_tydzien"], 2), fnum(k["falszywe_wlaczenia_dzien_na_dobe"], 2),
                             fnum(k["powiadomienia_dzien_na_dobe"], 1), fnum(k["powiadomienia_noc_na_tydzien"], 1), fpct(k["czas_wlaczony_max"], 0), sd])  # fmt: skip
            w.append(f"Szybka symulacja alarmów przy progu wariantu 1 (jak etap C), fałdy {g}"
                     + (" (wynik główny)" if g == "czyste" else " (strojenia, osobno)") + ": ostrzeżone ≥ 15 min (razem / dzień / noc), różnica "
                     "wyprzedzenia wobec B3-ULS na epizod (min, BCa 95%), wyraźnie fałszywe powiadomienia zrealizowane (dzień na dobę, noc na tydzień; "
                     "koszt do budżetu), wyraźnie fałszywe włączenia w dzień (dawna jednostka), wszystkie powiadomienia sygnału, najdłuższa część czasu "
                     "z danymi z włączonym alarmem polityki w jednym fałdzie, rozrzut ziaren (odchylenie standardowe odsetka ostrzeżonych i różnicy "
                     "wyprzedzenia).\n")  # fmt: skip
            w.append(md_table(["polityka (z B0-rodzina)", "ostrz.", "dzień", "noc", "różnica (min)", "fałsz. pow. dzień", "fałsz. pow. noc", "fałsz. włącz. dzień",
                               "pow. dzień", "pow. noc", "alarm wł. (maks.)", "rozrzut ziaren"], rows))  # fmt: skip
        rows = [[MODEL_NAMES[m], *(fnum(o["wlaczenia"][m][g]["wlaczenia_na_dobe"], 2) for g in ("czyste", "strojenia"))] for m in ("A", "B", "K")]
        rows.append([MODEL_NAMES["b3_uls"], *(fnum(res["b3_uls_wlaczenia"][g]["wlaczenia_na_dobe"], 2) for g in ("czyste", "strojenia"))])
        w.append("Włączenia alarmu w dzień na dobę przy progu dającym 1 wyraźnie fałszywe powiadomienie na dobę w miesiącu (miara pomocnicza; próg "
                 "dobrany na miesiącu, szukany od strony ostrożnej).\n")  # fmt: skip
        w.append(md_table(["model", "czyste", "strojenia"], rows))
        folds = list(res["poziomy"])
        rows = []
        for m in ("A", "B", "K"):
            cells = []
            for f in folds:
                pr = o["polityki"][m]["progi"][f]
                conv = (lambda x: None if x is None else -x) if m == "A" else (lambda x: x)  # A: próg prognozy w mg/dL
                nd = 0 if m == "A" else 3
                tag = ("*" if pr.get("okno_niepelne_noc") else "") + ("!" if pr.get("poza_budzetem_dzien") or pr.get("poza_budzetem_noc") else "")
                cells.append(f"{fnum(conv(pr['dzien']), nd)} / {fnum(conv(pr['noc']), nd)}{tag}")
            rows.append([m] + cells)
        w.append("Progi wariantu 1 (dzień / noc): A jako prognoza P10 za 30 min w mg/dL (alarm poniżej), B i K jako prawdopodobieństwo po mapie Platta; "
                 "\\* noc nieokreślona (mniej niż 60 dni wyników poza próbą), ! poza budżetem na dniach kalibracji.\n")  # fmt: skip
        w.append(md_table(["model"] + [f"{f} ({res['poziomy'][f][:4]}.)" for f in folds], rows))
        rows = [[f, *(f"{fnum(o['platt'][m][f]['zespol'][0], 2)} / {fnum(o['platt'][m][f]['zespol'][1], 2)}" for m in ("B", "K"))]
                for f in ["wewnetrzny"] + folds]  # fmt: skip
        w.append("Mapa Platta zespołu (a / b; p' = σ(a·logit p + b)) na walidacji wewnętrznej okresu"
                 + (" (wersja douczona: z modelu pomocniczego)" if mode == "douczona" else "") + ".\n")  # fmt: skip
        w.append(md_table(["okres", "B", "K"], rows))
    t = res["czasy"]
    w.append("## Czasy\n")
    w.append(md_table(["model i wersja", "mediana na model (s)", "maks. (s)", "razem (min)"],
                      [[k, fnum(v["mediana_s"], 0), fnum(v["max_s"], 0), fnum(v["razem_min"], 0)] for k, v in t.items() if isinstance(v, dict)]))  # fmt: skip
    w.append(f"Uczenie razem {fnum(t['uczenie_min'], 0)} min (faza zatrzymanych {fnum(t['fazy_min'][0], 0)} min, douczonych i pomocniczych "
             f"{fnum(t['fazy_min'][1], 0)} min; A i K na procesorze równolegle z B na {res['urzadzenie']}), cały etap {fnum(t['razem_min'], 0)} min.\n")  # fmt: skip
    return w


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--osoba", required=True)
    ap.add_argument("--dane", type=Path, default=DATA_ROOT)
    ap.add_argument("--pomiar", action="store_true", help="tylko pomiar czasu: 1 fałd, 1 ziarno, wersja zatrzymana")
    ap.add_argument("--tylko-uczenie", action="store_true", help="tylko uczenie wszystkich zadań, bez oceny")
    ap.add_argument("--katalog", help="sama ocena gotowego katalogu uczenia z cache/ (np. etap-d-727f0f23d891)")
    args = ap.parse_args(argv)
    if args.tylko_uczenie:
        st = train_only(args.osoba, args.dane)
        print(f"Uczenie gotowe: E* = {st['E']}, N* = {st['N']}, {st['czas_min']:.0f} min")
        return 0
    if args.pomiar:
        r = measure(args.osoba, args.dane)
        p = r["przewidywane_h"]
        print(f"Pomiar: A {sum(v['sekundy'] for k, v in r['A'].items() if k != 'p_z1'):.0f} s, K {r['A']['p_z1']['sekundy']:.0f} s, B {r['B']['sekundy']:.0f} s "
              f"({r['B']['s_na_epoke']:.1f} s/epokę, {r['urzadzenie']}); przewidywany etap: {p['razem_po_kolei']:.1f} h po kolei, "
              f"{p['razem_rownolegle']:.1f} h równolegle" + ("; STOP (> 6 h)" if r["STOP"] else ""))  # fmt: skip
        return 1 if r["STOP"] else 0
    res = run(args.osoba, args.dane, existing=args.katalog)
    path = write(res, args.dane / args.osoba)
    print(f"Gotowe: {path} ({res['czasy']['razem_min']:.0f} min)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
