"""TCN v2 właściciela odtworzony w ghml (PLAN 6.1, 12 pkt 14). Uruchamiany tylko w osobnym procesie (tcn_run.py).

Architektura i strata jak w jego `tcn_v2.py` (konfiguracja `tcn_v2_config.json`):
- 4 bloki splotu przyczynowego: jądro 3, dylatacje 1-2-4-8, 48 kanałów, dropout 0,1, rezydualny splot 1×1 w każdym bloku;
- głowica regresji: zmiana cukru na 30 i 60 min, podzielona przez 50;
- głowica niskiego: logity na 30 i 60 min.

Strata: Huber na zmianie plus BCE z `pos_weight` 3 na etykietach niskiego. Etykiety niskiego liczą się tylko przy cukrze
≥ 70 w chwili t. Optymalizator AdamW (lr 1e-3, weight decay 1e-4), partie 512, do 30 epok, wczesne zatrzymanie po 5 epokach
bez poprawy, średnia wyjść z 3 ziaren.

Świadome różnice wobec oryginału (PLAN 2.6):
- wejście z okna `features.v2_windows`, czyli cechy w chwili każdego kroku przez `known_at`;
- wczesne zatrzymanie na walidacji wewnętrznej (ostatnie 21 dni z danymi przed fałdem, Split v4, TRENING.md 1.3),
  a nie na miesiącu oceny;
- etykieta niskiego to początek epizodu poziomu 1 z PLAN 2.5 w (t, t + H].
"""

from __future__ import annotations

import time

import numpy as np
import torch
from torch import nn

CFG = {"c": 48, "dil": (1, 2, 4, 8), "drop": 0.1, "lr": 1e-3, "wc": 1.0, "pw": 3.0, "pat": 5, "L": 48, "epochs": 30, "batch": 512, "wd": 1e-4}
SEEDS = (0, 1, 2)
SCALE = 50.0


class TCNv2(nn.Module):
    def __init__(self, c_in: int, c: int = 48, dil=(1, 2, 4, 8), drop: float = 0.1):
        super().__init__()
        self.blocks = nn.ModuleList()
        ch = c_in
        for d in dil:
            self.blocks.append(nn.ModuleDict({"pad": nn.ConstantPad1d((2 * d, 0), 0), "conv": nn.Conv1d(ch, c, 3, dilation=d), "res": nn.Conv1d(ch, c, 1)}))
            ch = c
        self.drop = nn.Dropout(drop)
        self.reg = nn.Sequential(nn.Linear(c, 64), nn.ReLU(), nn.Linear(64, 2))
        self.cls = nn.Sequential(nn.Linear(c, 64), nn.ReLU(), nn.Linear(64, 2))

    def forward(self, x):  # x: (partia, kroki, kanały)
        h = x.transpose(1, 2)
        for b in self.blocks:
            h = self.drop(torch.relu(b["conv"](b["pad"](h)))) + b["res"](h)
        z = h[:, :, -1]
        return torch.cat([self.reg(z), self.cls(z)], 1)


def _loss_parts(o, y, m, pw: float):
    r = nn.functional.huber_loss(o[:, :2], y[:, :2], reduction="none") * m[:, :2]
    c = nn.functional.binary_cross_entropy_with_logits(o[:, 2:], y[:, 2:], reduction="none", pos_weight=torch.full((2,), pw, device=o.device)) * m[:, 2:]
    return r.sum(), m[:, :2].sum(), c.sum(), m[:, 2:].sum()


def _loss(o, y, m, wc: float, pw: float):
    rs, rn, cs, cn = _loss_parts(o, y, m, pw)
    return rs / rn.clamp(min=1) + wc * cs / cn.clamp(min=1)


class _Windows:
    """Okna wiersz i − L + 1 … i z macierzy wierszy ciągłej siatki (jak `features.v2_windows`), partiami na urządzeniu."""

    def __init__(self, X: np.ndarray, Y: np.ndarray, M: np.ndarray, L: int, device: str):
        self.X, self.Y, self.M, self.L, self.device = torch.from_numpy(X), torch.from_numpy(Y), torch.from_numpy(M), L, device
        self.back = torch.arange(L - 1, -1, -1)

    def __call__(self, ix: np.ndarray):
        i = torch.from_numpy(np.asarray(ix, dtype="int64"))
        w = i[:, None] - self.back[None, :]
        return self.X[w].to(self.device), self.Y[i].to(self.device), self.M[i].to(self.device)


def train(win: _Windows, tr_idx: np.ndarray, va_idx: np.ndarray, seed: int, cfg: dict = CFG) -> TCNv2:
    torch.manual_seed(seed)
    rng = np.random.default_rng(seed)
    model = TCNv2(win.X.shape[1], cfg["c"], cfg["dil"], cfg["drop"]).to(win.device)
    opt = torch.optim.AdamW(model.parameters(), cfg["lr"], weight_decay=cfg["wd"])
    best, best_state, bad = np.inf, None, 0
    for _ in range(cfg["epochs"]):
        model.train()
        perm = rng.permutation(tr_idx)
        for b in np.array_split(perm, max(len(perm) // cfg["batch"], 1)):
            x, y, m = win(b)
            opt.zero_grad()
            _loss(model(x), y, m, cfg["wc"], cfg["pw"]).backward()
            opt.step()
        model.eval()
        tot = np.zeros(4)
        with torch.no_grad():
            for i in range(0, len(va_idx), 8192):
                x, y, m = win(va_idx[i:i + 8192])
                tot += np.array([float(v) for v in _loss_parts(model(x), y, m, cfg["pw"])])
        vl = tot[0] / max(tot[1], 1) + cfg["wc"] * tot[2] / max(tot[3], 1)
        if vl < best - 1e-4:
            best, best_state, bad = vl, {k: v.detach().clone() for k, v in model.state_dict().items()}, 0
        else:
            bad += 1
            if bad >= cfg["pat"]:
                break
    if best_state is not None:
        model.load_state_dict(best_state)
    model.eval()
    return model


def predict(model: TCNv2, win: _Windows, idx: np.ndarray) -> np.ndarray:
    out = []
    with torch.no_grad():
        for i in range(0, len(idx), 8192):
            out.append(model(win(idx[i:i + 8192])[0]).cpu().numpy())
    return np.concatenate(out) if out else np.zeros((0, 4), dtype=np.float32)


def fold_outputs(X: np.ndarray, Y: np.ndarray, M: np.ndarray, t: np.ndarray, train_ok: np.ndarray, train_masks: np.ndarray,
                 val_masks: np.ndarray, per: list, *, device: str, seeds=SEEDS, cfg: dict = CFG, log=print) -> np.ndarray:  # fmt: skip
    """Surowe wyjścia (zmiana 30 i 60 min / 50, logity niskiego 30 i 60 min), średnia z ziaren, dla okresów przewidywania
    `per` (jak track1.periods). `train_masks`, `val_masks` (okres × wiersze): uczenie i walidacja wewnętrzna okresu
    (Split.inner_validation_masks); oba tylko na wierszach `train_ok` sprzed końca uczenia."""
    L = cfg["L"]
    win = _Windows(X, Y, M, L, device)
    out = np.full((len(t), 4), np.nan, dtype=np.float32)
    for i, (name, train_end, p0, p1) in enumerate(per):
        tr = np.flatnonzero(train_ok & train_masks[i] & (t < train_end))
        va = np.flatnonzero(train_ok & val_masks[i] & (t < train_end))
        tr, va = tr[tr >= L - 1], va[va >= L - 1]
        pm = np.flatnonzero((t >= p0) & (t < p1))
        pm = pm[pm >= L - 1]
        if not tr.size or not va.size or not pm.size:
            continue
        t0 = time.time()
        acc = np.zeros((pm.size, 4), dtype=np.float64)
        for sd in seeds:
            acc += predict(train(win, tr, va, sd, cfg), win, pm)
        out[pm] = acc / len(seeds)
        log(f"    TCN v2 {name}: uczenie {tr.size} wierszy (walidacja {va.size}), {len(seeds)} ziarna, {device}, {time.time() - t0:.0f} s")
    return out
