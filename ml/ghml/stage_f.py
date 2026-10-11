"""Etap F (TRENING.md 5.4, 7; PROMPT-AGENT.md F): warianty reguły progu na wynikach poza próbą modeli z etapu E (wersja
douczona: A, K, B) i na B3-ULS, na fałdach od 2026-03 (od tego fałdu wszystkie warianty są określone).

Wspólne dla wariantów: reguła po etapie D (koszt z wyraźnie fałszywych powiadomień, szukanie od strony ostrożnej, PLAN
13.19), kalibracja na 0,75 budżetu, minimum 30/60 dni wyników poza próbą (dzień/noc), histereza z TRENING.md 5.4, kandydaci
progu jak w etapach C–E (prognozy w mg/dL: −200…60; prawdopodobieństwa: kwantyle wyniku w 90 dniach kalibracji fałdu).
Tabela kandydat × dzień liczona raz na fałd i politykę (`thresholds.daily_table`), od `WINDOW_DAYS` dni przed fałdem.

Warianty: (1) 90 dni, (2) 30 dni, (3) dzień codziennie z 14 dni, noc z 90 dni, (3b) codziennie z 30 dni, (4) dzień z 21-dniowej
walidacji wewnętrznej tego samego modelu, noc z 90 dni, (5) wyższy z progów dwóch poprzednich okresów oceny. Plan wymienia
cztery (1–4); 3b i 5 istnieją od etapu 2 i liczą się tanio, więc są obok. Wariant 4 dla wersji douczonej (która swoją
walidację widziała w uczeniu) bierze wyniki modelu pomocniczego z tym samym przepisem, uczonego bez walidacji (jak mapa Platta,
TRENING.md 5.3): B i K z etapu E po mapie Platta wersji douczonej, A (P10 30 min, N* drzew) liczony tutaj; dla B3-ULS (bez
modelu) to jego wynik na dniach walidacji.

Dla każdej polityki i wariantu: koszt zrealizowany (dzień na dobę, noc na tydzień), odsetek ostrzeżonych ≥ 15 min (z
B0-rodzina), różnica wyprzedzenia wobec B3-ULS z tym samym wariantem (BCa, bloki dób), rozrzut progu między miesiącami,
fałdy ponad budżet i ponad 1,3 × budżet, fałdy z oknem niepełnym (próg nieokreślony = brak alarmu), polityka zdegenerowana.
Osobno fałdy czyste (wynik główny), strojenia i opisowy 2026-10. Wybór wariantu wpisuje właściciel.

Zapis: ml/data/<osoba>/wyniki/etap-f.{json,md}; modele pomocnicze A w cache/etap-f-<katalog uczenia E>/. Tylko podsumowania.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np

from ghml import evaluate as ev
from ghml import stage_c as sc
from ghml import stage_d as sd
from ghml import thresholds as thr
from ghml import track1 as t1
from ghml.export import DATA_ROOT
from ghml.inventory import fnum, fpct, md_table
from ghml.models import forecast, platt

VARIANTS = {"1": "90_dni", "2": "30_dni", "3": "codziennie_14", "3b": "codziennie", "4": "walidacja_21", "5": "wyzszy_z_dwoch"}
VARIANT_NAMES = {"1": "1: 90 dni", "2": "2: 30 dni", "3": "3: dzień codziennie z 14 dni, noc z 90", "3b": "3b: codziennie z 30 dni",
                 "4": "4: dzień z walidacji wewnętrznej modelu, noc z 90", "5": "5: wyższy z dwóch poprzednich okresów"}  # fmt: skip
PLAN_FOUR = ("1", "2", "3", "4")
FIRST_FOLD = "2026-03"
POLICIES = ("A", "K", "B", "b3_uls")
NAMES = {"A": "A: prognoza", "K": "K: klasyfikator", "B": "B: detektor", "b3_uls": "B3-ULS"}
KIND = {"A": "mgdl", "b3_uls": "mgdl", "B": "wzgledna", "K": "wzgledna"}
WINDOW_DAYS = 160  # 90 dni kalibracji i dwa poprzednie okresy oceny mieszczą się w tylu dniach przed fałdem
GROUPS = ("czyste", "strojenia", "opisowe")
DAY_MS = 86_400_000


def e_run(B: dict) -> tuple[Path, dict, dict]:
    """Katalog uczenia, konfiguracja i E*/N* etapu E (z wyników etapu E)."""
    e = json.loads((B["pdir"] / "wyniki" / "etap-e.json").read_text())
    rdir = B["pdir"] / "cache" / e["katalog_uczenia"]
    if not (rdir / "A").is_dir():
        raise FileNotFoundError(f"brak katalogu uczenia etapu E: {rdir.name}")
    return rdir, e["konfiguracja"], sd.stars(B, rdir)


def a_helper(B: dict, conf: dict, nstar: dict, folds_idx: list[int], cache: Path, log=print) -> dict[int, tuple[np.ndarray, np.ndarray]]:
    """Model pomocniczy A dla wariantu 4: P10 zmiany za 30 min z przepisem wersji douczonej (N* drzew, parametry z etapu E),
    uczony bez walidacji wewnętrznej; wynik na jej wierszach, średnia z ziaren. {okres: (wiersze walidacji, P10)}."""
    cache.mkdir(parents=True, exist_ok=True)
    ds, X, M = B["ds"], B["X"], B["masks"]
    y = ds["y_d30"].to_numpy(float)
    ok = ds["wiersz_treningowy_45"].to_numpy(bool) & np.isfinite(y)
    out = {}
    for i in folds_idx:
        val = np.flatnonzero(M["val"][i])
        preds = []
        for s in B["seeds"]:
            path = cache / f"A-pomocnicza-{B['names'][i]}-{s}.npz"
            if not path.exists():
                m, secs = forecast.fit_rounds(X, y, np.flatnonzero(M["train"][i] & ok), "p10_30", s, B["threads"], nstar["p10_30"], conf["A"])
                tmp = path.with_suffix(".tmp.npz")
                np.savez(tmp, idx=val, pred=forecast.predict(m, X, val), sekundy=secs)
                tmp.rename(path)
            z = np.load(path)
            assert np.array_equal(z["idx"], val)
            preds.append(z["pred"])
        out[i] = (val, np.mean(preds, axis=0))
        log(f"    model pomocniczy A {B['names'][i]}: gotowy")
    return out


def validation_scores(B: dict, rdir: Path, maps: dict, a_help: dict, folds_idx: list[int]) -> dict:
    """Wyniki modeli na walidacji wewnętrznej okresu (wariant 4), w tej samej skali co wyniki poza próbą: {model: {okres:
    (wynik na siatce, wynik utrzymania albo None)}}; poza wierszami walidacji i bez świeżego odczytu CGM: NaN."""
    n = len(B["ds"])
    cgm = B["ds"]["cgm"].to_numpy(float)
    fresh = np.isfinite(cgm)
    out: dict = {"A": {}, "K": {}, "B": {}}
    for i in folds_idx:
        name = B["names"][i]
        b = [np.load(sd.task_path(rdir / "B", "pomocnicza", name, s)) for s in B["seeds"]]
        k = [np.load(sd.task_path(rdir / "A", "pomocnicza", name, s)) for s in B["seeds"]]
        bi, ki = b[0]["val_idx"], k[0]["val_idx"]
        assert all(np.array_equal(x["val_idx"], bi) for x in b) and all(np.array_equal(x["val_idx"], ki) for x in k)
        s_raw, son_raw = sd.detector_scores(np.mean([x["val_pred"][:, : len(sd.H_LABELS)].astype(float) for x in b], axis=0))
        a_, b_ = maps["B"][name]["zespol"]
        sb, sbo = np.full(n, np.nan), np.full(n, np.nan)
        sb[bi], sbo[bi] = platt.apply(s_raw, a_, b_), platt.apply(son_raw, a_, b_)
        a_, b_ = maps["K"][name]["zespol"]
        skk = np.full(n, np.nan)
        skk[ki] = platt.apply(np.mean([x["val_pred"].astype(float) for x in k], axis=0), a_, b_)
        va, p10 = a_help[i]
        sa = np.full(n, np.nan)
        sa[va] = -(cgm[va] + 50.0 * p10)
        for arr in (sb, sbo, skk):
            arr[~fresh] = np.nan
        out["A"][i], out["K"][i], out["B"][i] = (sa, None), (skk, None), (sb, sbo)
    return out


def candidates_for(model: str, score: np.ndarray, cal: np.ndarray) -> np.ndarray:
    """Jak w run_policy: prognozy w mg/dL na stałej siatce, prawdopodobieństwa z kwantyli wyniku w dniach kalibracji."""
    if KIND[model] == "mgdl":
        return t1.FORECAST
    s = score[cal & np.isfinite(score)]
    return np.unique(np.quantile(s, np.linspace(0.5, 0.99995, 400))) if s.size else np.array([np.inf])


def fold_window(t: np.ndarray, fold: str) -> np.ndarray:
    lo = t1.month_start(fold) - WINDOW_DAYS * DAY_MS
    return (t >= lo) & (t < t1.month_start(t1.next_month(fold)))


def tables(S: dict, model: str, score: np.ndarray, score_on, fold: str, val: tuple | None, v: ev.Variant = ev.MAIN) -> tuple[thr.DailyTable, thr.DailyTable | None]:
    """Tabele kandydat × dzień fałdu: z wyników poza próbą (okno przed fałdem i fałd) i (wariant 4) z wyników na walidacji;
    `v`: wariant klasyfikacji alarmów (analizy czułości PLAN 3.2 pkt 7 stroją progi od nowa)."""
    ctx = S["ctx"]
    cands = candidates_for(model, score, S["cal"][fold])
    win = fold_window(ctx.t, fold)
    sw = np.where(win, score, np.nan)
    so = None if score_on is None else np.where(win, score_on, np.nan)
    tab = thr.daily_table(ctx, sw, np.isfinite(sw), v, kind=KIND[model], cands=cands, cost=ev.COST, score_on=so)
    tv = None
    if val is not None:
        vs, vo = val
        tv = thr.daily_table(ctx, vs, np.isfinite(vs), v, kind=KIND[model], cands=cands, cost=ev.COST, score_on=vo)
    return tab, tv


def summarize(S: dict, epf, res: dict, ref: dict, folds: list[str], mask: np.ndarray, budgets: tuple[float, float], mgdl: bool) -> dict:
    """Grupa fałdów: ostrzeżone, wyprzedzenie, różnica wobec B3-ULS, koszt, fałdy ponad budżet, rozrzut progu, okna niepełne."""
    rows = [r for r in res["faldy"] if r["fald"] in folds]
    hd, hn = sum(r["h_dzien"] for r in rows), sum(r["h_noc"] for r in rows)
    fd, fn = sum(r["n_falszywe_dzien"] for r in rows), sum(r["n_falszywe_noc"] for r in rows)
    lead = res["_leads"] / t1.MIN
    night = epf["noc"].to_numpy(bool)
    conv = (lambda x: None if x is None else -x) if mgdl else (lambda x: x)
    th_d = np.array([conv(r["prog_dzien"]) for r in rows if r["prog_dzien"] is not None], dtype=float)
    th_n = np.array([conv(r["prog_noc"]) for r in rows if r["prog_noc"] is not None], dtype=float)
    out = {"epizody": int(mask.sum()), "ostrzezone": float((lead[mask] > 0).mean()) if mask.any() else None,
           "ostrzezone_dzien": float((lead[mask & ~night] > 0).mean()) if (mask & ~night).any() else None,
           "ostrzezone_noc": float((lead[mask & night] > 0).mean()) if (mask & night).any() else None,
           "wyprzedzenie_min": float(lead[mask].mean()) if mask.any() else None,
           "falszywe_dzien_na_dobe": fd / (hd / ev.DAY_H) if hd else None, "falszywe_noc_na_tydzien": fn / (hn / ev.NIGHT_H_WEEK) if hn else None,
           "faldy_ponad_budzet": [r["fald"] for r in rows if (r["falszywe_dzien_na_dobe"] or 0) > budgets[0] or (r["falszywe_noc_na_tydzien"] or 0) > budgets[1]],
           "faldy_ponad_13": [r["fald"] for r in rows if (r["falszywe_dzien_na_dobe"] or 0) > 1.3 * budgets[0] or (r["falszywe_noc_na_tydzien"] or 0) > 1.3 * budgets[1]],
           "okno_niepelne": [r["fald"] for r in rows if r["prog_nieokreslony"]],
           "zdegenerowane": [r["fald"] for r in rows if (r["czas_wlaczony"] or 0) > ev.DEGENERATE_SHARE],
           "czas_wlaczony_max": max((r["czas_wlaczony"] or 0) for r in rows) if rows else None,
           "prog_dzien": {"min": float(th_d.min()) if th_d.size else None, "max": float(th_d.max()) if th_d.size else None,
                          "odchylenie": float(th_d.std(ddof=1)) if th_d.size > 1 else None},
           "prog_noc": {"min": float(th_n.min()) if th_n.size else None, "max": float(th_n.max()) if th_n.size else None,
                        "odchylenie": float(th_n.std(ddof=1)) if th_n.size > 1 else None}}  # fmt: skip
    if ref is not res and mask.any():
        out["roznica_b3_uls"] = {k: t1.compare({"leads": res["_leads"]}, {"leads": ref["_leads"]}, epf, m)
                                 for k, m in (("razem", mask), ("dzien", mask & ~night), ("noc", mask & night)) if m.any()}  # fmt: skip
    return out


def run(person: str, data_root: Path = DATA_ROOT, log=print) -> dict:
    t0 = time.time()
    S = sc.setup(person, data_root, log)
    B = sd.base(person, data_root, log)
    assert np.array_equal(S["ds"]["t"].to_numpy(), B["ds"]["t"].to_numpy())
    rdir, conf, st = e_run(B)
    names = B["names"]
    folds = [f for f in S["folds"] if f >= FIRST_FOLD]
    folds_idx = [names.index(f) for f in folds]
    res_e = sd.assemble(B, rdir, "douczona", conf)
    n = len(B["seeds"])
    score = {"A": res_e["wynik"]["A"][n], "K": res_e["wynik"]["K"][n], "B": res_e["wynik"]["B"][n], "b3_uls": S["scores"]["b3_uls"].to_numpy()}
    score_on = {"B": res_e["utrzymanie"]["B"][n]}
    a_help = a_helper(B, conf, st["N"], folds_idx, B["pdir"] / "cache" / f"etap-f-{rdir.name}", log)
    vscore = validation_scores(B, rdir, res_e["platt"], a_help, folds_idx)
    ctx, month = S["ctx"], S["month"]
    prev = thr.previous_months(B["per"], S["folds"], _month(B["per"][0][2]))
    budgets = (S["cfg"]["budzety"]["dzien_na_dobe"], S["cfg"]["budzety"]["noc_na_tydzien"])
    epf = S["epf"][S["epf"]["fald"].isin(folds)].reset_index(drop=True)
    levels = epf["poziom"].to_numpy()
    th: dict = {m: {v: {} for v in VARIANTS} for m in POLICIES}
    any_tab = None
    for f, i in zip(folds, folds_idx):
        val_dates = None
        for m in POLICIES:
            tab, tv = tables(S, m, score[m], score_on.get(m), f, None if m == "b3_uls" else vscore[m][i])
            any_tab = tab
            if val_dates is None:
                val_dates = np.unique(tab.date_idx[B["masks"]["val"][i]])
            for v, rule in VARIANTS.items():
                th[m][v][f] = thr.thresholds(tab, rule, [f], prev, *budgets, factor=ev.CAL_FACTOR, min_days=ev.MIN_OOF_DAYS,
                                             inner_days={f: val_dates}, scan=ev.SCAN, inner_tabs=None if tv is None else {f: tv})[f]  # fmt: skip
        log(f"  {f}: progi wariantów ({time.time() - t0:.0f} s)")
    out: dict = {"osoba": person, "faldy": folds, "poziomy": {f: S["levels"][f] for f in folds}, "epizody": len(epf),
                 "epizody_poziomy": {g: int((levels == g).sum()) for g in GROUPS}, "katalog_uczenia_e": rdir.name, "konfiguracja_e": conf,
                 "ustawienia": {"kalibracja": ev.CAL_FACTOR, "minimum_dni": list(ev.MIN_OOF_DAYS), "jednostka_kosztu": ev.COST, "kierunek_szukania": ev.SCAN,
                                "budzety": list(budgets), "okno_tabeli_dni": WINDOW_DAYS}, "warianty": {}}  # fmt: skip
    evals: dict = {}
    for v in VARIANTS:
        evals[v] = {m: thr.evaluate_rule(ctx, any_tab, score[m], th[m][v], month, epf, *budgets, kind=KIND[m], cost=ev.COST, score_on=score_on.get(m))
                    for m in POLICIES}  # fmt: skip
        out["warianty"][v] = {}
        for m in POLICIES:
            r = evals[v][m]
            out["warianty"][v][m] = {"faldy": r["faldy"]} | {g: summarize(S, epf, r, evals[v]["b3_uls"], [f for f in folds if S["levels"][f] == g],
                                                                          levels == g, budgets, KIND[m] == "mgdl") for g in GROUPS}  # fmt: skip
        log(f"  wariant {v}: ocena ({time.time() - t0:.0f} s)")
    e = json.loads((B["pdir"] / "wyniki" / "etap-e.json").read_text())
    out["zgodnosc_wariantu_1_z_etapem_E"] = {m: sum(1 for f in folds if _same(e["wersje"]["douczona"]["polityki"][m]["progi"][f] if m != "b3_uls" else
                                                                                e["b3_uls"]["progi"][f], th[m]["1"][f], any_tab, f)) for m in POLICIES}  # fmt: skip
    out["czas_s"] = round(time.time() - t0)
    return out


def _month(ms: int) -> str:
    """Miesiąc (Europe/Warsaw) chwili `ms`: miesiąc fałdu wewnętrznego dla `previous_months`, jak w track1."""
    import datetime as dt

    from ghml.normalize import TZ

    return dt.datetime.fromtimestamp(ms / 1000, TZ).strftime("%Y-%m")


def _same(pe: dict, thf: tuple, tab: thr.DailyTable, f: str) -> bool:
    """Czy wariant 1 z tabeli dziennej daje ten sam próg dzień i noc co wariant 1 etapu E (run_policy)."""
    i = thr.fold_dates(tab, f)
    d, n = float(np.nanmedian(thf[0][i])) if np.isfinite(thf[0][i]).any() else None, float(np.nanmedian(thf[1][i])) if np.isfinite(thf[1][i]).any() else None

    def eq(a, b):
        return (a is None and b is None) or (a is not None and b is not None and abs(a - b) < 1e-9)

    return eq(pe.get("dzien"), d) and eq(pe.get("noc"), n)


def _ci(d: dict | None) -> str:
    if not d:
        return "–"
    return f"{fnum(d['roznica_min'], 1)} [{fnum(d['ci'][0], 1)}; {fnum(d['ci'][1], 1)}]"


def write(res: dict, pdir: Path) -> Path:
    wdir = pdir / "wyniki"
    wdir.mkdir(exist_ok=True)
    (wdir / "etap-f.json").write_text(json.dumps(res, ensure_ascii=False, indent=1, default=float) + "\n", encoding="utf-8")
    u = res["ustawienia"]
    w = [f"# Etap F: warianty reguły progu ({res['osoba']})\n"]
    w.append(f"Wyniki poza próbą modeli z etapu E (wersja douczona) i B3-ULS na fałdach {', '.join(res['faldy'])} (od {FIRST_FOLD} wszystkie warianty są "
             f"określone); epizody: {res['epizody']} (czyste {res['epizody_poziomy']['czyste']}, strojenia {res['epizody_poziomy']['strojenia']}, opisowe "
             f"{res['epizody_poziomy']['opisowe']}). Wspólne: koszt z wyraźnie fałszywych powiadomień, kalibracja na {fnum(u['kalibracja'], 2)} budżetu, "
             f"szukanie od strony ostrożnej, minimum {u['minimum_dni'][0]}/{u['minimum_dni'][1]} dni, histereza; różnica wyprzedzenia wobec B3-ULS z tym samym "
             "wariantem. Warianty 1–4 z planu, 3b i 5 z etapu 2 obok. Wariant 4: walidacja wewnętrzna z modelu pomocniczego (wersja douczona ją widziała). "
             f"Wariant 1 zgodny z etapem E (te same progi dzień i noc) w fałdach: "
             + ", ".join(f"{NAMES[m]} {k}/{len(res['faldy'])}" for m, k in res["zgodnosc_wariantu_1_z_etapem_E"].items()) + ".\n")  # fmt: skip
    for g, title in (("czyste", "Fałdy czyste (wynik główny)"), ("strojenia", "Fałdy strojenia (osobno)"), ("opisowe", "Fałd opisowy 2026-10 (niepełny)")):
        w.append(f"## {title}\n")
        rows = []
        for m in POLICIES:
            for v in VARIANTS:
                s = res["warianty"][v][m][g]
                d = (s.get("roznica_b3_uls") or {})
                unit = 0 if KIND[m] == "mgdl" else 3
                pdz = s["prog_dzien"]
                spread = "–" if pdz["min"] is None else f"{fnum(pdz['min'], unit)}–{fnum(pdz['max'], unit)}"
                flags = []
                if s["okno_niepelne"]:
                    flags.append("okno niepełne: " + ", ".join(s["okno_niepelne"]))
                if s["zdegenerowane"]:
                    flags.append("NIEWAŻNA: " + ", ".join(s["zdegenerowane"]))
                rows.append([NAMES[m], VARIANT_NAMES[v], fpct(s["ostrzezone"], 0), fpct(s["ostrzezone_dzien"], 0), fpct(s["ostrzezone_noc"], 0),
                             fnum(s["wyprzedzenie_min"], 1), "0" if m == "b3_uls" else _ci(d.get("razem")), fnum(s["falszywe_dzien_na_dobe"], 2),
                             fnum(s["falszywe_noc_na_tydzien"], 2), f"{len(s['faldy_ponad_budzet'])} / {len(s['faldy_ponad_13'])}", spread, "; ".join(flags)])  # fmt: skip
        w.append("Ostrzeżone ≥ 15 min (razem / dzień / noc), średnie wyprzedzenie na epizod, różnica wobec B3-ULS z tym samym wariantem (min, BCa 95%), "
                 "wyraźnie fałszywe powiadomienia zrealizowane (dzień na dobę, noc na tydzień), fałdy ponad budżet / ponad 1,3 × budżet, zakres progu dnia "
                 "między miesiącami (A i B3-ULS: prognoza w mg/dL; B i K: prawdopodobieństwo).\n")  # fmt: skip
        w.append(md_table(["polityka", "wariant", "ostrz.", "dzień", "noc", "wyprz. (min)", "różnica (min)", "fałsz. dzień", "fałsz. noc", "ponad budżet / 1,3×",
                           "próg dnia (zakres)", "uwagi"], rows))  # fmt: skip
    w.append("## Progi na fałdach (dzień / noc), wariant 1 i wariant 4\n")
    rows = []
    for m in POLICIES:
        for v in ("1", "4"):
            cells = []
            for r in res["warianty"][v][m]["faldy"]:
                conv = (lambda x: None if x is None else -x) if KIND[m] == "mgdl" else (lambda x: x)
                nd = 0 if KIND[m] == "mgdl" else 3
                cells.append(f"{fnum(conv(r['prog_dzien']), nd)} / {fnum(conv(r['prog_noc']), nd)}" + ("*" if r["prog_nieokreslony"] else ""))
            rows.append([NAMES[m], v] + cells)
    w.append(md_table(["polityka", "wariant"] + [f"{f} ({res['poziomy'][f][:4]}.)" for f in res["faldy"]], rows))
    w.append(f"Czas: {res['czas_s']} s.\n")
    (wdir / "etap-f.md").write_text("\n".join(w) + "\n", encoding="utf-8")
    return wdir / "etap-f.md"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--osoba", required=True)
    ap.add_argument("--dane", type=Path, default=DATA_ROOT)
    args = ap.parse_args(argv)
    res = run(args.osoba, args.dane)
    print(f"Gotowe: {write(res, args.dane / args.osoba)} ({res['czas_s']} s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
