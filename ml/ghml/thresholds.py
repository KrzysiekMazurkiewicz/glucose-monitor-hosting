"""Sposoby ustawiania progu (zadanie 3 właściciela, 10.10.2026), porównane na tych samych kandydatach progu.

- `wyzszy_z_dwoch` (reguła właściciela): próg w budżecie osobno na każdym z dwóch poprzednich okresów oceny (miesiące
  poprzednich fałdów, z wynikami poza próbą ich modeli); bierzemy wyższy.
- `90_dni` (PLAN 2.6): ostatnie 90 dni z danymi i wynikami poza próbą przed fałdem; najczulszy próg w budżecie.
- `30_dni`: to samo z 30 dniami.
- `codziennie`: próg na każdy dzień fałdu z ostatnich 30 dni z danymi przed tym dniem, także z wcześniejszych dni tego samego
  fałdu (wyniki obecnego modelu są tam już poza próbą); wariant 3b z TRENING.md 5.4.

Etap C (TRENING.md 5.4): warianty 3 (`codziennie_14`: dzień codziennie z ostatnich 14 dni, noc z 90 dni) i 4 (`walidacja_21`:
dzień z 21-dniowej walidacji wewnętrznej tego samego modelu, noc z 90 dni OOF), kalibracja na `factor` × budżet (0,75) i
minimum historii wyników poza próbą przed dniem progu (`min_days`: 30 dla dnia, 60 dla nocy; inaczej próg nieokreślony).
Kierunek szukania (`scan`) i jednostka kosztu (`cost` w `daily_table`): domyślnie jak w etapie 2 (pierwszy w budżecie od
najczulszego, wyraźnie fałszywe włączenia); od etapu C od strony ostrożnej i z wyraźnie fałszywych powiadomień (TRENING.md
5.4 po etapie D, PLAN 13.19: `ev.SCAN`, `ev.COST`).

Definicje planu (3.2): wyraźnie fałszywe włączenia sygnału, budżet dzień na dobę i noc na tydzień, progi osobno dla dnia
i nocy. Tabela dzienna (kandydat × dzień: fałszywe w dzień i w nocy) liczy się raz na politykę; reguły tylko ją sumują.
Wersja właściciela (cel 0,6 fałszywych na dobę według jego definicji, H = 60 min, bez podziału na dzień i noc) jest
w `owner_rule`.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

from ghml import evaluate as ev
from ghml import owner_eval as oe
from ghml.normalize import TZ

RULES = ("wyzszy_z_dwoch", "90_dni", "30_dni", "codziennie")  # reguły porównane w etapie 2 (karta v0)
VARIANTS = {"1": "90_dni", "2": "30_dni", "3": "codziennie_14", "3b": "codziennie", "4": "walidacja_21", "5": "wyzszy_z_dwoch"}  # TRENING.md 5.4
RULE_NAMES = {"wyzszy_z_dwoch": "wyższy z dwóch fałdów (właściciel)", "90_dni": "90 dni (PLAN 2.6)", "30_dni": "30 dni",
              "codziennie": "codziennie (30 dni wstecz)", "codziennie_14": "dzień codziennie z 14 dni, noc z 90 dni",
              "walidacja_21": "dzień z walidacji wewnętrznej 21 dni, noc z 90 dni"}  # fmt: skip
CAND_LEVELS = 1 - np.geomspace(0.5, 2e-5, 200)


@dataclass
class DailyTable:
    dates: np.ndarray  # daty lokalne (datetime.date), rosnąco
    date_idx: np.ndarray  # indeks daty dla każdej chwili siatki
    cands: np.ndarray  # progi rosnąco
    fd: np.ndarray  # (kandydaci, daty): wyraźnie fałszywe włączenia w dzień
    fn: np.ndarray  # w nocy
    hd: np.ndarray  # (daty): godziny dnia z danymi
    hn: np.ndarray
    oos: np.ndarray  # (daty): są dane i wyniki poza próbą


def local_dates(t: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    d = pd.to_datetime(np.asarray(t, dtype="int64"), unit="ms", utc=True).tz_convert(TZ).date
    dates, idx = np.unique(d, return_inverse=True)
    return dates, idx


def candidates(score: np.ndarray, mask: np.ndarray) -> np.ndarray:
    s = score[mask & np.isfinite(score)]
    c = np.unique(np.quantile(s, CAND_LEVELS)) if s.size else np.array([np.inf])
    return c[c > s.min()] if s.size and (c > s.min()).any() else c  # próg na minimum = alarm cały czas (curves.decompose)


def daily_table(ctx: ev.EvalCtx, score: np.ndarray, eval_mask: np.ndarray, v: ev.Variant = ev.MAIN, *, kind: str = "bez",
                cands: np.ndarray | None = None, cost: str = "wlaczenia", score_on: np.ndarray | None = None) -> DailyTable:  # fmt: skip
    """Kandydat × dzień: wyraźnie fałszywe w dzień i w nocy przy alarmie z histerezą `kind` (ten sam próg dzień i noc),
    w jednostkach `cost` (`ev.false_counts`: włączenia albo powiadomienia, każde w dniu i porze swojej chwili)."""
    dates, didx = local_dates(ctx.t)
    cands = candidates(score, eval_mask) if cands is None else np.sort(np.unique(cands[np.isfinite(cands)]))
    nd = dates.size
    fd, fn = np.zeros((cands.size, nd)), np.zeros((cands.size, nd))
    h = ev.GRID_MS / 3_600_000
    hd = np.bincount(didx[ctx.has_data & ~ctx.night], minlength=nd) * h
    hn = np.bincount(didx[ctx.has_data & ctx.night], minlength=nd) * h
    oos = np.bincount(didx[ctx.has_data & np.isfinite(score)], minlength=nd) > 0
    for i, c in enumerate(cands):
        st, en = ev.onsets(ev.alarm_mask(score, c, c, ctx.night, kind=kind, score_on=score_on))
        if not st.size:
            continue
        xd, xn = ev.false_counts(ctx, st, en, ctx.classify(st, v), cost)
        np.add.at(fd[i], didx[xd], 1)
        np.add.at(fn[i], didx[xn], 1)
    return DailyTable(dates, didx, cands, fd, fn, hd, hn, oos)


def _pick(tab: DailyTable, sel: np.ndarray, budget_day: float, budget_night: float, factor: float = 1.0,
          scan: str = "od_czulego") -> tuple[float, float, bool, bool]:  # fmt: skip
    """Najczulszy (najniższy) próg z kosztem w `factor` × budżet na dniach `sel`, osobno dla dnia i nocy, szukany w kierunku
    `scan` (`ev.scan_pick`); bez takiego: najwyższy."""
    hd, hn = tab.hd[sel].sum(), tab.hn[sel].sum()
    if hd <= 0 or hn <= 0:
        return np.nan, np.nan, True, True
    rd = tab.fd[:, sel].sum(axis=1) / (hd / ev.DAY_H)
    rn = tab.fn[:, sel].sum(axis=1) / (hn / ev.NIGHT_H_WEEK)
    i_d, i_n = ev.scan_pick(tab.cands.size, lambda i: (rd[i] <= factor * budget_day, rn[i] <= factor * budget_night), 2, scan)
    return (float(tab.cands[i_d] if i_d is not None else tab.cands[-1]), float(tab.cands[i_n] if i_n is not None else tab.cands[-1]),
            i_d is None, i_n is None)  # fmt: skip


def fold_dates(tab: DailyTable, month: str) -> np.ndarray:
    return np.flatnonzero(np.array([d.strftime("%Y-%m") == month for d in tab.dates]))


def thresholds(tab: DailyTable, rule: str, folds: list[str], prev_months: dict[str, list[str]], budget_day: float, budget_night: float, *,
               factor: float = 1.0, min_days: tuple[int, int] = (0, 0), inner_days: dict | None = None, scan: str = "od_czulego",
               inner_tabs: dict | None = None) -> dict:  # fmt: skip
    """{fałd: (próg dzień na datę, próg noc na datę)} jako tablice po wszystkich datach (NaN poza fałdem). `factor`: część
    budżetu, na którą kalibrujemy (TRENING.md 5.4: 0,75). `min_days`: ile dni z wynikami poza próbą musi być przed dniem progu
    (dzień, noc); mniej = próg nieokreślony (NaN, brak alarmu). `inner_days`: {fałd: indeksy dat walidacji wewnętrznej} dla
    wariantu 4 (`walidacja_21`); `inner_tabs`: {fałd: tabela dzienna z wyników modelu tego fałdu na jego walidacji wewnętrznej}
    (bez niej wariant 4 bierze dni walidacji z `tab`, co dla reguł bez modelu, np. B3-ULS, jest tym samym). `scan`: kierunek
    szukania progu (`ev.scan_pick`; od etapu C `ev.SCAN`)."""
    out = {}
    usable = tab.oos
    n_prior = np.concatenate([[0], np.cumsum(usable)[:-1]])  # dni z wynikami poza próbą przed każdą datą

    def pick(sel, table=tab):
        return _pick(table, sel, budget_day, budget_night, factor, scan)

    def window(before, n):
        return np.flatnonzero(usable & (tab.dates < before))[-n:]

    for f in folds:
        fd_idx = fold_dates(tab, f)
        thd, thn = np.full(tab.dates.size, np.nan), np.full(tab.dates.size, np.nan)
        start = tab.dates[fd_idx[0]] if fd_idx.size else None
        if start is None:
            continue
        if rule in ("90_dni", "30_dni"):
            d_, n_, _, _ = pick(window(start, 90 if rule == "90_dni" else 30))
            thd[fd_idx], thn[fd_idx] = d_, n_
        elif rule == "codziennie":
            for j in fd_idx:
                thd[j], thn[j], _, _ = pick(window(tab.dates[j], 30))
        elif rule == "codziennie_14":
            thn[fd_idx] = pick(window(start, 90))[1]
            for j in fd_idx:
                thd[j] = pick(window(tab.dates[j], 14))[0]
        elif rule == "walidacja_21":
            if inner_days is None or f not in inner_days:
                raise ValueError("wariant 4 wymaga dni walidacji wewnętrznej (inner_days)")
            thd[fd_idx] = pick(np.asarray(inner_days[f], dtype=int), (inner_tabs or {}).get(f, tab))[0]
            thn[fd_idx] = pick(window(start, 90))[1]
        elif rule == "wyzszy_z_dwoch":
            picks = []
            for pm in prev_months[f]:
                sel = fold_dates(tab, pm)
                sel = sel[usable[sel]]
                if sel.size:
                    picks.append(pick(sel))
            if picks:
                thd[fd_idx], thn[fd_idx] = max(p[0] for p in picks), max(p[1] for p in picks)
        else:
            raise ValueError(rule)
        # minimum historii: dla progu dziennego na każdy dzień, dla progu na cały fałd na jego pierwszy dzień
        hist_d = n_prior[fd_idx] if rule in ("codziennie", "codziennie_14") else np.full(fd_idx.size, n_prior[fd_idx[0]])
        hist_n = n_prior[fd_idx] if rule == "codziennie" else np.full(fd_idx.size, n_prior[fd_idx[0]])
        thd[fd_idx] = np.where(hist_d >= min_days[0], thd[fd_idx], np.nan)
        thn[fd_idx] = np.where(hist_n >= min_days[1], thn[fd_idx], np.nan)
        out[f] = (thd, thn)
    return out


def grid_threshold(tab: DailyTable, th: tuple[np.ndarray, np.ndarray], night: np.ndarray) -> np.ndarray:
    """Próg dla każdej chwili siatki; przed pierwszym dniem fałdu ten z pierwszego dnia (alarm tuż przed fałdem liczy się do
    wyprzedzenia jego pierwszych epizodów), poza fałdem dalej: +∞."""
    thd, thn = th
    have = np.flatnonzero(np.isfinite(thd))
    if not have.size:
        return np.full(night.size, np.inf)
    first, last = have[0], have[-1]
    d = np.clip(tab.date_idx, first, None)
    td, tn = thd[d], thn[d]
    out = np.where(night, tn, td)
    out[tab.date_idx > last] = np.inf
    return np.where(np.isnan(out), np.inf, out)


def evaluate_rule(ctx: ev.EvalCtx, tab: DailyTable, score: np.ndarray, th_by_fold: dict, month: np.ndarray, epf, budget_day: float,
                  budget_night: float, v: ev.Variant = ev.MAIN, *, kind: str = "bez", cost: str = "wlaczenia",
                  score_on: np.ndarray | None = None) -> dict:  # fmt: skip
    """Alarm z progami `th_by_fold` (histereza `kind`, wynik utrzymania `score_on`) na fałdach: koszt zrealizowany w jednostce
    `cost` (od etapu C: powiadomienia), wyprzedzenie epizodów (B0-rodzina ∪ sygnał), powiadomienia i część czasu z danymi
    z włączonym alarmem polityki (polityka zdegenerowana powyżej `ev.DEGENERATE_SHARE`)."""
    folds, rows = list(th_by_fold), []
    leads = np.zeros(len(epf), dtype="int64")
    fold_of_ep = epf["fald"].to_numpy()
    tot = {"fd": 0, "fn": 0, "hd": 0.0, "hn": 0.0}
    for f in folds:
        thg = grid_threshold(tab, th_by_fold[f], ctx.night)
        on = ev.alarm_state(score, thg, kind=kind, score_on=score_on)
        evm = month == f
        st, en = ev.onsets(on & evm)
        c = ctx.classify(st, v) if st.size else np.zeros(0, dtype=object)
        xd, xn = ev.false_counts(ctx, st, en, c, cost)
        nfd, nfn = int(xd.size), int(xn.size)
        hd = (ctx.has_data & evm & ~ctx.night).sum() * ev.GRID_MS / 3_600_000
        hn = (ctx.has_data & evm & ctx.night).sum() * ev.GRID_MS / 3_600_000
        f_day = nfd / (hd / ev.DAY_H) if hd else np.nan
        f_night = nfn / (hn / ev.NIGHT_H_WEEK) if hn else np.nan
        notif = ev.notifications(ctx, on & evm)
        data = ctx.has_data & evm
        tot["fd"] += nfd
        tot["fn"] += nfn
        tot["hd"] += hd
        tot["hn"] += hn
        sel = np.flatnonzero(fold_of_ep == f)
        if sel.size:
            leads[sel] = ev.episode_leads(ctx, [ctx.eps[k] for k in epf["k"].to_numpy()[sel]], on)
        thd, thn = th_by_fold[f]
        fdi = fold_dates(tab, f)  # dni fałdu: próg NaN = okno niepełne (za mało dni wyników poza próbą), brak alarmu
        rows.append({"fald": f, "prog_dzien": float(np.nanmedian(thd)) if np.isfinite(thd).any() else None,
                     "prog_noc": float(np.nanmedian(thn)) if np.isfinite(thn).any() else None, "falszywe_dzien_na_dobe": f_day,
                     "falszywe_noc_na_tydzien": f_night, "ostrzezone": float((leads[sel] > 0).mean()) if sel.size else None, "epizody": int(sel.size),
                     "n_falszywe_dzien": nfd, "n_falszywe_noc": nfn, "h_dzien": float(hd), "h_noc": float(hn), "n_ostrzezone": int((leads[sel] > 0).sum()),
                     "suma_wyprzedzenia_min": float(leads[sel].sum() / 60_000), "n_powiadomienia": int(notif.size),
                     "czas_wlaczony": float((on | ctx.b0_on)[data].mean()) if data.any() else None,
                     "prog_nieokreslony": bool(fdi.size and (np.isnan(thd[fdi]).any() or np.isnan(thn[fdi]).any()))})  # fmt: skip
    f_day = tot["fd"] / (tot["hd"] / ev.DAY_H) if tot["hd"] else np.nan
    f_night = tot["fn"] / (tot["hn"] / ev.NIGHT_H_WEEK) if tot["hn"] else np.nan
    fdays = np.array([r["falszywe_dzien_na_dobe"] for r in rows], dtype=float)
    fnights = np.array([r["falszywe_noc_na_tydzien"] for r in rows], dtype=float)
    return {"faldy": rows, "falszywe_dzien_na_dobe": f_day, "falszywe_noc_na_tydzien": f_night,
            "ostrzezone": float((leads > 0).mean()) if leads.size else np.nan, "wyprzedzenie_min": float(leads.mean() / 60_000) if leads.size else np.nan,
            "faldy_ponad_budzet_dzien": int((fdays > budget_day).sum()), "faldy_ponad_budzet_noc": int((fnights > budget_night).sum()),
            "faldy_ponad_13_dzien": int((fdays > 1.3 * budget_day).sum()), "faldy_ponad_13_noc": int((fnights > 1.3 * budget_night).sum()),
            "_leads": leads}  # fmt: skip


def owner_rule(ctx: ev.EvalCtx, score: np.ndarray, cgm_now: np.ndarray, month: np.ndarray, folds: list[str], prev_months: dict, epf,
               target: float = 0.6, h_ms: int = oe.H_MS) -> dict:  # fmt: skip
    """Reguła i definicje właściciela razem: próg przy celu `target` fałszywych na dobę (jego definicja, H = 60 min) na każdym
    z dwóch poprzednich okresów oceny, wyższy z nich; ocena według jego definicji."""
    dates, didx = local_dates(ctx.t)
    eval_mask = np.isin(month, folds)
    cands = candidates(score, eval_mask)
    days = np.bincount(didx[ctx.has_data], minlength=dates.size) / oe.SLOTS_PER_DAY
    fa = np.zeros((cands.size, dates.size))
    for i, c in enumerate(cands):
        on = oe.onsets(oe.alarm_slots(score, c, cgm_now))
        if on.size:
            ff = oe.false_flags(ctx, on, h_ms)
            np.add.at(fa[i], didx[on[ff]], 1)
    by_month = np.array([d.strftime("%Y-%m") for d in dates])
    usable = np.bincount(didx[ctx.has_data & np.isfinite(score)], minlength=dates.size) > 0
    starts = epf["start"].to_numpy(dtype="int64")
    fold_of_ep = epf["fald"].to_numpy()
    leads = np.full(len(epf), np.nan)
    nfa, ndays, rows = 0, 0.0, []
    for f in folds:
        picks = []
        for pm in prev_months[f]:
            sel = (by_month == pm) & usable
            if sel.any() and days[sel].sum() > 0:
                r = fa[:, sel].sum(axis=1) / days[sel].sum()
                ok = np.flatnonzero(r <= target)
                picks.append(cands[ok[0]] if ok.size else cands[-1])
        th = max(picks) if picks else np.inf
        slots = oe.alarm_slots(score, th, cgm_now)
        evm = month == f
        on = oe.onsets(slots & evm)
        ff = oe.false_flags(ctx, on, h_ms) if on.size else np.zeros(0, dtype=bool)
        dd = (ctx.has_data & evm).sum() / oe.SLOTS_PER_DAY
        nfa += int(ff.sum())
        ndays += dd
        sel = np.flatnonzero(fold_of_ep == f)
        if sel.size:
            leads[sel] = oe.detections(ctx, slots, starts[sel], h_ms)
        rows.append({"fald": f, "prog": float(th), "falszywe_na_dobe": float(ff.sum() / dd) if dd else None,
                     "wykryte": float(np.isfinite(leads[sel]).mean()) if sel.size else None, "epizody": int(sel.size),
                     "n_falszywe": int(ff.sum()), "doby": float(dd), "n_wykryte": int(np.isfinite(leads[sel]).sum())})  # fmt: skip
    return {"faldy": rows, "falszywe_na_dobe": nfa / ndays if ndays else np.nan, "wykryte": float(np.isfinite(leads).mean()),
            "wyprzedzenie": oe.lead_summary(leads), "cel": target, "_leads": leads}  # fmt: skip


def previous_months(per: list, folds: list[str], inner_month: str) -> dict[str, list[str]]:
    """Dwa poprzednie okresy oceny dla każdego fałdu (miesiąc fałdu wewnętrznego, potem kolejne fałdy)."""
    order = [inner_month] + list(folds)
    return {f: order[max(i - 2, 0):i] for i, f in enumerate(order) if i > 0}
