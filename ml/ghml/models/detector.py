"""Składnik B (TRENING.md 6.2): detektor niskich, TCN v2 właściciela z poprawkami. Uruchamiany tylko w osobnym procesie
(tcn_run.py), bo torch i LightGBM nie mogą działać w jednym procesie.

Wejście: okno `asof.window_at(t)` (48 kroków × 14 kanałów, liczone w całości w chwili t, skalowane stałymi z konfiguracji).
Architektura: 4 bloki splotu przyczynowego (jądro 3, dylatacje 1-2-4-8, 64 kanały, dropout 0,1, rezydualny splot 1×1
w każdym bloku, jak w tcn_v2.py), z ostatniego kroku głowica regresji (`y_d30`, `y_d60`) i jedna głowica softmax nad
{h0, h1, h2, h3, brak}; około 62 tys. parametrów (64 kanały, bo 48 daje 37 tys., poniżej przedziału 40–100 tys.).
Pole widzenia ostatniego kroku: 31 kroków (2,5 h), czyli mniej niż okno 48 kroków, jak w TCN v2 właściciela.

Strata: Huber(d30, d60; delta 0,3) + w·CE(softmax) z wagami klas (brak 1, pozostałe p = 3), w = 1; maski wierszy
z TRENING.md 3: `wiersz_treningowy_45` dla d30, `wiersz_treningowy_75` dla d60 i softmaxu. AdamW (lr 1e-3, weight decay
1e-4), paczka 512, pierwsza epoka rozgrzewki (liniowo do lr), potem cosinus do lr/20 do końca uczenia (długość uczenia
liczona razem z rozgrzewką); obcinanie gradientu do normy 1,0. Augmentacja tylko w uczeniu: szum gaussowski σ = 3 mg/dL
na kanale CGM tam, gdzie jest odczyt; niezależnie dla grupy kanałów pętli (iob, cob, iob_activity, target_bg) i grupy
wpisów (basal_rel, SMB, węglowodany) ukrycie na całe okno z p = 0,15 (kanały 0, flaga braku 1), jak brak danych
w `window_at`.

Tryby zadania (TRENING.md 5.2, 5.3): `zatrzymana` (uczenie bez walidacji wewnętrznej przez 40 epok, zapis epoki
o najniższej stracie walidacyjnej, wagi z tej epoki), `douczona` (całe okno uczenia, dokładnie E* epok, harmonogram długości
E*), `pomocnicza` (jak douczona, ale bez walidacji wewnętrznej; jej wyjścia na walidacji służą do mapy Platta douczonej).
"""

from __future__ import annotations

import json
import math
import time
from pathlib import Path

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

from ghml.asof import WINDOW_CHANNELS

CFG = {"c": 64, "dil": (1, 2, 4, 8), "k": 3, "drop": 0.1, "hidden": 64, "lr": 1e-3, "wd": 1e-4, "batch": 512, "warmup": 1,
       "lr_min_ratio": 1 / 20, "clip": 1.0, "huber_delta": 0.3, "w": 1.0, "p": 3.0, "noise_mgdl": 3.0, "hide_p": 0.15}  # fmt: skip
CLASSES = ("y_h0", "y_h1", "y_h2", "y_h3", "y_brak")
LOOP_GROUP = tuple(WINDOW_CHANNELS.index(c) for c in ("iob", "cob", "iob_activity", "target_bg"))
ENTRY_GROUP = tuple(WINDOW_CHANNELS.index(c) for c in ("basal_rel", "smb_krok", "carbs_krok"))
I_CGM, I_NO_CGM = WINDOW_CHANNELS.index("cgm"), WINDOW_CHANNELS.index("brak_cgm")
I_NO_LOOP, I_NO_ENTRY = WINDOW_CHANNELS.index("brak_petli"), WINDOW_CHANNELS.index("brak_wpisow")
OUT = 7  # logity 5 klas, potem d30 i d60 (/50)


def needed_positions(steps: int, dil, k: int) -> list[np.ndarray]:
    """Pozycje (indeksy kroków okna, ujemne = dopełnienie zerami), których potrzebuje wyjście ostatniego kroku: lista od wejścia
    do ostatniego bloku. Blok z dylatacją d w pozycji t czyta pozycje t − m·d (m = 0..k−1) poprzedniej warstwy."""
    pos = [np.array([steps - 1])]
    for d in reversed(tuple(dil)):
        prev = pos[0]
        pos.insert(0, np.unique((prev[:, None] - np.arange(k)[None, :] * d).ravel()))
    return pos


class Detector(nn.Module):
    """Bloki TCN v2 (splot przyczynowy z dylatacją i rezydualny splot 1×1) liczone tylko w pozycjach potrzebnych ostatniemu
    krokowi: ta sama funkcja i te same parametry co pełny splot na 48 krokach (test w tests/test_stage_d.py), kilka razy
    mniej działań. Splot z jądrem k jako mnożenie macierzy na k pozycjach (kolejność jak w nn.Conv1d: najstarsza pierwsza)."""

    def __init__(self, c_in: int, c: int = 64, dil=(1, 2, 4, 8), k: int = 3, drop: float = 0.1, hidden: int = 64, n_cls: int = len(CLASSES),
                 steps: int = 48):  # fmt: skip
        super().__init__()
        pos = needed_positions(steps, dil, k)
        self.steps = steps
        self.register_buffer("in_idx", torch.from_numpy(np.where(pos[0] >= 0, pos[0], steps)), persistent=False)  # krok `steps` = zera
        for j, d in enumerate(dil):
            prev, cur = pos[j], pos[j + 1]
            look = {int(v): i for i, v in enumerate(prev)}
            # wybór pozycji jako mnożenie przez stałą macierz 0/1 (k gałęzi splotu i pozycja własna do połączenia
            # rezydualnego): wstecz to też mnożenie macierzy, deterministyczne na MPS (indeksowanie wstecz nie jest)
            sel = np.zeros((k + 1, cur.size, prev.size), dtype=np.float32)
            for r, t in enumerate(cur.tolist()):
                for m in range(k):
                    sel[m, r, look[t - (k - 1 - m) * d]] = 1.0
                sel[k, r, look[t]] = 1.0
            self.register_buffer(f"sel{j}", torch.from_numpy(sel), persistent=False)
            # wyjście bloku w pozycji przed oknem = dopełnienie zerami następnego bloku (jak w pełnym splocie)
            self.register_buffer(f"live{j}", torch.from_numpy((cur >= 0).astype(np.float32))[None, :, None], persistent=False)
        self.n_blocks = len(tuple(dil))
        self.conv = nn.ModuleList()
        self.res = nn.ModuleList()
        ch = c_in
        for _ in dil:
            self.conv.append(nn.Linear(k * ch, c))
            self.res.append(nn.Linear(ch, c))
            ch = c
        self.drop = nn.Dropout(drop)
        self.reg = nn.Sequential(nn.Linear(c, hidden), nn.ReLU(), nn.Linear(hidden, 2))
        self.cls = nn.Sequential(nn.Linear(c, hidden), nn.ReLU(), nn.Linear(hidden, n_cls))

    def forward(self, x):  # x: (paczka, kroki, kanały)
        h = F.pad(x, (0, 0, 0, 1))[:, self.in_idx, :]
        for j in range(self.n_blocks):
            g = torch.einsum("mcp,bpf->bcmf", getattr(self, f"sel{j}"), h)  # (paczka, pozycje, k + 1, kanały)
            z = g[:, :, :-1, :].flatten(2)
            h = (self.drop(torch.relu(self.conv[j](z))) + self.res[j](g[:, :, -1, :])) * getattr(self, f"live{j}")
        z = h[:, -1, :]
        return self.reg(z), self.cls(z)


def n_params(cfg: dict = CFG, c_in: int = len(WINDOW_CHANNELS)) -> int:
    return sum(p.numel() for p in Detector(c_in, cfg["c"], cfg["dil"], cfg["k"], cfg["drop"], cfg["hidden"]).parameters())


def receptive_field(cfg: dict = CFG) -> int:
    return 1 + (cfg["k"] - 1) * sum(cfg["dil"])


def lr_at(step: int, steps_per_epoch: int, epochs: int, cfg: dict = CFG) -> float:
    """Rozgrzewka liniowa przez `warmup` epok, potem cosinus od lr do lr·lr_min_ratio do końca `epochs` epok."""
    lr, lo = cfg["lr"], cfg["lr"] * cfg["lr_min_ratio"]
    warm = cfg["warmup"] * steps_per_epoch
    if step < warm:
        return lr * (step + 1) / warm
    rest = max((epochs - cfg["warmup"]) * steps_per_epoch, 1)
    prog = min((step - warm) / rest, 1.0)
    return lo + (lr - lo) * 0.5 * (1 + math.cos(math.pi * prog))


def loss_terms(reg, logits, yr, mr, yc, mc, class_w, delta: float):
    """Sumy do straty: (Huber, liczba celów regresji, ważone CE, suma wag CE)."""
    hub = F.huber_loss(reg, yr, delta=delta, reduction="none") * mr
    ce = F.cross_entropy(logits, yc, reduction="none")
    wts = class_w[yc] * mc
    return hub.sum(), mr.sum(), (ce * wts).sum(), wts.sum()


def combine(hs, hn, cs, cn, w: float):
    """Strata = średni Huber + w · ważona średnia CE (na tensorach w uczeniu, na liczbach w walidacji)."""
    if torch.is_tensor(hs):
        return hs / hn.clamp(min=1) + w * cs / cn.clamp(min=1e-9)
    return hs / max(hn, 1.0) + w * cs / max(cn, 1e-9)


def augment(x: torch.Tensor, noise: torch.Tensor, hide: torch.Tensor) -> torch.Tensor:
    """Augmentacja paczki okien (TRENING.md 6.2): `noise` (paczka × kroki, już w skali kanału CGM) dodany tam, gdzie jest
    odczyt; `hide` (paczka × 2): ukrycie grupy pętli i grupy wpisów na całe okno (kanały 0, flaga braku 1)."""
    x[:, :, I_CGM] += noise * (1 - x[:, :, I_NO_CGM])
    hl, he = hide[:, 0:1].to(x.dtype), hide[:, 1:2].to(x.dtype)  # (paczka, 1)
    keep = torch.ones_like(x[:, 0, :])  # (paczka, kanały)
    keep[:, list(LOOP_GROUP)] = 1 - hl
    keep[:, list(ENTRY_GROUP)] = 1 - he
    x = x * keep[:, None, :]
    x[:, :, I_NO_LOOP] = torch.maximum(x[:, :, I_NO_LOOP], hl)
    x[:, :, I_NO_ENTRY] = torch.maximum(x[:, :, I_NO_ENTRY], he)
    return x


class Data:
    """Okna i cele na urządzeniu; paczki przez indeksy wierszy."""

    def __init__(self, W: np.ndarray, Yr: np.ndarray, Mr: np.ndarray, Yc: np.ndarray, Mc: np.ndarray, device: str):
        self.device = device
        self.W = torch.from_numpy(np.ascontiguousarray(W, dtype=np.float32)).to(device)
        self.Yr = torch.from_numpy(np.ascontiguousarray(Yr, dtype=np.float32)).to(device)
        self.Mr = torch.from_numpy(np.ascontiguousarray(Mr, dtype=np.float32)).to(device)
        self.Yc = torch.from_numpy(np.ascontiguousarray(Yc, dtype=np.int64)).to(device)
        self.Mc = torch.from_numpy(np.ascontiguousarray(Mc, dtype=np.float32)).to(device)

    def batch(self, ix):
        """Paczka po indeksach wierszy (numpy albo tensor na urządzeniu)."""
        i = ix if torch.is_tensor(ix) else torch.from_numpy(np.ascontiguousarray(ix, dtype=np.int64)).to(self.device)
        return self.W[i], self.Yr[i], self.Mr[i], self.Yc[i], self.Mc[i]


def _seed_all(seed: int, device: str) -> None:
    torch.manual_seed(seed)
    if device == "mps":
        torch.mps.manual_seed(seed)


def evaluate_loss(model: Detector, data: Data, idx: np.ndarray, class_w: torch.Tensor, cfg: dict) -> float:
    model.eval()
    tot = [0.0, 0.0, 0.0, 0.0]
    with torch.no_grad():
        for i in range(0, idx.size, 8192):
            x, yr, mr, yc, mc = data.batch(idx[i:i + 8192])
            reg, logits = model(x)
            for j, v in enumerate(loss_terms(reg, logits, yr, mr, yc, mc, class_w, cfg["huber_delta"])):
                tot[j] += float(v)
    return combine(*tot, cfg["w"])


def evaluate_ce(model: Detector, data: Data, idx: np.ndarray) -> float:
    """Średnia entropia krzyżowa głowicy softmax bez wag klas na wierszach z maską klasy: cel strojenia (TRENING.md 6.3),
    porównywalny między próbami o różnych wagach klas `p` i wadze `w`."""
    model.eval()
    s, n = 0.0, 0.0
    with torch.no_grad():
        for i in range(0, idx.size, 8192):
            x, _yr, _mr, yc, mc = data.batch(idx[i:i + 8192])
            ce = F.cross_entropy(model(x)[1], yc, reduction="none")
            s += float((ce * mc).sum())
            n += float(mc.sum())
    return s / max(n, 1e-9)


def train(data: Data, tr: np.ndarray, va: np.ndarray | None, seed: int, epochs: int, *, cfg: dict = CFG, cgm_scale: float = 50.0,
          log=None, select: str = "strata") -> tuple[Detector, int, list[float]]:  # fmt: skip
    """Uczy przez `epochs` epok. Z `va`: po każdej epoce miara walidacyjna (`select`: `strata` = Huber + w·CE z wagami
    klas, TRENING.md 5.2; `ce` = CE bez wag, cel strojenia 6.3) i na końcu wagi z najlepszej epoki (zwracana, liczona od 1).
    Bez `va`: wagi po ostatniej epoce."""
    _seed_all(seed, data.device)
    rng = np.random.default_rng(seed)
    gen = torch.Generator().manual_seed(seed)
    model = Detector(data.W.shape[2], cfg["c"], cfg["dil"], cfg["k"], cfg["drop"], cfg["hidden"]).to(data.device)
    opt = torch.optim.AdamW(model.parameters(), lr=cfg["lr"], weight_decay=cfg["wd"])
    class_w = torch.tensor([cfg["p"]] * (len(CLASSES) - 1) + [1.0], device=data.device)
    bs = cfg["batch"]
    spe = max(math.ceil(tr.size / bs), 1)
    step, best, best_state, best_ep, losses = 0, np.inf, None, epochs, []
    for ep in range(epochs):
        model.train()
        # permutacja i losowania augmentacji na procesorze (powtarzalne), na urządzenie raz na epokę
        perm = torch.from_numpy(rng.permutation(tr)).to(data.device)
        noise = (torch.randn((tr.size, data.W.shape[1]), generator=gen) * (cfg["noise_mgdl"] / cgm_scale)).to(data.device)
        hide = (torch.rand((tr.size, 2), generator=gen) < cfg["hide_p"]).to(data.device)
        for s in range(spe):
            sl = slice(s * bs, (s + 1) * bs)
            for g in opt.param_groups:
                g["lr"] = lr_at(step, spe, epochs, cfg)
            x, yr, mr, yc, mc = data.batch(perm[sl])
            x = augment(x, noise[sl], hide[sl])
            reg, logits = model(x)
            loss = combine(*loss_terms(reg, logits, yr, mr, yc, mc, class_w, cfg["huber_delta"]), cfg["w"])
            opt.zero_grad(set_to_none=True)
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), cfg["clip"])
            opt.step()
            step += 1
        if va is not None and va.size:
            vl = evaluate_loss(model, data, va, class_w, cfg) if select == "strata" else evaluate_ce(model, data, va)
            losses.append(vl)
            if vl < best:
                best, best_ep = vl, ep + 1
                best_state = {k: v.detach().clone() for k, v in model.state_dict().items()}
    if best_state is not None:
        model.load_state_dict(best_state)
    model.eval()
    return model, best_ep, losses


def predict(model: Detector, data: Data, idx: np.ndarray) -> np.ndarray:
    """(wiersze × 7): logity h0, h1, h2, h3, brak, potem d30 i d60 (/50)."""
    model.eval()
    out = []
    with torch.no_grad():
        for i in range(0, idx.size, 8192):
            reg, logits = model(data.batch(idx[i:i + 8192])[0])
            out.append(torch.cat([logits, reg], 1).cpu().numpy())
    return np.concatenate(out).astype(np.float32) if out else np.zeros((0, OUT), dtype=np.float32)


def predict_array(model: Detector, W: np.ndarray, idx: np.ndarray, device: str) -> np.ndarray:
    """Jak `predict`, ale okna z tablicy numpy (np. przeliczone w teście „telefon offline”), wiersze `idx`."""
    model.eval()
    out = []
    with torch.no_grad():
        for i in range(0, idx.size, 8192):
            x = torch.from_numpy(np.ascontiguousarray(W[idx[i:i + 8192]], dtype=np.float32)).to(device)
            reg, logits = model(x)
            out.append(torch.cat([logits, reg], 1).cpu().numpy())
    return np.concatenate(out).astype(np.float32) if out else np.zeros((0, OUT), dtype=np.float32)


def task_file(out_dir: Path, mode: str, period: str, seed: int) -> Path:
    return out_dir / f"{mode}-{period}-{seed}.npz"


def run_tasks(arr: dict, job: dict, log=print) -> int:
    """Zadania z `job["zadania"]` ({okres, ziarno, tryb, epoki}); wynik każdego w osobnym pliku w `job["wyjscie"]`
    (pominięcie gotowych, więc przerwane uczenie wznawia się od następnego zadania). `job["okna_dodatkowe"]` ({nazwa: plik
    okien tego samego kształtu}): wyjścia także na tych oknach (`pred_<nazwa>`); `job["zapisz_wagi"]`: state_dict obok
    wyniku (`.pt`, ładowanie wyłącznie z weights_only=True)."""
    device, cfg = job["urzadzenie"], dict(CFG, **job.get("konfiguracja", {}))
    cfg["dil"] = tuple(cfg["dil"])
    torch.set_num_threads(int(job["watki"]))
    torch.use_deterministic_algorithms(True)
    out_dir = Path(job["wyjscie"])
    out_dir.mkdir(parents=True, exist_ok=True)
    names = [p[0] for p in job["okresy"]]
    todo = [z for z in job["zadania"] if not task_file(out_dir, z["tryb"], names[z["okres"]], z["ziarno"]).exists()]
    if not todo:
        return 0
    t0 = time.time()
    data = Data(np.load(job["okna"]), arr["Yr"], arr["Mr"], arr["Yc"], arr["Mc"], device)
    extra = {k: np.load(v, mmap_mode="r") for k, v in job.get("okna_dodatkowe", {}).items()}
    log(f"    detektor: dane na {device} w {time.time() - t0:.0f} s; zadań {len(todo)}")
    for z in todo:
        i, seed, mode, epochs = z["okres"], int(z["ziarno"]), z["tryb"], int(z["epoki"])
        rows = arr["full_masks"][i] if mode == "douczona" else arr["train_masks"][i]
        tr = np.flatnonzero(rows)
        va = np.flatnonzero(arr["val_masks"][i]) if mode != "douczona" else None
        pm = np.flatnonzero(arr["pred_masks"][i])
        t1 = time.time()
        model, best_ep, losses = train(data, tr, va if mode == "zatrzymana" else None, seed, epochs, cfg=cfg, cgm_scale=float(job["skala_cgm"]))
        secs = time.time() - t1
        res = {"pred_idx": pm, "pred": predict(model, data, pm), "best_epoch": best_ep, "val_losses": np.array(losses), "seconds": secs,
               "n_train": tr.size, "epochs": epochs, "device": device, "params": n_params(cfg, data.W.shape[2]),
               "cfg": json.dumps({k: list(v) if isinstance(v, tuple) else v for k, v in cfg.items()})}  # fmt: skip
        if va is not None:
            res |= {"val_idx": va, "val_pred": predict(model, data, va), "n_val": va.size}
        res |= {f"pred_{k}": predict_array(model, W, pm, device) for k, W in extra.items()}
        path = task_file(out_dir, mode, names[i], seed)
        if job.get("zapisz_wagi"):
            torch.save(model.state_dict(), path.with_suffix(".pt"))
        tmp = path.with_suffix(".tmp.npz")
        np.savez(tmp, **res)
        tmp.rename(path)
        log(f"    detektor {mode} {names[i]} ziarno {seed}: {tr.size} wierszy, {epochs} epok"
            + (f", najlepsza {best_ep}" if mode == "zatrzymana" else "") + f", {secs:.0f} s ({device})")  # fmt: skip
    return len(todo)
