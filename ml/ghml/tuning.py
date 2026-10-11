"""Wspólna mechanika strojenia etapu E (TRENING.md 6.3) dla LightGBM (proces główny) i detektora (proces potomny, bez
LightGBM): bez torcha i LightGBM, importują go oba procesy.

- Optuna: TPE z ziarnem, skład sqlite w ml/data/ (osobny plik na model, bo dwa procesy piszą naraz), przerywanie próby po
  pierwszym fałdzie strojenia, gdy jej wynik jest gorszy od mediany dotychczasowych (MedianPruner, od 6. próby). Pierwsza
  próba = ustawienia startowe z etapu D, żeby było widać, ile dało strojenie.
- Jedno wspólne ziarno uczenia dla wszystkich prób (ta sama losowość, żeby TPE nie goniło szumu).
- Budżet czasu na model (decyzja właściciela): próby do `max_trials` albo do części `share` budżetu, potem dosiew: k
  najlepszych ukończonych prób liczonych ponownie dodatkowymi ziarnami, k = najwyżej `top` i tyle, ile zmieści się w reszcie
  budżetu (czas pełnej próby = mediana ukończonych). k zapisuje się przy pierwszym wejściu w dosiew (wznawianie go nie zmienia).
- Wybór jednej konfiguracji: średnia po ziarnach pogorszona o odchylenie standardowe między ziarnami (TRENING.md 6.3:
  „średnia minus odchylenie” dla miary, w której więcej = lepiej), tylko spośród dosianych.
"""

from __future__ import annotations

import json
import time
from collections.abc import Callable
from pathlib import Path

import numpy as np
import optuna
from optuna.study import StudyDirection
from optuna.trial import TrialState

STARTUP_TRIALS = 5


def open_study(storage: Path, name: str, direction: str, seed: int, start: dict | None = None) -> optuna.Study:
    """Studium w pliku sqlite `storage` (wznawialne). Próby przerwane w poprzednim przebiegu (stan RUNNING) dostają stan FAIL."""
    optuna.logging.set_verbosity(optuna.logging.WARNING)
    storage.parent.mkdir(parents=True, exist_ok=True)
    s = optuna.create_study(study_name=name, storage=f"sqlite:///{storage}", direction=direction, load_if_exists=True,
                            sampler=optuna.samplers.TPESampler(seed=seed),
                            pruner=optuna.pruners.MedianPruner(n_startup_trials=STARTUP_TRIALS, n_warmup_steps=0))  # fmt: skip
    for t in s.trials:
        if t.state == TrialState.RUNNING:
            s.tell(t.number, state=TrialState.FAIL)
    if start is not None and not s.trials:
        s.enqueue_trial(start)
    return s


def duration(t: optuna.trial.FrozenTrial) -> float:
    return (t.datetime_complete - t.datetime_start).total_seconds() if t.datetime_complete and t.datetime_start else 0.0


def finished(s: optuna.Study) -> list[optuna.trial.FrozenTrial]:
    return [t for t in s.trials if t.state in (TrialState.COMPLETE, TrialState.PRUNED)]


def ranked(s: optuna.Study) -> list[optuna.trial.FrozenTrial]:
    """Ukończone próby od najlepszej (przy remisie wcześniejsza)."""
    comp = [t for t in s.trials if t.state == TrialState.COMPLETE]
    sign = -1.0 if s.direction == StudyDirection.MAXIMIZE else 1.0
    return sorted(comp, key=lambda t: (sign * t.value, t.number))


def fold_loop(folds: list[int], fold_value: Callable[[int], dict], on_first: Callable[[float], None] | None = None) -> dict:
    """Wartości na kolejnych fałdach strojenia (`fold_value(i)` → dict z `wartosc` i innymi polami); po pierwszym fałdzie
    `on_first` (przerywanie próby). Wynik: średnia i listy po fałdach."""
    rows = []
    for j, i in enumerate(folds):
        rows.append(fold_value(i))
        if j == 0 and on_first is not None:
            on_first(rows[0]["wartosc"])
    out = {k: [r[k] for r in rows] for k in rows[0]}
    out["faldy"], out["wartosc"] = out.pop("wartosc"), float(np.mean([r["wartosc"] for r in rows]))
    return out


def objective(evaluate: Callable[[dict, int, Callable | None], dict], space: Callable[[optuna.Trial], dict], seed: int) -> Callable:
    """Cel Optuny: parametry z `space`, ocena `evaluate(params, seed, on_first)` z przerywaniem po pierwszym fałdzie."""

    def f(trial: optuna.Trial) -> float:
        params = space(trial)

        def first(v: float) -> None:
            trial.report(v, 0)
            if trial.should_prune():
                raise optuna.TrialPruned()

        t0 = time.time()
        r = evaluate(params, seed, first)
        for k, v in r.items():
            if k != "wartosc":
                trial.set_user_attr(k, v)
        trial.set_user_attr("sekundy", time.time() - t0)
        return r["wartosc"]

    return f


def run_trials(s: optuna.Study, f: Callable, *, max_trials: int, budget_s: float, share: float, log=print) -> float:
    """Próby do `max_trials` ukończonych albo przerwanych albo do części `share` budżetu (próba rozpoczęta przed końcem
    czasu dochodzi do końca). Zwraca czas ukończonych i przerwanych prób w studium (s), także z poprzednich przebiegów
    (próba nieudana po przerwaniu procesu się nie liczy: jej czas obejmowałby przestój)."""
    left = max_trials - len(finished(s))
    t_left = share * budget_s - sum(duration(t) for t in finished(s))
    if left > 0 and t_left > 0:
        def cb(study: optuna.Study, t: optuna.trial.FrozenTrial) -> None:
            val = "przerwana" if t.state == TrialState.PRUNED else (f"{t.value:.4f}" if t.value is not None else t.state.name)
            log(f"    {study.study_name} próba {t.number}: {val} ({duration(t):.0f} s)")

        s.optimize(f, n_trials=left, timeout=t_left, callbacks=[cb], gc_after_trial=True)
    return sum(duration(t) for t in finished(s))


def reseed(s: optuna.Study, evaluate: Callable[[dict, int, Callable | None], dict], seeds: list[int], *, top: int, budget_s: float,
           spent_s: float, path: Path, log=print) -> dict:  # fmt: skip
    """Dosiew: k najlepszych ukończonych prób z ziarnami `seeds` (bez przerywania). Stan w `path` (JSON): k i wyniki."""
    comp = ranked(s)
    state = json.loads(path.read_text()) if path.exists() else None
    if state is None:
        t_full = float(np.median([duration(t) for t in comp])) if comp else 0.0
        per_cfg = len(seeds) * t_full
        k = min(top, len(comp), int(max(budget_s - spent_s, 0.0) // per_cfg)) if per_cfg > 0 else min(top, len(comp))
        state = {"k": k, "czas_pelnej_proby_s": t_full, "wyniki": []}
        path.write_text(json.dumps(state))
    have = {(r["proba"], r["ziarno"]) for r in state["wyniki"]}
    for t in comp[: state["k"]]:
        for sd in seeds:
            if (t.number, sd) in have:
                continue
            t0 = time.time()
            r = evaluate(dict(t.params), sd, None)
            state["wyniki"].append(r | {"proba": t.number, "ziarno": sd, "sekundy": time.time() - t0})
            tmp = path.with_suffix(".tmp")
            tmp.write_text(json.dumps(state))
            tmp.replace(path)
            log(f"    {s.study_name} dosiew próby {t.number}, ziarno {sd}: {r['wartosc']:.4f} ({time.time() - t0:.0f} s)")
    return state


def summary(s: optuna.Study, state: dict, base_seed: int, n_table: int = 10) -> dict:
    """Tabela najlepszych prób (wartość ze wspólnego ziarna i z dosiewu, średnia, odchylenie, kryterium) i wybrana
    konfiguracja: najlepsze kryterium spośród dosianych, a bez dosiewu najlepsza próba."""
    maximize = s.direction == StudyDirection.MAXIMIZE
    rows = []
    for rank, t in enumerate(ranked(s)[:max(n_table, state["k"])], 1):
        extra = {r["ziarno"]: r["wartosc"] for r in state["wyniki"] if r["proba"] == t.number}
        vals = [t.value] + [extra[k] for k in sorted(extra)]
        sd = float(np.std(vals, ddof=1)) if len(vals) > 1 else None
        crit = None if sd is None else float(np.mean(vals) - sd if maximize else np.mean(vals) + sd)
        rows.append({"miejsce": rank, "proba": t.number, "parametry": dict(t.params), "wartosci": {str(base_seed): t.value, **{str(k): v for k, v in extra.items()}},
                     "srednia": float(np.mean(vals)), "odchylenie": sd, "kryterium": crit, "faldy": t.user_attrs.get("faldy"),
                     "sekundy": duration(t)})  # fmt: skip
    pool = [r for r in rows if r["kryterium"] is not None] or rows[:1]
    key = (lambda r: r["kryterium"] if r["kryterium"] is not None else r["srednia"])
    chosen = (max if maximize else min)(pool, key=key) if pool else None
    trials = s.trials
    return {"kierunek": "max" if maximize else "min", "proby": len(trials), "ukonczone": sum(t.state == TrialState.COMPLETE for t in trials),
            "przerwane": sum(t.state == TrialState.PRUNED for t in trials), "nieudane": sum(t.state == TrialState.FAIL for t in trials),
            "czas_prob_s": sum(duration(t) for t in finished(s)), "czas_dosiewu_s": sum(r["sekundy"] for r in state["wyniki"]), "k_dosiew": state["k"],
            "czas_pelnej_proby_s": state.get("czas_pelnej_proby_s"), "start": (trials[0].value if trials and trials[0].state == TrialState.COMPLETE else None),
            "najlepsze": rows, "wybrana": chosen}  # fmt: skip
