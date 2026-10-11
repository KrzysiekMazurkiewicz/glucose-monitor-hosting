"""Tor 1, MVP (ml/PLAN.md 5): punkty odniesienia z sekcji 4, regresja logistyczna, LightGBM, „alarm z prognozy” i sieci TCN na
fałdach części rozwojowej; reguła progu (2.6, z fałdem wewnętrznym dla listopada); ocena łączna z fałdów; ryzyko nocy (3.4);
analizy czułości 8a i 8b; dane do karty przewagi v0 (report.py). Podział według Split v4 (PLAN 13): fałdy strojenia, czyste
i opisowe, wynik główny na fałdach czystych, P_darmowa = B0-rodzina ∪ B3-ULS (13.4), walidacja wewnętrzna sieci 21 dni z danymi
(13.3). Danych potwierdzenia nie dotyka: surowe dokumenty są obcinane do `data_end_ms` (9.10.2026), zanim cokolwiek się policzy.

Uruchomienie: python -m ghml.track1 --osoba osoba-testowa-1
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd

from ghml import baselines as bl
from ghml import curves as cv
from ghml import owner_eval as oe
from ghml import thresholds as thr
from ghml import evaluate as ev
from ghml import normalize as nz
from ghml.build import policy_from, prepare
from ghml.export import DATA_ROOT
from ghml.labels import LEVEL1, LEVEL2, find_episodes, intervention_times, unknown_outcome, value_at, z1_labels
from ghml.models.tabular import fit_predict
from ghml.splits import LEVELS, Split, load_config

MIN = 60_000
DAY = 86_400_000
SEED = 20261010
DATASET = "dataset-v2"  # zbiór z build.py (etap B): część rozwojowa do 9.10.2026, etykiety y_*, cechy „do dodania”
FREE = "b3_uls"  # P_darmowa = B0-rodzina ∪ B3-ULS (PLAN 13.4)
BASELINES = ("b0_prog", "b0_prog_spadek", "b1", "b3", "b3_uls", "b4_wierny", "b4_5min", "b5_min", "b5_uam", "b5_zero", "b6", "c1")
MODELS = ("lightgbm", "logistyczna", "prognoza", "tcn", "tcn_v2")
NAMES = {
    "b0_prog": "B0-próg", "b0_prog_spadek": "B0-próg-spadek", "b1": "B1 (szybki spadek)", "b3": "B3 (trend liniowy)", "b3_uls": "B3-ULS",
    "b4_wierny": "B4-wierny (AR2)", "b4_5min": "B4-5min (AR2 na siatce)", "b5_min": "B5 (predBGs, minimum krzywych)",
    "b5_uam": "B5 (predBGs, UAM→COB→IOB)", "b5_zero": "B5-mimo-zera", "b6": "B6 (carbsReq)", "c1": "B5, gdy pętla świeża, inaczej B4-5min",
    "lightgbm": "LightGBM", "logistyczna": "regresja logistyczna", "prognoza": "alarm z prognozy (LightGBM, zmiana na 30 min)",
    "tcn": "TCN z insuliną i posiłkami (prognoza 15/30/60 min)",
    "tcn_v2": "TCN v2 właściciela (odtworzony, głowica niskiego 30 min)", "tcn_v2_60": "TCN v2 właściciela (głowica niskiego 60 min)",
}  # fmt: skip
# kandydaci progów w jednostkach wyniku (większy wynik = alarm); zakresy pokręteł z PLAN 4
FORECAST = -np.arange(200, -61, -1.0)  # próg prognozy od 200 do −60 mg/dL: reguła musi móc zejść poniżej podłogi krzywych
# histereza (TRENING.md 5.4) według jednostek wyniku: prognozy i cukier w mg/dL (wynik = −wartość) wyłączają się przy wartości
# powyżej progu + 5 mg/dL; szybkość spadku (B1), strata AR2 (B4-wierny), carbsReq (B6) i prawdopodobieństwa przy 0,8·progu
BASELINE_KIND = {"b0_prog": "mgdl", "b0_prog_spadek": "mgdl", "b1": "wzgledna", "b3": "mgdl", "b3_uls": "mgdl", "b4_wierny": "wzgledna",
                 "b4_5min": "mgdl", "b5_min": "mgdl", "b5_uam": "mgdl", "b5_zero": "mgdl", "b6": "wzgledna", "c1": "mgdl"}  # fmt: skip
MODEL_KIND = {"lightgbm": "wzgledna", "logistyczna": "wzgledna", "prognoza": "mgdl", "tcn": "mgdl", "tcn_v2": "wzgledna"}
CANDIDATES = {
    "b0_prog": -np.arange(110, 69, -1.0), "b0_prog_spadek": -np.arange(180, 69, -1.0), "b1": np.round(np.arange(1.5, 6.01, 0.1), 2),
    "b3": FORECAST, "b3_uls": FORECAST, "b4_wierny": np.geomspace(0.005, 2.0, 120), "b4_5min": FORECAST, "b5_min": FORECAST, "b5_uam": FORECAST,
    "b5_zero": FORECAST, "b6": np.arange(1.0, 121.0, 1.0), "c1": FORECAST,
}  # fmt: skip


def month_start(month: str) -> int:
    y, m = map(int, month.split("-"))
    return int(dt.datetime(y, m, 1, tzinfo=nz.TZ).timestamp() * 1000)


def next_month(month: str) -> str:
    y, m = map(int, month.split("-"))
    return f"{y + (m == 12)}-{m % 12 + 1:02d}"


def periods(split: Split, inner: str = "2025-10") -> list[tuple[str, int, int, int]]:
    """(nazwa, koniec uczenia, początek, koniec przewidywania): fałd wewnętrzny i fałdy; model przewiduje do następnego fałdu."""
    names = [inner] + list(split.folds)
    out = []
    for i, f in enumerate(names):
        p0 = month_start(f)
        p1 = month_start(names[i + 1]) if i + 1 < len(names) else split.data_end_ms + 1
        out.append(("wewnetrzny" if i == 0 else f, p0 - split.gap_days * DAY, p0, p1))
    return out


# --- wyniki punktów odniesienia -------------------------------------------------------------------------------------

def baseline_scores(prep, ds: pd.DataFrame) -> pd.DataFrame:
    g = ds["t"].to_numpy(dtype="int64")
    out = {k: np.full(g.size, np.nan) for k in BASELINES}
    cv, lv = prep.cgm_view, prep.loop_view
    all_t = np.sort(prep.cgm["t"].to_numpy(dtype="int64"))
    all_v = prep.cgm.sort_values("t")["sgv"].to_numpy(dtype=float)
    tb = prep.tr[(prep.tr["kind"] == "temp_basal") & ~prep.tr["dup"]].sort_values("t") if not prep.tr.empty else prep.tr
    tb_t, tb_k = tb["t"].to_numpy(dtype="int64"), tb["known"].to_numpy(dtype="int64")
    tb_zero = ((tb["absolute"].fillna(-1) == 0) | (tb["percent"].fillna(0) <= -100)).to_numpy()
    tb_end = tb_t + (tb["duration_min"].fillna(0).to_numpy() * MIN).astype("int64")
    for i, now in enumerate(g.tolist()):
        tt, vv = cv.window(now, 30 * MIN)
        if tt.size and now - tt[-1] <= bl.FRESH_MS:
            out["b0_prog"][i] = -vv[-1]
            r = bl.fast_drop_rate(tt, vv, now)
            out["b1"][i] = -r if not np.isnan(r) else np.nan
        sg = list(zip(tt.tolist(), vv.tolist()))
        ar = bl.ar2(sg, now)
        out["b4_wierny"][i] = ar.avg_loss if (ar.notify and ar.event == "low") else 0.0
        bgnow, delta = bl.bgnow_delta(bl.bgnow_buckets(sg, now))
        if bgnow is not None and delta is not None and "mean" in bgnow and tt.size and now - tt[-1] <= 10 * MIN:
            p = bl.ar2_5min(bgnow["mean"], delta["mean5MinsAgo"])
            if not np.isnan(p).all():
                out["b4_5min"][i] = -np.nanmin(p[:6])
        rec = lv.at(now)
        if rec is not None:
            j = np.searchsorted(all_t, int(rec["sug_ts"]), side="right") - 1
            if j >= 0:
                anchor_t, anchor_v = int(all_t[j]), float(all_v[j])
                off = anchor_v - rec["bg"] if rec.get("bg") is not None and not np.isnan(rec["bg"]) else np.nan
                curves = {c: rec.get(f"curve_{c}") for c in ("iob", "cob", "uam")}
                for var, key in (("min", "b5_min"), ("uam", "b5_uam")):
                    val = bl.b5_horizon_min(curves, int(rec["sug_ts"]), anchor_t, now, off, variant=var)
                    out[key][i] = -val if not np.isnan(val) else np.nan
                k = np.searchsorted(tb_t, now, side="right") - 1
                while k >= 0 and tb_k[k] > now:
                    k -= 1
                if k >= 0 and tb_zero[k] and now < tb_end[k]:
                    out["b5_zero"][i] = out["b5_min"][i]
            cr = rec.get("carbs_req")
            within = rec.get("carbs_req_within")
            cr = 0.0 if cr is None or np.isnan(cr) else float(cr)
            out["b6"][i] = cr if (within is None or np.isnan(within) or within <= 30) else 0.0
        out["c1"][i] = out["b5_min"][i] if rec is not None else out["b4_5min"][i]
    df = pd.DataFrame(out)
    cgm, s15, s30 = ds["cgm"].to_numpy(dtype=float), ds["slope15"].to_numpy(dtype=float), ds["slope30"].to_numpy(dtype=float)
    df["b0_prog_spadek"] = np.where(s15 <= -1.0, df["b0_prog"], np.nan)
    df["b3"] = -np.fmin(cgm + s15 * 30, cgm + s30 * 30)
    df["b3_uls"] = -(cgm + s15 * 20)
    return df


def forecast_targets(ds: pd.DataFrame, cgm_t: np.ndarray, cgm_v: np.ndarray) -> np.ndarray:
    """Zmiana cukru za 15, 30 i 60 min względem bieżącego odczytu: wartość z surowych odczytów (jak Z4 w build.labels) minus `cgm`."""
    t = ds["t"].to_numpy(dtype="int64")
    cgm = ds["cgm"].to_numpy(dtype=float)
    return np.stack([value_at(t, cgm_t, cgm_v, h * MIN) - cgm for h in (15, 30, 60)], axis=1).astype(np.float32)


def inner_masks(split: Split, ds: pd.DataFrame, per: list) -> tuple[np.ndarray, np.ndarray]:
    """Uczenie i walidacja wewnętrzna każdego okresu jako tablice (okres × wiersze): Split.inner_validation_masks, czyli ostatnie
    21 dni z danymi przed fałdem z 1 dniem przerwy po obu stronach (PLAN 13.3). Okres wewnętrzny (październik 2025) tak samo."""
    t = ds["t"].to_numpy(dtype="int64")
    days = sorted(set(pd.to_datetime(t[ds["cgm"].notna().to_numpy()], unit="ms", utc=True).tz_convert(nz.TZ).date))
    tr, va = [], []
    for _name, _train_end, p0, _p1 in per:
        a, b = split.inner_validation_masks(t, dt.datetime.fromtimestamp(p0 / 1000, nz.TZ).strftime("%Y-%m"), days)
        tr.append(a)
        va.append(b)
    return np.array(tr), np.array(va)


def tcn_scores(prep, ds: pd.DataFrame, per: list, cgm_t: np.ndarray, cgm_v: np.ndarray, masks: tuple[np.ndarray, np.ndarray], cache_dir: Path,
               log=print) -> tuple[np.ndarray, np.ndarray]:  # fmt: skip
    """Wyniki TCN na fałdach, uczonej w osobnym procesie (ghml/models/tcn_run.py). Uczenie na procesorze jest powtarzalne,
    więc wynik zapisujemy w ml/data/<osoba>/cache/ pod kluczem ze skrótu zbioru, celów, okresów i kodu (sekwencje, sieć,
    proces potomny); zmiana czegokolwiek z tego liczy od nowa."""
    import hashlib
    import inspect

    from ghml import features as ft
    from ghml.models import tcn_run

    y = forecast_targets(ds, cgm_t, cgm_v)
    models_dir = Path(tcn_run.__file__).parent
    key_src = (pd.util.hash_pandas_object(ds[tcn_run.DS_COLUMNS], index=False).values.tobytes() + y.tobytes() + repr(per).encode()
               + masks[0].tobytes() + masks[1].tobytes()
               + (models_dir / "tcn.py").read_bytes() + (models_dir / "tcn_run.py").read_bytes() + tcn_run.DEVICE.encode()
               + "".join(inspect.getsource(f) for f in (ft.build_sequences, ft._sequence_entries, ft.loop_values, ft._fill_loop, ft._step_ends)).encode())  # fmt: skip
    key = hashlib.sha256(key_src).hexdigest()[:16]
    path = cache_dir / f"tcn-{key}.npz"
    if path.exists():
        z = np.load(path)
        log(f"  TCN z pamięci podręcznej ({path.name})")
        return z["score"], z["pred"]
    seqs = ft.build_sequences(ds["t"].to_numpy(dtype="int64"), prep.cgm_view, prep.tr_view, prep.loop_view)
    out = tcn_run.in_subprocess("tcn", {"ds": ds[tcn_run.DS_COLUMNS], "seqs": seqs, "y": y, "train_masks": masks[0], "val_masks": masks[1]}, per,
                                cache_dir / f"tcn-{key}-praca")  # fmt: skip
    np.savez_compressed(path, score=out["score"], pred=out["pred"])
    return out["score"], out["pred"]


def tcn_v2_inputs(ds: pd.DataFrame, z1_60: np.ndarray, unknown_75: np.ndarray) -> dict[str, np.ndarray]:
    """Wejście i cele TCN v2 (models/tcn_v2.py): macierz wierszy siatki (features.v2_matrix), zmiana cukru na 30 i 60 min / 50,
    etykiety niskiego na 30 i 60 min (tylko przy cukrze ≥ 70, poza epizodem i przy znanym wyniku) i maski. Etykieta na 60 min
    i jej maska (okno 75 min, jak `wynik_nieznany_75` w TRENING.md 3) liczone w torze 1 z tych samych surowych odczytów."""
    from ghml.features import v2_matrix

    cgm = ds["cgm"].to_numpy(dtype=float)
    ok_cls = ~ds["w_epizodzie"].to_numpy(bool) & (np.nan_to_num(cgm, nan=-1) >= 70)
    Y = np.stack([(ds["z4_30"].to_numpy(dtype=float) - cgm) / 50, (ds["z4_60"].to_numpy(dtype=float) - cgm) / 50,
                  ds["z1"].to_numpy(dtype=float), np.asarray(z1_60, dtype=float)], axis=1)  # fmt: skip
    M = np.stack([np.isfinite(Y[:, 0]), np.isfinite(Y[:, 1]), ok_cls & ~ds["wynik_nieznany"].to_numpy(bool),
                  ok_cls & ~np.asarray(unknown_75, dtype=bool)], axis=1)  # fmt: skip
    return {"X": v2_matrix(ds), "Y": np.nan_to_num(Y).astype(np.float32), "M": M.astype(np.float32), "t": ds["t"].to_numpy(dtype="int64"),
            "train_ok": ((ds["czesc"] == "rozwojowe").to_numpy() & np.isfinite(cgm))}  # fmt: skip


def tcn_v2_outputs(ds: pd.DataFrame, per: list, masks: tuple[np.ndarray, np.ndarray], z1_60: np.ndarray, unknown_75: np.ndarray, cache_dir: Path,
                   log=print) -> np.ndarray:  # fmt: skip
    """Surowe wyjścia TCN v2 na fałdach (zmiana 30 i 60 min / 50, logity niskiego 30 i 60 min), z pamięcią podręczną jak TCN."""
    import hashlib
    import inspect

    from ghml import features as ft
    from ghml.models import tcn_run

    inp = tcn_v2_inputs(ds, z1_60, unknown_75) | {"train_masks": masks[0], "val_masks": masks[1]}
    models_dir = Path(tcn_run.__file__).parent
    key_src = (b"".join(np.ascontiguousarray(v).tobytes() for v in inp.values()) + repr(per).encode() + tcn_run.DEVICE.encode()
               + (models_dir / "tcn_v2.py").read_bytes() + (models_dir / "tcn_run.py").read_bytes() + inspect.getsource(ft.v2_matrix).encode()
               + repr(ft.V2_FEATURES).encode())  # fmt: skip
    key = hashlib.sha256(key_src).hexdigest()[:16]
    path = cache_dir / f"tcn_v2-{key}.npz"
    if path.exists():
        log(f"  TCN v2 z pamięci podręcznej ({path.name})")
        return np.load(path)["wyjscia"]
    out = tcn_run.in_subprocess("tcn_v2", inp, per, cache_dir / f"tcn_v2-{key}-praca")["wyjscia"]
    np.savez_compressed(path, wyjscia=out)
    return out


def ml_scores(ds: pd.DataFrame, per: list, kinds=("lightgbm", "logistyczna", "prognoza")) -> dict[str, np.ndarray]:
    out = {}
    for kind in kinds:
        arr = np.full(len(ds), np.nan)
        for _name, train_end, p0, p1 in per:
            tr = ds[(ds["t"] < train_end) & ds["wiersz_treningowy"] & (ds["czesc"] == "rozwojowe")]
            m = ((ds["t"] >= p0) & (ds["t"] < p1)).to_numpy()
            if m.any() and tr["z1"].nunique() > 1:
                arr[m] = fit_predict(kind, tr, ds[m], seed=SEED)
        out[kind] = arr
    return out


# --- ocena ----------------------------------------------------------------------------------------------------------

def make_ctx(prep, ds: pd.DataFrame, dev_end: int, b0) -> ev.EvalCtx:
    d = nz.dedup_cgm(prep.cgm[prep.cgm["t"] <= dev_end][["t", "sgv", "src", "known", "src_class"]])
    t, v = d["t"].to_numpy(dtype="int64"), d["sgv"].to_numpy(dtype=float)
    cad = nz.cadence_minutes(d)
    tr = prep.tr[(prep.tr["t"] <= dev_end) & ~prep.tr["dup"]] if not prep.tr.empty else prep.tr
    insulin_t = np.sort(tr.loc[(tr["bolus_normal"] > 0) | (tr["bolus_smb"] > 0), "t"].to_numpy(dtype="int64"))
    carbs_t = np.sort(tr.loc[tr["carbs"] > 0, "t"].to_numpy(dtype="int64"))
    g = ds["t"].to_numpy(dtype="int64")
    on = np.zeros(g.size, dtype=bool)
    for _rule, since, end in b0.episodes:
        on |= (g >= since) & (g < (end if end is not None else dev_end + 1))
    return ev.EvalCtx(
        t=g, night=ds["night"].to_numpy(dtype=bool), has_data=ds["cgm"].notna().to_numpy(), sensor=ds["sensor"].to_numpy(),
        unknown=ds["wynik_nieznany"].to_numpy(dtype=bool), cgm_t=t, cgm_v=v, eps=find_episodes(t, v, cad, threshold=LEVEL1),
        eps2=find_episodes(t, v, cad, threshold=LEVEL2), interventions=intervention_times(tr), insulin_t=insulin_t, carbs_t=carbs_t,
        b0_on=on, b0_onsets=[(n[1], n[0]) for n in b0.notifications if not n[3]],
    )  # fmt: skip


def calibration_masks(ctx: ev.EvalCtx, split: Split, oos_avail: np.ndarray) -> dict[str, np.ndarray]:
    dates = pd.to_datetime(ctx.t, unit="ms", utc=True).tz_convert(nz.TZ).date
    data_days = sorted(set(dates[ctx.has_data]))
    oos_days = set(dates[oos_avail & ctx.has_data])
    out = {}
    for f in split.folds:
        start = dt.datetime.fromtimestamp(month_start(f) / 1000, nz.TZ).date()
        cal_days = set([d for d in data_days if d < start][-split.calib_days:]) & oos_days
        out[f] = np.isin(dates, list(cal_days))
    return out


def episode_frame(ctx: ev.EvalCtx, eps: list, fold_of: dict) -> pd.DataFrame:
    rows = []
    for k, e in enumerate(eps):
        m = dt.datetime.fromtimestamp(e.start_ms / 1000, nz.TZ).strftime("%Y-%m")
        if m not in fold_of:
            continue
        gi = max(np.searchsorted(ctx.t, e.start_ms, side="right") - 1, 0)
        h = dt.datetime.fromtimestamp(e.start_ms / 1000, nz.TZ).hour
        rows.append({"k": k, "start": e.start_ms, "fald": m, "noc": h >= 22 or h < 7, "sensor": ctx.sensor[gi]})
    return pd.DataFrame(rows)


def run_policy(ctx: ev.EvalCtx, score: np.ndarray, folds: list[str], cal: dict, cand: np.ndarray, v: ev.Variant, epf: pd.DataFrame,
               epf2: pd.DataFrame, month: np.ndarray, *, kind: str = "bez", factor: float = 1.0, min_days: tuple[int, int] = (0, 0),
               budgets: tuple[float, float] = (1.0, 2.0), score_on: np.ndarray | None = None, scan: str = "od_czulego",
               cost: str = "wlaczenia") -> dict:  # fmt: skip
    """Polityka B0-rodzina ∪ sygnał na fałdach: próg z reguły progu (wariant 1, dni kalibracji `cal`), alarm z histerezą `kind`.
    Domyślne parametry odtwarzają etap 2; etap C: `kind` z BASELINE_KIND, `factor` 0,75, `min_days` (30, 60), `scan` `ev.SCAN`
    i `cost` `ev.COST` (TRENING.md 5.4 po etapie D, PLAN 13.19). `score_on`: wynik do utrzymania alarmu (detektor:
    p(h0)+p(h1)+p(h2), TRENING.md 3), domyślnie ten sam. Na fałd zapisuje koszt zrealizowany w obu jednostkach (`fd`/`fn`
    w jednostce `cost`) i część czasu z danymi CGM, w której alarm polityki (B0-rodzina ∪ sygnał) jest włączony."""
    res = {"progi": {}, "leads": np.zeros(len(epf), dtype="int64"), "leads2": np.zeros(len(epf2), dtype="int64"), "klasy": {},
           "f_day_n": 0, "f_night_n": 0, "h_day": 0.0, "h_night": 0.0, "powiadomienia": [], "klasy_fald": {}}  # fmt: skip
    for f in folds:
        if cand is None:  # model: kandydaci z kwantyli wyników w dniach kalibracji
            s = score[cal[f] & np.isfinite(score)]
            c = np.unique(np.quantile(s, np.linspace(0.5, 0.99995, 400))) if s.size else np.array([np.inf])
        else:
            c = cand
        th_d, th_n, info = ev.threshold_rule(ctx, score, cal[f], c, v, budget_day=budgets[0], budget_night=budgets[1], kind=kind,
                                             factor=factor, min_days=min_days, score_on=score_on, scan=scan, cost=cost)  # fmt: skip
        res["progi"][f] = {"dzien": th_d, "noc": th_n, **info}
        on = ev.alarm_mask(score, th_d, th_n, ctx.night, kind=kind, score_on=score_on)
        evm = month == f
        st, en = ev.onsets(on & evm)
        cls = ctx.classify(st, v) if st.size else np.zeros(0, dtype=object)
        for name in ev.CLASSES:
            res["klasy"][name] = res["klasy"].get(name, 0) + int((cls == name).sum())
        res["klasy_fald"][f] = {name: int((cls == name).sum()) for name in ev.CLASSES}
        fc = {c_: [int(x.size) for x in ev.false_counts(ctx, st, en, cls, c_)] for c_ in ev.COSTS}
        fd_n, fn_n = fc[cost]
        data = ctx.has_data & evm
        hd = (ctx.has_data & evm & ~ctx.night).sum() * ev.GRID_MS / 3_600_000
        hn = (ctx.has_data & evm & ctx.night).sum() * ev.GRID_MS / 3_600_000
        res["f_day_n"] += fd_n
        res["f_night_n"] += fn_n
        res["h_day"] += hd
        res["h_night"] += hn
        sel = epf["fald"].to_numpy() == f
        if sel.any():
            res["leads"][sel] = ev.episode_leads(ctx, [ctx.eps[k] for k in epf.loc[sel, "k"]], on)
        sel2 = epf2["fald"].to_numpy() == f
        if sel2.any():
            res["leads2"][sel2] = ev.episode_leads(ctx, [ctx.eps2[k] for k in epf2.loc[sel2, "k"]], on)
        notif = ev.notifications(ctx, on & evm).tolist()
        res["powiadomienia"] += notif
        res.setdefault("per_fald", {})[f] = {"fd": fd_n, "fn": fn_n, **{f"{k}_{c_}": fc[c_][j] for c_ in ev.COSTS for j, k in enumerate(("fd", "fn"))},
                                             "hd": float(hd), "hn": float(hn), "powiadomienia": len(notif),
                                             "powiadomienia_noc": int(sum(_is_night_ms(x) for x in notif)),
                                             "czas_wlaczony": float((on | ctx.b0_on)[data].mean()) if data.any() else np.nan,
                                             "czas_wlaczony_sygnal": float(on[data].mean()) if data.any() else np.nan}  # fmt: skip
        res.setdefault("_on", {})[f] = on
        res.setdefault("_onsets", []).extend([(int(ctx.t[i]), c_) for i, c_ in zip(st.tolist(), cls.tolist())])
    res["jednostka_kosztu"] = cost
    res["f_day"] = res["f_day_n"] / (res["h_day"] / ev.DAY_H) if res["h_day"] else np.nan
    res["f_night"] = res["f_night_n"] / (res["h_night"] / ev.NIGHT_H_WEEK) if res["h_night"] else np.nan
    return res


def _is_night_ms(ms: int) -> bool:
    h = dt.datetime.fromtimestamp(ms / 1000, nz.TZ).hour
    return h >= 22 or h < 7


def cost_on(res: dict, folds) -> dict:
    """Na wybranych fałdach: zrealizowane wyraźnie fałszywe (dzień na dobę, noc na tydzień) w jednostce kosztu polityki
    (`falszywe_*`) i w obu jednostkach osobno, wszystkie powiadomienia sygnału, najdłuższa część czasu z włączonym alarmem
    polityki i fałdy, w których przekracza `ev.DEGENERATE_SHARE` (polityka zdegenerowana, TRENING.md 5.4)."""
    names = [f for f in folds if f in res.get("per_fald", {})]
    pf = [res["per_fald"][f] for f in names]
    hd, hn = sum(x["hd"] for x in pf), sum(x["hn"] for x in pf)

    def per(key_d, key_n):
        nd_, nn_ = sum(x[key_d] for x in pf), sum(x[key_n] for x in pf)
        return nd_ / (hd / ev.DAY_H) if hd else np.nan, nn_ / (hn / ev.NIGHT_H_WEEK) if hn else np.nan

    out = dict(zip(("falszywe_dzien_na_dobe", "falszywe_noc_na_tydzien"), per("fd", "fn")))
    for c_ in ev.COSTS:
        out |= dict(zip((f"falszywe_{c_}_dzien_na_dobe", f"falszywe_{c_}_noc_na_tydzien"), per(f"fd_{c_}", f"fn_{c_}")))
    nn = sum(x["powiadomienia_noc"] for x in pf)
    nd = sum(x["powiadomienia"] for x in pf) - nn
    share = [x["czas_wlaczony"] for x in pf]
    return out | {"jednostka_kosztu": res.get("jednostka_kosztu", "wlaczenia"),
                  "powiadomienia_dzien_na_dobe": nd / (hd / ev.DAY_H) if hd else np.nan, "powiadomienia_noc_na_tydzien": nn / (hn / ev.NIGHT_H_WEEK) if hn else np.nan,
                  "czas_wlaczony_max": float(np.nanmax(share)) if share and np.isfinite(share).any() else np.nan,
                  "zdegenerowane_faldy": [f for f, x in zip(names, share) if x > ev.DEGENERATE_SHARE]}  # fmt: skip


def summary(res: dict, epf: pd.DataFrame, mask=None) -> dict:
    lead = res["leads"] / MIN
    m = np.ones(len(epf), dtype=bool) if mask is None else mask
    return {"epizody": int(m.sum()), "ostrzezone": float((lead[m] > 0).mean()) if m.any() else np.nan,
            "wyprzedzenie_min": float(lead[m].mean()) if m.any() else np.nan}  # fmt: skip


def compare(a: dict, b: dict, epf: pd.DataFrame, mask=None) -> dict:
    m = np.ones(len(epf), dtype=bool) if mask is None else mask
    d = (a["leads"][m] - b["leads"][m]) / MIN
    starts = epf["start"].to_numpy()[m]
    est, lo, hi = ev.bca_ci(d, ev.noon_block(starts))
    _, wlo, whi = ev.bca_ci(d, ev.week_block(starts))
    mc = ev.mcnemar(a["leads"][m] > 0, b["leads"][m] > 0)
    return {"n": int(m.sum()), "roznica_min": est, "ci": [lo, hi], "ci_tygodnie": [wlo, whi], "mcnemar": mc}


def budget_comparison(ctx: ev.EvalCtx, scores: pd.DataFrame, mls: dict, folds, month, epf: pd.DataFrame, best: str, b0_alarms: dict,
                      budgets: dict, *, n_boot: int = 2000) -> dict:  # fmt: skip
    """Wszystkie polityki przy tych samych budżetach (curves.py): odsetek ostrzeżonych przy budżecie z przedziałem 95%, różnica
    względem najlepszej darmowej (sparowana), krzywe z pasmem; B0-próg 80/85/90 i B0-rodzina, B0-70 jako stałe punkty."""
    fr = cv.frame(ctx, epf, folds, month)
    w = cv.weights(fr.n_blocks, n_boot, SEED)
    bd, bn = budgets["dzien_na_dobe"], budgets["noc_na_tydzien"] / 7
    at, bands, area = {}, {}, {}
    for k in BASELINES + MODELS:
        r = cv.rates(fr, cv.decompose(ctx, fr, mls[k] if k in MODELS else scores[k].to_numpy(), folds, month, epf), w)
        at[k] = cv.at_budget(r, bd, bn)
        bands[k] = cv.band(r, np.linspace(0, 3, 121), np.linspace(0, 1, 101))
        area[k] = {part: cv.mean_warned(r, part) for part in ("dzien", "noc")}
    out_at = {k: {"dzien": cv.ci(a["dzien"]), "noc": cv.ci(a["noc"]), "roznica_dzien": cv.ci(a["dzien"] - at[best]["dzien"]),
                  "roznica_noc": cv.ci(a["noc"] - at[best]["noc"])} for k, a in at.items()}  # fmt: skip
    pts = {}
    for th in (80, 85, 90):
        r = cv.rates(fr, cv.decompose(ctx, fr, scores["b0_prog"].to_numpy(), folds, month, epf, thresholds=[-float(th)]), w)
        pts[f"b0_prog_{th}"] = {k: cv.ci(v[:, 0]) for k, v in r.items()}
    for name, (on, idx) in b0_alarms.items():
        r = cv.rates(fr, cv.decompose_alarm(ctx, fr, on, idx, folds, month, epf), w)
        pts[name] = {k: cv.ci(v[:, 0]) for k, v in r.items()}
    pole = {k: {part: cv.ci(a[part]) for part in a} | {f"roznica_{part}": cv.ci(a[part] - area[best][part]) for part in a} for k, a in area.items()}
    return {"przy_budzecie": out_at, "krzywe": bands, "punkty_stale": pts, "pole": pole, "bloki": fr.n_blocks, "losowania": n_boot,
            "budzet_dzien_na_dobe": bd, "budzet_noc_na_noc": bn}  # fmt: skip


OWNER_POLICIES = ("tcn_v2_60", "tcn_v2", "tcn", "lightgbm", "b3_uls", "b5_min", "b0_prog")
RULE_POLICIES = ("tcn_v2", "tcn", "lightgbm", "b3_uls")


def owner_comparison(ctx: ev.EvalCtx, scores: pd.DataFrame, mls: dict, folds, month, epf: pd.DataFrame, cgm_now: np.ndarray, *,
                     targets=(0.6, 1.0), ref: str = "b3_uls", n_boot: int = 2000) -> dict:  # fmt: skip
    """Ocena (b) według definicji właściciela (owner_eval.py) przy tym samym koszcie: odsetek wykrytych przy celu fałszywych
    na dobę z przedziałem 95% i różnicą wobec B3-ULS (sparowany bootstrap), krzywe z pasmem, rozkład wyprzedzenia w punkcie
    pracy przy pierwszym celu; B0-próg 80 i 85 jako stałe punkty."""
    fb = oe.frame_b(ctx, epf, folds, month, cgm_now)
    w = cv.weights(fb.fr.n_blocks, n_boot, SEED)
    xs = np.linspace(0, 3, 121)
    at, out = {}, {"krzywe": {}, "wyprzedzenie": {}, "punkty_stale": {}, "cele": list(targets), "bloki": fb.fr.n_blocks, "losowania": n_boot}
    for k in OWNER_POLICIES:
        d = oe.decompose(ctx, fb, mls[k] if k in mls else scores[k].to_numpy(), folds, month, epf)
        r = oe.rates(fb, d, w)
        at[k] = {tg: oe.at_target(r, tg) for tg in targets}
        out["krzywe"][k] = oe.band(r, xs)
        lv = oe.best_level(r, targets[0])
        out["wyprzedzenie"][k] = oe.lead_summary(d.leads[lv]) | {"falszywe_na_dobe": float(r["x"][0, lv])} if lv is not None else {"wykryte": 0}
    out["przy_celu"] = {k: {str(tg): cv.ci(a[tg]) for tg in targets} | {f"roznica_{tg}": cv.ci(a[tg] - at[ref][tg]) for tg in targets} for k, a in at.items()}
    for th in (80, 85):
        d = oe.decompose(ctx, fb, scores["b0_prog"].to_numpy(), folds, month, epf, thresholds=[-float(th)])
        r = oe.rates(fb, d, w)
        out["punkty_stale"][f"b0_prog_{th}"] = {"x": cv.ci(r["x"][:, 0]), "y": cv.ci(r["y"][:, 0]), "wyprzedzenie": oe.lead_summary(d.leads[0])}
    return out


def threshold_comparison(ctx: ev.EvalCtx, scores: pd.DataFrame, mls: dict, folds, month, epf: pd.DataFrame, prev: dict, budgets: dict) -> dict:
    """Zadanie 3: sposoby ustawiania progu (thresholds.py) dla wybranych polityk, według definicji planu i budżetów."""
    bd, bn = budgets["dzien_na_dobe"], budgets["noc_na_tydzien"]
    out = {}
    for k in RULE_POLICIES:
        sc = mls[k] if k in mls else scores[k].to_numpy()
        tab = thr.daily_table(ctx, sc, np.isfinite(sc))
        out[k] = {rule: thr.evaluate_rule(ctx, tab, sc, thr.thresholds(tab, rule, folds, prev, bd, bn), month, epf, bd, bn) for rule in thr.RULES}
    return out


def forecast_errors(ds: pd.DataFrame, y: np.ndarray, preds: dict[str, np.ndarray], eval_mask: np.ndarray) -> dict:
    """MAE i RMSE prognozy zmiany cukru (mg/dL) w miesiącach fałdów; `preds`: nazwa → (wiersze × horyzonty 15/30/60, NaN = brak)."""
    cgm = ds["cgm"].to_numpy(dtype=float)
    out = {}
    for name, p in preds.items():
        row = {}
        for j, h in enumerate((15, 30, 60)):
            m = eval_mask & np.isfinite(cgm) & np.isfinite(y[:, j]) & np.isfinite(p[:, j])
            if not m.any():
                continue
            e = p[m, j] - y[m, j]
            low = m & (cgm < 100)
            el = p[low, j] - y[low, j]
            row[f"{h}"] = {"n": int(m.sum()), "mae": float(np.abs(e).mean()), "rmse": float(np.sqrt((e ** 2).mean())),
                           "mae_ponizej_100": float(np.abs(el).mean()) if low.any() else None}  # fmt: skip
        out[name] = row
    return out


def family_cost(res: dict, folds) -> dict:
    """Pełny koszt dla rodziny na wybranych fałdach: powiadomienia (włączenia i ponowienia sygnału ponad B0-rodzina) w dzień
    na dobę i w nocy na tydzień, plus 5 najgorszych nocy."""
    n = np.array(res["powiadomienia"], dtype="int64")
    lt = pd.to_datetime(n, unit="ms", utc=True).tz_convert(nz.TZ)
    keep = np.isin(lt.strftime("%Y-%m").to_numpy(), list(folds)) if n.size else np.zeros(0, dtype=bool)
    lt = lt[keep]
    night = (lt.hour >= 22) | (lt.hour < 7)
    evening = (lt - pd.to_timedelta(np.where(lt.hour < 7, 1, 0), unit="D")).date
    per_night = pd.Series(1, index=evening[night]).groupby(level=0).sum().sort_values(ascending=False)
    c = cost_on(res, folds)
    return {"dzien_na_dobe": c["powiadomienia_dzien_na_dobe"], "noc_na_tydzien": c["powiadomienia_noc_na_tydzien"],
            "najgorsze_noce": [(str(k), int(v)) for k, v in per_night.head(5).items()]}  # fmt: skip


def run(person: str, data_root: Path = DATA_ROOT, log=print) -> dict:
    os.environ.setdefault("MLFLOW_DISABLE_AGENT_HINT", "1")
    t0 = time.time()
    cfg = load_config(person)
    split = Split.from_config(cfg)
    pdir = data_root / person
    dev_end = split.data_end_ms
    ds = pd.read_parquet(pdir / f"{DATASET}.parquet")
    assert (ds["t"] <= dev_end).all() and set(ds["czesc"]) <= {"rozwojowe", ""}, "w zbiorze są dane potwierdzenia"
    raw = {}
    for c in ("entries", "treatments", "devicestatus"):  # obcięcie do okresu rozwojowego przed jakimkolwiek liczeniem
        raw[c] = [d for d in nz.iter_raw(pdir / "raw" / f"{c}.jsonl") if (nz.event_time_ms(d, c) or 0) <= dev_end]
    prep = prepare(raw["entries"], raw["treatments"], raw["devicestatus"], policy_from(json.loads((pdir / "known_at.json").read_text())))
    log(f"  dane: {len(ds)} chwil, {time.time() - t0:.0f} s")
    b0_rules = {"urgent_low": cfg["b0_rodzina"]["urgent_low"], "low": cfg["b0_rodzina"]["low"]}
    b0 = bl.simulate_b0_fast(prep.cgm["t"], prep.cgm["sgv"], prep.cgm["known"], int(ds["t"].min()), dev_end, rules=b0_rules)
    b0_70 = bl.simulate_b0_fast(prep.cgm["t"], prep.cgm["sgv"], prep.cgm["known"], int(ds["t"].min()), dev_end, rules={"low": 70})
    ctx = make_ctx(prep, ds, dev_end, b0)
    scores = baseline_scores(prep, ds)
    log(f"  punkty odniesienia: {time.time() - t0:.0f} s")
    per = periods(split)
    masks_in = inner_masks(split, ds, per)
    z1_60 = z1_labels(ctx.t, ctx.eps, horizon_ms=60 * MIN)
    unknown_75 = unknown_outcome(ctx.t, ctx.cgm_t, horizon_ms=60 * MIN)
    mls = ml_scores(ds, per)
    mls["tcn"], tcn_pred = tcn_scores(prep, ds, per, ctx.cgm_t, ctx.cgm_v, masks_in, pdir / "cache", log=log)
    v2 = tcn_v2_outputs(ds, per, masks_in, z1_60, unknown_75, pdir / "cache", log=log)
    with np.errstate(over="ignore"):
        mls["tcn_v2"] = 1 / (1 + np.exp(-v2[:, 2].astype(float)))
        extra = {"tcn_v2_60": 1 / (1 + np.exp(-v2[:, 3].astype(float)))}
    log(f"  modele: {time.time() - t0:.0f} s")
    month = pd.to_datetime(ctx.t, unit="ms", utc=True).tz_convert(nz.TZ).strftime("%Y-%m").to_numpy()
    cal = calibration_masks(ctx, split, np.isfinite(mls["lightgbm"]))
    folds = list(split.folds)
    fold_of = {f: f for f in folds}
    epf, epf2 = episode_frame(ctx, ctx.eps, fold_of), episode_frame(ctx, ctx.eps2, fold_of)
    levels = {f: split.fold_level(f) for f in folds}
    for e in (epf, epf2):
        e["poziom"] = e["fald"].map(levels)
    by_level = {lvl: [f for f in folds if levels[f] == lvl] for lvl in LEVELS}
    out: dict = {"osoba": person, "foldy": folds, "poziomy": levels, "faldy_czesciowo_widziane": list(split.partially_seen),
                 "dni_kalibracji": {f: int(len(set(pd.to_datetime(ctx.t[cal[f]], unit='ms', utc=True).tz_convert(nz.TZ).date))) for f in folds},
                 "epizody": len(epf), "epizody_poziom2": len(epf2), "epizody_poziomy": {lvl: int((epf["poziom"] == lvl).sum()) for lvl in LEVELS},
                 "walidacja_wewnetrzna_dni": split.inner_val_days, "warianty": {}}  # fmt: skip
    for v in (ev.MAIN, ev.V8A, ev.V8B):
        pol = {}
        for k in BASELINES:
            pol[k] = run_policy(ctx, scores[k].to_numpy(), folds, cal, CANDIDATES[k], v, epf, epf2, month)
        for k in MODELS:
            pol[k] = run_policy(ctx, mls[k], folds, cal, None, v, epf, epf2, month)
        out["warianty"][v.name] = pol
        log(f"  wariant {v.name}: {time.time() - t0:.0f} s")
    main = out["warianty"]["glowny"]
    in_budget = [k for k in BASELINES if not any(v_["poza_budzetem_dzien"] or v_["poza_budzetem_noc"] for v_ in main[k]["progi"].values())]
    pool = in_budget or list(BASELINES)
    clean_mask = (epf["poziom"] == "czyste").to_numpy()
    out["najlepsza_wedlug_reguly_v3"] = max(pool, key=lambda k: (summary(main[k], epf, clean_mask)["wyprzedzenie_min"], -main[k]["f_day"]))
    best = FREE  # PLAN 13.4: przeciwnik zawsze B0-rodzina ∪ B3-ULS
    out["najlepsza_darmowa"] = best
    out["darmowe_w_budzecie"] = in_budget
    # B0-rodzina i B0-70 jako polityki bez sygnału
    b0_alarms = {}
    for name, res_b0 in (("b0_rodzina", b0), ("b0_70", b0_70)):
        on = np.zeros(ctx.t.size, dtype=bool)
        for _r, since, end in res_b0.episodes:
            on |= (ctx.t >= since) & (ctx.t < (end if end is not None else dev_end + 1))
        r = {"leads": ev.episode_leads(ctx, [ctx.eps[k] for k in epf["k"]], on, with_b0=False),
             "leads2": ev.episode_leads(ctx, [ctx.eps2[k] for k in epf2["k"]], on, with_b0=False)}  # fmt: skip
        ons = np.array([n[1] for n in res_b0.notifications if not n[3]], dtype="int64")
        ons = ons[np.isin(pd.to_datetime(ons, unit="ms", utc=True).tz_convert(nz.TZ).strftime("%Y-%m").to_numpy(), folds)] if ons.size else ons
        idx = np.clip(np.searchsorted(ctx.t, ons, side="right") - 1, 0, ctx.t.size - 1)
        cls = ctx.classify(idx, ev.MAIN) if idx.size else np.zeros(0, dtype=object)
        b0_alarms[name] = (on, idx)
        r["klasy"] = {c: int((cls == c).sum()) for c in ev.CLASSES}
        out[name] = r
    masks: dict[str, np.ndarray | None] = {"wszystkie": None}
    for lvl in ("wszystkie",) + LEVELS:
        base = np.ones(len(epf), dtype=bool) if lvl == "wszystkie" else (epf["poziom"] == lvl).to_numpy()
        if lvl != "wszystkie":
            masks[lvl] = base
        masks[f"{lvl}: dzień"] = base & ~epf["noc"].to_numpy()
        masks[f"{lvl}: noc"] = base & epf["noc"].to_numpy()
    masks |= {"G6 (listopad, grudzień)": epf["fald"].isin(["2025-11", "2025-12"]).to_numpy(), "G7 (marzec – 9 października)": (epf["fald"] >= "2026-03").to_numpy(),
              "fałd marcowy (uczony na G6, oceniany na G7)": (epf["fald"] == "2026-03").to_numpy(),
              "pierwotne fałdy karty v0 (XI, XII, III, IV)": epf["fald"].isin(["2025-11", "2025-12", "2026-03", "2026-04"]).to_numpy(),
              "częściowo widziane (VIII, IX)": epf["fald"].isin(list(split.partially_seen)).to_numpy()}  # fmt: skip
    bd, bn = cfg["budzety"]["dzien_na_dobe"], cfg["budzety"]["noc_na_tydzien"]
    out["porownania"] = {}
    for vname, pol in out["warianty"].items():
        free = pol[best]
        comp = {}
        for k in MODELS:
            comp[k] = {mk: compare(pol[k], free, epf, mm) for mk, mm in masks.items()}
            for scope, fs, mk in (("czyste", by_level["czyste"], "czyste"), ("wszystkie", folds, "wszystkie")):  # wynik główny: fałdy czyste (PLAN 13.2)
                cst = cost_on(pol[k], fs)
                ok = cst["falszywe_dzien_na_dobe"] <= 1.3 * bd and cst["falszywe_noc_na_tydzien"] <= 1.3 * bn
                c = comp[k][mk]
                comp[k][f"werdykt_{scope}"] = ev.verdict(c["roznica_min"], c["ci"][0], c["ci"][1], ok, cfg["margines_min"])
                comp[k][f"koszt_w_budzecie_{scope}"] = bool(ok)
            comp[k]["werdykt"], comp[k]["koszt_w_budzecie"] = comp[k]["werdykt_czyste"], comp[k]["koszt_w_budzecie_czyste"]
        out["porownania"][vname] = comp
    out["podsumowania"] = {
        vname: {k: {mk: summary(pol[k], epf, mm) for mk, mm in masks.items()}
                | {"koszt": {lvl: cost_on(pol[k], folds if lvl == "wszystkie" else by_level[lvl]) for lvl in ("wszystkie",) + LEVELS},
                   "klasy": pol[k]["klasy"], "progi": pol[k]["progi"], "koszt_rodziny": family_cost(pol[k], by_level["czyste"]),
                   "poziom2_ostrzezone": {lvl: float((pol[k]["leads2"][m2] > 0).mean()) if m2.any() else None
                                          for lvl, m2 in (("wszystkie", np.ones(len(epf2), dtype=bool)), ("czyste", (epf2["poziom"] == "czyste").to_numpy()))}}
                for k in BASELINES + MODELS}
        for vname, pol in out["warianty"].items()
    }  # fmt: skip
    for name in ("b0_rodzina", "b0_70"):
        r = out[name]
        out["podsumowania"]["glowny"][name] = {mk: summary(r, epf, mm) for mk, mm in masks.items()} | {
            "klasy": r["klasy"], "poziom2_ostrzezone": {"wszystkie": float((r["leads2"] > 0).mean()) if len(epf2) else None,
                                                        "czyste": float((r["leads2"][(epf2["poziom"] == "czyste").to_numpy()] > 0).mean()) if len(epf2) else None}}
    clean = by_level["czyste"]
    epf_clean = epf[epf["poziom"] == "czyste"].reset_index(drop=True)
    out["budzety"] = budget_comparison(ctx, scores, mls, clean, month, epf_clean, best, b0_alarms, cfg["budzety"])
    out["budzety_wszystkie"] = budget_comparison(ctx, scores, mls, folds, month, epf, best, b0_alarms, cfg["budzety"])
    log(f"  krzywe z przedziałami: {time.time() - t0:.0f} s")
    y = forecast_targets(ds, ctx.cgm_t, ctx.cgm_v)
    cgm_now = ds["cgm"].to_numpy(dtype=float)
    lgb30 = -mls["prognoza"] - cgm_now
    preds = {
        "bez zmiany (persystencja)": np.zeros_like(y),
        "alarm z prognozy (LightGBM, 30 min)": np.stack([np.full_like(lgb30, np.nan), lgb30, np.full_like(lgb30, np.nan)], axis=1),
        "TCN z insuliną i posiłkami": tcn_pred.astype(float),
        "TCN v2 właściciela": np.stack([np.full(len(ds), np.nan), v2[:, 0] * 50.0, v2[:, 1] * 50.0], axis=1).astype(float),
    }  # fmt: skip
    out["prognoza_bledy"] = forecast_errors(ds, y, preds, np.isin(month, clean))
    out["prognoza_bledy_wszystkie"] = forecast_errors(ds, y, preds, np.isin(month, folds))
    prev = thr.previous_months(per, folds, dt.datetime.fromtimestamp(per[0][2] / 1000, nz.TZ).strftime("%Y-%m"))
    allm = mls | extra
    out["wlasciciel"] = owner_comparison(ctx, scores, allm, clean, month, epf_clean, cgm_now)
    out["wlasciciel_wszystkie"] = owner_comparison(ctx, scores, allm, folds, month, epf, cgm_now)
    log(f"  ocena właściciela: {time.time() - t0:.0f} s")
    out["reguly_progu"] = threshold_comparison(ctx, scores, mls, folds, month, epf, prev, cfg["budzety"])
    out["regula_wlasciciela"] = {"60": thr.owner_rule(ctx, extra["tcn_v2_60"], cgm_now, month, folds, prev, epf, 0.6, 60 * MIN),
                                 "30": thr.owner_rule(ctx, mls["tcn_v2"], cgm_now, month, folds, prev, epf, 0.6, 30 * MIN)}  # fmt: skip
    out["poprzednie_okresy"] = prev
    log(f"  reguły progu: {time.time() - t0:.0f} s")
    from ghml import night as nt

    nights = nt.night_frame(ds, ctx.cgm_t, ctx.eps, prep.tr[prep.tr["t"] <= dev_end] if not prep.tr.empty else prep.tr)
    out["noc_ryzyko"] = nt.run(nights, per, seed=SEED)
    out["czas_s"] = round(time.time() - t0)
    out["_ctx"], out["_prep"], out["_scores"], out["_ml"], out["_epf"], out["_month"] = ctx, prep, scores, mls, epf, month
    out["_tcn_pred"], out["_y"], out["_v2"], out["_extra"], out["_masks_in"] = tcn_pred, y, v2, extra, masks_in
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--osoba", required=True)
    ap.add_argument("--dane", type=Path, default=DATA_ROOT)
    args = ap.parse_args(argv)
    from ghml import report

    res = run(args.osoba, args.dane)
    path = report.write(res, args.dane / args.osoba)
    print(f"Gotowe: {path} ({res['czas_s']} s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
