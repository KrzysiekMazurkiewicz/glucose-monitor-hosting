"""Karta przewagi v0 (ml/PLAN.md 5 i 7): jedna strona z wynikiem toru 1 na miesiącach rozwojowych, wykresy krzywych
kompromisu, przegląd przypadków 8a do ręcznej oceny i zapis przebiegu w MLflow (plik w ml/mlruns, poza gitem).

Karta zawiera tylko podsumowania. Przegląd 8a (przebiegi CGM wokół alarmów) zostaje w ml/data/<osoba>/przeglad-8a/.
"""

from __future__ import annotations

import datetime as dt
import json
import math
import os
from pathlib import Path

import numpy as np

from ghml.export import ML_DIR
from ghml.inventory import C1, C2, C3, GRID, INK, INK2, MUTED, SURFACE, _style, fnum, fpct, md_table
from ghml.normalize import TZ
from ghml.track1 import BASELINES, MODELS, NAMES

MIN = 60_000


def _ci(c: dict) -> str:
    return f"{fnum(c['roznica_min'], 1)} min [{fnum(c['ci'][0], 1)}; {fnum(c['ci'][1], 1)}]"


SHORT = {
    "b0_prog": "B0-próg", "b0_prog_spadek": "B0-próg-spadek", "b1": "B1: szybki spadek", "b3": "B3: trend liniowy", "b3_uls": "B3-ULS",
    "b4_wierny": "B4-wierny (AR2)", "b4_5min": "B4-5min (AR2 na siatce)", "b5_min": "B5: prognoza AAPS (minimum)", "b5_uam": "B5: prognoza AAPS (UAM)",
    "b5_zero": "B5-mimo-zera", "b6": "B6: carbsReq", "c1": "C1: B5, inaczej B4-5min", "lightgbm": "LightGBM", "logistyczna": "regresja logistyczna",
    "prognoza": "alarm z prognozy", "tcn": "TCN z insuliną i posiłkami", "b0_rodzina": "B0-rodzina", "b0_70": "B0-70",
    "tcn_v2": "TCN v2 (głowica 30 min)", "tcn_v2_60": "TCN v2 (głowica 60 min)", "b0_prog_80": "B0-próg 80", "b0_prog_85": "B0-próg 85",
    "regula_60": "TCN v2 (60 min) z progiem właściciela",
}  # fmt: skip
PANELS = ("tcn_v2", "tcn", "lightgbm", "prognoza", "b5_min", "b0_prog")
OWNER_PANELS = ("tcn_v2_60", "tcn_v2", "tcn", "lightgbm", "b5_min", "b0_prog")
PANEL_TITLE = {"tcn": "TCN z insuliną i posiłkami", "lightgbm": "LightGBM", "logistyczna": "regresja logistyczna", "prognoza": "alarm z prognozy",
               "b5_min": "B5: prognoza AAPS", "b0_prog": "B0-próg", "b3_uls": "B3-ULS", "tcn_v2": "TCN v2 (30 min)", "tcn_v2_60": "TCN v2 (60 min)"}  # fmt: skip
PARTS = (("dzien", "Dzień 07–22", "fałszywe na dobę", 3.0), ("noc", "Noc 22–07", "fałszywe na noc", 1.0))


def chart_curves(res: dict, path: Path) -> None:
    """Małe wykresy: w każdym jedna polityka (niebieski, z pasmem 95%) na tle najlepszej darmowej (szary); wiersze dzień i noc."""
    import matplotlib.pyplot as plt
    from matplotlib.lines import Line2D

    B = res["budzety"]
    best = res["najlepsza_darmowa"]
    keys = [k for k in PANELS if k != best]
    fig, axes = plt.subplots(2, len(keys), figsize=(2.3 * len(keys), 5.8), facecolor=SURFACE, sharey=True, squeeze=False)
    for row, (part, label, xlabel, xmax) in enumerate(PARTS):
        budget = B["budzet_dzien_na_dobe"] if part == "dzien" else B["budzet_noc_na_noc"]
        ref = B["krzywe"][best][part]
        for col, k in enumerate(keys):
            ax = axes[row, col]
            _style(ax, PANEL_TITLE.get(k, SHORT[k]) if row == 0 else None)
            ax.grid(axis="x", color=GRID, linewidth=0.8)
            ax.fill_between(ref["x"], 100 * ref["lo"], 100 * ref["hi"], step="post", color=MUTED, alpha=0.18, linewidth=0)
            ax.step(ref["x"], 100 * ref["y"], where="post", color=MUTED, linewidth=1.5)
            c = B["krzywe"][k][part]
            ax.fill_between(c["x"], 100 * c["lo"], 100 * c["hi"], step="post", color=C1, alpha=0.2, linewidth=0)
            ax.step(c["x"], 100 * c["y"], where="post", color=C1, linewidth=2)
            ax.axvline(budget, color=INK2, linewidth=0.8, linestyle=(0, (2, 2)))
            if k == "b0_prog":
                for th in (80, 85, 90):
                    pt = B["punkty_stale"][f"b0_prog_{th}"]
                    x, y = pt[f"x_{part}"], pt[f"y_{part}"]
                    if not np.isfinite(x["est"]) or x["est"] > xmax:
                        continue
                    ax.errorbar([x["est"]], [100 * y["est"]], xerr=[[x["est"] - x["lo"]], [x["hi"] - x["est"]]],
                                yerr=[[100 * (y["est"] - y["lo"])], [100 * (y["hi"] - y["est"])]], fmt="o", color=C2, markersize=5,
                                markeredgecolor=SURFACE, elinewidth=1, capsize=0, zorder=4)  # fmt: skip
                    ax.annotate(str(th), (x["est"], 100 * y["est"]), textcoords="offset points", xytext=(-14, 5), fontsize=7, color=INK2)
            ax.set_xlim(0, xmax)
            ax.set_ylim(0, 100)
            ax.set_xlabel(xlabel, fontsize=7.5, color=INK2)
            if col == 0:
                ax.set_ylabel(f"{label}\n% epizodów ostrzeżonych ≥ 15 min", fontsize=8, color=INK2)
    handles = [Line2D([], [], color=C1, linewidth=2, label="polityka z tytułu (z pasmem 95%)"),
               Line2D([], [], color=MUTED, linewidth=1.5, label=f"najlepsza darmowa: {SHORT[best]}"),
               Line2D([], [], color=C2, marker="o", linestyle="none", label="B0-próg ze stałym progiem 80, 85, 90 mg/dL"),
               Line2D([], [], color=INK2, linewidth=0.8, linestyle=(0, (2, 2)), label="budżet: dzień 1 na dobę, noc 2 na tydzień")]  # fmt: skip
    fig.legend(handles=handles, loc="lower center", bbox_to_anchor=(0.5, 0.035), ncol=4, fontsize=7.5, frameon=False, labelcolor=INK2)
    fig.text(0.01, 0.008, f"Polityka zawsze razem z B0-rodzina. Próg dobrany osobno w każdym miesiącu fałdu ({res['foldy'][0]} … {res['foldy'][-1]}), "
             "więc krzywe pokazują górną granicę możliwości. Pasma: bootstrap blokowy po dobach.", fontsize=7, color=MUTED)  # fmt: skip
    fig.tight_layout(rect=(0, 0.1, 1, 1))
    fig.savefig(path, dpi=150, facecolor=SURFACE)
    plt.close(fig)


def chart_budget(res: dict, path: Path) -> None:
    """Wszystkie polityki przy budżecie: odsetek ostrzeżonych z przedziałem 95%, dzień i noc; modele i punkty odniesienia."""
    import matplotlib.pyplot as plt
    from matplotlib.lines import Line2D

    B = res["budzety"]
    at = B["przy_budzecie"]
    best = res["najlepsza_darmowa"]
    keys = sorted(at, key=lambda k: -(at[k]["dzien"]["est"] if np.isfinite(at[k]["dzien"]["est"]) else -1.0))
    ypos = np.arange(len(keys))[::-1]
    fig, axes = plt.subplots(1, 2, figsize=(10, 0.3 * len(keys) + 1.6), facecolor=SURFACE, sharey=True)
    for ax, (part, label, _xl, _xm) in zip(axes, PARTS):
        _style(ax, f"{label}: przy budżecie {'1 na dobę' if part == 'dzien' else '2 na tydzień'}")
        ax.grid(axis="y", visible=False)
        ax.grid(axis="x", color=GRID, linewidth=0.8)
        ax.axvline(100 * at[best][part]["est"], color=MUTED, linewidth=0.8, linestyle=(0, (2, 2)))
        for y, k in zip(ypos, keys):
            c = at[k][part]
            col = C1 if k in MODELS else C2
            if np.isfinite(c["lo"]) and np.isfinite(c["hi"]):
                ax.plot([100 * c["lo"], 100 * c["hi"]], [y, y], color=col, linewidth=2, solid_capstyle="round")
            if np.isfinite(c["est"]):
                ax.plot([100 * c["est"]], [y], "o", color=col, markersize=6, markeredgecolor=SURFACE, markeredgewidth=1.2, zorder=3)
        ax.set_xlim(0, 100)
        ax.set_xlabel("% epizodów ostrzeżonych ≥ 15 min wcześniej", fontsize=8, color=INK2)
    axes[0].set_yticks(ypos)
    axes[0].set_yticklabels([SHORT[k] + (" (najlepsza darmowa)" if k == best else "") for k in keys], fontsize=7.5, color=INK2)
    handles = [Line2D([], [], color=C1, marker="o", linewidth=2, label="model"), Line2D([], [], color=C2, marker="o", linewidth=2, label="punkt odniesienia (PLAN 4)")]
    fig.legend(handles=handles, loc="lower center", ncol=2, fontsize=7.5, frameon=False, labelcolor=INK2)
    fig.tight_layout(rect=(0, 0.05, 1, 1))
    fig.savefig(path, dpi=150, facecolor=SURFACE)
    plt.close(fig)


def chart_owner_curves(res: dict, path: Path) -> None:
    """Definicje właściciela: odsetek wykrytych (alarm w ciągu 60 min przed początkiem) wobec fałszywych na dobę."""
    import matplotlib.pyplot as plt
    from matplotlib.lines import Line2D

    W = res["wlasciciel"]
    ref = W["krzywe"]["b3_uls"]
    fig, axes = plt.subplots(1, len(OWNER_PANELS), figsize=(2.3 * len(OWNER_PANELS), 3.4), facecolor=SURFACE, sharey=True, squeeze=False)
    for ax, k in zip(axes[0], OWNER_PANELS):
        _style(ax, PANEL_TITLE.get(k, SHORT[k]))
        ax.grid(axis="x", color=GRID, linewidth=0.8)
        ax.fill_between(ref["x"], 100 * ref["lo"], 100 * ref["hi"], step="post", color=MUTED, alpha=0.18, linewidth=0)
        ax.step(ref["x"], 100 * ref["y"], where="post", color=MUTED, linewidth=1.5)
        c = W["krzywe"][k]
        ax.fill_between(c["x"], 100 * c["lo"], 100 * c["hi"], step="post", color=C1, alpha=0.2, linewidth=0)
        ax.step(c["x"], 100 * c["y"], where="post", color=C1, linewidth=2)
        for tg, ls in zip(W["cele"], ((0, (2, 2)), (0, (1, 3)))):
            ax.axvline(tg, color=INK2, linewidth=0.8, linestyle=ls)
        if k == "b0_prog":
            for th in (80, 85):
                pt = W["punkty_stale"][f"b0_prog_{th}"]
                x, y = pt["x"], pt["y"]
                if np.isfinite(x["est"]) and x["est"] <= 3:
                    ax.errorbar([x["est"]], [100 * y["est"]], xerr=[[x["est"] - x["lo"]], [x["hi"] - x["est"]]], yerr=[[100 * (y["est"] - y["lo"])],
                                [100 * (y["hi"] - y["est"])]], fmt="o", color=C2, markersize=5, markeredgecolor=SURFACE, elinewidth=1, capsize=0, zorder=4)  # fmt: skip
                    ax.annotate(str(th), (x["est"], 100 * y["est"]), textcoords="offset points", xytext=(-14, 5), fontsize=7, color=INK2)
        ax.set_xlim(0, 3)
        ax.set_ylim(0, 100)
        ax.set_xlabel("fałszywe na dobę", fontsize=7.5, color=INK2)
    axes[0][0].set_ylabel("% epizodów wykrytych\n(alarm w ciągu 60 min przed)", fontsize=8, color=INK2)
    handles = [Line2D([], [], color=C1, linewidth=2, label="polityka z tytułu (pasmo 95%)"), Line2D([], [], color=MUTED, linewidth=1.5, label="B3-ULS"),
               Line2D([], [], color=C2, marker="o", linestyle="none", label="B0-próg 80 i 85 mg/dL"),
               Line2D([], [], color=INK2, linewidth=0.8, linestyle=(0, (2, 2)), label="0,6 i 1 fałszywy na dobę")]  # fmt: skip
    fig.legend(handles=handles, loc="lower center", bbox_to_anchor=(0.5, 0.02), ncol=4, fontsize=7.5, frameon=False, labelcolor=INK2)
    fig.tight_layout(rect=(0, 0.1, 1, 1))
    fig.savefig(path, dpi=150, facecolor=SURFACE)
    plt.close(fig)


LEAD_PANELS = ("tcn_v2_60", "tcn_v2", "tcn", "lightgbm", "b3_uls", "b5_min", "b0_prog_80", "b0_prog_85", "regula_60")


def lead_summaries(res: dict) -> dict:
    W = res["wlasciciel"]
    out = {k: W["wyprzedzenie"][k] for k in W["wyprzedzenie"]}
    out |= {k: W["punkty_stale"][k]["wyprzedzenie"] for k in W["punkty_stale"]}
    out["regula_60"] = res["regula_wlasciciela"]["60"]["wyprzedzenie"]
    return out


def chart_leads(res: dict, path: Path) -> None:
    """Rozkład wyprzedzenia wykrytych epizodów (definicje właściciela) przy 0,6 fałszywych na dobę; szare słupki: poniżej 15 min."""
    import matplotlib.pyplot as plt
    from matplotlib.patches import Patch

    from ghml.owner_eval import LEAD_EDGES

    L = lead_summaries(res)
    fig, axes = plt.subplots(3, 3, figsize=(10, 8.2), facecolor=SURFACE, sharex=True)
    for ax, k in zip(axes.flat, LEAD_PANELS):
        d = L.get(k, {})
        _style(ax, SHORT.get(k, k))
        if not d.get("wykryte"):
            ax.set_yticks([])
            ax.text(0.5, 0.5, "krzywa nie schodzi do 0,6\nfałszywych na dobę", transform=ax.transAxes, ha="center", va="center", fontsize=8, color=MUTED)
            continue
        cnt = np.histogram(np.array(d["wartosci"]), bins=LEAD_EDGES)[0]
        left = LEAD_EDGES[:-1]
        ax.bar(left, cnt, width=4.4, align="edge", color=[MUTED if x < 15 else C1 for x in left])
        ax.set_xticks([0, 15, 30, 45, 60])
        ax.set_ylim(0, cnt.max() * 1.45)
        fa = f" · {fnum(d['falszywe_na_dobe'], 2)} fałsz./dobę" if "falszywe_na_dobe" in d else ""
        ax.text(0.98, 0.97, f"wykryte {d['wykryte']} · mediana {fnum(d['mediana'], 0)} min\n≥ 15 min: {fpct(d['co_najmniej_15'])}{fa}", transform=ax.transAxes,
                ha="right", va="top", fontsize=7, color=INK2)  # fmt: skip
    for ax in axes[-1]:
        ax.set_xlabel("wyprzedzenie (min), przedziały po 5 min", fontsize=7, color=INK2)
    for ax in list(axes.flat)[len(LEAD_PANELS):]:
        ax.axis("off")
    fig.legend(handles=[Patch(color=C1, label="co najmniej 15 min (ostrzeżenie według planu)"), Patch(color=MUTED, label="krócej niż 15 min")],
               loc="lower center", bbox_to_anchor=(0.5, 0.0), ncol=2, fontsize=7.5, frameon=False, labelcolor=INK2)  # fmt: skip
    fig.tight_layout(rect=(0, 0.04, 1, 1))
    fig.savefig(path, dpi=150, facecolor=SURFACE)
    plt.close(fig)


def review_8a(res: dict, out_dir: Path, n: int = 20, seed: int = 20261010) -> list[dict]:
    """Wykresy losowych przypadków klasy „prawdopodobnie leczony” (wariant 8a) do ręcznej oceny: CGM od 60 min przed do
    90 min po włączeniu alarmu, okno alarmu, minimum, początek wzrostu, bolusy i SMB, wpisane węglowodany."""
    import matplotlib.pyplot as plt

    ctx = res["_ctx"]
    cases = []
    for k in ("lightgbm", res["najlepsza_darmowa"]):
        for t, c in res["warianty"]["8a"][k].get("_onsets", []):
            if c == "prawdopodobnie_leczony":
                cases.append((t, k))
    uniq = sorted(set(cases))
    rng = np.random.default_rng(seed)
    pick = [uniq[i] for i in sorted(rng.choice(len(uniq), size=min(n, len(uniq)), replace=False))] if uniq else []
    out_dir.mkdir(parents=True, exist_ok=True)
    meta = []
    for page in range(math.ceil(len(pick) / 10)):
        sub = pick[page * 10:(page + 1) * 10]
        fig, axes = plt.subplots(5, 2, figsize=(10, 12), facecolor=SURFACE, squeeze=False)
        for ax, (t, k) in zip(axes.flat, sub):
            w = (ctx.cgm_t >= t - 60 * MIN) & (ctx.cgm_t <= t + 90 * MIN)
            x = (ctx.cgm_t[w] - t) / MIN
            _style(ax, f"{dt.datetime.fromtimestamp(t / 1000, TZ):%Y-%m-%d %H:%M} · {NAMES[k]}")
            ax.axvspan(0, 45, color=GRID, alpha=0.6, linewidth=0)
            ax.plot(x, ctx.cgm_v[w], color=C1, linewidth=1.8, marker="o", markersize=2.5)
            ax.axhline(100, color=MUTED, linewidth=0.7, linestyle=(0, (2, 2)))
            ax.axhline(70, color=INK2, linewidth=0.7, linestyle=(0, (1, 2)))
            win = (ctx.cgm_t >= t) & (ctx.cgm_t <= t + 45 * MIN)
            if win.any():
                j = np.flatnonzero(win)[int(np.argmin(ctx.cgm_v[win]))]
                ax.plot([(ctx.cgm_t[j] - t) / MIN], [ctx.cgm_v[j]], marker="v", color=C2, markersize=7)
            for arr, mk, col, y0 in ((ctx.insulin_t, "|", INK, 45), (ctx.carbs_t, "^", C3, 50)):
                s = arr[(arr >= t - 60 * MIN) & (arr <= t + 90 * MIN)]
                ax.plot((s - t) / MIN, np.full(s.size, y0), linestyle="none", marker=mk, color=col, markersize=7)
            ax.set_ylim(40, max(220, float(ctx.cgm_v[w].max()) + 10) if w.any() else 220)
            ax.set_xlim(-60, 90)
            meta.append({"czas": dt.datetime.fromtimestamp(t / 1000, TZ).isoformat(timespec="minutes"), "polityka": NAMES[k], "strona": page + 1})
        for ax in list(axes.flat)[len(sub):]:
            ax.axis("off")
        fig.text(0.01, 0.005, "Szare tło: okno alarmu (0–45 min). Trójkąt: minimum. Kreski u dołu: bolus albo SMB; trójkąty u dołu: wpisane węglowodany. "
                 "Linie: 100 i 70 mg/dL.", fontsize=7, color=MUTED)  # fmt: skip
        fig.tight_layout(rect=(0, 0.015, 1, 1))
        fig.savefig(out_dir / f"przeglad-8a-{page + 1}.png", dpi=130, facecolor=SURFACE)
        plt.close(fig)
    (out_dir / "przypadki.json").write_text(json.dumps({"wszystkich_przypadkow_8a": len(uniq), "pokazane": meta}, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return meta


def _row(name: str, s: dict, cost: dict | None) -> list:
    w, d, n = s["wszystkie"], s["dzien"], s["noc"]
    return [name, f"{fpct(w['ostrzezone'])} ({w['epizody']})", fpct(d["ostrzezone"]), fpct(n["ostrzezone"]), fnum(w["wyprzedzenie_min"], 1),
            fnum(s.get("falszywe_dzien_na_dobe", np.nan), 2), fnum(s.get("falszywe_noc_na_tydzien", np.nan), 2),
            fnum(cost["dzien_na_dobe"], 2) if cost else "–", fnum(cost["noc_na_tydzien"], 1) if cost else "–",
            fpct(s.get("poziom2_ostrzezone", np.nan))]  # fmt: skip


def _pct_ci(c: dict) -> str:
    return f"{fpct(c['est'])} [{fpct(c['lo'])}; {fpct(c['hi'])}]" if np.isfinite(c["est"]) else "–"


def _pp_ci(c: dict) -> str:
    if not np.isfinite(c["est"]):
        return "–"
    sign = lambda x: ("+" if x > 0 else "") + fnum(100 * x, 0)  # noqa: E731
    return f"{sign(c['est'])} pp [{sign(c['lo'])}; {sign(c['hi'])}]"


def _num_ci(c: dict, nd: int = 2) -> str:
    return f"{fnum(c['est'], nd)} [{fnum(c['lo'], nd)}; {fnum(c['hi'], nd)}]" if np.isfinite(c["est"]) else "–"


# Wyniki eksploracyjne właściciela z 10.10.2026 (PLAN 6.1): MAE +30 / +60, wykryte, fałszywe na dobę, noc.
OWNER_SIDE = [("LightGBM", ("16,9 / 25,6", "72%", "0,7", "1 z 5")), ("Gluformer dostrojony", ("18,4 / 29,0", "93%", "0,6", "5 z 5")),
              ("GlucoFM + LightGBM", ("17,1 / 26,0", "76%", "0,7", "1 z 5")), ("TCN z insuliną i posiłkami (v1)", ("18,0 / 27,2", "97%", "1,3", "5 z 5"))]  # fmt: skip


def _lead_cells(d: dict) -> list:
    if not d or not d.get("wykryte"):
        return ["–", "–"]
    return [f"{fnum(d['mediana'], 0)} min ({fnum(d['q25'], 0)}–{fnum(d['q75'], 0)})", fpct(d["co_najmniej_15"])]


def _owner_sections(res: dict, w, best: str) -> None:
    from ghml.thresholds import RULE_NAMES

    W = res["wlasciciel"]
    tg0, tg1 = (str(x) for x in W["cele"])
    w("## Definicje właściciela: wykryte w ciągu 60 min, fałszywe na dobę\n")
    w("Jak w `metrics.py` właściciela (PLAN 6.1):")
    w("- alarm tylko przy cukrze ≥ 70; włączenia rozdzielone ponad 30 min ciszy;")
    w("- fałszywy: brak odczytu poniżej 70 w ciągu 5–60 min po włączeniu;")
    w("- wykryty: alarm w dowolnej chwili do 60 min przed początkiem epizodu, czyli także na minutę przed;")
    w("- fałszywe liczone na dobę z danymi.")
    w("")
    w(f"Epizody te same co wyżej (poziom 1 z PLAN 2.5), polityka to sam sygnał, bez B0-rodzina. Przy tym samym koszcie: najlepszy punkt krzywej "
      f"z co najwyżej {fnum(float(tg0), 1)} i 1 fałszywym na dobę. Przedziały 95%: bootstrap po dobach ({W['bloki']} bloków), różnice wobec B3-ULS sparowane.\n")  # fmt: skip
    w("![Definicje właściciela](karta-v0-wlasciciel.png)\n")
    P = W["przy_celu"]
    order = ("tcn_v2_60", "tcn_v2", "tcn", "lightgbm", "b3_uls", "b5_min", "b0_prog")
    w(md_table(["polityka", f"wykryte przy {fnum(float(tg0), 1)} fałsz./dobę [95%]", "różnica wobec B3-ULS", "wykryte przy 1 fałsz./dobę [95%]",
                "różnica wobec B3-ULS", f"wyprzedzenie przy {fnum(float(tg0), 1)}: mediana (IQR)", "wykrytych z ≥ 15 min"],
               [[SHORT[k], _pct_ci(P[k][tg0]), "–" if k == "b3_uls" else _pp_ci(P[k][f"roznica_{tg0}"]), _pct_ci(P[k][tg1]),
                 "–" if k == "b3_uls" else _pp_ci(P[k][f"roznica_{tg1}"]), *_lead_cells(W["wyprzedzenie"][k])] for k in order]))  # fmt: skip
    w(f"„–”: krzywa nie schodzi do tego kosztu albo sięga go w mniej niż 90% losowań (B5: podłoga prognoz AAPS 39 mg/dL). Przy celu "
      f"{fnum(float(tg0), 1)} wyprzedzenie liczone w punkcie pracy z największym odsetkiem wykrytych.\n")  # fmt: skip
    rows = []
    for k in ("b0_prog_80", "b0_prog_85"):
        pt = W["punkty_stale"][k]
        rows.append([SHORT[k], _num_ci(pt["x"]), _pct_ci(pt["y"]), *_lead_cells(pt["wyprzedzenie"])])
    w(md_table(["stały próg (z bramką ≥ 70)", "fałszywe na dobę [95%]", "wykryte [95%]", "wyprzedzenie: mediana (IQR)", "wykrytych z ≥ 15 min"], rows))
    R = res["regula_wlasciciela"]
    w("**Próg ustawiony regułą właściciela** (cel 0,6 fałszywych na dobę według jego definicji, wyższy z progów dwóch poprzednich okresów oceny, "
      "dla 30 min ta sama reguła z H = 30 min):\n")  # fmt: skip
    w(md_table(["głowica", "fałszywe na dobę (zrealizowane)", "wykryte", "wyprzedzenie: mediana (IQR)", "wykrytych z ≥ 15 min", "fałdy ponad 0,6 / ponad 1"],
               [[f"{h} min", fnum(R[h]["falszywe_na_dobe"], 2), fpct(R[h]["wykryte"]), *_lead_cells(R[h]["wyprzedzenie"]),
                 f"{sum((f['falszywe_na_dobe'] or 0) > 0.6 for f in R[h]['faldy'])} / {sum((f['falszywe_na_dobe'] or 0) > 1 for f in R[h]['faldy'])} z {len(R[h]['faldy'])}"]
                for h in ("60", "30")]))  # fmt: skip
    w("### Rozkład wyprzedzenia\n")
    w(f"Wykryte epizody według definicji właściciela, w punkcie pracy z co najwyżej {fnum(float(tg0), 1)} fałszywymi na dobę (dla stałych progów i reguły "
      "właściciela: w ich własnym punkcie). Szare słupki: krócej niż 15 min, czyli za późno według planu (3.2).\n")  # fmt: skip
    w("![Rozkład wyprzedzenia](karta-v0-wyprzedzenie.png)\n")
    w("## Sposób ustawiania progu (definicje planu)\n")
    w("Te same kandydaty progu i budżety (dzień 1 na dobę, noc 2 na tydzień), próg osobno dla dnia i nocy:")
    w("- wyższy z dwóch fałdów: próg w budżecie na każdym z dwóch poprzednich okresów oceny, bierzemy wyższy (reguła właściciela);")
    w("- 90 dni: obecna reguła z PLAN 2.6;")
    w("- 30 dni: to samo z 30 dniami;")
    w("- codziennie: próg na każdy dzień z ostatnich 30 dni z danymi, także z wcześniejszych dni fałdu.")
    w("")
    rows = []
    for k, rr in res["reguly_progu"].items():
        for rule, r in rr.items():
            nf = len(r["faldy"])
            rows.append([SHORT[k], RULE_NAMES[rule], fnum(r["falszywe_dzien_na_dobe"], 2), fnum(r["falszywe_noc_na_tydzien"], 2),
                         f"{r['faldy_ponad_budzet_dzien']} / {r['faldy_ponad_budzet_noc']} z {nf}", f"{r['faldy_ponad_13_dzien']} / {r['faldy_ponad_13_noc']} z {nf}",
                         fpct(r["ostrzezone"]), fnum(r["wyprzedzenie_min"], 1)])  # fmt: skip
    w(md_table(["polityka", "reguła", "fałszywe dzień/dobę", "fałszywe noc/tydz.", "fałdy ponad budżet (dzień / noc)", "fałdy ponad 1,3 × budżet",
                "ostrzeżone", "wyprzedzenie (min)"], rows))  # fmt: skip
    k = "tcn_v2"
    folds = [f["fald"] for f in res["reguly_progu"][k]["90_dni"]["faldy"]]
    w("TCN v2 po fałdach: wyraźnie fałszywe w dzień na dobę dla każdej reguły (budżet 1):\n")
    w(md_table(["reguła"] + folds, [[RULE_NAMES[rule]] + [fnum(f["falszywe_dzien_na_dobe"], 2) for f in r["faldy"]] for rule, r in res["reguly_progu"][k].items()]))


def write(res: dict, out_dir: Path) -> Path:
    os.environ.setdefault("MLFLOW_DISABLE_AGENT_HINT", "1")
    best = res["najlepsza_darmowa"]
    P = res["podsumowania"]["glowny"]
    C = res["porownania"]["glowny"]
    B = res["budzety"]
    at = B["przy_budzecie"]
    cfg_budget_day, cfg_budget_night = 1.0, 2.0
    chart_curves(res, out_dir / "karta-v0-krzywe.png")
    chart_budget(res, out_dir / "karta-v0-przy-budzecie.png")
    chart_owner_curves(res, out_dir / "karta-v0-wlasciciel.png")
    chart_leads(res, out_dir / "karta-v0-wyprzedzenie.png")
    review = review_8a(res, out_dir / "przeglad-8a")
    L: list[str] = []
    w = L.append
    w("# Karta przewagi v0: osoba-testowa-1 (tor 1, okres rozwojowy do 9.10.2026)\n")
    w(f"Wygenerowana {dt.date.today().isoformat()}. Ocena łączna z {len(res['foldy'])} fałdów ({', '.join(res['foldy'])}; październik do 9.10): "
      f"{res['epizody']} epizodów poziomu 1, {res['epizody_poziom2']} poziomu 2. Dane od 10.10.2026 nietknięte: to potwierdzenie prospektywne (PLAN 7).\n")  # fmt: skip
    w("**Adnotacje.**")
    w("- `known_at` syntetyczne dla 98% danych.")
    w("- Wynik orientacyjny i raczej optymistyczny: najlepszą darmową politykę wybrano na tych samych fałdach, a maj–październik właściciel oglądał wcześniej (PLAN 6.1).")
    w("- Bez wniosków o grupach A i B. Noc tylko opisowo (wykrywalny efekt w nocy 5,2 min jest powyżej marginesu).")
    w("- TCN z insuliną i posiłkami oraz TCN v2 właściciela są poza MVP (PLAN 5). Obie dostają wejście przez `known_at`, a test „bez przyszłości” obejmuje ich okna.")
    w("- Sieci uczą się na GPU Maca (MPS): wynik jest powtarzalny na tym sprzęcie, a procesor dałby inne liczby w granicach rozrzutu ziaren.\n")
    w("## Werdykt wstępny\n")
    for k in ("lightgbm", "tcn_v2", "tcn"):
        c = C[k]
        w(f"- **P_model = B0-rodzina ∪ {NAMES[k]}** wobec **P_darmowa = B0-rodzina ∪ {NAMES[best]}**: średnia różnica wyprzedzenia na epizod "
          f"{_ci(c['wszystkie'])} (BCa, bloki od południa do południa; bloki tygodniowe [{fnum(c['wszystkie']['ci_tygodnie'][0], 1)}; "
          f"{fnum(c['wszystkie']['ci_tygodnie'][1], 1)}]); McNemar: tylko model {c['wszystkie']['mcnemar']['tylko_model']}, tylko darmowa "
          f"{c['wszystkie']['mcnemar']['tylko_darmowa']}, p = {fnum(c['wszystkie']['mcnemar']['p'], 2)}. Koszt: {fnum(P[k]['falszywe_dzien_na_dobe'], 2)} "
          f"wyraźnie fałszywych na dobę w dzień, {fnum(P[k]['falszywe_noc_na_tydzien'], 2)} na tydzień w nocy "
          f"({'w budżecie' if c['koszt_w_budzecie'] else 'POZA budżetem'}; dopuszczalne 1,3 × budżet). **Wynik według reguły z PLAN 3.3: {c['werdykt']}.** "
          f"Analizy czułości: 8a {res['porownania']['8a'][k]['werdykt']} ({_ci(res['porownania']['8a'][k]['wszystkie'])}), "
          f"8b {res['porownania']['8b'][k]['werdykt']} ({_ci(res['porownania']['8b'][k]['wszystkie'])}).")  # fmt: skip
    w(f"- **Przy tym samym koszcie** (krzywe kompromisu, różnica odsetka ostrzeżonych wobec {SHORT[best]}, sparowany bootstrap): "
      + "; ".join(f"{SHORT[k]} dzień {_pp_ci(at[k]['roznica_dzien'])}, noc {_pp_ci(at[k]['roznica_noc'])}" for k in ("tcn_v2", "tcn", "lightgbm", "prognoza")) + ".\n")  # fmt: skip
    w("## Tabela\n")
    w("Ostrzeżony epizod: alarm co najmniej 15 min przed początkiem i przed pierwszą interwencją (wyprzedzenie najwyżej 45 min, 0 dla nieostrzeżonych). "
      "Wyraźnie fałszywe: zrealizowane w miesiącach fałdów, przy progach z reguły progu. Powiadomienia: włączenia i ponowienia sygnału ponad B0-rodzina.\n")  # fmt: skip
    rows = [
        _row("B0-70 (opisowo, dziś domyślnie)", P["b0_70"], None),
        _row("B0-rodzina (70 / 54, bez trybów)", P["b0_rodzina"], None),
        _row(f"najlepsza darmowa: {NAMES[best]}", P[best], P[best]["koszt_rodziny"]),
        _row("LightGBM", P["lightgbm"], P["lightgbm"]["koszt_rodziny"]),
        _row("TCN v2 właściciela (głowica 30 min)", P["tcn_v2"], P["tcn_v2"]["koszt_rodziny"]),
        _row("TCN z insuliną i posiłkami", P["tcn"], P["tcn"]["koszt_rodziny"]),
        _row("regresja logistyczna", P["logistyczna"], P["logistyczna"]["koszt_rodziny"]),
        _row("alarm z prognozy", P["prognoza"], P["prognoza"]["koszt_rodziny"]),
    ]
    w(md_table(["polityka (z B0-rodzina)", "ostrzeżone (n)", "dzień", "noc", "wyprzedzenie (min)", "fałszywe dzień/dobę", "fałszywe noc/tydz.",
                "powiadomienia dzień/dobę", "powiadomienia noc/tydz.", "poziom 2 ostrzeżone"], rows))  # fmt: skip
    w("Gluformer i GlucoFM: brak wiersza liczonego tutaj. Według decyzji właściciela to tylko odniesienie badawcze (licencje niekomercyjne), "
      "nie mogą trafić do produktu; ich wyniki z eksperymentu właściciela są niżej, opisowo.\n")  # fmt: skip
    w("## Wszystkie polityki przy tych samych budżetach\n")
    w(f"Dla każdej polityki krzywa: odsetek epizodów ostrzeżonych co najmniej 15 min wcześniej wobec liczby wyraźnie fałszywych alarmów (dzień: na dobę, "
      f"noc: na noc). Próg dobierany osobno w każdym miesiącu fałdu, więc krzywa pokazuje górną granicę możliwości polityki; wiersze tabeli wyżej mają "
      f"próg z reguły progu. „Przy budżecie”: najlepszy punkt krzywej z kosztem nie większym niż budżet (dzień 1 na dobę, noc 2 na tydzień, czyli "
      f"{fnum(B['budzet_noc_na_noc'], 2)} na noc). Przedziały 95%: bootstrap blokowy po dobach od południa do południa ({B['bloki']} bloków, "
      f"{B['losowania']} losowań), te same losowania dla wszystkich polityk, więc różnice są sparowane.\n")  # fmt: skip
    w("![Krzywe kompromisu](karta-v0-krzywe.png)\n")
    w("![Przy budżecie](karta-v0-przy-budzecie.png)\n")
    pole = B["pole"]
    keys = sorted(at, key=lambda k: -(at[k]["dzien"]["est"] if np.isfinite(at[k]["dzien"]["est"]) else -1.0))
    w(md_table(["polityka", "dzień: ostrzeżone przy budżecie [95%]", f"dzień: różnica wobec {SHORT[best]}", "noc: ostrzeżone przy budżecie [95%]",
                f"noc: różnica wobec {SHORT[best]}", "pole pod krzywą, dzień 0,25–2 [95%]", "pole pod krzywą, noc 0,25–2 [95%]"],
               [[SHORT[k] + (" (najlepsza darmowa)" if k == best else ""), _pct_ci(at[k]["dzien"]), "–" if k == best else _pp_ci(at[k]["roznica_dzien"]),
                 _pct_ci(at[k]["noc"]), "–" if k == best else _pp_ci(at[k]["roznica_noc"]), _num_ci(pole[k]["dzien"], 3), _num_ci(pole[k]["noc"], 3)]
                for k in keys]))  # fmt: skip
    w("„–”: krzywa nie sięga budżetu albo zakresu 0,25 fałszywych w co najmniej 90% losowań (B5: podłoga prognoz AAPS 39 mg/dL, "
      "więc nawet przy najwyższym progu z kwantyla zostaje około 0,4 fałszywych na dobę).\n")  # fmt: skip
    w(f"Pole pod krzywą (PLAN 3.3, miara pomocnicza): średni odsetek ostrzeżonych przy koszcie od 0,25 do 2 fałszywych; różnica wobec {SHORT[best]}:\n")
    w(md_table(["polityka", "dzień: różnica pola [95%]", "noc: różnica pola [95%]"],
               [[SHORT[k], _num_ci(pole[k]["roznica_dzien"], 3), _num_ci(pole[k]["roznica_noc"], 3)]
                for k in ("tcn_v2", "tcn", "lightgbm", "logistyczna", "prognoza", "b5_min", "b3", "b0_prog") if k != best]))  # fmt: skip
    w("Stałe progi (bez strojenia, jeden próg na wszystkie fałdy) i polityki bez sygnału:\n")
    pts = B["punkty_stale"]
    w(md_table(["polityka", "fałszywe dzień/dobę [95%]", "dzień: ostrzeżone [95%]", "fałszywe noc/noc [95%]", "noc: ostrzeżone [95%]"],
               [[label, _num_ci(pts[k]["x_dzien"]), _pct_ci(pts[k]["y_dzien"]), _num_ci(pts[k]["x_noc"]), _pct_ci(pts[k]["y_noc"])]
                for k, label in (("b0_prog_80", "B0-próg 80 mg/dL (z B0-rodzina)"), ("b0_prog_85", "B0-próg 85 mg/dL (z B0-rodzina)"),
                                 ("b0_prog_90", "B0-próg 90 mg/dL (z B0-rodzina)"), ("b0_rodzina", "B0-rodzina (70 / 54)"), ("b0_70", "B0-70"))]))  # fmt: skip
    w("Fałszywe dla B0-rodzina i B0-70 to ich własne alarmy; dla pozostałych tylko alarmy sygnału ponad B0-rodzina.\n")
    _owner_sections(res, w, best)
    w("## Porównanie w parach z darmową polityką\n")
    rows = []
    for k in MODELS:
        for mk, c in C[k].items():
            if mk in ("werdykt", "koszt_w_budzecie"):
                continue
            rows.append([NAMES[k], mk, c["n"], _ci(c) if c["n"] else "–", f"{c['mcnemar']['tylko_model']} / {c['mcnemar']['tylko_darmowa']}"])
    w(md_table(["model", "epizody", "n", "różnica wyprzedzenia [95% BCa]", "ostrzeżone tylko przez model / tylko przez darmową"], rows))
    w("Wiersz „fałd marcowy” to model uczony wyłącznie na G6 i oceniany na G7. Wiersze dzień, noc i sensor są opisowe; decyzja łączna.\n")
    w("## Progi i koszt zrealizowany na fałdach\n")
    w("Reguła progu (PLAN 2.6): na dniach kalibracji (ostatnie 90 dni z danymi przed fałdem, z wynikami poza próbą; dla listopada fałd wewnętrzny "
      "VIII–IX → X) najczulszy próg w budżecie, osobno dla dnia i nocy. Dni kalibracji: "
      + ", ".join(f"{f}: {n}" for f, n in res["dni_kalibracji"].items()) + ".\n")  # fmt: skip
    rows = []
    for k in ("lightgbm", "tcn_v2", "tcn", "logistyczna", "prognoza", best):
        pol = res["warianty"]["glowny"][k]
        for f, th in pol["progi"].items():
            kf = pol["klasy_fald"][f]
            rows.append([NAMES[k], f, fnum(th["dzien"], 3), fnum(th["noc"], 3), kf["falszywy"], kf["trafny"], kf["spozniony"], kf["prawie"], kf["zapobiezony"]])
    w(md_table(["polityka", "fałd", "próg dzień", "próg noc", "fałszywe", "trafne", "spóźnione", "prawie", "zapobieżone"], rows))
    w("## Pełny koszt dla rodziny\n")
    for k in ("lightgbm", "tcn_v2", "tcn", best):
        cst = P[k]["koszt_rodziny"]
        w(f"- {NAMES[k]}: {fnum(cst['dzien_na_dobe'], 2)} powiadomień na dobę w dzień, {fnum(cst['noc_na_tydzien'], 1)} na tydzień w nocy; "
          f"5 najgorszych nocy: " + ", ".join(f"{d} ({n})" for d, n in cst["najgorsze_noce"]) + ".")  # fmt: skip
    w("")
    w("## Błędy prognozy na fałdach\n")
    w("Zmiana cukru za 15, 30 i 60 min względem bieżącego odczytu (mg/dL), wszystkie chwile z odczytem w miesiącach fałdów; „poniżej 100”: chwile z cukrem "
      "poniżej 100 mg/dL w chwili prognozy (PLAN 6).\n")  # fmt: skip
    rows = []
    for name, row in res["prognoza_bledy"].items():
        for h, m in row.items():
            rows.append([name, f"{h} min", fnum(m["n"]), fnum(m["mae"], 1), fnum(m["rmse"], 1), fnum(m["mae_ponizej_100"], 1)])
    w(md_table(["prognoza", "horyzont", "n", "MAE", "RMSE", "MAE poniżej 100"], rows))
    w("## Wyniki eksploracyjne właściciela (poza planem, opisowo)\n")
    w("Właściciel policzył osobno kilka modeli (PLAN 6.1). Okna czasowe: fałd A uczony do 30.06.2026 i oceniany na lipcu; fałd B uczony do 31.07.2026, "
      "walidacja 1.08–18.09, test 19.09–10.10.2026. `known_at`: nie wiadomo; `ins_1h` i `carb_2h` prawdopodobnie po czasie zdarzenia. Kolumny: MAE +30 / +60, "
      "wykryte niskie (alarm do 60 min przed, dowolne wyprzedzenie), fałszywe na dobę, noc.\n")  # fmt: skip
    w(md_table(["model", "MAE +30 / +60", "wykryte", "fałszywe na dobę", "noc"], [[m, *r] for m, r in OWNER_SIDE]))
    w("TCN v2 właściciela na jego teście: wykryte 90% (30 min) i 93% (60 min) przy 0,83 i 0,54 fałszywych na dobę, mediana wyprzedzenia 10 min; "
      "na walidacji 75% i 77%. Odtworzenie w ghml wyżej (cechy przez `known_at`, uczenie od nowa na fałdach planu). Gluformer i GlucoFM: tylko "
      "odniesienie badawcze, nie do produktu.\n")  # fmt: skip
    w("## Ryzyko nocy (PLAN 3.4, drugie MVP)\n")
    nr = res["noc_ryzyko"]
    w(f"Prognoza o 21:30 na 22:00–07:00. Ocenione noce: {nr['noce_ocenione']} (z niskim {nr['noce_z_niskim']}); noce z epizodem trwającym o 21:30: "
      f"{nr['noce_trwa_o_2130']}; noce z pokryciem CGM poniżej 80%: {nr['noce_niepelne']}.\n")  # fmt: skip
    w(md_table(["miara", "LightGBM", "reguła odniesienia"], [
        ["AUC [95%]", f"{fnum(nr['auc_model'], 2)} [{fnum(nr['auc_model_ci'][0], 2)}; {fnum(nr['auc_model_ci'][1], 2)}]",
         f"{fnum(nr['auc_odniesienie'], 2)} [{fnum(nr['auc_odniesienie_ci'][0], 2)}; {fnum(nr['auc_odniesienie_ci'][1], 2)}]"],
        ["Brier", fnum(nr["brier_model"], 3), fnum(nr["brier_odniesienie"], 3)],
        ["BSS względem reguły odniesienia [95%]", f"{fnum(nr['bss_wzgledem_odniesienia'], 2)} [{fnum(nr['bss_wzgledem_odniesienia_ci'][0], 2)}; {fnum(nr['bss_wzgledem_odniesienia_ci'][1], 2)}]", "–"],
        ["BSS względem częstości z uczenia [95%]", f"{fnum(nr['bss_wzgledem_bazy'], 2)} [{fnum(nr['bss_wzgledem_bazy_ci'][0], 2)}; {fnum(nr['bss_wzgledem_bazy_ci'][1], 2)}]", "–"],
    ]))  # fmt: skip
    w(f"Kryterium (dolna granica BSS względem reguły > 0): {'spełnione' if nr['kryterium_spelnione'] else 'niespełnione'}. Poziomy ryzyka (niskie poniżej połowy "
      f"częstości bazowej {fpct(nr['czestosc_bazowa'])}, wysokie powyżej 1,5 raza): "
      + "; ".join(f"{k}: {v['noce']} nocy, z niskim {fpct(v['z_niskim']) if v['z_niskim'] is not None else '–'}" for k, v in nr["poziomy"].items()) + ".\n")  # fmt: skip
    w("## Analizy czułości 8a i 8b\n")
    rows = []
    for vname, label in (("glowny", "główny"), ("8a", "8a: „prawdopodobnie leczony” nie jest fałszywy"), ("8b", "8b: „prawie” od 90")):
        cp = res["porownania"][vname]
        pv = res["podsumowania"][vname]
        for k in ("lightgbm", "tcn_v2", "tcn"):
            rows.append([label, SHORT[k], _ci(cp[k]["wszystkie"]), cp[k]["werdykt"], fnum(pv[k]["falszywe_dzien_na_dobe"], 2),
                         fnum(pv[best]["falszywe_dzien_na_dobe"], 2), fpct(pv[k]["wszystkie"]["ostrzezone"]), fpct(pv[best]["wszystkie"]["ostrzezone"])])  # fmt: skip
    w(md_table(["wariant", "model", "model − darmowa", "werdykt", "fałszywe modelu/dobę", "fałszywe darmowej/dobę", "ostrzeżone modelu", "ostrzeżone darmowa"], rows))
    w(f"Przegląd 8a: {len(review)} losowych przypadków klasy „prawdopodobnie leczony” w `ml/data/osoba-testowa-1/przeglad-8a/` (do ręcznej oceny).\n")
    w("## Wszystkie punkty odniesienia (PLAN 4), próg z reguły progu\n")
    w(md_table(["punkt odniesienia", "ostrzeżone", "wyprzedzenie (min)", "fałszywe dzień/dobę", "fałszywe noc/tydz.", "w budżecie w kalibracji"],
               [[NAMES[k], fpct(P[k]["wszystkie"]["ostrzezone"]), fnum(P[k]["wszystkie"]["wyprzedzenie_min"], 1), fnum(P[k]["falszywe_dzien_na_dobe"], 2),
                 fnum(P[k]["falszywe_noc_na_tydzien"], 2), "tak" if k in res["darmowe_w_budzecie"] else "nie"] for k in BASELINES]))  # fmt: skip
    w("## Uwagi metodyczne\n")
    w("- Próg modelu ustawiony na wynikach poza próbą z wcześniejszych modeli słabo przenosi się na model fałdu: każdy fałd ma model uczony na "
      "większej ilości danych (inna skala wyników), a w marcu dochodzi zmiana G6 → G7. Stąd koszt modeli powyżej budżetu w części fałdów. "
      "Punkty odniesienia bez uczenia przenoszą próg dobrze. Krzywe przy tym samym budżecie omijają ten problem (próg dobrany w miesiącu), "
      "więc pokazują, ile polityka mogłaby dać, a nie ile da z progiem ustawionym z góry.")  # fmt: skip
    w("- TCN z insuliną i posiłkami: jedna konfiguracja bez strojenia (2 h historii, 3 bloki splotów przyczynowych, 32 kanały, strata Hubera, średnia "
      "z 3 ziaren). Porównanie rodzin sieci i strojenie to tor 2 (PLAN 6, T8).")  # fmt: skip
    w("- TCN v2: architektura i strata jak u właściciela (48 kanałów, dylatacje 1-2-4-8, okno 4 h, głowica niskiego z `pos_weight` 3, średnia z 3 ziaren). "
      "Różnice: cechy liczone przez `known_at` (profil, `ins_1h`, `carb_2h` tylko z wpisów już znanych), wczesne zatrzymanie na końcówce okresu uczenia "
      "zamiast na miesiącu oceny, etykieta niskiego to początek epizodu z PLAN 2.5. Wagi właściciela nie są ładowane.")  # fmt: skip
    w("- B5 (predBGs) ma podłogę 39 mg/dL z AAPS; B4-wierny alarmuje tylko przy zdarzeniu „low” Nightscouta (prognoza po 20 min poniżej 80).")
    w(f"- Czas obliczeń: {res['czas_s']} s.\n")
    card = out_dir / "karta-v0.md"
    card.write_text("\n".join(L) + "\n", encoding="utf-8")
    keep = {k: v for k, v in res.items() if not k.startswith("_") and k != "warianty"}
    keep["warianty_progi"] = {vn: {k: p["progi"] for k, p in pol.items()} for vn, pol in res["warianty"].items()}

    def _js(o):
        if isinstance(o, np.ndarray):
            return [None if (isinstance(x, float) and not math.isfinite(x)) else x for x in o.tolist()]
        return o.item() if hasattr(o, "item") else str(o)

    (out_dir / "wyniki-v0.json").write_text(json.dumps(keep, ensure_ascii=False, indent=1, default=_js) + "\n", encoding="utf-8")
    _mlflow(res, out_dir, card)
    return card


def _mlflow(res: dict, out_dir: Path, card: Path) -> None:
    os.environ.setdefault("MLFLOW_ALLOW_FILE_STORE", "true")  # PLAN 9: zapis do pliku (ml/mlruns, poza gitem); MLflow 3.17 wymaga zgody
    import mlflow

    mlflow.set_tracking_uri((ML_DIR / "mlruns").resolve().as_uri())
    mlflow.set_experiment("tor1-karta-v0")
    from ghml.build import DATASET

    meta = json.loads((out_dir / f"{DATASET}.json").read_text(encoding="utf-8"))
    with mlflow.start_run(run_name=f"karta-v0-{dt.date.today().isoformat()}"):
        mlflow.log_params({"osoba": res["osoba"], "zbior_sha256": meta["sha256"][:16], "foldy": ",".join(res["foldy"]), "ziarno": 20261010,
                           "najlepsza_darmowa": res["najlepsza_darmowa"], "commit_kodu": meta.get("commit_kodu", "")})  # fmt: skip
        for vname, comp in res["porownania"].items():
            for k, c in comp.items():
                a = c["wszystkie"]
                mlflow.log_metrics({f"{vname}.{k}.roznica_min": a["roznica_min"], f"{vname}.{k}.ci_dol": a["ci"][0], f"{vname}.{k}.ci_gora": a["ci"][1]})
        for k in ("lightgbm", "tcn_v2", "tcn", res["najlepsza_darmowa"]):
            p = res["podsumowania"]["glowny"][k]
            mlflow.log_metrics({f"{k}.ostrzezone": p["wszystkie"]["ostrzezone"], f"{k}.falszywe_dzien": p["falszywe_dzien_na_dobe"], f"{k}.falszywe_noc_tydz": p["falszywe_noc_na_tydzien"]})
        for k, a in res["budzety"]["przy_budzecie"].items():
            mlflow.log_metrics({f"budzet.{k}.dzien": a["dzien"]["est"], f"budzet.{k}.noc": a["noc"]["est"]})
        mlflow.log_metrics({"noc.auc": res["noc_ryzyko"]["auc_model"], "noc.bss_odniesienie": res["noc_ryzyko"]["bss_wzgledem_odniesienia"]})
        for k, a in res["wlasciciel"]["przy_celu"].items():
            mlflow.log_metrics({f"wlasciciel.{k}.wykryte_0.6": a["0.6"]["est"], f"wlasciciel.{k}.wykryte_1.0": a["1.0"]["est"]})
        for f in ("karta-v0.md", "wyniki-v0.json", "karta-v0-krzywe.png", "karta-v0-przy-budzecie.png", "karta-v0-wlasciciel.png", "karta-v0-wyprzedzenie.png"):
            mlflow.log_artifact(str(out_dir / f))
