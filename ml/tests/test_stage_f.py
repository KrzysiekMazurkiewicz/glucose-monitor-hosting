"""Etap F (TRENING.md 5.4): wariant 4 z walidacji wewnętrznej tego samego modelu, ocena wariantu z kosztem z powiadomień,
wyniki na walidacji w skali wyników poza próbą. Tylko dane syntetyczne."""

import datetime as dt

import numpy as np
import pandas as pd

from ghml import evaluate as ev
from ghml import stage_d as sd
from ghml import stage_f as sf
from ghml import thresholds as thr
from ghml.models import platt
from ghml.normalize import MIN_MS, TZ

T0 = int(dt.datetime(2026, 2, 10, 8, 0, tzinfo=TZ).timestamp() * 1000)


def _table(n_days: int = 150, start=dt.date(2025, 11, 1), rate_scale: float = 1.0) -> thr.DailyTable:
    """Kandydaci 0..9; fałszywe w dzień na dobę = (9 − kandydat)/6 × `rate_scale`, w nocy ×2/7 (na tydzień ×2)."""
    dates = np.array([start + dt.timedelta(days=i) for i in range(n_days)])
    cands = np.arange(10.0)
    rate = (9 - cands) / 6 * rate_scale
    fd = np.repeat(rate[:, None], n_days, axis=1)
    fn = np.repeat((rate * 2 / 7)[:, None], n_days, axis=1)
    return thr.DailyTable(dates, np.arange(n_days), cands, fd, fn, np.full(n_days, 15.0), np.full(n_days, 9.0), np.ones(n_days, dtype=bool))


def test_variant_4_takes_day_threshold_from_the_models_own_validation_table():
    tab = _table()
    val_tab = _table(rate_scale=0.0)  # na walidacji wewnętrznej modelu żadnych fałszywych: najczulszy kandydat
    i = thr.fold_dates(tab, "2026-03")
    inner = np.arange(i[0] - 22, i[0] - 1)
    own = thr.thresholds(tab, "walidacja_21", ["2026-03"], {}, 1.0, 2.0, inner_days={"2026-03": inner}, scan=ev.SCAN,
                         inner_tabs={"2026-03": val_tab})["2026-03"]  # fmt: skip
    oof = thr.thresholds(tab, "walidacja_21", ["2026-03"], {}, 1.0, 2.0, inner_days={"2026-03": inner}, scan=ev.SCAN)["2026-03"]
    night90 = thr.thresholds(tab, "90_dni", ["2026-03"], {}, 1.0, 2.0, scan=ev.SCAN)["2026-03"][1]
    assert (own[0][i] == 0.0).all() and (oof[0][i] == 3.0).all()  # dzień: z tabeli walidacji albo (bez niej) z tych samych dni OOF
    assert np.array_equal(own[1][i], night90[i]) and np.array_equal(oof[1][i], night90[i])  # noc z 90 dni w obu


def _ctx(days: int) -> ev.EvalCtx:
    g = T0 + np.arange(days * 288, dtype="int64") * 5 * MIN_MS
    hour = np.array([dt.datetime.fromtimestamp(int(t) / 1000, TZ).hour for t in g])
    return ev.EvalCtx(t=g, night=(hour >= 22) | (hour < 7), has_data=np.ones(g.size, dtype=bool), sensor=np.full(g.size, "x"),
                      unknown=np.zeros(g.size, dtype=bool), cgm_t=g.copy(), cgm_v=np.full(g.size, 150.0), eps=[], eps2=[],
                      interventions=np.zeros(0, dtype="int64"), insulin_t=np.zeros(0, dtype="int64"), carbs_t=np.zeros(0, dtype="int64"),
                      b0_on=np.zeros(g.size, dtype=bool), b0_onsets=[])  # fmt: skip


def test_evaluate_rule_counts_false_notifications_time_on_and_undefined_window():
    c = _ctx(40)
    month = np.array([dt.datetime.fromtimestamp(int(t) / 1000, TZ).strftime("%Y-%m") for t in c.t])
    score = np.ones(c.t.size)
    tab = thr.daily_table(c, score, np.ones(c.t.size, dtype=bool), kind="wzgledna", cands=np.array([0.5]))
    mar = thr.fold_dates(tab, "2026-03")
    thd, thn = np.full(tab.dates.size, np.nan), np.full(tab.dates.size, np.nan)
    thd[mar], thn[mar] = 0.5, 0.5
    epf = pd.DataFrame({"fald": pd.Series([], dtype=object), "k": pd.Series([], dtype="int64")})
    kw = dict(kind="wzgledna")
    pw = thr.evaluate_rule(c, tab, score, {"2026-03": (thd, thn)}, month, epf, 1.0, 2.0, **kw, cost="powiadomienia")["faldy"][0]
    wl = thr.evaluate_rule(c, tab, score, {"2026-03": (thd, thn)}, month, epf, 1.0, 2.0, **kw)["faldy"][0]
    assert wl["n_falszywe_dzien"] + wl["n_falszywe_noc"] == 1  # alarm stale włączony: jedno włączenie na początku fałdu
    assert pw["n_falszywe_dzien"] + pw["n_falszywe_noc"] == pw["n_powiadomienia"] > 40 and pw["falszywe_dzien_na_dobe"] == 30.0
    assert pw["czas_wlaczony"] == 1.0 and not pw["prog_nieokreslony"]
    thn2 = thn.copy()
    thn2[mar[0]] = np.nan  # noc pierwszego dnia nieokreślona (za mało dni historii): oznaczone
    r = thr.evaluate_rule(c, tab, score, {"2026-03": (thd, thn2)}, month, epf, 1.0, 2.0, **kw, cost="powiadomienia")["faldy"][0]
    assert r["prog_nieokreslony"]
    s_on = np.ones(c.t.size)
    lone = np.zeros(c.t.size)
    lone[month == "2026-03"] = 0.6  # wynik progu w fałdzie 0,6 przy progu 0,5; utrzymanie z `score_on`
    r1 = thr.evaluate_rule(c, tab, lone, {"2026-03": (thd, thn)}, month, epf, 1.0, 2.0, **kw, cost="powiadomienia", score_on=s_on)["faldy"][0]
    assert r1["czas_wlaczony"] == 1.0


def _fake_e_run(tmp_path, names, seeds):
    rng = np.random.default_rng(1)
    n = 60
    val = np.zeros((len(names), n), dtype=bool)
    val[1, 20:30] = True
    for d in ("A", "B"):
        (tmp_path / d).mkdir(exist_ok=True)
    vi = np.flatnonzero(val[1])
    for name in names:
        for s in seeds:
            np.savez(sd.task_path(tmp_path / "A", "pomocnicza", name, s), val_idx=vi, val_pred=rng.random(vi.size))
            np.savez(sd.task_path(tmp_path / "B", "pomocnicza", name, s), val_idx=vi, val_pred=rng.normal(size=(vi.size, 7)).astype(np.float32))
    cgm = np.full(n, 100.0)
    cgm[25] = np.nan  # bez świeżego odczytu na walidacji: brak wyniku
    return {"names": names, "seeds": seeds, "masks": {"val": val}, "ds": pd.DataFrame({"cgm": cgm})}


def test_validation_scores_use_helper_outputs_in_the_oof_scale(tmp_path):
    names, seeds = ["2025-10", "2026-03"], [0, 1]
    B = _fake_e_run(tmp_path, names, seeds)
    maps = {"B": {"2026-03": {"zespol": (1.3, -0.2)}}, "K": {"2026-03": {"zespol": (0.7, 0.4)}}}
    vi = np.flatnonzero(B["masks"]["val"][1])
    a_help = {1: (vi, np.linspace(-0.5, 0.5, vi.size))}
    out = sf.validation_scores(B, tmp_path, maps, a_help, [1])
    b = [np.load(sd.task_path(tmp_path / "B", "pomocnicza", "2026-03", s)) for s in seeds]
    s_raw, son_raw = sd.detector_scores(np.mean([x["val_pred"][:, :5].astype(float) for x in b], axis=0))
    sb, sbo = out["B"][1]
    want = platt.apply(s_raw, 1.3, -0.2)
    live = vi != 25
    assert np.allclose(sb[vi][live], want[live]) and np.isnan(sb[25]) and np.isnan(np.delete(sb, vi)).all()
    assert np.allclose(sbo[vi][live], platt.apply(son_raw, 1.3, -0.2)[live])
    k = [np.load(sd.task_path(tmp_path / "A", "pomocnicza", "2026-03", s)) for s in seeds]
    sk = out["K"][1][0]
    assert np.allclose(sk[vi][live], platt.apply(np.mean([x["val_pred"] for x in k], axis=0), 0.7, 0.4)[live]) and out["K"][1][1] is None
    sa = out["A"][1][0]
    assert np.allclose(sa[vi][live], -(100.0 + 50.0 * a_help[1][1])[live]) and np.isnan(sa[25])


def test_policies_variants_and_candidates_follow_stage_e():
    assert set(sf.PLAN_FOUR) <= set(sf.VARIANTS) and sf.VARIANTS["4"] == "walidacja_21" and sf.VARIANTS["1"] == "90_dni"
    assert sf.KIND == {"A": "mgdl", "b3_uls": "mgdl", "B": "wzgledna", "K": "wzgledna"}
    from ghml import track1 as t1

    assert sf.candidates_for("A", np.zeros(5), np.ones(5, dtype=bool)) is t1.FORECAST
    s = np.linspace(0, 1, 1001)
    c = sf.candidates_for("K", s, s > 0.2)
    assert c.min() >= np.quantile(s[s > 0.2], 0.5) - 1e-12 and c.size > 100
