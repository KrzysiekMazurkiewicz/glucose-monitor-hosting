"""TCN z insuliną i posiłkami (wiersz karty v0 na prośbę właściciela, poza MVP; PLAN 6 T8).

Wejście: sekwencja 2 h po 5 min z features.sequence_at (CGM, znacznik braku, bolus NORMAL, SMB, węglowodany, aktywna insulina
i węglowodany z pętli, znacznik braku pętli; tylko dokumenty znane w chwili t), pora doby i znacznik sensora G7 (jak w MVP).
Sieć uczona jako prognoza (PLAN 6): zmiana cukru za 15, 30 i 60 min względem bieżącego odczytu, strata Hubera z maską
brakujących etykiet, wczesne zatrzymanie na walidacji wewnętrznej (ostatnie 21 dni z danymi przed fałdem, Split v4,
TRENING.md 1.3), średnia z 3 ziaren (procesor albo GPU Maca, MPS). Alarm:
minimum prognozy w horyzoncie 30 min poniżej strojonego progu. Uwaga z PLAN 6: SMB to działanie pętli, więc ten model łączy
wpisy terapii ze stanem pętli (T5 b i c razem); osobne kanały bolusa i SMB pozwalają to później rozdzielić.
"""

from __future__ import annotations

import numpy as np
import torch
from torch import nn

HORIZONS_MIN = (15, 30, 60)
SCALE = 50.0


class CausalBlock(nn.Module):
    def __init__(self, c_in: int, c_out: int, k: int, d: int, p: float):
        super().__init__()
        self.pad = (k - 1) * d
        self.c1 = nn.Conv1d(c_in, c_out, k, dilation=d)
        self.c2 = nn.Conv1d(c_out, c_out, k, dilation=d)
        self.drop = nn.Dropout(p)
        self.res = nn.Conv1d(c_in, c_out, 1) if c_in != c_out else nn.Identity()

    def forward(self, x):
        y = self.drop(torch.relu(self.c1(nn.functional.pad(x, (self.pad, 0)))))
        y = self.drop(torch.relu(self.c2(nn.functional.pad(y, (self.pad, 0)))))
        return torch.relu(y + self.res(x))


class TCN(nn.Module):
    def __init__(self, c_in: int, hidden: int = 32, dilations=(1, 2, 4), k: int = 3, p: float = 0.1, out: int = len(HORIZONS_MIN)):
        super().__init__()
        layers, c = [], c_in
        for d in dilations:
            layers.append(CausalBlock(c, hidden, k, d, p))
            c = hidden
        self.net = nn.Sequential(*layers)
        self.head = nn.Linear(hidden, out)

    def forward(self, x):
        return self.head(self.net(x)[:, :, -1])


CHANNEL_SCALE = {"bolus": 1 / 5, "smb": 2.0, "wegle": 1 / 20, "iob": 1 / 2, "cob": 1 / 20}


def prepare_input(seq: np.ndarray, static: np.ndarray) -> np.ndarray:
    """Stałe skalowanie kanałów (bez statystyk z danych): CGM (v − 120)/50 tam, gdzie jest odczyt; bolus / 5 j., SMB × 2,
    węglowodany / 20 g, aktywna insulina / 2 j., węglowodany z pętli / 20 g. `static` (wiersze × cechy, np. pora doby,
    G7) dochodzi jako stałe kanały."""
    from ghml.features import SEQ_CHANNELS

    x = seq.astype(np.float32, copy=True)
    present = x[:, 1, :] == 0
    x[:, 0, :] = np.where(present, (x[:, 0, :] - 120.0) / SCALE, 0.0)
    for name, f in CHANNEL_SCALE.items():
        x[:, SEQ_CHANNELS.index(name), :] *= f
    st = np.repeat(np.nan_to_num(static.astype(np.float32))[:, :, None], x.shape[2], axis=2)
    return np.concatenate([x, st], axis=1)


def fit_predict(x_tr: np.ndarray, y_tr: np.ndarray, x_va: np.ndarray, y_va: np.ndarray, x_pr: np.ndarray, *, seed: int = 20261010,
                epochs: int = 15, batch: int = 512, lr: float = 2e-3, patience: int = 3, device: str = "cpu") -> np.ndarray:  # fmt: skip
    """`y_*`: zmiany cukru (mg/dL) dla HORIZONS_MIN, NaN = brak etykiety; (`x_va`, `y_va`) to walidacja wewnętrzna do wczesnego
    zatrzymania. Zwraca prognozowane zmiany dla `x_pr` (mg/dL). Wynik jest powtarzalny na danym urządzeniu (procesor albo MPS),
    ale procesor i MPS dają różne liczby."""
    torch.manual_seed(seed)
    np.random.seed(seed)
    torch.set_num_threads(4)
    xt, yt = torch.from_numpy(x_tr), torch.from_numpy((y_tr / SCALE).astype(np.float32))
    xv, yv = torch.from_numpy(x_va).to(device), torch.from_numpy((y_va / SCALE).astype(np.float32)).to(device)
    model = TCN(x_tr.shape[1]).to(device)
    opt = torch.optim.Adam(model.parameters(), lr=lr)
    lossf = nn.SmoothL1Loss(reduction="none", beta=0.2)

    def masked(pred, y):
        m = ~torch.isnan(y)
        return (lossf(pred, torch.nan_to_num(y)) * m).sum() / m.sum().clamp(min=1)

    best, best_state, bad = np.inf, None, 0
    g = torch.Generator().manual_seed(seed)
    for _ in range(epochs):
        model.train()
        perm = torch.randperm(len(xt), generator=g)
        for i in range(0, len(xt), batch):
            j = perm[i:i + batch]
            opt.zero_grad()
            loss = masked(model(xt[j].to(device)), yt[j].to(device))
            loss.backward()
            opt.step()
        model.eval()
        with torch.no_grad():
            v = float(masked(model(xv), yv)) if len(xv) else 0.0
        if v < best - 1e-5:
            best, best_state, bad = v, {k: t.clone() for k, t in model.state_dict().items()}, 0
        else:
            bad += 1
            if bad >= patience:
                break
    if best_state is not None:
        model.load_state_dict(best_state)
    model.eval()
    out = []
    with torch.no_grad():
        for i in range(0, len(x_pr), 4096):
            out.append(model(torch.from_numpy(x_pr[i:i + 4096]).to(device)).cpu().numpy())
    return np.concatenate(out) * SCALE if out else np.zeros((0, len(HORIZONS_MIN)))


SEEDS = (20261010, 20261011, 20261012)


def fold_scores(ds, seqs: np.ndarray, y: np.ndarray, per: list, train_masks: np.ndarray, val_masks: np.ndarray, *, seeds=SEEDS,
                device: str = "cpu", log=print) -> tuple[np.ndarray, np.ndarray]:  # fmt: skip
    """Uczenie i przewidywanie na fałdach jak w track1.ml_scores (te same okresy i wiersze treningowe), średnia z kilku ziaren.
    `train_masks`, `val_masks` (okres × wiersze): uczenie i walidacja wewnętrzna okresu (Split.inner_validation_masks).
    `y` z track1.forecast_targets. Zwraca (wynik alarmowy = −min(cgm + Δ15, cgm + Δ30), prognozy Δ15/Δ30/Δ60 w mg/dL).
    Uruchamiane w osobnym procesie (tcn_run.py), bo torch i LightGBM nie mogą działać w jednym procesie."""
    import time

    t = ds["t"].to_numpy(dtype="int64")
    cgm = ds["cgm"].to_numpy(dtype=float)
    static = np.stack([ds["hour_sin"].to_numpy(float), ds["hour_cos"].to_numpy(float), (ds["sensor"] == "dexcom-g7").to_numpy(float)], axis=1)
    x = prepare_input(seqs, static)
    pred = np.full((len(ds), len(HORIZONS_MIN)), np.nan, dtype=np.float32)
    base = ds["wiersz_treningowy"].to_numpy(bool) & (ds["czesc"] == "rozwojowe").to_numpy() & np.isfinite(cgm) & np.isfinite(y).any(axis=1)
    for i, (name, train_end, p0, p1) in enumerate(per):
        trm = base & train_masks[i] & (t < train_end)
        vam = base & val_masks[i] & (t < train_end)
        pm = (t >= p0) & (t < p1)
        if not pm.any() or not trm.any() or not vam.any():
            continue
        t0 = time.time()
        acc = np.zeros((int(pm.sum()), len(HORIZONS_MIN)))
        for sd in seeds:
            acc += fit_predict(x[trm], y[trm], x[vam], y[vam], x[pm], seed=sd, device=device)
        pred[pm] = acc / len(seeds)
        log(f"    TCN {name}: uczenie {int(trm.sum())} wierszy (walidacja {int(vam.sum())}), {len(seeds)} ziarna, {device}, {time.time() - t0:.0f} s")
    score = -(cgm + np.fmin(pred[:, 0], pred[:, 1]))
    return score, pred
