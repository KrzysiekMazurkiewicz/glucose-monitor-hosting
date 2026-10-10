"""Zbiór danych w wersji 1 (ml/PLAN.md 10, etap 1): surowe → normalizacja → wartości w chwili t → etykiety → cechy.

Wynik w ml/data/<osoba>/:
  known_at.json             zamrożone przedziały importu i opóźnienia (95. percentyl po imporcie), PLAN 2.3, wariant B
  dataset-v1.parquet        siatka 5 min części rozwojowej: cechy, etykiety, znaczniki, fałd
  dataset-v1.json           skrót sha256, liczby wierszy i kolumn, parametry, wersja kodu
Część rozwojowa kończy się na `data_end_ms` (PLAN 2.6 v4: 2026-10-09 23:59:59 Europe/Warsaw, granica dzienna z konfiguracji;
u osoby 2 koniec miesięcy kalibracji, 2026-03-31). Odcięcie jest filtrem po czasie zdarzenia w kodzie: surowe dokumenty
z późniejszym zdarzeniem odpadają przed jakimkolwiek liczeniem (także `known_at.json`), potem `cut_prepared`, koniec siatki
i etykiety; nigdy zmiana plików w ml/data/. Dane potwierdzenia prospektywnego (od następnego dnia) nie są budowane (PLAN 1.1).
Potwierdzenie wsteczne osoby 2 (TRENING.md 11) buduje się wyłącznie z flagą `--potwierdzenie-wsteczne` i dopiero po tagu
`kandydaci-osoba2` (J2), do osobnego pliku dataset-v2-potwierdzenie.parquet. `--sprawdz-z PLIK` liczy zbiór w pamięci
i porównuje go kolumna po kolumnie z zapisanym (bramka regresji), niczego nie zapisując.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd

from ghml import normalize as nz
from ghml.asof import CgmView, LoopView, TreatmentsView, grid
from ghml.export import DATA_ROOT, ML_DIR
from ghml.features import build_features
from ghml.labels import LEVEL1, LEVEL2, find_episodes, in_episode, regime_change_flag, unknown_outcome, value_at, z1_labels
from ghml.splits import RETRO, Split, day_start_ms, load_config

MIN = 60_000
COLLECTIONS = ("entries", "treatments", "devicestatus")
RETRO_TAG = "kandydaci-osoba2"
RETRO_FILE = "dataset-v2-potwierdzenie.parquet"


@dataclass
class Prepared:
    cgm: pd.DataFrame
    tr: pd.DataFrame
    loop: pd.DataFrame
    other: pd.DataFrame
    cgm_view: CgmView
    loop_view: LoopView
    tr_view: TreatmentsView
    src_class: dict


def prepare(entries, treatments, devicestatus, policy: nz.KnownAtPolicy) -> Prepared:
    cgm = nz.normalize_entries(entries, policy)
    tr = nz.normalize_treatments(treatments, policy)
    loop, other = nz.normalize_devicestatus(devicestatus, policy)
    return Prepared(cgm, tr, loop, other, CgmView.from_frame(cgm), LoopView.from_frame(loop), TreatmentsView.from_frame(tr),
                    dict(zip(cgm["src"], cgm["src_class"])))  # fmt: skip


def features(prep: Prepared, grid_t: np.ndarray) -> pd.DataFrame:
    return build_features(grid_t, prep.cgm_view, prep.loop_view, prep.tr_view, prep.src_class)


def labels(prep: Prepared, grid_t: np.ndarray, *, horizon_ms: int = 30 * MIN, data_end_ms: int | None = None,
           regime_days=()) -> pd.DataFrame:  # fmt: skip
    """Etykiety z pełnych (ale nie dalej niż `data_end_ms`) odczytów po deduplikacji: Z1, Z4, nieznany wynik, maska epizodów.
    `regime_days`: dni zmian reżimu z konfiguracji (`zmiany_rezimu`), dopisywane do wykrytych z danych."""
    c = prep.cgm if data_end_ms is None else prep.cgm[prep.cgm["t"] <= data_end_ms]
    d = nz.dedup_cgm(c[["t", "sgv", "src", "known", "src_class"]])
    t, v = d["t"].to_numpy(dtype="int64"), d["sgv"].to_numpy(dtype=float)
    cad = nz.cadence_minutes(d)
    eps1 = find_episodes(t, v, cad, threshold=LEVEL1)
    eps2 = find_episodes(t, v, cad, threshold=LEVEL2)
    cls = d["src"].map(prep.src_class).fillna("brak")
    day_class = cls[d["main"].to_numpy()].groupby(d.loc[d["main"], "day"].to_numpy()).agg(lambda x: x.mode().iloc[0])
    unknown = unknown_outcome(grid_t, t, horizon_ms=horizon_ms)
    return pd.DataFrame({
        "z1": z1_labels(grid_t, eps1, horizon_ms=horizon_ms), "z1_poziom2": z1_labels(grid_t, eps2, horizon_ms=horizon_ms),
        "z4_30": value_at(grid_t, t, v, 30 * MIN), "z4_60": value_at(grid_t, t, v, 60 * MIN),
        "wynik_nieznany": unknown, "w_epizodzie": in_episode(grid_t, eps1),
        "po_zmianie_rezimu": regime_change_flag(grid_t, t, day_class, extra_ms=[day_start_ms(str(d)) for d in regime_days]),
    })  # fmt: skip


def cut_prepared(prep: Prepared, data_end_ms: int) -> Prepared:
    """Odcięcie po czasie zdarzenia: odczyty, wpisy i decyzje pętli z `t > data_end_ms` nie istnieją dla zbioru rozwojowego."""
    def cut(df):
        return df if df is None or df.empty or "t" not in df else df[df["t"] <= data_end_ms].reset_index(drop=True)

    cgm, tr, loop, other = cut(prep.cgm), cut(prep.tr), cut(prep.loop), cut(prep.other)
    return Prepared(cgm, tr, loop, other, CgmView.from_frame(cgm), LoopView.from_frame(loop), TreatmentsView.from_frame(tr), prep.src_class)


def dev_grid(prep: Prepared, split: Split) -> np.ndarray:
    """Siatka 5 min części rozwojowej: od pierwszego odczytu (nie wcześniej niż początek dev) do `data_end_ms` włącznie."""
    first = max(int(prep.cgm["t"].min()), split.dev_start_ms)
    return grid(first, split.data_end_ms)


def known_at_from_data(raw: dict, percentile: float = 95) -> dict:
    """Przedziały importu (paczki wstawień jak w inwentaryzacji) i opóźnienia po imporcie na kolekcję (PLAN 2.3, wariant B)."""
    windows, per = [], {}
    for c in ("entries", "treatments", "devicestatus"):
        ev = [nz.event_time_ms(d, c) for d in raw[c]]
        kr = [nz.known_at_raw_ms(d)[0] for d in raw[c]]
        per[c] = (np.array([np.nan if x is None else x for x in ev]), np.array([np.nan if x is None else x for x in kr]))
        windows += nz.import_windows_from_clusters(per[c][1], per[c][0])
    windows = sorted(windows)
    merged = []
    for lo, hi in windows:
        if merged and lo - merged[-1][1] <= 6 * 3_600_000:
            merged[-1] = (merged[-1][0], max(merged[-1][1], hi))
        else:
            merged.append((lo, hi))
    end = max((hi for _, hi in merged), default=None)
    delays, native = {}, {}
    for c, (ev, kr) in per.items():
        ok = ~(np.isnan(ev) | np.isnan(kr)) & ((kr > end) if end is not None else True)
        lat = np.maximum(kr[ok] - ev[ok], 0)
        native[c] = int(ok.sum())
        delays[c] = int(np.percentile(lat, percentile)) if lat.size else 0
    return {"przedzialy_importu": merged, "opoznienie_ms": delays, "dokumenty_po_imporcie": native, "percentyl": percentile}


def policy_from(meta: dict, extra_delay_ms: dict | None = None) -> nz.KnownAtPolicy:
    return nz.KnownAtPolicy(tuple(tuple(w) for w in meta["przedzialy_importu"]), dict(meta["opoznienie_ms"]), dict(extra_delay_ms or {}))


def raw_until(pdir: Path, end_ms: int) -> dict:
    """Surowe dokumenty ze zdarzeniem najpóźniej w `end_ms` (bez czytelnego czasu zdarzenia zostają, jak w track1.py):
    nic późniejszego nie wchodzi do żadnego obliczenia."""
    return {c: [d for d in nz.iter_raw(pdir / "raw" / f"{c}.jsonl") if (nz.event_time_ms(d, c) or 0) <= end_ms] for c in COLLECTIONS}


def tag_exists(tag: str) -> bool:
    r = subprocess.run(["git", "-C", str(ML_DIR), "rev-parse", "-q", "--verify", f"refs/tags/{tag}"], capture_output=True, text=True)
    return r.returncode == 0


def frame(person: str, data_root: Path = DATA_ROOT, *, retro: bool = False, log=print) -> tuple[pd.DataFrame, dict]:
    """Zbiór w pamięci, bez zapisu: część rozwojowa albo (`retro`) potwierdzenie wsteczne osoby 2. Zwraca (ramka, opis).
    `known_at.json` jest zamrożony; gdy go nie ma, liczy się wyłącznie z dokumentów części rozwojowej."""
    cfg = load_config(person)
    split = Split.from_config(cfg)
    pdir = data_root / person
    if retro and not split.has_retro:
        raise SystemExit(f"{person}: konfiguracja bez potwierdzenia wstecznego")
    end = split.retro_to_ms if retro else split.data_end_ms
    raw = raw_until(pdir, end)
    ka_path = pdir / "known_at.json"
    ka_new = not ka_path.exists()
    if ka_new:
        dev_raw = {c: [d for d in raw[c] if (nz.event_time_ms(d, c) or 0) <= split.data_end_ms] for c in COLLECTIONS}
        ka = known_at_from_data(dev_raw, cfg["known_at"]["percentyl"])
    else:
        ka = json.loads(ka_path.read_text(encoding="utf-8"))
    prep = cut_prepared(prepare(raw["entries"], raw["treatments"], raw["devicestatus"], policy_from(ka)), end)
    g = grid(split.retro_from_ms, end) if retro else dev_grid(prep, split)
    assert g.size and int(g.max()) <= end
    log(f"  siatka: {g.size} chwil ({'potwierdzenie wsteczne' if retro else 'część rozwojowa'} do {split.retro_to_day if retro else split.dev_to_day or split.dev[1]})")
    feats = features(prep, g)
    labs = labels(prep, g, horizon_ms=cfg["horyzont_min"] * MIN, data_end_ms=end, regime_days=cfg.get("zmiany_rezimu", ()))
    df = pd.concat([feats, labs], axis=1)
    df["czesc"] = split.assign(g)
    df["fald"] = ""
    if not retro:
        for f, _train, ev in split.fold_masks(g):
            df.loc[ev, "fald"] = f
    df["poziom_faldu"] = df["fald"].map({f: split.fold_level(f) for f in split.folds}).fillna("")
    df["wiersz_treningowy"] = ~df["w_epizodzie"] & ~df["wynik_nieznany"] & df["cgm"].notna()
    assert set(df["czesc"]) <= ({RETRO} if retro else {"rozwojowe", ""}), "w zbiorze jest inna część podziału"
    syn = {k: float(np.mean(v)) if len(v) else None for k, v in (("entries", prep.cgm["synthetic"]), ("treatments", prep.tr["synthetic"]), ("devicestatus", prep.loop["synthetic"]))}
    return df, {"cfg": cfg, "split": split, "end_ms": end, "known_at": ka, "known_at_nowe": ka_new, "syntetyczne": syn}


def build(person: str, data_root: Path = DATA_ROOT, log=print, *, retro: bool = False) -> dict:
    if retro and not tag_exists(RETRO_TAG):
        raise SystemExit(f"potwierdzenie wsteczne buduje się dopiero po tagu {RETRO_TAG} (TRENING.md 11, J2–J3)")
    df, info = frame(person, data_root, retro=retro, log=log)
    split, ka = info["split"], info["known_at"]
    pdir = data_root / person
    if info["known_at_nowe"]:
        (pdir / "known_at.json").write_text(json.dumps(ka, indent=1) + "\n", encoding="utf-8")
    out = pdir / (RETRO_FILE if retro else "dataset-v1.parquet")
    df.to_parquet(out, index=False)
    sha = hashlib.sha256(out.read_bytes()).hexdigest()
    parts = {"rozwojowe": list(split.dev), "rozwojowe_do_dnia": split.dev_to_day, "data_end_ms": split.data_end_ms,
             "potwierdzenie": {"tryb": split.confirm_mode, "od_dnia": split.confirm_from_day, "budowane": False}}  # fmt: skip
    if split.has_retro:
        parts[RETRO] = {"od_dnia": split.retro_from_day, "do_dnia": split.retro_to_day, "budowane": retro}
    meta = {
        "osoba": person, "utworzono": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"), "plik": out.name, "sha256": sha,
        "wiersze": len(df), "kolumny": list(df.columns), "czesc_budowana": RETRO if retro else "rozwojowe", "czesci": parts,
        "faldy": {f: split.fold_level(f) for f in split.folds} if not retro else {}, "max_t_ms": int(df["t"].max()) if "t" in df else None,
        "wiersze_treningowe": int(df["wiersz_treningowy"].sum()), "z1_dodatnie": int(df.loc[df["wiersz_treningowy"], "z1"].sum()),
        "known_at": ka, "udzial_syntetycznych_known_at": info["syntetyczne"],
        "manifest_eksportu_sha256": hashlib.sha256((pdir / "manifest.json").read_bytes()).hexdigest(),
        "commit_kodu": subprocess.run(["git", "-C", str(ML_DIR), "rev-parse", "--short=12", "HEAD"], capture_output=True, text=True).stdout.strip(),
    }  # fmt: skip
    out.with_suffix(".json").write_text(json.dumps(meta, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return meta


def compare(person: str, ref: Path, data_root: Path = DATA_ROOT, log=print) -> list[str]:
    """Bramka regresji: zbiór liczony w pamięci kontra zapisany plik; lista różniących się kolumn (pusta = bit w bit)."""
    df, _ = frame(person, data_root, log=log)
    old = pd.read_parquet(ref)
    if len(df) != len(old):
        return [f"wiersze: {len(df)} zamiast {len(old)}"]
    bad = [f"kolumny: {sorted(set(df.columns) ^ set(old.columns))}"] if set(df.columns) != set(old.columns) else []
    if not bad and list(df.columns) != list(old.columns):
        bad.append("kolejność kolumn")
    bad += [c for c in old.columns if c in df and not df[c].reset_index(drop=True).equals(old[c])]
    return bad


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--osoba", required=True)
    ap.add_argument("--dane", type=Path, default=DATA_ROOT)
    ap.add_argument("--potwierdzenie-wsteczne", action="store_true",
                    help=f"osoba 2: zbuduj potwierdzenie wsteczne do {RETRO_FILE} (tylko po tagu {RETRO_TAG}; TRENING.md 11)")
    ap.add_argument("--sprawdz-z", type=Path, help="policz zbiór w pamięci i porównaj z zapisanym parquet (bit w bit); nic nie zapisuje")
    args = ap.parse_args(argv)
    if args.sprawdz_z:
        bad = compare(args.osoba, args.sprawdz_z, args.dane)
        print("bit w bit: TAK" if not bad else f"bit w bit: NIE, różnice: {', '.join(bad)}")
        return 0 if not bad else 1
    m = build(args.osoba, args.dane, retro=args.potwierdzenie_wsteczne)
    print(f"Gotowe: {m['plik']} ({m['wiersze']} wierszy, treningowych {m['wiersze_treningowe']}, Z1 dodatnich {m['z1_dodatnie']}), sha256 {m['sha256'][:16]}…")
    return 0


if __name__ == "__main__":
    sys.exit(main())
