"""Krzywe kompromisu z przedziałami niepewności (karta v0; prośba właściciela z 10.10.2026): wszystkie modele i punkty
odniesienia z PLAN 4 przy tych samych budżetach wyraźnie fałszywych alarmów, łącznie z fałdów rozwojowych.

Oś x: wyraźnie fałszywe alarmy sygnału (dzień 07–22: na dobę; noc 22–07: na noc). Oś y: odsetek epizodów poziomu 1
ostrzeżonych co najmniej 15 min wcześniej (alarm polityki B0-rodzina ∪ sygnał w [początek − 45, początek − 15] min i przed
pierwszą interwencją). Punkty krzywej: wspólny poziom kwantyla wyników w miesiącu fałdu, próg osobno na fałd. Krzywa pokazuje
więc kompromis przy progu dobranym do miesiąca oceny, czyli górną granicę tego, co polityka może dać; wiersze karty mają próg
z reguły progu (to, co da się ustawić z góry).

Odsetek przy budżecie: najlepszy punkt krzywej z kosztem nie większym niż budżet. Niepewność: bootstrap blokowy po dobach od
południa do południa (PLAN 3.3), te same losowania dla wszystkich polityk, więc różnice między politykami są sparowane;
przedziały percentylowe 95%.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from ghml import evaluate as ev

LEVELS = 1 - np.geomspace(0.5, 2e-5, 90)
NIGHT_H = 9.0


@dataclass
class Frame:
    """Bloki dobowe miesięcy fałdów i to, co od polityki nie zależy: godziny z danymi i liczba epizodów na blok."""

    grid_block: np.ndarray  # indeks bloku dla każdej chwili siatki (−1 poza miesiącami fałdów)
    hd: np.ndarray  # godziny dnia z danymi na blok
    hn: np.ndarray
    ep_block: np.ndarray  # indeks bloku epizodu
    ep_night: np.ndarray
    nd: np.ndarray  # epizody dnia na blok
    nn: np.ndarray

    @property
    def n_blocks(self) -> int:
        return self.hd.size


def frame(ctx: ev.EvalCtx, epf, folds, month: np.ndarray) -> Frame:
    in_folds = np.isin(month, list(folds))
    nb_all = ev.noon_block(ctx.t)
    blocks = np.unique(nb_all[in_folds])
    gb = np.where(in_folds, np.searchsorted(blocks, nb_all), -1)
    h = ev.GRID_MS / 3_600_000
    day = in_folds & ctx.has_data & ~ctx.night
    night = in_folds & ctx.has_data & ctx.night
    hd = np.bincount(gb[day], minlength=blocks.size) * h
    hn = np.bincount(gb[night], minlength=blocks.size) * h
    eb = np.searchsorted(blocks, ev.noon_block(epf["start"].to_numpy(dtype="int64")))
    assert (blocks[np.clip(eb, 0, blocks.size - 1)] == ev.noon_block(epf["start"].to_numpy(dtype="int64"))).all(), "epizod poza blokami fałdów"
    en = epf["noc"].to_numpy(dtype=bool)
    return Frame(gb, hd, hn, eb, en, np.bincount(eb[~en], minlength=blocks.size), np.bincount(eb[en], minlength=blocks.size))


@dataclass
class Decomp:
    """Liczniki na blok dla kolejnych punktów krzywej (wiersze) – tyle wystarczy do bootstrapu."""

    fd: np.ndarray  # wyraźnie fałszywe w dzień (włączenia albo powiadomienia, `decompose(cost=...)`)
    fn: np.ndarray
    wd: np.ndarray  # epizody dnia ostrzeżone ≥ 15 min wcześniej
    wn: np.ndarray


def _point(ctx: ev.EvalCtx, fr: Frame, epf, folds, month, on_by_fold: dict, v: ev.Variant, with_b0: bool = True,
           onsets_by_fold: dict | None = None, cost: str = "wlaczenia") -> tuple[np.ndarray, ...]:  # fmt: skip
    if onsets_by_fold is not None and cost != "wlaczenia":
        raise ValueError("chwile włączeń bez maski przebiegów: koszt tylko z włączeń")
    nb = fr.n_blocks
    fd, fn, wd, wn = (np.zeros(nb) for _ in range(4))
    fold_of_ep = epf["fald"].to_numpy()
    for f in folds:
        on = on_by_fold[f]
        evm = month == f
        if onsets_by_fold is not None:
            st = onsets_by_fold[f]
            en = st + 1
        else:
            st, en = ev.onsets(on & evm)
        if st.size:
            xd, xn = ev.false_counts(ctx, st, en, ctx.classify(st, v), cost)
            np.add.at(fd, fr.grid_block[xd], 1)
            np.add.at(fn, fr.grid_block[xn], 1)
        sel = np.flatnonzero(fold_of_ep == f)
        if sel.size:
            warned = ev.episode_leads(ctx, [ctx.eps[k] for k in epf["k"].to_numpy()[sel]], on, with_b0=with_b0) > 0
            hit = sel[warned]
            np.add.at(wd, fr.ep_block[hit[~fr.ep_night[hit]]], 1)
            np.add.at(wn, fr.ep_block[hit[fr.ep_night[hit]]], 1)
    return fd, fn, wd, wn


def decompose(ctx: ev.EvalCtx, fr: Frame, score: np.ndarray, folds, month, epf, v: ev.Variant = ev.MAIN, *, levels=LEVELS,
              thresholds=None, kind: str = "bez", cost: str = "wlaczenia", score_on: np.ndarray | None = None) -> Decomp:  # fmt: skip
    """Punkty krzywej dla wyniku `score`: poziomy kwantyla w miesiącu fałdu (`levels`) albo stałe progi (`thresholds`);
    koszt na osi x w jednostkach `cost` (`ev.false_counts`; od etapu C `ev.COST`).
    Próg z kwantyla nigdy nie jest równy najmniejszemu wynikowi w miesiącu: przy wynikach z masą w zerze (B4-wierny, B6)
    dałby alarm włączony cały czas, z jednym włączeniem na ciągły odcinek danych."""
    rows = []
    pts = levels if thresholds is None else thresholds
    for p in pts:
        on_by_fold = {}
        for f in folds:
            evm = month == f
            if thresholds is None:
                s = score[evm & np.isfinite(score)]
                th = np.quantile(s, p) if s.size else np.inf
                if s.size and th <= s.min():  # próg na minimum = alarm włączony bez przerwy (jedno włączenie, pozornie tani)
                    above = s[s > s.min()]
                    th = above.min() if above.size else np.inf
            else:
                th = p
            on_by_fold[f] = ev.alarm_mask(score, th, th, ctx.night, kind=kind, score_on=score_on)
        rows.append(_point(ctx, fr, epf, folds, month, on_by_fold, v, cost=cost))
    return Decomp(*(np.array([r[i] for r in rows]) for i in range(4)))


def decompose_alarm(ctx: ev.EvalCtx, fr: Frame, on: np.ndarray, onset_idx: np.ndarray, folds, month, epf, v: ev.Variant = ev.MAIN) -> Decomp:
    """Jeden punkt dla polityki zadanej maską alarmu i chwilami włączeń (B0-rodzina, B0-70: bez sygnału)."""
    by_fold = {f: onset_idx[month[onset_idx] == f] for f in folds}
    r = _point(ctx, fr, epf, folds, month, {f: on for f in folds}, v, with_b0=False, onsets_by_fold=by_fold)
    return Decomp(*(x[None, :] for x in r))


def weights(n_blocks: int, n_boot: int, seed: int) -> np.ndarray:
    """Krotności bloków w losowaniach (wiersz 0: próba oryginalna)."""
    rng = np.random.default_rng(seed)
    idx = rng.integers(0, n_blocks, (n_boot, n_blocks))
    w = np.zeros((n_boot + 1, n_blocks))
    w[0] = 1.0
    for b in range(n_boot):
        w[b + 1] = np.bincount(idx[b], minlength=n_blocks)
    return w


def rates(fr: Frame, d: Decomp, w: np.ndarray) -> dict[str, np.ndarray]:
    """Dla każdego losowania (wiersze) i punktu krzywej (kolumny): x i y dla dnia i nocy."""
    with np.errstate(invalid="ignore", divide="ignore"):
        return {
            "x_dzien": (w @ d.fd.T) / ((w @ fr.hd) / ev.DAY_H)[:, None],
            "y_dzien": (w @ d.wd.T) / (w @ fr.nd)[:, None],
            "x_noc": (w @ d.fn.T) / ((w @ fr.hn) / NIGHT_H)[:, None],
            "y_noc": (w @ d.wn.T) / (w @ fr.nn)[:, None],
        }


def _envelope_rows(x: np.ndarray, y: np.ndarray, at: np.ndarray) -> np.ndarray:
    """Dla każdego wiersza: najlepszy odsetek ostrzeżonych wśród punktów krzywej z kosztem ≤ `at` (NaN, gdy żaden punkt nie
    mieści się w koszcie). To odpowiada pytaniu „ile ostrzeże polityka, która mieści się w budżecie”."""
    out = np.full((x.shape[0], at.size), np.nan)
    for i in range(x.shape[0]):
        ok = np.isfinite(x[i]) & np.isfinite(y[i])
        if not ok.any():
            continue
        o = np.argsort(x[i][ok], kind="stable")
        xs, ys = x[i][ok][o], np.maximum.accumulate(y[i][ok][o])
        j = np.searchsorted(xs, at, side="right") - 1
        out[i] = np.where(j >= 0, ys[np.clip(j, 0, None)], np.nan)
    return out


def at_budget(r: dict, budget_day: float, budget_night: float) -> dict[str, np.ndarray]:
    return {"dzien": _envelope_rows(r["x_dzien"], r["y_dzien"], np.array([budget_day]))[:, 0],
            "noc": _envelope_rows(r["x_noc"], r["y_noc"], np.array([budget_night]))[:, 0]}  # fmt: skip


def mean_warned(r: dict, part: str, lo: float = 0.25, hi: float = 2.0, n: int = 70) -> np.ndarray:
    """Pole pod krzywą (PLAN 3.3, miara pomocnicza): średni odsetek ostrzeżonych przy koszcie od `lo` do `hi` fałszywych
    na dobę (w nocy: na noc), dla każdego losowania; NaN, gdy krzywa nie sięga `lo`."""
    y = _envelope_rows(r[f"x_{part}"], r[f"y_{part}"], np.linspace(lo, hi, n))
    return np.where(np.isfinite(y).all(axis=1), y.mean(axis=1), np.nan)


def ci(a: np.ndarray, min_ok: float = 0.9) -> dict:
    """Wartość z próby oryginalnej (wiersz 0) i percentylowy przedział 95% z losowań. Bez przedziału, gdy wartości z próby
    nie ma albo mniej niż `min_ok` losowań ją daje (krzywa nie sięga budżetu lub zakresu): przedział z wybranych losowań
    byłby obciążony."""
    b = a[1:]
    ok = np.isfinite(b)
    lo = hi = np.nan
    if np.isfinite(a[0]) and ok.mean() >= min_ok:
        lo, hi = np.quantile(b[ok], [0.025, 0.975])
    return {"est": float(a[0]), "lo": float(lo), "hi": float(hi), "poza_zakresem": float(1 - ok.mean())}


def band(r: dict, xs_day: np.ndarray, xs_night: np.ndarray) -> dict:
    """Krzywa i pasmo 95% na wspólnej siatce kosztu (do wykresu)."""
    out = {}
    for part, xs in (("dzien", xs_day), ("noc", xs_night)):
        y = _envelope_rows(r[f"x_{part}"], r[f"y_{part}"], xs)
        ok = np.isfinite(y[1:]).mean(axis=0) >= 0.9
        lo, hi = np.full(xs.size, np.nan), np.full(xs.size, np.nan)
        if ok.any():
            lo[ok], hi[ok] = np.nanquantile(y[1:, ok], [0.025, 0.975], axis=0)
        out[part] = {"x": xs, "y": y[0], "lo": lo, "hi": hi}
    return out
