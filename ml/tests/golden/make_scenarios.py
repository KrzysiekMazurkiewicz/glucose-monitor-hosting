"""Scenariusze testu wzorcowego (PLAN 9, test 3): te same wejścia dla oryginału w node i portów w Pythonie.

Uruchomienie: python tests/golden/make_scenarios.py > tests/golden/scenarios.json (deterministyczne, ziarno stałe).
"""

import json
import math
import random

MIN = 60_000
T0 = 1_760_000_000_000 - (1_760_000_000_000 % (5 * MIN))  # październik 2025, pełne 5 minut


def series(values, step_min=5, start=T0, delay_min=0.0):
    return [[start + i * step_min * MIN, v, start + i * step_min * MIN + int(delay_min * MIN)] for i, v in enumerate(values)]


def rule_cases(rng):
    cases = []
    now = T0 + 60 * MIN

    def add(rule, threshold, readings, now_, **kw):
        cases.append({"rule": rule, "threshold": threshold, "readings": readings, "now": now_, **kw})

    # niski i bardzo niski: świeżość 15 min, histereza +5, odczyty z przyszłości
    for v in (69, 70, 72, 74, 75, 76, 53, 54, 58, 59):
        for age in (0, 14, 15, 16):
            add("low", 70, [[now - age * MIN, v]], now)
            add("urgent_low", 54, [[now - age * MIN, v]], now)
    add("low", 70, [[now - 5 * MIN, 65], [now + 4 * MIN, 120]], now)  # 4 min w przyszłości liczy się
    add("low", 70, [[now - 5 * MIN, 65], [now + 6 * MIN, 120]], now)  # 6 min w przyszłości pomijany
    add("low", 70, [], now)
    # wysoki: okno 30 min, pokrycie od początku okna
    base = [[now - k * 5 * MIN, 260] for k in range(6, -1, -1)]
    add("high", 250, base, now)
    add("high", 250, base[2:], now)
    add("high", 250, base[:-1] + [[now, 241]], now)
    add("high", 250, base[:-1] + [[now, 240]], now)
    add("high", 250, base[:-1] + [[now, 245]], now)
    # szybki spadek: co najmniej 3 odczyty w 15 min, co najmniej 8 min rozpiętości, progi rate
    for drop in (10, 20, 30, 40, 45, 50, 60):
        add("fast_drop", 30, [[now - 15 * MIN, 150], [now - 10 * MIN, 150 - drop / 2], [now, 150 - drop]], now)
    add("fast_drop", 30, [[now - 7 * MIN, 150], [now - 3 * MIN, 140], [now, 130]], now)
    add("fast_drop", 30, [[now - 10 * MIN, 150], [now, 100]], now)
    add("fast_drop", 15, [[now - 10 * MIN, 150], [now - 5 * MIN, 140], [now, 131]], now)
    # brak danych i pętla
    for age in (0, 19, 20, 21, 120):
        add("no_data", 20, [[now - age * MIN, 100]], now)
    add("no_data", 20, [], now, last_reading_at=now - 45 * MIN)
    add("no_data", 20, [], now)
    for age in (29, 30, 31):
        add("loop_stale", 30, [[now, 100]], now, loop_at=now - age * MIN)
    add("loop_stale", 30, [[now, 100]], now)
    # losowe przypadki niskiego, wysokiego i szybkiego spadku
    for _ in range(60):
        n = rng.randint(1, 8)
        rd = sorted({now - rng.randint(0, 40) * MIN for _ in range(n)})
        vals = [[t, rng.randint(40, 300)] for t in rd]
        rule = rng.choice(["low", "urgent_low", "high", "fast_drop"])
        thr = {"low": rng.randint(55, 100), "urgent_low": rng.randint(40, 65), "high": rng.randint(140, 300), "fast_drop": rng.randint(15, 60)}[rule]
        add(rule, thr, vals, now)
    return cases


def machine_cases():
    cases = []

    def add(name, readings, hours, rules=None):
        cases.append({"name": name, "readings": readings, "start": T0, "end": T0 + int(hours * 60) * MIN, "rules": rules or {"urgent_low": 54, "low": 70}})

    # prosty niski: spadek, 45 min poniżej 70, powrót powyżej 75
    v = [110, 100, 90, 80, 72, 68, 66, 64, 63, 64, 66, 67, 68, 69, 71, 73, 74, 76, 80, 85, 90, 95]
    add("niski_z_ponowieniem", series(v), 2)
    # bardzo niski: ponowienia co 15 min i niski co 30 min
    v = [100, 85, 70, 60, 52, 50, 49, 48, 48, 49, 50, 51, 52, 53, 55, 58, 62, 66, 70, 74, 76, 80, 85, 90]
    add("bardzo_niski", series(v), 2.5)
    # histereza: krąży wokół progu, bez serii epizodów
    v = [80, 75, 71, 69, 71, 73, 74, 72, 69, 70, 72, 74, 76, 78, 80]
    add("histereza", series(v), 1.5)
    # przerwa w danych w trakcie niskiego: hold, potem powrót
    r = series([90, 75, 68, 65, 63]) + series([64, 66, 70, 76, 80], start=T0 + 50 * MIN)
    add("przerwa_w_niskim", r, 2)
    # odczyty docierają z opóźnieniem 7 min
    add("opoznienie_known_at", series([95, 85, 75, 68, 64, 62, 63, 66, 70, 76, 82, 90], delay_min=7), 1.5)
    # powrót i ponowny spadek: dwa epizody
    v = [80, 70, 65, 62, 66, 72, 78, 80, 76, 70, 66, 63, 65, 70, 77, 82, 90]
    add("dwa_epizody", series(v), 1.75)
    # zaległa wysyłka: odczyty z 40 min docierają naraz
    r = series([100, 90, 80, 70, 64, 60, 58, 60, 64, 70, 78, 85])
    for row in r[2:9]:
        row[2] = r[8][0] + 30_000
    add("zalegla_wysylka", r, 1.25)
    # odczyt z datą w przyszłości (6 min) pomijany do czasu
    r = series([90, 80, 72, 66, 63, 62, 66, 72, 78, 84])
    r.append([T0 + 20 * MIN + 6 * MIN + 60_000, 140, T0 + 15 * MIN])
    add("odczyt_z_przyszlosci", r, 1)
    return cases


def ar2_cases(rng):
    cases = []
    now = T0 + 120 * MIN

    def add(sgvs, now_, **kw):
        cases.append({"sgvs": sgvs, "now": now_, **kw})

    for end in (180, 140, 100, 80, 70, 60, 50, 40):
        for slope in (-6, -3, -1, 0, 2, 5):
            vals = [end - slope * (5 - k) for k in range(6)]
            add([[now - (5 - k) * 5 * MIN, max(39, v)] for k, v in enumerate(vals)], now)
    add([[now - 20 * MIN, 120], [now, 90]], now)  # przerwa > 9 min: interpolacja
    add([[now - 5 * MIN, 39], [now, 39]], now)  # same błędy
    add([[now, 100]], now)  # jeden odczyt
    add([[now - 5 * MIN, 100], [now - 30 * 60_000 + 1, 90]], now)
    add([[now - 15 * MIN, 120], [now - 10 * MIN, 110], [now - 5 * MIN, 100], [now - 2 * MIN, 95]], now)
    add([[now - 25 * MIN, 120], [now - 20 * MIN, 110], [now - 15 * MIN, 100]], now)  # dane sprzed 15 min: bez alarmu
    add([[now - 10 * MIN, 85], [now - 5 * MIN, 75], [now, 66]], now, bgTargetBottom=70)
    for _ in range(40):
        n = rng.randint(2, 7)
        ts = sorted({now - rng.randint(0, 25) * MIN - rng.randint(0, 59) * 1000 for _ in range(n)})
        add([[t, rng.randint(39, 350)] for t in ts], now)
    return cases


if __name__ == "__main__":
    rng = random.Random(20261010)
    print(json.dumps({"T0": T0, "rules": rule_cases(rng), "machine": machine_cases(), "ar2": ar2_cases(rng)}, indent=0))
