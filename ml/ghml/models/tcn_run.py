"""Uczenie sieci w osobnym procesie (ghml/models/__init__.py: torch i LightGBM nie mogą być w jednym procesie).

Proces nadrzędny zapisuje zadanie do katalogu roboczego i uruchamia `python -m ghml.models.tcn_run <katalog>`. Ten moduł
nie importuje niczego, co ładuje LightGBM, a torch ładuje dopiero proces potomny. Rodzaje zadań: `tcn` (moja TCN z insuliną
i posiłkami, tcn.py), `tcn_v2` (TCN v2 właściciela, tcn_v2.py), `detektor` (składnik B z etapu D, detector.py; wyniki
zadań zapisuje sam do katalogu z zadania) i `strojenie_detektora` (etap E, detector_tuning.py; studium Optuny w sqlite
w katalogu z zadania). Urządzenie: GPU Maca (MPS) na macOS, inaczej procesor; zmienna GHML_URZADZENIE
wybiera inne. Na jednym urządzeniu wynik jest powtarzalny, ale procesor i MPS dają różne liczby. `start` nie czeka na koniec
(LightGBM liczy w tym czasie na procesorze w procesie nadrzędnym), `finish` czeka i zbiera wynik.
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
DEVICE = os.environ.get("GHML_URZADZENIE", "mps" if sys.platform == "darwin" else "cpu")


def start(kind: str, inputs: dict, per: list, workdir: Path, device: str = DEVICE, extra: dict | None = None) -> subprocess.Popen:
    """Zapisuje zadanie i uruchamia proces potomny bez czekania. `inputs`: tablice numpy i ramki pandas (te osobno)."""
    workdir.mkdir(parents=True, exist_ok=True)
    frames = {k: v for k, v in inputs.items() if isinstance(v, pd.DataFrame)}
    np.savez(workdir / "wejscie.npz", **{k: v for k, v in inputs.items() if k not in frames})
    for k, f in frames.items():
        f.to_pickle(workdir / f"{k}.pkl")
    job = {"rodzaj": kind, "okresy": [list(p) for p in per], "urzadzenie": device, "ramki": list(frames)} | (extra or {})
    (workdir / "zadanie.json").write_text(json.dumps(job))
    root = Path(__file__).resolve().parents[2]
    env = {**os.environ, "PYTHONPATH": os.pathsep.join(filter(None, [str(root), os.environ.get("PYTHONPATH")]))}
    return subprocess.Popen([sys.executable, "-m", "ghml.models.tcn_run", str(workdir)], cwd=root, env=env)


def finish(proc: subprocess.Popen, workdir: Path, kind: str) -> dict[str, np.ndarray]:
    """Czeka na proces potomny, zwraca tablice jego wyniku i sprząta katalog roboczy."""
    if proc.wait() != 0:
        raise RuntimeError(f"uczenie {kind} w osobnym procesie zakończone kodem {proc.returncode}")
    with np.load(workdir / "wynik.npz") as z:
        out = {k: z[k] for k in z.files}
    job = json.loads((workdir / "zadanie.json").read_text())
    for f in ["wejscie.npz", "zadanie.json", "wynik.npz"] + [f"{k}.pkl" for k in job["ramki"]]:
        (workdir / f).unlink()
    workdir.rmdir()
    return out


def in_subprocess(kind: str, inputs: dict, per: list, workdir: Path, device: str = DEVICE, extra: dict | None = None) -> dict[str, np.ndarray]:
    """Uruchamia proces potomny i czeka na wynik."""
    return finish(start(kind, inputs, per, workdir, device, extra), workdir, kind)


def main(argv: list[str]) -> int:
    wd = Path(argv[0])
    job = json.loads((wd / "zadanie.json").read_text())
    with np.load(wd / "wejscie.npz") as z:
        arr = {k: z[k] for k in z.files}
    frames = {k: pd.read_pickle(wd / f"{k}.pkl") for k in job["ramki"]}
    per = [tuple(p) for p in job["okresy"]]
    device = job["urzadzenie"]
    import torch

    if device == "mps" and not torch.backends.mps.is_available():
        raise RuntimeError("MPS niedostępne; ustaw GHML_URZADZENIE=cpu (wynik będzie inny niż z MPS)")

    def log(m: str) -> None:
        print(m, flush=True)

    if job["rodzaj"] == "tcn":
        from ghml.models import tcn

        score, pred = tcn.fold_scores(frames["ds"], arr["seqs"], arr["y"], per, arr["train_masks"], arr["val_masks"], device=device, log=log)
        out = {"score": score, "pred": pred}
    elif job["rodzaj"] == "detektor":
        from ghml.models import detector

        out = {"zadania": np.array(detector.run_tasks(arr, job, log=log))}
    elif job["rodzaj"] == "strojenie_detektora":
        from ghml.models import detector_tuning

        out = {"json": np.array(json.dumps(detector_tuning.run(arr, job, log=log), ensure_ascii=False, default=float))}
    elif job["rodzaj"] == "tcn_v2":
        from ghml.models import tcn_v2

        out = {"wyjscia": tcn_v2.fold_outputs(arr["X"], arr["Y"], arr["M"], arr["t"], arr["train_ok"], arr["train_masks"], arr["val_masks"], per,
                                              device=device, log=log)}  # fmt: skip
    else:
        raise ValueError(job["rodzaj"])
    assert "lightgbm" not in sys.modules
    np.savez(wd / "wynik.npz", **out)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
