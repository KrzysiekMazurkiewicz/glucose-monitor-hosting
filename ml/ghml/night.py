"""Ryzyko nocy (ml/PLAN.md 3.4): prognoza o 21:30 na okno 22:00–07:00.

Tylko noce z co najmniej 80% pokryciem CGM; noc, w której o 21:30 trwa już epizod, to osobna kategoria (opisowo).
Reguła odniesienia: regresja logistyczna na cukrze o 21:30, aktywnej insulinie i węglowodanach (z pętli), wysiłku tego dnia
(cel tymczasowy `Activity` albo `Exercise`) i „niski wcześniej dziś”. Model: LightGBM na cechach MVP z 21:30 i tych dwóch
cechach dnia. Kalibracja Platt na wynikach poza próbą z wcześniejszych fałdów (dla pierwszego: fałd wewnętrzny).
Miary łącznie z fałdów: Brier skill score względem częstości z okresu uczenia i względem reguły odniesienia, AUC.
"""

from __future__ import annotations

import datetime as dt

import numpy as np
import pandas as pd
from lightgbm import LGBMClassifier
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

from ghml.labels import Episode, night_labels
from ghml.models.tabular import matrix
from ghml.normalize import MIN_MS, TZ

REF = ["cgm", "iob", "cob", "wysilek_dzis", "niski_dzis"]


def _ms(d: dt.date, h: int, m: int) -> int:
    return int(dt.datetime(d.year, d.month, d.day, h, m, tzinfo=TZ).timestamp() * 1000)


def night_frame(ds: pd.DataFrame, cgm_t: np.ndarray, eps: list[Episode], tr: pd.DataFrame) -> pd.DataFrame:
    """Jedna noc na wiersz: kategoria, etykieta, cechy z 21:30 i cechy dnia (wysiłek, niski wcześniej), wszystko znane o 21:30."""
    nl = night_labels(cgm_t, eps)
    by_t = ds.set_index("t")
    tt = tr[~tr["dup"]] if tr is not None and not tr.empty else pd.DataFrame(columns=["t", "known", "kind", "reason"])
    rows = []
    for r in nl.itertuples():
        f = int(r.t_prognozy)
        if f not in by_t.index:
            continue
        morning = _ms(r.noc, 7, 0)
        day_tr = tt[(tt["t"] >= morning) & (tt["t"] <= f) & (tt["known"] <= f)]
        reason = day_tr["reason"].fillna("").str.strip().str.lower()
        exercise = bool(((day_tr["kind"] == "temp_target") & (reason == "activity")).any() or (day_tr["kind"] == "exercise").any())
        low_today = any(morning <= e.start_ms and e.start_ms + 20 * MIN_MS <= f for e in eps)  # potwierdzony i znany do 21:30
        row = by_t.loc[f].to_dict()
        rows.append({**row, "t": f, "noc": r.noc, "kategoria": r.kategoria, "y": r.etykieta, "pokrycie": r.pokrycie,
                     "wysilek_dzis": float(exercise), "niski_dzis": float(low_today)})  # fmt: skip
    return pd.DataFrame(rows)


def _fit(kind: str, train: pd.DataFrame, test: pd.DataFrame, seed: int) -> np.ndarray:
    y = train["y"].astype(int)
    if kind == "odniesienie":
        m = Pipeline([("imp", SimpleImputer(strategy="median", keep_empty_features=True)), ("sc", StandardScaler()), ("lr", LogisticRegression(C=1.0, max_iter=2000))])
        m.fit(train[REF].astype(float), y)
        return m.predict_proba(test[REF].astype(float))[:, 1]
    xtr = matrix(train).assign(wysilek_dzis=train["wysilek_dzis"].values, niski_dzis=train["niski_dzis"].values)
    xte = matrix(test).assign(wysilek_dzis=test["wysilek_dzis"].values, niski_dzis=test["niski_dzis"].values)
    m = LGBMClassifier(random_state=seed, verbose=-1, n_jobs=4)
    m.fit(xtr, y)
    return m.predict_proba(xte)[:, 1]


def _logit(p: np.ndarray) -> np.ndarray:
    p = np.clip(p, 1e-4, 1 - 1e-4)
    return np.log(p / (1 - p))


def run(nights: pd.DataFrame, periods: list[tuple[str, int, int, int]], *, seed: int = 20261010, n_boot: int = 2000) -> dict:
    """`periods`: (nazwa, koniec uczenia, początek, koniec przewidywania) w ms; pierwszy to fałd wewnętrzny (tylko do kalibracji)."""
    ok = nights[nights["kategoria"] == "zwykla"].copy()
    ok["y"] = ok["y"].astype(int)
    oos = []
    for name, train_end, p0, p1 in periods:
        tr = ok[ok["t"] < train_end]
        te = ok[(ok["t"] >= p0) & (ok["t"] < p1)]
        if te.empty or tr["y"].nunique() < 2:
            continue
        part = te[["t", "noc", "y"]].copy()
        part["okres"] = name
        part["baza"] = tr["y"].mean()
        part["p_model"] = _fit("lightgbm", tr, te, seed)
        part["p_odn"] = _fit("odniesienie", tr, te, seed)
        oos.append(part)
    o = pd.concat(oos, ignore_index=True)
    # kalibracja Platt na wcześniejszych wynikach poza próbą (fałd wewnętrzny dla pierwszego fałdu)
    for col in ("p_model", "p_odn"):
        o[col + "_kal"] = np.nan
        for name in o["okres"].unique()[1:]:
            prev = o[o["t"] < o.loc[o["okres"] == name, "t"].min()]
            if prev["y"].nunique() < 2:
                continue
            lr = LogisticRegression(C=1e6).fit(_logit(prev[col].to_numpy())[:, None], prev["y"])
            m = o["okres"] == name
            o.loc[m, col + "_kal"] = lr.predict_proba(_logit(o.loc[m, col].to_numpy())[:, None])[:, 1]
    ev = o[o["okres"] != periods[0][0]].dropna(subset=["p_model_kal", "p_odn_kal"])
    y = ev["y"].to_numpy()

    def brier(p):
        return float(np.mean((p - y) ** 2))

    bm, br, bb = brier(ev["p_model_kal"].to_numpy()), brier(ev["p_odn_kal"].to_numpy()), brier(ev["baza"].to_numpy())
    rng = np.random.default_rng(seed)
    bss_ref, bss_base, auc_m, auc_r = [], [], [], []
    for _ in range(n_boot):
        i = rng.integers(0, len(ev), len(ev))
        yy = y[i]
        pm, pr, pb = ev["p_model_kal"].to_numpy()[i], ev["p_odn_kal"].to_numpy()[i], ev["baza"].to_numpy()[i]
        b_m, b_r, b_b = np.mean((pm - yy) ** 2), np.mean((pr - yy) ** 2), np.mean((pb - yy) ** 2)
        bss_ref.append(1 - b_m / b_r if b_r > 0 else np.nan)
        bss_base.append(1 - b_m / b_b if b_b > 0 else np.nan)
        if yy.min() != yy.max():
            auc_m.append(roc_auc_score(yy, pm))
            auc_r.append(roc_auc_score(yy, pr))
    q = lambda a: (float(np.nanquantile(a, 0.025)), float(np.nanquantile(a, 0.975)))  # noqa: E731
    base = float(ev["baza"].mean())
    lvl = np.where(ev["p_model_kal"] < 0.5 * base, "niskie", np.where(ev["p_model_kal"] > 1.5 * base, "wysokie", "średnie"))
    levels = {k: {"noce": int((lvl == k).sum()), "z_niskim": float(ev.loc[lvl == k, "y"].mean()) if (lvl == k).any() else None} for k in ("niskie", "średnie", "wysokie")}
    return {
        "noce_ocenione": int(len(ev)), "noce_z_niskim": int(y.sum()), "noce_trwa_o_2130": int((nights["kategoria"] == "trwa").sum()),
        "noce_niepelne": int((nights["kategoria"] == "nieznana").sum()),
        "brier_model": bm, "brier_odniesienie": br, "brier_baza": bb,
        "bss_wzgledem_odniesienia": 1 - bm / br, "bss_wzgledem_odniesienia_ci": q(bss_ref),
        "bss_wzgledem_bazy": 1 - bm / bb, "bss_wzgledem_bazy_ci": q(bss_base),
        "auc_model": float(roc_auc_score(y, ev["p_model_kal"])), "auc_model_ci": q(auc_m),
        "auc_odniesienie": float(roc_auc_score(y, ev["p_odn_kal"])), "auc_odniesienie_ci": q(auc_r),
        "poziomy": levels, "czestosc_bazowa": base,
        "kryterium_spelnione": q(bss_ref)[0] > 0,
    }  # fmt: skip
