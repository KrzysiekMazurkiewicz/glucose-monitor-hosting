"""Etap C (TRENING.md 7): punkty odniesienia z PLAN.md 4 na 10 fałdach z poziomami, z regułą progu (wariant 1: ostatnie
90 dni z danymi i wynikami poza próbą), histerezą (TRENING.md 5.4), kalibracją na 0,75 budżetu i minimum 30/60 dni wyników
poza próbą (dzień/noc). Dni kalibracji jak w etapie 2: od fałdu wewnętrznego (2025-10), te same dla punktów odniesienia
i modeli, więc w listopadzie (31 dni) próg nocy jest nieokreślony.

Do tego karta v0 dla B3-ULS na fałdach XI, XII, III, IV w trzech wersjach: (a) jak w etapie 2 (bez histerezy, pełny
budżet), które musi się zgadzać z `wyniki-v0.json` (progi identyczne, odsetek ostrzeżonych ≥ 15 min ± 2 pp); (b) z samą
histerezą; (c) z całym etapem C, czyli nowy punkt odniesienia. Od 11.10.2026 (TRENING.md 5.4 po etapie D, PLAN 13.19)
wersja (c) i wszystkie polityki liczą koszt do budżetu z wyraźnie fałszywych powiadomień (`ev.COST`), szukają progu od
strony ostrożnej (`ev.SCAN`) i oznaczają politykę z alarmem włączonym dłużej niż 25% czasu w fałdzie jako zdegenerowaną;
(a) i (b) zostają przy regule z etapu 2.

Wynik w ml/data/<osoba>/wyniki/: etap-c.json, etap-c.md, etap-c-krzywe.png. Tylko podsumowania.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd

from ghml import baselines as bl
from ghml import curves as cv
from ghml import evaluate as ev
from ghml import normalize as nz
from ghml import track1 as t1
from ghml.build import policy_from, prepare
from ghml.export import DATA_ROOT
from ghml.inventory import C1, C2, GRID, INK2, MUTED, SURFACE, _style, fnum, fpct, md_table
from ghml.splits import LEVELS, Split, load_config

CARD_FOLDS = ("2025-11", "2025-12", "2026-03", "2026-04")
CARD_MASK = "pierwotne fałdy karty v0 (XI, XII, III, IV)"
TOL_PP, TOL_COST = 0.02, 0.2
PANELS = ("b0_prog", "b1", "b3", "b4_wierny", "b4_5min", "b5_min", "b6")
SHORT = {"b0_prog": "B0-próg", "b0_prog_spadek": "B0-próg-spadek", "b1": "B1: szybki spadek", "b3": "B3: trend liniowy", "b3_uls": "B3-ULS",
         "b4_wierny": "B4-wierny (AR2)", "b4_5min": "B4-5min", "b5_min": "B5: AAPS (minimum)", "b5_uam": "B5: AAPS (UAM)", "b5_zero": "B5-mimo-zera",
         "b6": "B6: carbsReq", "c1": "C1: B5, inaczej B4-5min", "b0_rodzina": "B0-rodzina", "b0_70": "B0-70"}  # fmt: skip
SETTINGS = {"etap2": {"kind": None, "factor": 1.0, "min_days": (0, 0), "scan": "od_czulego", "cost": "wlaczenia"},
            "histereza": {"factor": 1.0, "min_days": (0, 0), "scan": "od_czulego", "cost": "wlaczenia"},
            "etap_c": {"factor": ev.CAL_FACTOR, "min_days": ev.MIN_OOF_DAYS, "scan": ev.SCAN, "cost": ev.COST}}  # fmt: skip


def setup(person: str, data_root: Path, log=print, ka: dict | None = None) -> dict:
    """Wszystko do oceny polityk na fałdach. `ka`: inne reguły `known_at` niż zamrożone (kontrola J0.3): wtedy zbiór i widoki
    liczą się od nowa w pamięci, z tymi regułami."""
    cfg = load_config(person)
    split = Split.from_config(cfg)
    pdir = data_root / person
    dev_end = split.data_end_ms
    raw = {c: [d for d in nz.iter_raw(pdir / "raw" / f"{c}.jsonl") if (nz.event_time_ms(d, c) or 0) <= dev_end] for c in ("entries", "treatments", "devicestatus")}
    if ka is None:
        ds = pd.read_parquet(pdir / "dataset-v2.parquet")
        ka = json.loads((pdir / "known_at.json").read_text())
    else:
        from ghml.build import frame

        ds = frame(person, data_root, log=log, ka_override=ka)[0]
    prep = prepare(raw["entries"], raw["treatments"], raw["devicestatus"], policy_from(ka))
    rules = {"urgent_low": cfg["b0_rodzina"]["urgent_low"], "low": cfg["b0_rodzina"]["low"]}
    b0 = bl.simulate_b0_fast(prep.cgm["t"], prep.cgm["sgv"], prep.cgm["known"], int(ds["t"].min()), dev_end, rules=rules)
    b0_70 = bl.simulate_b0_fast(prep.cgm["t"], prep.cgm["sgv"], prep.cgm["known"], int(ds["t"].min()), dev_end, rules={"low": 70})
    ctx = t1.make_ctx(prep, ds, dev_end, b0)
    t0 = time.time()
    scores = t1.baseline_scores(prep, ds)
    log(f"  wyniki punktów odniesienia: {time.time() - t0:.0f} s")
    per = t1.periods(split)
    folds = list(split.folds)
    month = pd.to_datetime(ctx.t, unit="ms", utc=True).tz_convert(nz.TZ).strftime("%Y-%m").to_numpy()
    epf, epf2 = t1.episode_frame(ctx, ctx.eps, {f: f for f in folds}), t1.episode_frame(ctx, ctx.eps2, {f: f for f in folds})
    levels = {f: split.fold_level(f) for f in folds}
    for e in (epf, epf2):
        e["poziom"] = e["fald"].map(levels)
    return {"cfg": cfg, "split": split, "pdir": pdir, "ds": ds, "ctx": ctx, "scores": scores, "folds": folds, "month": month, "epf": epf,
            "epf2": epf2, "levels": levels, "cal": t1.calibration_masks(ctx, split, ctx.t >= per[0][2]), "b0": b0, "b0_70": b0_70, "dev_end": dev_end,
            "prep": prep}  # fmt: skip


def policy(S: dict, key: str, setting: str) -> dict:
    p = SETTINGS[setting]
    kind = "bez" if setting == "etap2" else t1.BASELINE_KIND[key]
    bud = (S["cfg"]["budzety"]["dzien_na_dobe"], S["cfg"]["budzety"]["noc_na_tydzien"])
    return t1.run_policy(S["ctx"], S["scores"][key].to_numpy(), S["folds"], S["cal"], t1.CANDIDATES[key], ev.MAIN, S["epf"], S["epf2"], S["month"],
                         kind=kind, factor=p["factor"], min_days=p["min_days"], budgets=bud, scan=p["scan"], cost=p["cost"])  # fmt: skip


def present_levels(S: dict) -> tuple[str, ...]:
    return tuple(lvl for lvl in LEVELS if lvl in set(S["levels"].values()))


def masks(S: dict) -> dict[str, np.ndarray]:
    epf = S["epf"]
    out = {}
    for lvl in ("wszystkie",) + present_levels(S):
        base = np.ones(len(epf), dtype=bool) if lvl == "wszystkie" else (epf["poziom"] == lvl).to_numpy()
        out[lvl], out[f"{lvl}: dzień"], out[f"{lvl}: noc"] = base, base & ~epf["noc"].to_numpy(), base & epf["noc"].to_numpy()
    if set(CARD_FOLDS) <= set(S["folds"]):
        out[CARD_MASK] = epf["fald"].isin(CARD_FOLDS).to_numpy()
    return out


def card_numbers(res: dict, S: dict) -> dict:
    m = masks(S)[CARD_MASK]
    rows = {f: {"prog_dzien": res["progi"][f]["dzien"], "prog_noc": res["progi"][f]["noc"],
                "falszywe": res["klasy_fald"][f]["falszywy"], **t1.cost_on(res, [f])} for f in CARD_FOLDS}  # fmt: skip
    return {"epizody": int(m.sum()), "ostrzezone": float((res["leads"][m] > 0).mean()), "wyprzedzenie_min": float(res["leads"][m].mean() / 60_000),
            "koszt": t1.cost_on(res, list(CARD_FOLDS)), "faldy": rows}  # fmt: skip


def stage2_gate(a: dict, ref: dict) -> dict:
    """Karta v0 kodem etapu 2 kontra zapisane wyniki etapu 2 (wyniki-v0.json): progi i odsetek ostrzeżonych."""
    ref_th = ref["warianty_progi"]["glowny"]["b3_uls"]
    ref_card = ref["podsumowania"]["glowny"]["b3_uls"][CARD_MASK]
    same_th = all(abs(a["faldy"][f]["prog_dzien"] - ref_th[f]["dzien"]) < 1e-9 and abs(a["faldy"][f]["prog_noc"] - ref_th[f]["noc"]) < 1e-9 for f in CARD_FOLDS)
    d_pp = a["ostrzezone"] - ref_card["ostrzezone"]
    return {"progi_identyczne": bool(same_th), "roznica_ostrzezonych_pp": float(100 * d_pp), "etap2_ostrzezone": ref_card["ostrzezone"],
            "etap2_wyprzedzenie_min": ref_card["wyprzedzenie_min"], "zgodne": bool(same_th and abs(d_pp) <= TOL_PP)}  # fmt: skip


def level_summary(res: dict, S: dict) -> dict:
    out = {}
    by_level = {lvl: [f for f in S["folds"] if S["levels"][f] == lvl] for lvl in present_levels(S)}
    for name, m in masks(S).items():
        out[name] = t1.summary(res, S["epf"], m)
    out["koszt"] = {lvl: t1.cost_on(res, S["folds"] if lvl == "wszystkie" else by_level[lvl]) for lvl in ("wszystkie",) + present_levels(S)}
    out["progi"] = {f: {k: (None if isinstance(v, float) and not np.isfinite(v) else v) for k, v in p.items()} for f, p in res["progi"].items()}
    out["klasy"] = res["klasy"]
    return out


def b0_policy(S: dict, sim) -> dict:
    ctx, epf, epf2 = S["ctx"], S["epf"], S["epf2"]
    on = np.zeros(ctx.t.size, dtype=bool)
    for _r, since, end in sim.episodes:
        on |= (ctx.t >= since) & (ctx.t < (end if end is not None else S["dev_end"] + 1))
    res = {"leads": ev.episode_leads(ctx, [ctx.eps[k] for k in epf["k"]], on, with_b0=False),
           "leads2": ev.episode_leads(ctx, [ctx.eps2[k] for k in epf2["k"]], on, with_b0=False)}  # fmt: skip
    return {name: t1.summary(res, epf, m) for name, m in masks(S).items()}


def curves_for(S: dict, keys, n_boot: int = 1000) -> tuple[dict, np.ndarray, np.ndarray]:
    clean = [f for f in S["folds"] if S["levels"][f] == "czyste"]
    epf = S["epf"][S["epf"]["poziom"] == "czyste"].reset_index(drop=True)
    fr = cv.frame(S["ctx"], epf, clean, S["month"])
    w = cv.weights(fr.n_blocks, n_boot, seed=t1.SEED)
    xs_d, xs_n = np.linspace(0, 3, 121), np.linspace(0, 1, 101)
    out = {}
    for k in keys:
        d = cv.decompose(S["ctx"], fr, S["scores"][k].to_numpy(), clean, S["month"], epf, kind=t1.BASELINE_KIND[k], cost=ev.COST)
        out[k] = cv.band(cv.rates(fr, d, w), xs_d, xs_n)
    return out, xs_d, xs_n


def chart(curves: dict, points: dict, path: Path, budgets: tuple[float, float], panels=PANELS, names: dict | None = None,
          ref_label: str = "B3-ULS (P_darmowa)", point_label: str = "punkt pracy: wariant 1, kalibracja na 0,75 budżetu") -> None:  # fmt: skip
    """Małe wykresy jak w karcie v0: w każdym jeden punkt odniesienia (niebieski, z pasmem 95%) na tle B3-ULS (szary) i punkt
    pracy z reguły progu (pomarańczowy); wiersze dzień i noc, fałdy czyste, histereza z etapu C."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.lines import Line2D

    parts = (("dzien", "Dzień 07–22", "fałszywe powiadomienia na dobę", 3.0, budgets[0]),
             ("noc", "Noc 22–07", "fałszywe powiadomienia na noc", 1.0, budgets[1] / 7))  # fmt: skip
    names = names or SHORT
    fig, axes = plt.subplots(2, len(panels), figsize=(max(2.3 * len(panels), 7.5), 5.8), facecolor=SURFACE, sharey=True, squeeze=False)
    for row, (part, label, xlabel, xmax, budget) in enumerate(parts):
        ref = curves["b3_uls"][part]
        for col, k in enumerate(panels):
            ax = axes[row, col]
            _style(ax, names[k] if row == 0 else None)
            ax.grid(axis="x", color=GRID, linewidth=0.8)
            ax.fill_between(ref["x"], 100 * ref["lo"], 100 * ref["hi"], step="post", color=MUTED, alpha=0.18, linewidth=0)
            ax.step(ref["x"], 100 * ref["y"], where="post", color=MUTED, linewidth=1.5)
            c = curves[k][part]
            ax.fill_between(c["x"], 100 * c["lo"], 100 * c["hi"], step="post", color=C1, alpha=0.2, linewidth=0)
            ax.step(c["x"], 100 * c["y"], where="post", color=C1, linewidth=2)
            ax.axvline(budget, color=INK2, linewidth=0.8, linestyle=(0, (2, 2)))
            x, y = points[k][part]
            if np.isfinite(x) and np.isfinite(y) and x <= xmax:
                ax.plot([x], [100 * y], "o", color=C2, markersize=6, markeredgecolor=SURFACE, zorder=4)
            ax.set_xlim(0, xmax)
            ax.set_ylim(0, 100)
            ax.set_xlabel(xlabel, fontsize=7.5, color=INK2)
            if col == 0:
                ax.set_ylabel(f"{label}\n% epizodów ostrzeżonych ≥ 15 min", fontsize=8, color=INK2)
    handles = [Line2D([], [], color=C1, linewidth=2, label="punkt odniesienia z tytułu (pasmo 95%)"),
               Line2D([], [], color=MUTED, linewidth=1.5, label=ref_label),
               Line2D([], [], color=C2, marker="o", linestyle="none", label=point_label),
               Line2D([], [], color=INK2, linewidth=0.8, linestyle=(0, (2, 2)), label="budżet: dzień 1 na dobę, noc 2 na tydzień (powiadomienia)")]  # fmt: skip
    fig.legend(handles=handles, loc="lower center", bbox_to_anchor=(0.5, 0.035), ncol=4, fontsize=7.5, frameon=False, labelcolor=INK2)
    fig.text(0.01, 0.008, "Każda polityka razem z B0-rodzina, z histerezą (TRENING.md 5.4). Koszt: wyraźnie fałszywe powiadomienia (włączenie "
             "i ponowienia co 30 min). Fałdy czyste; krzywe: próg dobrany osobno w każdym miesiącu, czyli górna granica. Pasma: bootstrap "
             "blokowy po dobach.", fontsize=7, color=MUTED)  # fmt: skip
    fig.tight_layout(rect=(0, 0.1, 1, 1))
    fig.savefig(path, dpi=150, facecolor=SURFACE)
    plt.close(fig)


def run(person: str, data_root: Path = DATA_ROOT, log=print) -> dict:
    t0 = time.time()
    S = setup(person, data_root, log)
    ref = json.loads((S["pdir"] / "wyniki-v0.json").read_text(encoding="utf-8"))
    card = {s: card_numbers(policy(S, "b3_uls", s), S) for s in SETTINGS}
    gate = stage2_gate(card["etap2"], ref)
    log(f"  karta v0 B3-ULS: {time.time() - t0:.0f} s; zgodna z etapem 2: {gate['zgodne']}")
    out: dict = {"osoba": person, "foldy": S["folds"], "poziomy": S["levels"], "epizody": len(S["epf"]),
                 "epizody_poziomy": {lvl: int((S["epf"]["poziom"] == lvl).sum()) for lvl in LEVELS[:3]},
                 "ustawienia": {"wariant_progu": "1 (90 dni)", "kalibracja": ev.CAL_FACTOR, "minimum_dni": list(ev.MIN_OOF_DAYS),
                                "histereza": t1.BASELINE_KIND, "budzety": S["cfg"]["budzety"], "kierunek_szukania": ev.SCAN,
                                "jednostka_kosztu": ev.COST, "zdegenerowana_powyzej": ev.DEGENERATE_SHARE},
                 "karta_b3_uls": card, "bramka_etapu_2": gate, "polityki": {}}  # fmt: skip
    if not gate["zgodne"]:
        out["STOP"] = "karta v0 dla B3-ULS nie odtwarza etapu 2 (TRENING.md 7, etap C)"
        return out
    pol = {}
    for k in t1.BASELINES:
        pol[k] = policy(S, k, "etap_c")
        out["polityki"][k] = level_summary(pol[k], S)
        log(f"  {k}: {time.time() - t0:.0f} s")
    out["polityki"]["b0_rodzina"] = b0_policy(S, S["b0"])
    out["polityki"]["b0_70"] = b0_policy(S, S["b0_70"])
    clean = [f for f in S["folds"] if S["levels"][f] == "czyste"]
    curves, _, _ = curves_for(S, ("b3_uls",) + PANELS)
    pts = {}
    for k in ("b3_uls",) + PANELS:
        c = t1.cost_on(pol[k], clean)
        sd, sn = out["polityki"][k]["czyste: dzień"], out["polityki"][k]["czyste: noc"]
        pts[k] = {"dzien": (c["falszywe_dzien_na_dobe"], sd["ostrzezone"]), "noc": (c["falszywe_noc_na_tydzien"] / 7, sn["ostrzezone"])}
    out["_krzywe"], out["_punkty"] = curves, pts
    out["czas_s"] = round(time.time() - t0)
    return out


def write(res: dict, pdir: Path) -> Path:
    wdir = pdir / "wyniki"
    wdir.mkdir(exist_ok=True)
    keep = {k: v for k, v in res.items() if not k.startswith("_")}
    (wdir / "etap-c.json").write_text(json.dumps(keep, ensure_ascii=False, indent=1, default=float) + "\n", encoding="utf-8")
    if "STOP" in res:
        return wdir / "etap-c.json"
    bud = res["ustawienia"]["budzety"]
    chart(res["_krzywe"], res["_punkty"], wdir / "etap-c-krzywe.png", (bud["dzien_na_dobe"], bud["noc_na_tydzien"]))
    w: list[str] = []
    w.append(f"# Etap C: punkty odniesienia na 10 fałdach ({res['osoba']})\n")
    w.append("Reguła progu wariant 1 (ostatnie 90 dni z danymi i wynikami poza próbą, od fałdu wewnętrznego 2025-10), kalibracja na "
             f"{fnum(ev.CAL_FACTOR, 2)} budżetu, minimum {ev.MIN_OOF_DAYS[0]}/{ev.MIN_OOF_DAYS[1]} dni (dzień/noc), próg szukany od strony ostrożnej "
             "(najczulszy przed pierwszym przekroczeniem budżetu), koszt do budżetu = wyraźnie fałszywe powiadomienia (włączenie i ponowienia "
             f"co 30 min; TRENING.md 5.4 po etapie D, PLAN 13.19), polityka z alarmem włączonym dłużej niż {fpct(ev.DEGENERATE_SHARE, 0)} czasu z danymi "
             "w którymś fałdzie oznaczona jako zdegenerowana (nieważna), histereza z TRENING.md 5.4 "
             "(mg/dL: wyłączenie przy prognozie wyżej niż próg + 5 przez 2 kroki; reguły względne: poniżej 0,8·progu przez 2 kroki). "
             f"Epizody poziomu 1: {res['epizody']} (czyste {res['epizody_poziomy']['czyste']}, strojenia {res['epizody_poziomy']['strojenia']}, "
             f"opisowe {res['epizody_poziomy']['opisowe']}). Każda polityka razem z B0-rodzina.\n")  # fmt: skip
    g, cards = res["bramka_etapu_2"], res["karta_b3_uls"]
    w.append("## Karta v0 dla B3-ULS (fałdy XI, XII, III, IV)\n")
    w.append(f"Bramka: kod etapu 2 na dataset-v2 kontra wyniki-v0.json: progi identyczne: {'tak' if g['progi_identyczne'] else 'NIE'}, różnica odsetka "
             f"ostrzeżonych {fnum(g['roznica_ostrzezonych_pp'], 2)} pp (tolerancja 2 pp); {'ZGODNE' if g['zgodne'] else 'NIEZGODNE: STOP'}.\n")  # fmt: skip
    rows = []
    for s, name in (("etap2", "etap 2 (bez histerezy, pełny budżet, koszt z włączeń)"), ("histereza", "z histerezą, pełny budżet, koszt z włączeń"),
                    ("etap_c", "etap C: histereza, 0,75 budżetu, minimum dni, koszt z powiadomień, szukanie od ostrożnego")):  # fmt: skip
        c = cards[s]
        k = c["koszt"]
        rows.append([name, c["epizody"], fpct(c["ostrzezone"], 1), fnum(c["wyprzedzenie_min"], 1), fnum(k["falszywe_wlaczenia_dzien_na_dobe"], 2),
                     fnum(k["falszywe_wlaczenia_noc_na_tydzien"], 2), fnum(k["falszywe_powiadomienia_dzien_na_dobe"], 2),
                     fnum(k["falszywe_powiadomienia_noc_na_tydzien"], 2), fnum(k["powiadomienia_dzien_na_dobe"], 2)])  # fmt: skip
    w.append(md_table(["ustawienia", "epizody", "ostrzeżone ≥ 15 min", "wyprzedzenie (min)", "fałsz. włączenia dzień/dobę", "noc/tydzień",
                       "fałsz. powiadomienia dzień/dobę", "noc/tydzień", "wszystkie powiadomienia dzień/dobę"], rows))  # fmt: skip
    rows = []
    for f in CARD_FOLDS:
        a, c = cards["etap2"]["faldy"][f], cards["etap_c"]["faldy"][f]
        rows.append([f, f"{fnum(a['prog_dzien'], 0)} / {fnum(a['prog_noc'], 0)}", f"{fnum(c['prog_dzien'], 0)} / {fnum(c['prog_noc'], 0)}",
                     f"{fnum(a['falszywe_wlaczenia_dzien_na_dobe'], 2)} → {fnum(c['falszywe_wlaczenia_dzien_na_dobe'], 2)}",
                     f"{fnum(a['falszywe_wlaczenia_noc_na_tydzien'], 2)} → {fnum(c['falszywe_wlaczenia_noc_na_tydzien'], 2)}",
                     f"{fnum(c['falszywe_powiadomienia_dzien_na_dobe'], 2)} / {fnum(c['falszywe_powiadomienia_noc_na_tydzien'], 2)}"])  # fmt: skip
    w.append(md_table(["fałd", "próg dzień / noc (etap 2)", "próg dzień / noc (etap C)", "fałsz. włączenia dzień/dobę", "noc/tydzień",
                       "etap C: fałsz. powiadomienia dzień / noc"], rows))  # fmt: skip
    w.append("## Punkty odniesienia na 10 fałdach (etap C)\n")
    rows = []
    for k in ("b0_rodzina", "b0_70") + t1.BASELINES:
        p = res["polityki"][k]
        cst = p.get("koszt", {})
        cz = cst.get("czyste", {})
        wsz = cst.get("wszystkie", {})
        bad = sorted(set(cz.get("zdegenerowane_faldy", [])) | set(wsz.get("zdegenerowane_faldy", [])))
        name = SHORT.get(k, k) + (f" (NIEWAŻNA: alarm > {fpct(ev.DEGENERATE_SHARE, 0)} czasu w {', '.join(bad)})" if bad else "")
        rows.append([name, fpct(p["czyste"]["ostrzezone"], 0), fpct(p["czyste: dzień"]["ostrzezone"], 0), fpct(p["czyste: noc"]["ostrzezone"], 0),
                     fnum(p["czyste"]["wyprzedzenie_min"], 1), fnum(cz.get("falszywe_dzien_na_dobe"), 2), fnum(cz.get("falszywe_noc_na_tydzien"), 2),
                     fnum(cz.get("powiadomienia_dzien_na_dobe"), 1), fpct(wsz.get("czas_wlaczony_max"), 0), fpct(p["wszystkie"]["ostrzezone"], 0),
                     fnum(wsz.get("falszywe_dzien_na_dobe"), 2), fnum(wsz.get("falszywe_noc_na_tydzien"), 2)])  # fmt: skip
    w.append("Ostrzeżone ≥ 15 min (fałdy czyste, razem / dzień / noc), średnie wyprzedzenie na epizod (min), wyraźnie fałszywe powiadomienia "
             "zrealizowane (dzień na dobę, noc na tydzień) i wszystkie powiadomienia sygnału w dzień na fałdach czystych, najdłuższa część czasu "
             "z danymi z włączonym alarmem polityki w jednym fałdzie; obok to samo na wszystkich 10 fałdach. B0-rodzina i B0-70 bez sygnału "
             "(koszt nie dotyczy).\n")  # fmt: skip
    w.append(md_table(["polityka", "czyste", "dzień", "noc", "wyprz. (min)", "fałsz. dzień", "fałsz. noc", "powiad. dzień", "alarm wł. (maks.)",
                       "wszystkie", "fałsz. dzień", "fałsz. noc"], rows))  # fmt: skip
    w.append("## Progi na fałdach (dzień / noc), etap C\n")
    rows = []
    for k in t1.BASELINES:
        cells = []
        for f in res["foldy"]:
            p = res["polityki"][k]["progi"][f]
            tag = ("*" if p.get("okno_niepelne_noc") else "") + ("!" if p.get("poza_budzetem_dzien") or p.get("poza_budzetem_noc") else "")
            cells.append(f"{fnum(p['dzien'], 1)} / {fnum(p['noc'], 1)}{tag}")
        rows.append([SHORT[k]] + cells)
    w.append("\\* noc nieokreślona (mniej niż 60 dni wyników poza próbą przed fałdem); ! poza budżetem na dniach kalibracji (najwyższy kandydat).\n")
    w.append(md_table(["polityka"] + [f"{f} ({res['poziomy'][f][:4]}.)" for f in res["foldy"]], rows))
    w.append("![Krzywe](etap-c-krzywe.png)\n")
    (wdir / "etap-c.md").write_text("\n".join(w) + "\n", encoding="utf-8")
    return wdir / "etap-c.md"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--osoba", required=True)
    ap.add_argument("--dane", type=Path, default=DATA_ROOT)
    args = ap.parse_args(argv)
    res = run(args.osoba, args.dane)
    path = write(res, args.dane / args.osoba)
    print(f"Gotowe: {path} ({res.get('czas_s', '–')} s)" + (f"; STOP: {res['STOP']}" if "STOP" in res else ""))
    return 0 if "STOP" not in res else 1


if __name__ == "__main__":
    sys.exit(main())
