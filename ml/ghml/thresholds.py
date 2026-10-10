"""Sposoby ustawiania progu (zadanie 3 właściciela, 10.10.2026), porównane na tych samych kandydatach progu.

- `wyzszy_z_dwoch` (reguła właściciela): próg w budżecie osobno na każdym z dwóch poprzednich okresów oceny (miesiące
  poprzednich fałdów, z wynikami poza próbą ich modeli); bierzemy wyższy.
- `90_dni` (PLAN 2.6): ostatnie 90 dni z danymi i wynikami poza próbą przed fałdem; najczulszy próg w budżecie.
- `30_dni`: to samo z 30 dniami.
- `codziennie`: próg na każdy dzień fałdu z ostatnich 30 dni z danymi przed tym dniem, także z wcześniejszych dni tego samego
  fałdu (wyniki obecnego modelu są tam już poza próbą).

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

RULES = ("wyzszy_z_dwoch", "90_dni", "30_dni", "codziennie")
RULE_NAMES = {"wyzszy_z_dwoch": "wyższy z dwóch fałdów (właściciel)", "90_dni": "90 dni (PLAN 2.6)", "30_dni": "30 dni",
              "codziennie": "codziennie (30 dni wstecz)"}  # fmt: skip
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


def daily_table(ctx: ev.EvalCtx, score: np.ndarray, eval_mask: np.ndarray, v: ev.Variant = ev.MAIN) -> DailyTable:
    dates, didx = local_dates(ctx.t)
    cands = candidates(score, eval_mask)
    nd = dates.size
    fd, fn = np.zeros((cands.size, nd)), np.zeros((cands.size, nd))
    h = ev.GRID_MS / 3_600_000
    hd = np.bincount(didx[ctx.has_data & ~ctx.night], minlength=nd) * h
    hn = np.bincount(didx[ctx.has_data & ctx.night], minlength=nd) * h
    oos = np.bincount(didx[ctx.has_data & np.isfinite(score)], minlength=nd) > 0
    for i, c in enumerate(cands):
        st, _ = ev.onsets(ev.alarm_mask(score, c, c, ctx.night))
        if not st.size:
            continue
        st = st[ctx.classify(st, v) == "falszywy"]
        nt = ctx.night[st]
        np.add.at(fd[i], didx[st[~nt]], 1)
        np.add.at(fn[i], didx[st[nt]], 1)
    return DailyTable(dates, didx, cands, fd, fn, hd, hn, oos)


def _pick(tab: DailyTable, sel: np.ndarray, budget_day: float, budget_night: float) -> tuple[float, float, bool, bool]:
    """Najczulszy (najniższy) próg z kosztem w budżecie na dniach `sel`, osobno dla dnia i nocy; bez takiego: najwyższy."""
    hd, hn = tab.hd[sel].sum(), tab.hn[sel].sum()
    if hd <= 0 or hn <= 0:
        return np.nan, np.nan, True, True
    rd = tab.fd[:, sel].sum(axis=1) / (hd / ev.DAY_H)
    rn = tab.fn[:, sel].sum(axis=1) / (hn / ev.NIGHT_H_WEEK)
    okd, okn = np.flatnonzero(rd <= budget_day), np.flatnonzero(rn <= budget_night)
    return (float(tab.cands[okd[0]] if okd.size else tab.cands[-1]), float(tab.cands[okn[0]] if okn.size else tab.cands[-1]),
            not okd.size, not okn.size)  # fmt: skip


def fold_dates(tab: DailyTable, month: str) -> np.ndarray:
    return np.flatnonzero(np.array([d.strftime("%Y-%m") == month for d in tab.dates]))


def thresholds(tab: DailyTable, rule: str, folds: list[str], prev_months: dict[str, list[str]], budget_day: float, budget_night: float) -> dict:
    """{fałd: (próg dzień na datę, próg noc na datę)} jako tablice po wszystkich datach (NaN poza fałdem)."""
    out = {}
    usable = tab.oos
    for f in folds:
        fd_idx = fold_dates(tab, f)
        thd, thn = np.full(tab.dates.size, np.nan), np.full(tab.dates.size, np.nan)
        start = tab.dates[fd_idx[0]] if fd_idx.size else None
        if start is None:
            continue
        if rule in ("90_dni", "30_dni"):
            n = 90 if rule == "90_dni" else 30
            prior = np.flatnonzero(usable & (tab.dates < start))[-n:]
            d_, n_, _, _ = _pick(tab, prior, budget_day, budget_night)
            thd[fd_idx], thn[fd_idx] = d_, n_
        elif rule == "codziennie":
            for j in fd_idx:
                prior = np.flatnonzero(usable & (tab.dates < tab.dates[j]))[-30:]
                thd[j], thn[j], _, _ = _pick(tab, prior, budget_day, budget_night)
        elif rule == "wyzszy_z_dwoch":
            picks = []
            for pm in prev_months[f]:
                sel = fold_dates(tab, pm)
                sel = sel[usable[sel]]
                if sel.size:
                    picks.append(_pick(tab, sel, budget_day, budget_night))
            if picks:
                thd[fd_idx], thn[fd_idx] = max(p[0] for p in picks), max(p[1] for p in picks)
        else:
            raise ValueError(rule)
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
                  budget_night: float, v: ev.Variant = ev.MAIN) -> dict:  # fmt: skip
    folds, rows = list(th_by_fold), []
    leads = np.zeros(len(epf), dtype="int64")
    fold_of_ep = epf["fald"].to_numpy()
    tot = {"fd": 0, "fn": 0, "hd": 0.0, "hn": 0.0}
    for f in folds:
        thg = grid_threshold(tab, th_by_fold[f], ctx.night)
        on = np.nan_to_num(score, nan=-np.inf) >= thg
        evm = month == f
        f_day, f_night, _ = ev.false_rates(ctx, on, evm, v)
        st, _ = ev.onsets(on & evm)
        c = ctx.classify(st, v) if st.size else np.zeros(0, dtype=object)
        nfd, nfn = int(((c == "falszywy") & ~ctx.night[st]).sum()), int(((c == "falszywy") & ctx.night[st]).sum())
        hd = (ctx.has_data & evm & ~ctx.night).sum() * ev.GRID_MS / 3_600_000
        hn = (ctx.has_data & evm & ctx.night).sum() * ev.GRID_MS / 3_600_000
        tot["fd"] += nfd
        tot["fn"] += nfn
        tot["hd"] += hd
        tot["hn"] += hn
        sel = np.flatnonzero(fold_of_ep == f)
        if sel.size:
            leads[sel] = ev.episode_leads(ctx, [ctx.eps[k] for k in epf["k"].to_numpy()[sel]], on)
        thd, thn = th_by_fold[f]
        rows.append({"fald": f, "prog_dzien": float(np.nanmedian(thd)) if np.isfinite(thd).any() else None,
                     "prog_noc": float(np.nanmedian(thn)) if np.isfinite(thn).any() else None, "falszywe_dzien_na_dobe": f_day,
                     "falszywe_noc_na_tydzien": f_night, "ostrzezone": float((leads[sel] > 0).mean()) if sel.size else None, "epizody": int(sel.size),
                     "n_falszywe_dzien": nfd, "n_falszywe_noc": nfn, "h_dzien": float(hd), "h_noc": float(hn), "n_ostrzezone": int((leads[sel] > 0).sum()),
                     "suma_wyprzedzenia_min": float(leads[sel].sum() / 60_000)})  # fmt: skip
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
