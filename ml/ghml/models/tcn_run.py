"""Uczenie TCN w osobnym procesie (ghml/models/__init__.py: torch i LightGBM nie mogą być w jednym procesie).

Proces nadrzędny zapisuje wejście do katalogu roboczego i uruchamia `python -m ghml.models.tcn_run <katalog>`; ten moduł
nie importuje niczego, co ładuje LightGBM, a torch dopiero w procesie potomnym.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import numpy as np
import pandas as pd

DS_COLUMNS = ["t", "cgm", "hour_sin", "hour_cos", "sensor", "wiersz_treningowy", "czesc"]


def in_subprocess(ds: pd.DataFrame, seqs: np.ndarray, y: np.ndarray, per: list, workdir: Path) -> tuple[np.ndarray, np.ndarray]:
    workdir.mkdir(parents=True, exist_ok=True)
    ds[DS_COLUMNS].to_pickle(workdir / "ds.pkl")
    np.save(workdir / "seqs.npy", seqs)
    np.save(workdir / "y.npy", y)
    (workdir / "okresy.json").write_text(json.dumps([list(p) for p in per]))
    root = Path(__file__).resolve().parents[2]
    env = {**os.environ, "PYTHONPATH": os.pathsep.join(filter(None, [str(root), os.environ.get("PYTHONPATH")]))}
    r = subprocess.run([sys.executable, "-m", "ghml.models.tcn_run", str(workdir)], cwd=root, env=env, check=False)
    if r.returncode != 0:
        raise RuntimeError(f"uczenie TCN w osobnym procesie zakończone kodem {r.returncode}")
    z = np.load(workdir / "wynik.npz")
    score, pred = z["score"], z["pred"]
    for f in ("ds.pkl", "seqs.npy", "y.npy", "okresy.json", "wynik.npz"):
        (workdir / f).unlink()
    workdir.rmdir()
    return score, pred


def main(argv: list[str]) -> int:
    wd = Path(argv[0])
    from ghml.models import tcn

    ds = pd.read_pickle(wd / "ds.pkl")
    per = [tuple(p) for p in json.loads((wd / "okresy.json").read_text())]
    score, pred = tcn.fold_scores(ds, np.load(wd / "seqs.npy"), np.load(wd / "y.npy"), per, log=lambda m: print(m, flush=True))
    assert "lightgbm" not in sys.modules
    np.savez(wd / "wynik.npz", score=score, pred=pred)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
