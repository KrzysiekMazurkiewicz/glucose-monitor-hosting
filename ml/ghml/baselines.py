"""Punkty odniesienia (ml/PLAN.md 4). Etap 1: B0-rodzina i B4-wierny, sprawdzane testem wzorcowym z oryginałem w node (test 3).

B0: wierny port `evaluateRule` i maszyny epizodów z `evaluateAlerts` (backend/src/services/alerts.ts): świeżość 15 min,
włączenie poniżej progu, wyłączenie od progu + 5, „hold” bez zmian, ponowienia co `repeatMin`, tik 60 s, odczyty widoczne
według `known_at`. Bez dyżurów, „Zajmuję się”, drzemki i godzin ciszy (B0-rodzina z PLAN 12 pkt 8 ich nie ma).

B4-wierny: port `lib/plugins/ar2.js` z Nightscouta 15.0.8 razem z kubełkami `lib/plugins/bgnow.js` (średnie z 5 min, delta,
interpolacja przy przerwie powyżej 9 min), z jego dziwactwami: `avgLoss` to suma 6 składników ważonych 1/5.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

MIN = 60_000
DAY = 86_400_000
FRESH_MS = 15 * MIN
FUTURE_TOLERANCE_MS = 5 * MIN
HIGH_FOR_MS = 30 * MIN
SNAPSHOT_MS = DAY  # migawka glukozy ma okno 24 h

# progi i ponowienia jak RULE_DEFS w alerts.ts (repeatMin w minutach, None = bez ponowień)
RULE_DEFAULTS = {
    "no_data": (20, 60), "urgent_low": (54, 15), "low": (70, 30), "high": (250, 120), "fast_drop": (30, None), "loop_stale": (30, 120),
}  # fmt: skip


def js_round(x: float) -> int:
    return math.floor(x + 0.5)


def past_readings(readings: list[tuple[int, float]], now: int) -> list[tuple[int, float]]:
    return [r for r in readings if r[0] <= now + FUTURE_TOLERANCE_MS]


def evaluate_rule(rule: str, threshold: float, readings: list[tuple[int, float]], now: int, *, loop_at: int | None = None,
                  last_reading_at: int | None = None) -> tuple:  # fmt: skip
    """Port `evaluateRule`: ("on", wartość) / ("off",) / ("hold",). `readings` rosnąco po czasie, wartości jak w migawce."""
    x = past_readings(readings, now)
    last = x[-1] if x else None
    fresh = last is not None and now - last[0] <= FRESH_MS
    if rule == "no_data":
        last_at = last[0] if last is not None else last_reading_at
        if last_at is None:
            return ("off",)
        age = math.floor((now - last_at) / MIN)
        return ("on", age) if age >= threshold else ("off",)
    if rule in ("urgent_low", "low"):
        if not fresh:
            return ("hold",)
        v = last[1]
        return ("on", v) if v < threshold else (("off",) if v >= threshold + 5 else ("hold",))
    if rule == "high":
        if not fresh:
            return ("hold",)
        win = [r for r in x if r[0] >= now - HIGH_FOR_MS]
        covered = len(win) >= 4 and win[0][0] <= now - HIGH_FOR_MS + 10 * MIN
        if covered and all(v > threshold for _, v in win):
            return ("on", last[1])
        return ("off",) if last[1] <= threshold - 10 else ("hold",)
    if rule == "fast_drop":
        if not fresh:
            return ("hold",)
        win = [r for r in x if r[0] >= now - 15 * MIN]
        if len(win) < 3:
            return ("hold",)
        first = win[0]
        minutes = (last[0] - first[0]) / MIN
        if minutes < 8:
            return ("hold",)
        rate = (last[1] - first[1]) / minutes
        if rate <= -threshold / 10:
            return ("on", js_round(rate * 5))
        return ("off",) if rate > -threshold / 20 else ("hold",)
    if rule == "loop_stale":
        if loop_at is None:
            return ("off",)
        age = math.floor((now - loop_at) / MIN)
        return ("on", age) if age >= threshold else ("off",)
    raise ValueError(f"reguła spoza portu: {rule}")


@dataclass
class B0Result:
    notifications: list = field(default_factory=list)  # (reguła, czas, wartość, ponowienie?)
    episodes: list = field(default_factory=list)  # (reguła, początek, koniec albo None)


def snapshot_readings(t: np.ndarray, v: np.ndarray, known: np.ndarray, now: int) -> list[tuple[int, float]]:
    """Odczyty widoczne w migawce w chwili `now`: `known_at` ≤ now, okno 24 h; ten sam czas raz (jak Map w buildReadings:
    zostaje dokument wstawiony później)."""
    m = (known <= now) & (t >= now - SNAPSHOT_MS)
    if not m.any():
        return []
    tt, vv, kk = t[m], v[m], known[m]
    order = np.lexsort((kk, tt))
    out: dict[int, float] = {}
    for i in order.tolist():
        out[int(tt[i])] = float(js_round(vv[i]))
    return sorted(out.items())


def simulate_b0(t: np.ndarray, v: np.ndarray, known: np.ndarray, start: int, end: int, *, rules: dict | None = None,
                tick_ms: int = 60_000) -> B0Result:  # fmt: skip
    """Maszyna epizodów `evaluateAlerts` w tikach co 60 s: `off` kończy epizod, `hold` nic nie zmienia, `on` zaczyna epizod
    (pierwszy alarm) albo ponawia, gdy minęło `repeatMin` od poprzedniego alarmu. `rules`: reguła → próg (domyślnie B0-rodzina)."""
    rules = rules if rules is not None else {"urgent_low": 54, "low": 70}
    t = np.asarray(t, dtype="int64")
    v = np.asarray(v, dtype=float)
    known = np.asarray(known, dtype="int64")
    res = B0Result()
    state: dict[str, dict] = {}
    for now in range(int(start), int(end) + 1, tick_ms):
        readings = snapshot_readings(t, v, known, now)
        for rule, threshold in rules.items():
            verdict = evaluate_rule(rule, threshold, readings, now)
            st = state.get(rule)
            if verdict[0] == "off":
                if st is not None:
                    res.episodes.append((rule, st["since"], now))
                    del state[rule]
                continue
            if verdict[0] == "hold":
                continue
            repeat = RULE_DEFAULTS[rule][1]
            if st is None:
                state[rule] = {"since": now, "last": now}
                res.notifications.append((rule, now, verdict[1], False))
            elif repeat is not None and now - st["last"] >= repeat * MIN:
                st["last"] = now
                res.notifications.append((rule, now, verdict[1], True))
    for rule, st in state.items():
        res.episodes.append((rule, st["since"], None))
    return res


# --- B4-wierny: AR2 Nightscouta -------------------------------------------------------------------------------------

BG_REF, BG_MIN, BG_MAX = 140, 36, 400
WARN_THRESHOLD, URGENT_THRESHOLD = 0.05, 0.10
AR = (-0.723, 1.716)
BUCKET_OFFSET = 2.5 * MIN


def bgnow_buckets(sgvs: list[tuple[int, float]], now: int, bucket_count: int = 4, bucket_mins: int = 5) -> list[dict]:
    """Port `bgnow.fillBuckets` i `analyzeBucket`: 4 kubełki po 5 min wokół ostatniego odczytu, średnia bez odczytów ≤ 39."""
    if not sgvs:
        return []
    last = sgvs[-1][0]
    ms = bucket_mins * MIN
    buckets = [{"index": i, "from": last - BUCKET_OFFSET - i * ms, "to": last - BUCKET_OFFSET - i * ms + ms, "sgvs": []} for i in range(bucket_count)]
    for t, mgdl in sgvs:
        if t > now:
            continue
        for b in buckets:
            if b["from"] <= t <= b["to"]:
                b["sgvs"].append((t, mgdl))
                break
    out = []
    for b in buckets:
        if not b["sgvs"]:
            out.append({**b, "empty": True})
            continue
        ok = [s for s in b["sgvs"] if s[1] > 39]
        d = {**b, "empty": False}
        if ok:
            d["mean"] = sum(s[1] for s in ok) / len(ok)
            most = None
            for s in ok:
                if most is None or s[0] > most[0]:
                    most = s
            d["last"], d["mills"] = most[1], most[0]
        out.append(d)
    return out


def bgnow_delta(buckets: list[dict]) -> tuple[dict | None, dict | None]:
    """(bgnow, delta) jak `bgnow.setProperties`: najnowszy niepusty kubełek i poprzedni niepusty przed nim."""
    recent = next((b for b in buckets if not b["empty"]), None)
    if recent is None:
        return None, None
    previous = None
    if "mills" in recent:
        previous = next((b for b in buckets if "mills" in b and b["mills"] < recent["mills"] and not b["empty"]), None)
    if previous is None:
        return recent, None
    absolute = recent.get("mean", math.nan) - previous.get("mean", math.nan)
    elapsed = (recent["mills"] - previous["mills"]) / MIN
    interpolated = elapsed > 9
    mean5 = recent.get("mean", math.nan) - absolute / elapsed * 5 if interpolated else recent.get("mean", math.nan) - absolute
    return recent, {"absolute": absolute, "elapsed_mins": elapsed, "interpolated": interpolated, "mean5MinsAgo": mean5}


@dataclass
class Ar2Result:
    predicted: list  # (mills, mgdl) dla 6 kroków co 5 min
    avg_loss: float
    level: int  # 0 brak, 1 WARN, 2 URGENT
    event: str  # 'low', 'high' albo ''
    notify: bool  # checkNotifications: świeże dane (≤ 10 min) i poziom alarmowy


def ar2(sgvs: list[tuple[int, float]], now: int, *, bg_target_bottom: float = 80, bg_target_top: float = 180,
        alarm_low: bool = True, alarm_high: bool = True, warn: float = WARN_THRESHOLD, urgent: float = URGENT_THRESHOLD) -> Ar2Result:  # fmt: skip
    """Port `ar2.forecast` + `checkForecast` + `checkNotifications` (B4-wierny). `warn` i `urgent` to pokrętła z PLAN 4."""
    bgnow, delta = bgnow_delta(bgnow_buckets(sgvs, now))
    empty = Ar2Result([], 0.0, 0, "", False)
    ok = (bgnow is not None and delta is not None and bgnow.get("mean") is not None and bgnow["mean"] >= BG_MIN
          and isinstance(delta["mean5MinsAgo"], float) and not math.isnan(delta["mean5MinsAgo"]))  # fmt: skip
    if not ok:
        return empty
    forecast_time = bgnow.get("mills") or now
    prev, curr = math.log(delta["mean5MinsAgo"] / BG_REF), math.log(bgnow["mean"] / BG_REF)
    pts = []
    for _ in range(6):
        prev, curr = curr, AR[0] * prev + AR[1] * curr
        forecast_time += 5 * MIN
        mgdl = js_round(BG_REF * math.exp(curr))
        pts.append((forecast_time + 2000, max(BG_MIN, min(BG_MAX, mgdl))))
    size = min(len(pts) - 1, 6)
    loss = 0.0
    for j in range(size + 1):
        loss += 1 / size * (math.log(pts[j][1] / 120) / math.log(10)) ** 2
    level = 2 if loss > urgent else (1 if loss > warn else 0)
    event = ""
    if level and len(pts) >= 4:
        in20 = pts[3][1]
        if alarm_high and in20 > bg_target_top:
            event = "high"
        elif alarm_low and in20 < bg_target_bottom:
            event = "low"
    fresh = bool(sgvs) and now - sgvs[-1][0] <= 10 * MIN
    return Ar2Result(pts, loss, level, event, bool(level) and fresh)


# =====================================================================================================================
# Etap 2: punkty odniesienia z sekcji 4 jako wyniki co 5 min (większy wynik = alarm), każdy z jednym pokrętłem (progiem)
# =====================================================================================================================

def simulate_b0_fast(t: np.ndarray, v: np.ndarray, known: np.ndarray, start: int, end: int, *, rules: dict | None = None,
                     tick_ms: int = 60_000) -> B0Result:  # fmt: skip
    """To samo co `simulate_b0` dla reguł `low` i `urgent_low` (zależą tylko od ostatniego odczytu), ale liniowo: ostatni
    widoczny odczyt w każdym tiku z kumulatywnego maksimum czasu po `known_at`. Zgodność z `simulate_b0` sprawdza test."""
    rules = rules if rules is not None else {"urgent_low": 54, "low": 70}
    if set(rules) - {"low", "urgent_low"}:
        raise ValueError("szybka wersja tylko dla low i urgent_low")
    t = np.asarray(t, dtype="int64")
    v = np.asarray(v, dtype=float)
    known = np.asarray(known, dtype="int64")
    order = np.lexsort((t, known))
    kt, tt, vv = known[order], t[order], np.array([float(js_round(x)) for x in v[order]])
    # najnowszy (po czasie odczytu) widoczny odczyt; przy równym czasie wygrywa wstawiony później (jak Map w buildReadings)
    best = np.zeros(tt.size, dtype="int64")
    cur = 0
    for i in range(tt.size):
        if tt[i] >= tt[cur]:
            cur = i
        best[i] = cur
    ticks = np.arange(int(start), int(end) + 1, tick_ms, dtype="int64")
    n_vis = np.searchsorted(kt, ticks, side="right")
    res = B0Result()
    state: dict[str, dict] = {}
    for now, n in zip(ticks.tolist(), n_vis.tolist()):
        if n == 0:
            continue
        b = best[n - 1]
        last_t, last_v = int(tt[b]), float(vv[b])
        # odczyty w migawce są z ostatnich 24 h; świeżość 15 min i tak wyklucza starsze
        fresh = now - last_t <= FRESH_MS and last_t >= now - SNAPSHOT_MS
        for rule, thr in rules.items():
            if not fresh:
                continue  # hold
            st = state.get(rule)
            if last_v >= thr + 5:
                if st is not None:
                    res.episodes.append((rule, st["since"], now))
                    del state[rule]
                continue
            if last_v >= thr:
                continue  # hold (histereza)
            repeat = RULE_DEFAULTS[rule][1]
            if st is None:
                state[rule] = {"since": now, "last": now}
                res.notifications.append((rule, now, last_v, False))
            elif repeat is not None and now - st["last"] >= repeat * MIN:
                st["last"] = now
                res.notifications.append((rule, now, last_v, True))
    for rule, st in state.items():
        res.episodes.append((rule, st["since"], None))
    return res


def fast_drop_rate(tt: np.ndarray, vv: np.ndarray, now: int) -> float:
    """Szybkość spadku jak reguła `fast_drop` w evaluateRule (mg/dL/min): okno 15 min, ≥ 3 odczyty, ≥ 8 min rozpiętości,
    świeżość 15 min. NaN, gdy reguła dałaby `hold`."""
    if tt.size == 0 or now - tt[-1] > FRESH_MS:
        return np.nan
    w = tt >= now - 15 * MIN
    if w.sum() < 3:
        return np.nan
    t0, v0 = tt[w][0], vv[w][0]
    minutes = (tt[-1] - t0) / MIN
    if minutes < 8:
        return np.nan
    return float((vv[-1] - v0) / minutes)


def ar2_5min(mean_now: float, mean_5ago: float, steps: int = 12) -> np.ndarray:
    """B4-5min: ta sama rekurencja AR2 (log względem 140) na siatce 5 min, przedłużona do 12 kroków."""
    if not (mean_now and mean_5ago) or np.isnan(mean_now) or np.isnan(mean_5ago) or mean_now < BG_MIN:
        return np.full(steps, np.nan)
    prev, curr = math.log(mean_5ago / BG_REF), math.log(mean_now / BG_REF)
    out = []
    for _ in range(steps):
        prev, curr = curr, AR[0] * prev + AR[1] * curr
        out.append(max(BG_MIN, min(BG_MAX, BG_REF * math.exp(curr))))
    return np.array(out)


def b5_horizon_min(curves: dict, sug_ts: int, anchor_t: int, now: int, bg_offset: float, *, horizon_ms: int = 30 * MIN, variant: str = "min") -> float:
    """B5: minimum prognozy AAPS w (now, now + H]. Punkt k krzywej to chwila `anchor_t` + 5k min, gdzie `anchor_t` to ostatni
    odczyt CGM nie późniejszy niż `suggested.timestamp`; krzywe dopełnione ostatnią wartością; korekta o (surowe sgv − suggested.bg).
    Wariant `min`: minimum z krzywych IOB, COB i UAM; wariant `uam`: krzywa UAM, a bez niej COB, a bez niej IOB. Bez ZT."""
    k0 = int((now - anchor_t) // (5 * MIN)) + 1
    k1 = int((now + horizon_ms - anchor_t) // (5 * MIN))
    names = ("iob", "cob", "uam") if variant == "min" else next(([c] for c in ("uam", "cob", "iob") if curves.get(c) is not None), [])
    best = np.inf
    for c in names:
        arr = curves.get(c)
        if arr is None:
            continue
        idx = np.clip(np.arange(max(k0, 1), max(k1, k0) + 1), 0, arr.size - 1)
        best = min(best, float(arr[idx].min()))
    return best + (bg_offset if not np.isnan(bg_offset) else 0.0) if np.isfinite(best) else np.nan
