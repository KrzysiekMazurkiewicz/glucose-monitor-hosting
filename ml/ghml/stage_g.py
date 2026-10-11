"""Etap G (TRENING.md 7; PROMPT-AGENT.md G): finaliści przy regule progu wybranej po etapie F (`regula_progu.wariant`
w konfiguracji: wariant 3, próg dnia codziennie z ostatnich 14 dni, nocy z 90 dni; koszt z wyraźnie fałszywych powiadomień,
szukanie od strony ostrożnej, 0,75 budżetu, minimum 30/60 dni, histereza). P_model = B0-rodzina ∪ model (A, B i K z etapu E,
wersja douczona, zespół 5 ziaren) wobec P_darmowa = B0-rodzina ∪ B3-ULS, na wszystkich fałdach; wynik główny na czystych.

- Karta przewagi v1-rozwojowa (TRENING.md 7, PLAN 7.3): B0-70 (opisowo), B0-rodzina, P_darmowa, P_model; ostrzeżone ≥ 15 min,
  wyprzedzenie, różnica w parach wobec P_darmowa (BCa, bloki dób), koszt zrealizowany, pełny koszt dla rodziny (powiadomienia
  sygnału poza alarmem B0-rodzina, dzień i noc, 5 najgorszych nocy), wynik według PLAN 3.3 (margines +5 min, koszt ≤ 1,3 ×
  budżet), według sensora i miesiąca, rozrzut ziaren (każde ziarno z własnym progiem), krzywe dzień i noc.
- Analizy czułości (a) „prawdopodobnie leczony” i (b) „prawie” od 90 (PLAN 3.2 pkt 7): progi strojone od nowa tą samą regułą.
- Przegląd przypadków (PLAN 3.3): epizody fałdów czystych, które A ostrzegł, a P_darmowa nie, i odwrotnie (po `N_CASES`).
  Wykresy zostają w ml/data/<osoba>/wyniki/przypadki-g/ dla właściciela; w raporcie tylko liczby.
Opóźnienie dostarczenia (PLAN 2.2 pkt 8) jest już w `known_at` (czas zdarzenia + 95. percentyl opóźnienia), więc wyprzedzenie
liczy się od chwili, w której dane były dostępne.

Zapis: wyniki/etap-g.{json,md}, wyniki/etap-g-krzywe.png, wyniki/przypadki-g/*.png. Tylko podsumowania na ekranie.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
import time
from pathlib import Path

import numpy as np

from ghml import curves as cv
from ghml import evaluate as ev
from ghml import stage_c as sc
from ghml import stage_d as sd
from ghml import stage_f as sf
from ghml import thresholds as thr
from ghml import track1 as t1
from ghml.export import DATA_ROOT
from ghml.inventory import C1, C2, GRID, INK2, MUTED, SURFACE, _style, fnum, fpct, md_table
from ghml.normalize import TZ

MODELS = ("A", "B", "K")
POLICIES = MODELS + ("b3_uls",)
NAMES = {"A": "P_model A: prognoza LightGBM", "B": "P_model B: detektor TCN", "K": "P_model K: klasyfikator LightGBM",
         "b3_uls": "P_darmowa: B0-rodzina ∪ B3-ULS", "b0_rodzina": "B0-rodzina (sam alarm GlucareHub)", "b0_70": "B0-70 (opisowo)"}  # fmt: skip
SHORT = {"A": "A: prognoza", "B": "B: detektor", "K": "K: klasyfikator", "b3_uls": "B3-ULS"}
CLASSIFICATION = {"8a": ev.V8A, "8b": ev.V8B}
GROUPS = ("czyste", "strojenia", "opisowe")
N_CASES = 15
ANNOTATIONS = ("known_at syntetyczne dla 98% danych (import 2.10.2026); kontrola na osobie 2 (J1): syntetyczne known_at daje B3-ULS ok. +0,9 min "
               "[−1,7; 5,2] wyprzedzenia", "miesiące rozwojowe, wynik orientacyjny", "fałdy VIII–IX częściowo widziane przez eksperymenty poboczne",
               "potwierdzenie prospektywne od 10.10.2026 (tryb cichy)", "wybór reguły progu (etap F) korzystał z fałdów czystych")  # fmt: skip


def setup(person: str, data_root: Path, log=print) -> dict:
    S = sc.setup(person, data_root, log)
    B = sd.base(person, data_root, log)
    assert np.array_equal(S["ds"]["t"].to_numpy(), B["ds"]["t"].to_numpy())
    rdir, conf, _st = sf.e_run(B)
    variant = str(S["cfg"]["regula_progu"]["wariant"])
    return {"S": S, "B": B, "rdir": rdir, "conf": conf, "res": sd.assemble(B, rdir, "douczona", conf), "wariant": variant,
            "rule": sf.VARIANTS[variant], "prev": thr.previous_months(B["per"], S["folds"], sf._month(B["per"][0][2])),
            "budgets": (S["cfg"]["budzety"]["dzien_na_dobe"], S["cfg"]["budzety"]["noc_na_tydzien"]), "n_seeds": len(B["seeds"])}  # fmt: skip


def scores(G: dict, model: str, seed: int | None = None) -> tuple[np.ndarray, np.ndarray | None]:
    """Wynik poza próbą (zespół albo jedno ziarno) i wynik utrzymania alarmu (tylko B)."""
    if model == "b3_uls":
        return G["S"]["scores"]["b3_uls"].to_numpy(), None
    si = G["n_seeds"] if seed is None else seed
    return G["res"]["wynik"][model][si], (G["res"]["utrzymanie"]["B"][si] if model == "B" else None)


def simulate(G: dict, model: str, folds: list[str], v: ev.Variant = ev.MAIN, seed: int | None = None) -> dict:
    """Progi reguły (tabela kandydat × dzień na fałd, wariant klasyfikacji `v`) i alarm polityki na fałdach `folds`."""
    S = G["S"]
    score, son = scores(G, model, seed)
    th, tab = {}, None
    for f in folds:
        tab, _ = sf.tables(S, model, score, son, f, None, v)
        th[f] = thr.thresholds(tab, G["rule"], [f], G["prev"], *G["budgets"], factor=ev.CAL_FACTOR, min_days=ev.MIN_OOF_DAYS, scan=ev.SCAN)[f]
    r = thr.evaluate_rule(S["ctx"], tab, score, th, S["month"], S["epf"], *G["budgets"], v, kind=sf.KIND[model], cost=ev.COST, score_on=son)
    return r | {"_th": th, "_tab": tab, "_score": score, "_son": son, "_model": model}


def alarm(G: dict, r: dict, fold: str) -> np.ndarray:
    ctx = G["S"]["ctx"]
    thg = thr.grid_threshold(r["_tab"], r["_th"][fold], ctx.night)
    return ev.alarm_state(r["_score"], thg, kind=sf.KIND[r["_model"]], score_on=r["_son"])


def family_cost(G: dict, r: dict, folds: list[str]) -> dict:
    """Pełny koszt dla rodziny (PLAN 3.2 pkt 6): powiadomienia sygnału (wszystkie klasy, z ponowieniami) poza czasem alarmu
    B0-rodzina, w dzień na dobę i w nocy na noc i na tydzień, oraz 5 najgorszych nocy."""
    ctx, month = G["S"]["ctx"], G["S"]["month"]
    nd = nn = 0
    hd = hn = 0.0
    per_night: dict = {}
    nights_seen: set = set()
    for f in folds:
        evm = month == f
        times = ev.notifications(ctx, alarm(G, r, f) & evm)
        idx = np.searchsorted(ctx.t, times, side="right") - 1
        extra = ~ctx.b0_on[idx]
        night = ctx.night[idx]
        nd += int((extra & ~night).sum())
        nn += int((extra & night).sum())
        h = ev.GRID_MS / 3_600_000
        hd += float((ctx.has_data & evm & ~ctx.night).sum() * h)
        hn += float((ctx.has_data & evm & ctx.night).sum() * h)
        for k in _night_keys(ctx.t[ctx.has_data & evm & ctx.night]):
            nights_seen.add(k)
        for k in _night_keys(times[extra & night]):
            per_night[k] = per_night.get(k, 0) + 1
    counts = sorted([per_night.get(k, 0) for k in nights_seen], reverse=True)[:5]
    return {"dodatkowe_dzien_na_dobe": nd / (hd / ev.DAY_H) if hd else None, "dodatkowe_noc_na_noc": nn / (hn / 9.0) if hn else None,
            "dodatkowe_noc_na_tydzien": nn / (hn / ev.NIGHT_H_WEEK) if hn else None, "najgorsze_noce": counts, "noce": len(nights_seen)}  # fmt: skip


def _night_keys(ms: np.ndarray) -> list:
    """Noc 22–07 przypisana do daty wieczoru (czas lokalny − 7 h)."""
    return [(dt.datetime.fromtimestamp(int(x) / 1000, TZ) - dt.timedelta(hours=7)).date() for x in ms]


def verdict(summary: dict, budgets: tuple[float, float]) -> str:
    d = (summary.get("roznica_b3_uls") or {}).get("razem")
    if not d:
        return "–"
    cost_ok = (summary["falszywe_dzien_na_dobe"] or 0) <= 1.3 * budgets[0] and (summary["falszywe_noc_na_tydzien"] or 0) <= 1.3 * budgets[1]
    return ev.verdict(d["roznica_min"], d["ci"][0], d["ci"][1], cost_ok)


def by_sensor(S: dict, r: dict, ref: dict, mask: np.ndarray) -> dict:
    epf = S["epf"]
    out = {}
    for s in sorted(set(epf.loc[mask, "sensor"].astype(str))):
        m = mask & (epf["sensor"].astype(str) == s).to_numpy()
        d = (r["_leads"][m] - ref["_leads"][m]) / t1.MIN
        out[s] = {"epizody": int(m.sum()), "ostrzezone": float((r["_leads"][m] > 0).mean()), "ostrzezone_p_darmowa": float((ref["_leads"][m] > 0).mean()),
                  "roznica_min": float(d.mean())} | ({"ci": list(ev.bca_ci(d, ev.noon_block(epf["start"].to_numpy()[m]))[1:])} if m.sum() >= 15 else {})  # fmt: skip
    return out


def by_month(S: dict, sims: dict) -> list[dict]:
    epf = S["epf"]
    rows = []
    for f in S["folds"]:
        m = (epf["fald"] == f).to_numpy()
        row = {"fald": f, "poziom": S["levels"][f], "epizody": int(m.sum())}
        for k, r in sims.items():
            fr = next(x for x in r["faldy"] if x["fald"] == f)
            row[k] = {"ostrzezone": float((r["_leads"][m] > 0).mean()) if m.any() else None, "falszywe_dzien_na_dobe": fr["falszywe_dzien_na_dobe"],
                      "falszywe_noc_na_tydzien": fr["falszywe_noc_na_tydzien"], "okno_niepelne": fr["prog_nieokreslony"]}  # fmt: skip
            if k != "b3_uls" and m.any():
                row[k]["roznica_min"] = float(((r["_leads"][m] - sims["b3_uls"]["_leads"][m]) / t1.MIN).mean())
        rows.append(row)
    return rows


def seeds_spread(G: dict, ref: dict, clean: list[str], mask: np.ndarray, night: np.ndarray, log=print) -> dict:
    out = {}
    for m in MODELS:
        rows = []
        for si in range(G["n_seeds"]):
            r = simulate(G, m, clean, seed=si)
            lead = r["_leads"]
            rows.append({"ostrzezone": float((lead[mask] > 0).mean()), "ostrzezone_dzien": float((lead[mask & ~night] > 0).mean()),
                         "ostrzezone_noc": float((lead[mask & night] > 0).mean()), "roznica_min": float(((lead[mask] - ref["_leads"][mask]) / t1.MIN).mean())})  # fmt: skip
        out[m] = sd.spread(rows)
        log(f"  ziarna {m}: gotowe")
    return out


def curves(G: dict, clean: list[str], points: dict, path: Path) -> dict:
    S = G["S"]
    epf = S["epf"][S["epf"]["poziom"] == "czyste"].reset_index(drop=True)
    fr = cv.frame(S["ctx"], epf, clean, S["month"])
    w = cv.weights(fr.n_blocks, 1000, seed=t1.SEED)
    xs_d, xs_n = np.linspace(0, 3, 121), np.linspace(0, 1, 101)
    out = {}
    for m in POLICIES:
        score, son = scores(G, m)
        d = cv.decompose(S["ctx"], fr, score, clean, S["month"], epf, kind=sf.KIND[m], cost=ev.COST, score_on=son)
        out[m] = cv.band(cv.rates(fr, d, w), xs_d, xs_n)
    sc.chart(out, points, path, G["budgets"], panels=MODELS, names=SHORT, point_label=f"punkt pracy: reguła progu, wariant {G['wariant']}")
    return {m: {part: {"x": list(map(float, c[part]["x"][::10])), "y": list(map(float, c[part]["y"][::10]))} for part in ("dzien", "noc")} for m, c in out.items()}


def cases(G: dict, ra: dict, rb: dict, clean_mask: np.ndarray, outdir: Path) -> dict:
    """Epizody fałdów czystych: A ostrzegł, P_darmowa nie (i odwrotnie); wykresy lokalnie, podsumowanie liczbowe."""
    S = G["S"]
    ctx, epf = S["ctx"], S["epf"]
    la, lb = ra["_leads"], rb["_leads"]
    caught = [k for k in np.flatnonzero(clean_mask & (la > 0) & (lb == 0))]
    missed = [k for k in np.flatnonzero(clean_mask & (lb > 0) & (la == 0))]
    caught = sorted(caught, key=lambda k: -la[k])
    missed = sorted(missed, key=lambda k: -lb[k])
    outdir.mkdir(parents=True, exist_ok=True)
    for old in outdir.glob("*.png"):
        old.unlink()
    out = {}
    for name, sel, lead in (("A_tak_P_darmowa_nie", caught, la), ("P_darmowa_tak_A_nie", missed, lb)):
        starts = epf["start"].to_numpy(dtype="int64")[sel]
        carbs = [bool(((ctx.carbs_t >= s - 2 * 3_600_000) & (ctx.carbs_t < s)).any()) for s in starts]
        insulin = [bool(((ctx.insulin_t >= s - 3_600_000) & (ctx.insulin_t < s)).any()) for s in starts]
        out[name] = {"epizody": len(sel), "w_nocy": int(epf["noc"].to_numpy()[sel].sum()) if sel else 0,
                     "sensory": {str(s): int((epf["sensor"].astype(str).to_numpy()[sel] == s).sum()) for s in sorted(set(epf["sensor"].astype(str).to_numpy()[sel]))},
                     "mediana_wyprzedzenia_min": float(np.median(lead[sel]) / t1.MIN) if sel else None,
                     "weglowodany_2h_przed": int(sum(carbs)), "insulina_1h_przed": int(sum(insulin)), "wykresy": min(len(sel), N_CASES)}  # fmt: skip
        for j, k in enumerate(sel[:N_CASES]):
            _case_chart(G, ra, rb, int(k), outdir / f"{name}-{j + 1:02d}.png")
    return out


def _case_chart(G: dict, ra: dict, rb: dict, k: int, path: Path) -> None:
    """Wykres jednego epizodu (oś czasu w minutach względem początku): CGM, prognoza A i B3-ULS, progi, alarmy, wpisy."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    S = G["S"]
    ctx, epf = S["ctx"], S["epf"]
    start = int(epf["start"].iloc[k])
    fold = epf["fald"].iloc[k]
    lo, hi = start - 3 * 3_600_000, start + 3_600_000
    g = np.flatnonzero((ctx.t >= lo) & (ctx.t <= hi))
    x = (ctx.t[g] - start) / 60_000
    cm = (ctx.cgm_t >= lo) & (ctx.cgm_t <= hi)
    fig, ax = plt.subplots(figsize=(8, 3.6), facecolor=SURFACE)
    _style(ax, f"{fold}, epizod {k}: {'noc' if epf['noc'].iloc[k] else 'dzień'}")
    ax.axvspan(-45, -15, color=GRID, alpha=0.6, linewidth=0)
    ax.axvline(0, color=INK2, linewidth=0.8)
    ax.axhline(70, color=MUTED, linewidth=0.8, linestyle=(0, (2, 2)))
    ax.plot((ctx.cgm_t[cm] - start) / 60_000, ctx.cgm_v[cm], "o", color=INK2, markersize=2.5, label="CGM")
    a_pred = -ra["_score"][g]
    b_pred = -rb["_score"][g]
    ax.plot(x, a_pred, color=C1, linewidth=1.4, label="A: CGM + prognoza P10 za 30 min")
    ax.plot(x, b_pred, color=MUTED, linewidth=1.2, label="B3-ULS: trend za 20 min")
    tha = -thr.grid_threshold(ra["_tab"], ra["_th"][fold], ctx.night)[g]
    thb = -thr.grid_threshold(rb["_tab"], rb["_th"][fold], ctx.night)[g]
    ax.plot(x, np.where(np.isfinite(tha), tha, np.nan), color=C1, linewidth=0.8, linestyle=(0, (4, 2)))
    ax.plot(x, np.where(np.isfinite(thb), thb, np.nan), color=MUTED, linewidth=0.8, linestyle=(0, (4, 2)))
    for r, y0, col in ((ra, 42, C1), (rb, 36, MUTED)):
        on = alarm(G, r, fold)[g]
        ax.fill_between(x, y0, y0 + 4, where=on, step="post", color=col, linewidth=0)
    b0 = ctx.b0_on[g]
    ax.fill_between(x, 30, 34, where=b0, step="post", color=C2, linewidth=0)
    for tt, mk in ((ctx.carbs_t, "^"), (ctx.insulin_t, "v")):
        sel = tt[(tt >= lo) & (tt <= hi)]
        ax.plot((sel - start) / 60_000, np.full(sel.size, 48), mk, color=INK2, markersize=4)
    ax.set_xlim(-180, 60)
    ax.set_ylim(28, max(200, float(np.nanmax(np.r_[ctx.cgm_v[cm], 120])) + 10))
    ax.set_xlabel("minuty względem początku epizodu (szare pole: okno ostrzeżenia 45–15 min)", fontsize=7.5, color=INK2)
    ax.set_ylabel("mg/dL", fontsize=7.5, color=INK2)
    ax.legend(fontsize=6.5, frameon=False, loc="upper right", labelcolor=INK2)
    ax.text(-178, 30.5, "alarm: A (u góry), B3-ULS, B0-rodzina (na dole); ▲ węglowodany, ▼ insulina", fontsize=6, color=MUTED)
    fig.tight_layout()
    fig.savefig(path, dpi=130, facecolor=SURFACE)
    plt.close(fig)


def run(person: str, data_root: Path = DATA_ROOT, log=print) -> dict:
    t0 = time.time()
    G = setup(person, data_root, log)
    S = G["S"]
    epf = S["epf"]
    levels = epf["poziom"].to_numpy()
    night = epf["noc"].to_numpy(bool)
    folds = list(S["folds"])
    clean = [f for f in folds if S["levels"][f] == "czyste"]
    sims = {m: simulate(G, m, folds) for m in POLICIES}
    log(f"  symulacja wariantem {G['wariant']}: {time.time() - t0:.0f} s")
    ref = sims["b3_uls"]
    out: dict = {"osoba": person, "wariant_progu": G["wariant"], "regula": G["rule"], "faldy": folds, "poziomy": S["levels"], "epizody": len(epf),
                 "epizody_poziomy": {g: int((levels == g).sum()) for g in GROUPS}, "epizody_czyste_dzien_noc": [int(((levels == "czyste") & ~night).sum()),
                 int(((levels == "czyste") & night).sum())], "katalog_uczenia_e": G["rdir"].name, "konfiguracja_e": G["conf"], "adnotacje": list(ANNOTATIONS),
                 "polityki": {}, "b0": {}}  # fmt: skip
    for g in GROUPS:
        gf = [f for f in folds if S["levels"][f] == g]
        mask = levels == g
        for m in POLICIES:
            s = sf.summarize(S, epf, sims[m], ref, gf, mask, G["budgets"], sf.KIND[m] == "mgdl")
            s["koszt_dla_rodziny"] = family_cost(G, sims[m], gf)
            if m != "b3_uls":
                s["wynik"] = verdict(s, G["budgets"]) if g == "czyste" else None
            out["polityki"].setdefault(m, {})[g] = s
    for name, sim in (("b0_rodzina", S["b0"]), ("b0_70", S["b0_70"])):
        out["b0"][name] = sc.b0_policy(S, sim)
    clean_mask = levels == "czyste"
    out["wedlug_sensora"] = {m: by_sensor(S, sims[m], ref, clean_mask) for m in POLICIES if m != "b3_uls"}
    out["wedlug_miesiaca"] = by_month(S, sims)
    log(f"  karta: {time.time() - t0:.0f} s")
    out["ziarna"] = seeds_spread(G, ref, clean, clean_mask, night, log)
    sens: dict = {}
    for name, v in CLASSIFICATION.items():
        sv = {m: simulate(G, m, clean, v) for m in POLICIES}
        sens[name] = {m: sf.summarize(S, epf, sv[m], sv["b3_uls"], clean, clean_mask, G["budgets"], sf.KIND[m] == "mgdl") for m in POLICIES}
        log(f"  analiza czułości {name}: {time.time() - t0:.0f} s")
    out["analizy_czulosci"] = sens
    pts = {}
    for m in POLICIES:
        s = out["polityki"][m]["czyste"]
        pts[m] = {"dzien": (s["falszywe_dzien_na_dobe"], s["ostrzezone_dzien"]), "noc": ((s["falszywe_noc_na_tydzien"] or 0) / 7, s["ostrzezone_noc"])}
    wdir = S["pdir"] / "wyniki"
    out["krzywe"] = curves(G, clean, pts, wdir / "etap-g-krzywe.png")
    out["przypadki"] = cases(G, sims["A"], ref, clean_mask, wdir / "przypadki-g")
    out["porownania_oof"] = {"D": 12, "E": 6, "F": 18, "G": 3 * (1 + len(CLASSIFICATION))}
    out["czas_s"] = round(time.time() - t0)
    return out


# --- test „telefon offline” (PLAN 2.3, 12.2) ------------------------------------------------------------------------------

def lgbm_refit(B: dict, conf: dict, st: dict, idx: list[int], X_alt: dict, out: Path, log=print) -> dict:
    """A (P10 za 30 min) i K w wersji douczonej (ten sam przepis co w etapie E) dla okresów `idx` i wszystkich ziaren:
    wyjścia na zbiorze bazowym i na zbiorach `X_alt`; modele zapisane jako tekst LightGBM (do zamrożenia, etap H)."""
    from ghml.models import forecast

    out.mkdir(parents=True, exist_ok=True)
    ds, X, M = B["ds"], B["X"], B["masks"]
    y30 = ds["y_d30"].to_numpy(float)
    ok30 = ds["wiersz_treningowy_45"].to_numpy(bool) & np.isfinite(y30)
    k_col, k_mask = sd.k_target(conf)
    yk = ds[k_col].to_numpy(float)
    okk = ds[k_mask].to_numpy(bool) & np.isfinite(yk)
    res = {}
    for i in idx:
        pm = np.flatnonzero(M["pred"][i])
        for s in B["seeds"]:
            path = out / f"{B['names'][i]}-{s}.npz"
            if not path.exists():
                r = {"pred_idx": pm}
                for head, y, ok, ov in (("p10_30", y30, ok30, conf["A"]), (forecast.CLASSIFIER[0], yk, okk, conf["K"])):
                    m, _secs = forecast.fit_rounds(X, y, np.flatnonzero(M["full"][i] & ok), head, s, B["threads"], st["N"][head], ov)
                    r[head] = forecast.predict(m, X, pm)
                    for k, Xa in X_alt.items():
                        r[f"{head}_{k}"] = forecast.predict(m, Xa, pm)
                    (out / f"{B['names'][i]}-{s}-{head}.txt").write_text(m.model_to_string())
                tmp = path.with_suffix(".tmp.npz")
                np.savez(tmp, **r)
                tmp.rename(path)
                log(f"    LightGBM douczona {B['names'][i]} ziarno {s}: gotowe")
            res[(i, s)] = dict(np.load(path))
    return res


def offline_scores(G: dict, idx: list[int], lg: dict, b_dir: Path, cgm: np.ndarray, b3: np.ndarray, key: str) -> dict:
    """Wyniki zespołu (5 ziaren) w wierszach przewidywania okresów `idx` z wyjść `key` ("" = dane bazowe), po mapach Platta
    wersji douczonej z etapu E; poza tymi wierszami wyniki poza próbą z etapu E. Bez świeżego odczytu CGM: brak wyniku."""
    from ghml.models import platt

    B, res, n = G["B"], G["res"], G["n_seeds"]
    out = {"A": res["wynik"]["A"][n].copy(), "K": res["wynik"]["K"][n].copy(), "B": res["wynik"]["B"][n].copy(),
           "B_on": res["utrzymanie"]["B"][n].copy(), "b3_uls": b3}  # fmt: skip
    sfx = f"_{key}" if key else ""
    for i in idx:
        name = B["names"][i]
        pm = np.flatnonzero(B["masks"]["pred"][i])
        fresh = np.isfinite(cgm[pm])
        p10 = np.mean([lg[(i, s)][f"p10_30{sfx}"] for s in B["seeds"]], axis=0)
        out["A"][pm] = -(cgm[pm] + 50.0 * p10)
        kr = np.mean([lg[(i, s)][f"p_z1{sfx}"] for s in B["seeds"]], axis=0)
        a_, b_ = res["platt"]["K"][name]["zespol"]
        out["K"][pm] = np.where(fresh, platt.apply(kr, a_, b_), np.nan)
        logits = np.mean([np.load(sd.task_path(b_dir, "douczona", name, s))[f"pred{sfx}"][:, : len(sd.H_LABELS)].astype(float) for s in B["seeds"]], axis=0)
        s_raw, son_raw = sd.detector_scores(logits)
        a_, b_ = res["platt"]["B"][name]["zespol"]
        out["B"][pm] = np.where(fresh, platt.apply(s_raw, a_, b_), np.nan)
        out["B_on"][pm] = np.where(fresh, platt.apply(son_raw, a_, b_), np.nan)
    return out


def run_offline(person: str, data_root: Path = DATA_ROOT, log=print) -> dict:
    """Test „telefon offline” na fałdach czystych: modele w wersji douczonej uczone od nowa tym samym przepisem (powtarzalność
    sprawdzona względem etapu E, wagi zapisane), wyjścia na danych z opóźnionym `known_at` (ghml/offline.py), progi z reguły
    na danych bazowych (jak w produkcji), alarm B0-rodzina też z opóźnionych odczytów."""
    from ghml import offline
    from ghml.models import tcn_run

    t0 = time.time()
    G = setup(person, data_root, log)
    S, B = G["S"], G["B"]
    clean = [f for f in S["folds"] if S["levels"][f] == "czyste"]
    idx = [B["names"].index(f) for f in clean]
    rows = np.flatnonzero(B["masks"]["pred"][idx].any(axis=0))
    st = sd.stars(B, G["rdir"])
    out_dir = B["pdir"] / "cache" / f"etap-g-offline-{G['rdir'].name}"
    out_dir.mkdir(parents=True, exist_ok=True)
    win = sd.windows(B, lambda: S["prep"], log)
    ds = B["ds"]
    rules = {"urgent_low": S["cfg"]["b0_rodzina"]["urgent_low"], "low": S["cfg"]["b0_rodzina"]["low"]}
    data = {}
    for name, scen in offline.SCENARIOS.items():
        prep_off, info = offline.delayed(S["prep"], scen)
        wpath = out_dir / f"okna-{name}.npy"
        d = offline.recompute(prep_off, S["ctx"].t, rows, B["scale"], sd.forecast.FEATURES, B["X"], ds["cgm"].to_numpy(float), ds["slope15"].to_numpy(float),
                              str(win), str(wpath))  # fmt: skip
        d |= {"info": info, "okna": wpath, "ctx": offline.b0_context(S["ctx"], prep_off, int(ds["t"].min()), S["dev_end"], rules)}
        data[name] = d
        log(f"  scenariusz {name}: {info['opoznione_dokumenty']} opóźnionych dokumentów w {info['godziny_z_opoznieniem']} godzinach ({time.time() - t0:.0f} s)")
    tasks = [{"okres": i, "ziarno": s, "tryb": "douczona", "epoki": st["E"]} for i in idx for s in B["seeds"]]
    extra = {"zadania": tasks, "okna": str(win), "wyjscie": str(out_dir / "B"), "watki": B["threads"], "skala_cgm": B["scale"]["cgm"][1],
             "konfiguracja": G["conf"]["B"], "okna_dodatkowe": {k: str(v["okna"]) for k, v in data.items()}, "zapisz_wagi": True}  # fmt: skip
    proc = tcn_run.start("detektor", sd.detector_inputs(B), B["per"], out_dir / "praca", extra=extra)
    try:
        lg = lgbm_refit(B, G["conf"], st, idx, {k: v["X"] for k, v in data.items()}, out_dir / "A", log)
        tcn_run.finish(proc, out_dir / "praca", "detektor")
    except BaseException:
        proc.terminate()
        proc.wait()
        raise
    log(f"  modele douczone: {time.time() - t0:.0f} s")
    # powtarzalność: ponowne uczenie tym samym przepisem daje te same wyjścia co w etapie E
    rep = {"A": 0.0, "K": 0.0, "B": 0.0}
    for i in idx:
        for s in B["seeds"]:
            e_a = np.load(sd.task_path(G["rdir"] / "A", "douczona", B["names"][i], s))["pred"]
            e_b = np.load(sd.task_path(G["rdir"] / "B", "douczona", B["names"][i], s))["pred"]
            n_b = np.load(sd.task_path(out_dir / "B", "douczona", B["names"][i], s))["pred"]
            rep["A"] = max(rep["A"], float(np.nanmax(np.abs(e_a[:, 0] - lg[(i, s)]["p10_30"]))))
            rep["K"] = max(rep["K"], float(np.nanmax(np.abs(e_a[:, len(sd.A_HEADS)] - lg[(i, s)]["p_z1"]))))
            rep["B"] = max(rep["B"], float(np.nanmax(np.abs(e_b - n_b))))
    sims = {m: simulate(G, m, clean) for m in POLICIES}
    epf, levels = S["epf"], S["epf"]["poziom"].to_numpy()
    mask = levels == "czyste"
    night = epf["noc"].to_numpy(bool)
    base_b3 = S["scores"]["b3_uls"].to_numpy()
    check = offline_scores(G, idx, lg, out_dir / "B", ds["cgm"].to_numpy(float), base_b3, "")
    rep_scores = {m: float(np.nanmax(np.abs(check[m][rows] - scores(G, m)[0][rows]))) for m in MODELS}
    out: dict = {"osoba": person, "faldy": clean, "epizody": int(mask.sum()), "powtarzalnosc_wyjsc": rep, "powtarzalnosc_wynikow": rep_scores,
                 "scenariusze": {}, "bazowo": {}}  # fmt: skip
    for m in POLICIES:
        s_ = sf.summarize(S, epf, sims[m], sims["b3_uls"], clean, mask, G["budgets"], sf.KIND[m] == "mgdl")
        out["bazowo"][m] = {k: s_[k] for k in ("ostrzezone", "ostrzezone_dzien", "ostrzezone_noc", "wyprzedzenie_min", "falszywe_dzien_na_dobe",
                                               "falszywe_noc_na_tydzien")} | {"roznica": (s_.get("roznica_b3_uls") or {}).get("razem")}  # fmt: skip
    for key, d in data.items():
        sc_k = offline_scores(G, idx, lg, out_dir / "B", d["cgm"], d["b3_uls"], key)
        res_k = {}
        for m in POLICIES:
            r = thr.evaluate_rule(d["ctx"], sims[m]["_tab"], sc_k[m], sims[m]["_th"], S["month"], epf, *G["budgets"], kind=sf.KIND[m], cost=ev.COST,
                                  score_on=sc_k["B_on"] if m == "B" else None)  # fmt: skip
            res_k[m] = r
        sc_out = {"opis": offline.SCENARIOS[key]["opis"], "dane": d["info"], "polityki": {}}
        for m in POLICIES:
            s_ = sf.summarize(S, epf, res_k[m], res_k["b3_uls"], clean, mask, G["budgets"], sf.KIND[m] == "mgdl")
            changed = int((mask & (res_k[m]["_leads"] != sims[m]["_leads"])).sum())
            sc_out["polityki"][m] = {k: s_[k] for k in ("ostrzezone", "ostrzezone_dzien", "ostrzezone_noc", "wyprzedzenie_min", "falszywe_dzien_na_dobe",
                                                        "falszywe_noc_na_tydzien")} | {"roznica": (s_.get("roznica_b3_uls") or {}).get("razem"),
                                                                                         "epizody_zmienione": changed}  # fmt: skip
        out["scenariusze"][key] = sc_out
        log(f"  ocena {key}: {time.time() - t0:.0f} s")
    out["czas_s"] = round(time.time() - t0)
    return out


def write_offline(res: dict, pdir: Path) -> Path:
    wdir = pdir / "wyniki"
    (wdir / "etap-g-offline.json").write_text(json.dumps(res, ensure_ascii=False, indent=1, default=float) + "\n", encoding="utf-8")
    w = [f"# Etap G: test „telefon offline” ({res['osoba']})\n"]
    rp, rs = res["powtarzalnosc_wyjsc"], res["powtarzalnosc_wynikow"]
    w.append(f"Fałdy czyste ({', '.join(res['faldy'])}), {res['epizody']} epizodów. Modele w wersji douczonej uczone od nowa tym samym przepisem; największa "
             f"różnica wyjść względem etapu E: A {rp['A']:.2g}, K {rp['K']:.2g}, B {rp['B']:.2g}; wyników po mapie Platta: "
             + ", ".join(f"{m} {v:.2g}" for m, v in rs.items()) + ". Progi z reguły na danych bazowych (jak w produkcji); alarm B0-rodzina z opóźnionych "
             "odczytów. Etykiety i klasy alarmów bez zmian.\n")  # fmt: skip
    rows = []
    for m in POLICIES:
        b = res["bazowo"][m]
        rows.append([SHORT[m], "bazowo", fpct(b["ostrzezone"], 0), fpct(b["ostrzezone_dzien"], 0), fpct(b["ostrzezone_noc"], 0), fnum(b["wyprzedzenie_min"], 1),
                     _ci(b["roznica"]) if m != "b3_uls" else "0", fnum(b["falszywe_dzien_na_dobe"], 2), fnum(b["falszywe_noc_na_tydzien"], 2), ""])  # fmt: skip
        for key, sc_ in res["scenariusze"].items():
            x = sc_["polityki"][m]
            rows.append([SHORT[m], key, fpct(x["ostrzezone"], 0), fpct(x["ostrzezone_dzien"], 0), fpct(x["ostrzezone_noc"], 0), fnum(x["wyprzedzenie_min"], 1),
                         _ci(x["roznica"]) if m != "b3_uls" else "0", fnum(x["falszywe_dzien_na_dobe"], 2), fnum(x["falszywe_noc_na_tydzien"], 2),
                         x["epizody_zmienione"]])  # fmt: skip
    w.append("Scenariusze: " + "; ".join(f"{k}: {v['opis']} ({v['dane']['opoznione_dokumenty']} dokumentów w {v['dane']['godziny_z_opoznieniem']} godzinach)"
                                         for k, v in res["scenariusze"].items()) + ".\n")  # fmt: skip
    w.append(md_table(["polityka", "dane", "ostrz.", "dzień", "noc", "wyprz. (min)", "różnica wobec P_darmowa", "fałsz. dzień/dobę", "fałsz. noc/tydz.",
                       "epizody ze zmianą"], rows))  # fmt: skip
    w.append(f"Czas: {res['czas_s']} s.\n")
    (wdir / "etap-g-offline.md").write_text("\n".join(w) + "\n", encoding="utf-8")
    return wdir / "etap-g-offline.md"


def _ci(d: dict | None) -> str:
    return "–" if not d else f"{fnum(d['roznica_min'], 1)} [{fnum(d['ci'][0], 1)}; {fnum(d['ci'][1], 1)}]"


def _row(name: str, s: dict, with_diff: bool) -> list:
    k = s.get("koszt_dla_rodziny") or {}
    d = s.get("roznica_b3_uls") or {}
    worst = ", ".join(str(x) for x in k.get("najgorsze_noce", [])) or "–"
    return [name, fpct(s["ostrzezone"], 0), fpct(s["ostrzezone_dzien"], 0), fpct(s["ostrzezone_noc"], 0), fnum(s["wyprzedzenie_min"], 1),
            _ci(d.get("razem")) if with_diff else "0", fnum(s["falszywe_dzien_na_dobe"], 2), fnum(s["falszywe_noc_na_tydzien"], 2),
            fnum(k.get("dodatkowe_dzien_na_dobe"), 1), fnum(k.get("dodatkowe_noc_na_tydzien"), 1), worst, s.get("wynik") or ""]  # fmt: skip


HEAD = ["polityka", "ostrz. ≥ 15 min", "dzień", "noc", "wyprz. (min)", "różnica wobec P_darmowa (min)", "fałsz. dzień/dobę", "fałsz. noc/tydz.",
        "dodatkowe powiad. dzień/dobę", "noc/tydz.", "5 najgorszych nocy", "wynik (PLAN 3.3)"]  # fmt: skip


def write(res: dict, pdir: Path) -> Path:
    wdir = pdir / "wyniki"
    wdir.mkdir(exist_ok=True)
    (wdir / "etap-g.json").write_text(json.dumps(res, ensure_ascii=False, indent=1, default=float) + "\n", encoding="utf-8")
    w = [f"# Etap G: karta przewagi v1-rozwojowa ({res['osoba']})\n"]
    w.append(f"Reguła progu: wariant {res['wariant_progu']} ({res['regula']}; wybór właściciela po etapie F), koszt z wyraźnie fałszywych powiadomień, "
             "szukanie od strony ostrożnej, 0,75 budżetu, histereza. P_model = B0-rodzina ∪ model (etap E, wersja douczona, zespół 5 ziaren), P_darmowa = "
             f"B0-rodzina ∪ B3-ULS. Epizody poziomu 1: {res['epizody']} (czyste {res['epizody_poziomy']['czyste']}: dzień {res['epizody_czyste_dzien_noc'][0]}, "
             f"noc {res['epizody_czyste_dzien_noc'][1]}; strojenia {res['epizody_poziomy']['strojenia']}; opisowe {res['epizody_poziomy']['opisowe']}). Opóźnienie "
             "dostarczenia jest w `known_at`, więc wyprzedzenie liczy się od chwili dostępności danych.\n")  # fmt: skip
    w.append("Adnotacje: " + "; ".join(res["adnotacje"]) + ".\n")
    for g, title in (("czyste", "Karta: fałdy czyste (wynik główny)"), ("strojenia", "Fałdy strojenia (osobno)"), ("opisowe", "Fałdy opisowe (2025-11, 2026-10)")):
        w.append(f"## {title}\n")
        rows = []
        for name in ("b0_70", "b0_rodzina"):
            b = res["b0"][name]
            rows.append([NAMES[name], fpct(b[g]["ostrzezone"], 0), fpct(b[f"{g}: dzień"]["ostrzezone"], 0), fpct(b[f"{g}: noc"]["ostrzezone"], 0),
                         fnum(b[g]["wyprzedzenie_min"], 1), "", "", "", "", "", "", ""])  # fmt: skip
        rows.append(_row(NAMES["b3_uls"], res["polityki"]["b3_uls"][g], False))
        for m in MODELS:
            rows.append(_row(NAMES[m], res["polityki"][m][g], True))
        w.append(md_table(HEAD, rows))
        if g == "czyste":
            a = res["polityki"]["A"]["czyste"]
            d = a["roznica_b3_uls"]["razem"]
            k = a["koszt_dla_rodziny"]
            n = res["epizody_poziomy"]["czyste"]
            b0 = res["b0"]["b0_rodzina"]["czyste"]
            w.append(f"Po ludzku (A): na {n} epizodów niskich dzisiejszy alarm GlucareHub ostrzegał co najmniej 15 min wcześniej {fpct(b0['ostrzezone'], 0)} z nich. "
                     f"Z modelem A ostrzeżonych było {fpct(a['ostrzezone'], 0)}, średnio {fnum(a['wyprzedzenie_min'], 1)} min wcześniej, czyli o {fnum(d['roznica_min'], 1)} min "
                     f"[{fnum(d['ci'][0], 1)}; {fnum(d['ci'][1], 1)}] więcej niż z darmową prognozą B3-ULS, kosztem {fnum(k['dodatkowe_noc_na_tydzien'], 1)} dodatkowych "
                     f"powiadomień na tydzień w nocy i {fnum(k['dodatkowe_dzien_na_dobe'], 1)} na dobę w dzień (z ponowieniami, poza alarmem GlucareHub).\n")  # fmt: skip
    w.append("## Analizy czułości (fałdy czyste, progi strojone od nowa)\n")
    rows = []
    for name, title in (("8a", "(a) prawdopodobnie leczony"), ("8b", "(b) „prawie” od 90")):
        for m in POLICIES:
            s = res["analizy_czulosci"][name][m]
            rows.append([title, SHORT[m], fpct(s["ostrzezone"], 0), _ci((s.get("roznica_b3_uls") or {}).get("razem")) if m != "b3_uls" else "0",
                         fnum(s["falszywe_dzien_na_dobe"], 2), fnum(s["falszywe_noc_na_tydzien"], 2)])  # fmt: skip
    w.append(md_table(["analiza", "polityka", "ostrz.", "różnica (min)", "fałsz. dzień/dobę", "fałsz. noc/tydz."], rows))
    w.append("## Rozrzut ziaren (fałdy czyste, każde ziarno z własnym progiem)\n")
    rows = [[SHORT[m], f"{fnum(100 * z['ostrzezone']['sd'], 1)} pp ({fpct(z['ostrzezone']['min'], 0)}–{fpct(z['ostrzezone']['max'], 0)})",
             f"{fnum(100 * z['ostrzezone_dzien']['sd'], 1)} / {fnum(100 * z['ostrzezone_noc']['sd'], 1)} pp", f"{fnum(z['roznica_min']['sd'], 2)} min"]
            for m, z in res["ziarna"].items()]  # fmt: skip
    w.append(md_table(["model", "ostrzeżone: odch. (zakres)", "dzień / noc", "różnica wobec P_darmowa: odch."], rows))
    w.append("## Według sensora (fałdy czyste)\n")
    rows = []
    for m, d in res["wedlug_sensora"].items():
        for s, x in d.items():
            ci = f" [{fnum(x['ci'][0], 1)}; {fnum(x['ci'][1], 1)}]" if "ci" in x else ""
            rows.append([SHORT[m], s, x["epizody"], fpct(x["ostrzezone"], 0), fpct(x["ostrzezone_p_darmowa"], 0), fnum(x["roznica_min"], 1) + ci])
    w.append(md_table(["model", "sensor", "epizody", "ostrz. P_model", "ostrz. P_darmowa", "różnica (min)"], rows))
    w.append("## Według miesiąca\n")
    rows = []
    for r in res["wedlug_miesiaca"]:
        cells = [f"{r['fald']} ({r['poziom'][:4]}.)", r["epizody"]]
        for m in POLICIES:
            x = r[m]
            cells.append(f"{fpct(x['ostrzezone'], 0)}" + ("" if m == "b3_uls" else f", {fnum(x.get('roznica_min'), 1)} min")
                         + f"; {fnum(x['falszywe_dzien_na_dobe'], 2)} / {fnum(x['falszywe_noc_na_tydzien'], 2)}" + ("*" if x["okno_niepelne"] else ""))
        rows.append(cells)
    w.append("Ostrzeżone ≥ 15 min, różnica wobec P_darmowa (średnia), fałszywe powiadomienia dzień/dobę / noc/tydzień; * okno niepełne (próg nieokreślony, "
             "bez alarmu sygnału).\n")  # fmt: skip
    w.append(md_table(["fałd", "epizody"] + [SHORT[m] for m in POLICIES], rows))
    w.append("![Krzywe](etap-g-krzywe.png)\n")
    w.append("## Przegląd przypadków (fałdy czyste, A wobec P_darmowa)\n")
    rows = []
    for name, x in res["przypadki"].items():
        rows.append([name.replace("_", " "), x["epizody"], x["w_nocy"], ", ".join(f"{k} {v}" for k, v in x["sensory"].items()), fnum(x["mediana_wyprzedzenia_min"], 1),
                     x["weglowodany_2h_przed"], x["insulina_1h_przed"], x["wykresy"]])  # fmt: skip
    w.append(md_table(["przypadki", "epizody", "w nocy", "sensor", "mediana wyprz. (min)", "węglowodany 2 h przed", "insulina 1 h przed", "wykresy"], rows))
    w.append("Wykresy w wyniki/przypadki-g/ (tylko lokalnie, do przeglądu przez właściciela).\n")
    p = res["porownania_oof"]
    w.append(f"Porównania z wynikami poza próbą (PLAN 1.4): D {p['D']}, E {p['E']}, F {p['F']}, G {p['G']}. Czas: {res['czas_s']} s.\n")
    (wdir / "etap-g.md").write_text("\n".join(w) + "\n", encoding="utf-8")
    return wdir / "etap-g.md"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--osoba", required=True)
    ap.add_argument("--dane", type=Path, default=DATA_ROOT)
    ap.add_argument("--offline", action="store_true", help="test „telefon offline” (modele douczane od nowa, wagi zapisane)")
    args = ap.parse_args(argv)
    if args.offline:
        res = run_offline(args.osoba, args.dane)
        print(f"Gotowe: {write_offline(res, args.dane / args.osoba)} ({res['czas_s']} s)")
        return 0
    res = run(args.osoba, args.dane)
    print(f"Gotowe: {write(res, args.dane / args.osoba)} ({res['czas_s']} s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
