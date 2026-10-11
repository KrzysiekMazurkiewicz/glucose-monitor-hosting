"""Test „telefon offline” (PLAN 2.3 i 12.2; TRENING.md 6.2 i 6.5 nr 6) dla etapu G: dokumenty ze zdarzeniem w losowych
godzinach docierają później (`normalize.simulate_offline`), a cechy, okna sieci, B3-ULS i alarm B0-rodzina liczą się od nowa
z tak opóźnionym `known_at`. Etykiety, epizody i klasy alarmów się nie zmieniają (to, co się naprawdę stało).

Scenariusze: `plan` (PLAN 2.3: 1–2% godzin, wszystkie kolekcje naraz, opóźnienie 15–60 min; telefon bez sieci, więc także CGM)
i `petla` (10% godzin, tylko pętla i wpisy, CGM na czas: brak devicestatus i wpisów, na który celuje augmentacja z TRENING.md
6.2). Losowanie ze stałym ziarnem.
"""

from __future__ import annotations

import dataclasses

import numpy as np

from ghml import asof
from ghml import baselines as bl
from ghml import evaluate as ev
from ghml import normalize as nz
from ghml.asof import CgmView, InsulinView, LoopView, TreatmentsView
from ghml.build import Prepared, features

SCENARIOS = {
    "plan": {"opis": "1–2% godzin, CGM, pętla i wpisy razem, 15–60 min (PLAN 2.3)", "kolekcje": ("cgm", "tr", "loop", "other"), "udzial": (0.01, 0.02),
             "opoznienie_min": (15, 60)},
    "petla": {"opis": "10% godzin, tylko pętla i wpisy (CGM na czas), 15–60 min", "kolekcje": ("tr", "loop", "other"), "udzial": (0.10, 0.10),
              "opoznienie_min": (15, 60)},
}  # fmt: skip
SEED = 20261011


def delayed(prep: Prepared, scenario: dict, seed: int = SEED) -> tuple[Prepared, dict]:
    """Kopia danych z `known_at` opóźnionym w losowych godzinach (te same godziny dla wszystkich kolekcji scenariusza)."""
    rng = np.random.default_rng(seed)
    frames = {"cgm": prep.cgm, "tr": prep.tr, "loop": prep.loop, "other": prep.other}
    use = [k for k in scenario["kolekcje"] if frames[k] is not None and not frames[k].empty and {"t", "known"} <= set(frames[k].columns)]
    event = np.concatenate([frames[k]["t"].to_numpy(dtype="int64") for k in use])
    known = np.concatenate([frames[k]["known"].to_numpy(dtype="int64") for k in use])
    new = nz.simulate_offline(event, known, rng, share=scenario["udzial"], delay_min=scenario["opoznienie_min"])
    out, pos = dict(frames), 0
    for k in use:
        n = len(frames[k])
        f = frames[k].copy()
        f["known"] = new[pos:pos + n]
        out[k] = f
        pos += n
    p = Prepared(out["cgm"], out["tr"], out["loop"], out["other"], CgmView.from_frame(out["cgm"]), LoopView.from_frame(out["loop"]),
                 TreatmentsView.from_frame(out["tr"]), prep.src_class, InsulinView.from_frame(out["other"]))  # fmt: skip
    late = new > known
    return p, {"dokumenty": int(known.size), "opoznione_dokumenty": int(late.sum()), "godziny_z_opoznieniem": int(np.unique(event[late] // 3_600_000).size),
               "kolekcje": use}  # fmt: skip


def recompute(prep_off: Prepared, t: np.ndarray, rows: np.ndarray, scale: dict, feature_names, x_base: np.ndarray, cgm_base: np.ndarray,
              slope15_base: np.ndarray, win_src: str, win_out: str) -> dict:  # fmt: skip
    """Cechy, bieżący odczyt, wynik B3-ULS (−(cgm + 20·slope15), jak track1.baseline_scores) i okna sieci w wierszach `rows`
    z opóźnionych danych; poza nimi wartości z bazowego zbioru. Okna zapisane w pliku `win_out` (pełny kształt)."""
    feats = features(prep_off, t[rows])
    X = x_base.copy()
    X[rows] = feats[list(feature_names)].to_numpy(dtype=np.float32)
    cgm, s15 = cgm_base.copy(), slope15_base.copy()
    cgm[rows], s15[rows] = feats["cgm"].to_numpy(dtype=float), feats["slope15"].to_numpy(dtype=float)
    src = np.load(win_src, mmap_mode="r")
    W = np.lib.format.open_memmap(win_out, mode="w+", dtype=np.float32, shape=src.shape)
    for a in range(0, src.shape[0], 20_000):
        W[a:a + 20_000] = src[a:a + 20_000]
    for r, now in zip(rows.tolist(), t[rows].tolist()):
        W[r] = asof.window_at(now, prep_off.cgm_view, prep_off.loop_view, prep_off.tr_view, scale)
    W.flush()
    del W
    return {"X": X, "cgm": cgm, "b3_uls": -(cgm + s15 * 20)}


def b0_context(ctx: ev.EvalCtx, prep_off: Prepared, start: int, end: int, rules: dict) -> ev.EvalCtx:
    """Kontekst oceny z alarmem B0-rodzina policzonym na opóźnionych odczytach (reszta bez zmian)."""
    b0 = bl.simulate_b0_fast(prep_off.cgm["t"], prep_off.cgm["sgv"], prep_off.cgm["known"], start, end, rules=rules)
    on = np.zeros(ctx.t.size, dtype=bool)
    for _rule, since, stop in b0.episodes:
        on |= (ctx.t >= since) & (ctx.t < (stop if stop is not None else end + 1))
    return dataclasses.replace(ctx, b0_on=on, b0_onsets=[(n[1], n[0]) for n in b0.notifications if not n[3]], pre={})
