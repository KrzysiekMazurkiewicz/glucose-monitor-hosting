"""Etap C (TRENING.md 5.4): histereza i znak wyniku w alerts_sim, kalibracja progu na 0,75 budżetu, minimum 30/60 dni
wyników poza próbą, warianty reguły progu 3 i 4. Tylko dane syntetyczne."""

import datetime as dt

import numpy as np
import pytest

from ghml import evaluate as ev
from ghml import thresholds as thr
from ghml.alerts_sim import alarm_state, alarms_from_scores
from ghml.normalize import MIN_MS, TZ

T0 = int(dt.datetime(2026, 2, 10, 8, 0, tzinfo=TZ).timestamp() * 1000)


# --- histereza (TRENING.md 5.4) --------------------------------------------------------------------------------------------

def test_relative_hysteresis_switches_off_after_two_steps_below_80_percent():
    s = np.array([0.1, 0.6, 0.45, 0.3, 0.45, 0.3, 0.3, 0.6])  # próg 0,5; wyłączenie poniżej 0,4 przez 2 kroki
    assert alarm_state(s, 0.5, kind="bez").tolist() == [False, True, False, False, False, False, False, True]
    assert alarm_state(s, 0.5, kind="wzgledna").tolist() == [False, True, True, True, True, True, False, True]


def test_mgdl_hysteresis_with_lower_is_worse_and_negated_score():
    f = np.array([80.0, 69, 72, 76, 74, 76, 77, 70])  # prognoza; alarm przy ≤ 70, wyłączenie przy > 75 przez 2 kroki
    want = [False, True, True, True, True, True, False, True]
    assert alarm_state(f, 70.0, kind="mgdl", lower_is_worse=True).tolist() == want
    assert alarm_state(-f, -70.0, kind="mgdl").tolist() == want  # wynik „większy = groźniej” jak w kodzie etapu 2


def test_missing_score_counts_as_release_and_score_on_keeps_alarm():
    s = np.array([0.6, np.nan, np.nan, 0.2])
    assert alarm_state(s, 0.5, kind="wzgledna").tolist() == [True, True, False, False]
    s_on = np.array([0.6, 0.45, 0.45, 0.45])  # wynik do utrzymania (np. p(h0)+p(h1)+p(h2)) nadal ≥ 0,8·próg
    assert alarm_state(np.array([0.6, 0.1, 0.1, 0.1]), 0.5, kind="wzgledna", score_on=s_on).tolist() == [True, True, True, True]


def test_alarms_from_scores_day_night_thresholds_and_notifications():
    g = T0 + np.arange(24 * 12) * 5 * MIN_MS  # doba od 8:00
    hour = np.array([dt.datetime.fromtimestamp(int(t) / 1000, TZ).hour for t in g])
    score = np.where((hour == 12) | (hour == 23), 0.55, 0.0)  # godzina wysokiego wyniku w dzień i w nocy
    al = alarms_from_scores(g, score, 0.5, threshold_night=0.6, kind="wzgledna")
    assert len(al) == 1 and not al[0].night  # w nocy próg 0,6 nie jest przekroczony
    assert len(al[0].notifications) == 3  # włączenie i ponowienia co 30 min: godzina + 2 kroki wygaszania
    assert len(alarms_from_scores(g, score, 0.5, kind="wzgledna")) == 2


# --- reguła progu: 0,75 budżetu, minimum dni, warianty 3 i 4 --------------------------------------------------------------

def table(n_days: int = 150, start=dt.date(2025, 11, 1)) -> thr.DailyTable:
    """Tabela dzienna: kandydaci 0..9, fałszywe w dzień na dobę = 9 − kandydat dzielone przez 6 (od 1,5 do 0), noc tak samo
    na tydzień ×2; każdy dzień 15 h dnia i 9 h nocy; wyniki poza próbą od pierwszego dnia."""
    dates = np.array([start + dt.timedelta(days=i) for i in range(n_days)])
    cands = np.arange(10.0)
    rate = (9 - cands) / 6
    fd = np.repeat(rate[:, None], n_days, axis=1)
    fn = np.repeat((rate * 2 / 7)[:, None], n_days, axis=1)
    return thr.DailyTable(dates, np.arange(n_days), cands, fd, fn, np.full(n_days, 15.0), np.full(n_days, 9.0), np.ones(n_days, dtype=bool))


def test_calibration_on_075_budget_picks_a_less_sensitive_threshold():
    tab = table()
    full = thr.thresholds(tab, "90_dni", ["2026-03"], {}, 1.0, 2.0)["2026-03"]
    cal = thr.thresholds(tab, "90_dni", ["2026-03"], {}, 1.0, 2.0, factor=0.75)["2026-03"]
    i = thr.fold_dates(tab, "2026-03")
    assert np.nanmax(full[0][i]) == 3.0 and np.nanmax(cal[0][i]) == 5.0  # koszt ≤ 1: kandydat 3; ≤ 0,75: kandydat 5 (4,5 → 5)


def test_minimum_history_of_out_of_sample_days():
    tab = table()
    tab.oos[:] = False
    tab.oos[tab.dates >= dt.date(2026, 1, 15)] = True  # wyniki poza próbą dopiero od 15.01: przed marcem ok. 45 dni
    th = thr.thresholds(tab, "90_dni", ["2026-02", "2026-03"], {}, 1.0, 2.0, min_days=(30, 60))
    feb, mar = thr.fold_dates(tab, "2026-02"), thr.fold_dates(tab, "2026-03")
    assert np.isnan(th["2026-02"][0][feb]).all()  # 17 dni historii < 30
    assert np.isfinite(th["2026-03"][0][mar]).all() and np.isnan(th["2026-03"][1][mar]).all()  # dzień tak (45 ≥ 30), noc nie (< 60)


def test_variant_3_daily_14_days_for_day_and_90_days_for_night():
    tab = table()
    i = thr.fold_dates(tab, "2026-03")
    tab.fd[:, i[20] - 14:i[20]] = 0.0  # 14 dni przed 21 marca bez fałszywych: tego dnia najczulszy próg
    th = thr.thresholds(tab, "codziennie_14", ["2026-03"], {}, 1.0, 2.0)["2026-03"]
    assert th[0][i[20]] == 0.0 and th[0][i[0]] == 3.0  # dzień liczony codziennie z 14 dni
    assert len(set(th[1][i].tolist())) == 1  # noc jedna na fałd, z 90 dni


def test_variant_4_uses_inner_validation_days_for_day():
    tab = table()
    i = thr.fold_dates(tab, "2026-03")
    inner = np.arange(i[0] - 22, i[0] - 1)
    tab.fd[:, inner] = 0.0
    th = thr.thresholds(tab, "walidacja_21", ["2026-03"], {}, 1.0, 2.0, inner_days={"2026-03": inner})["2026-03"]
    assert (th[0][i] == 0.0).all() and (th[1][i] == thr.thresholds(tab, "90_dni", ["2026-03"], {}, 1.0, 2.0)["2026-03"][1][i]).all()
    with pytest.raises(ValueError):
        thr.thresholds(tab, "walidacja_21", ["2026-03"], {}, 1.0, 2.0)


def ctx_flat(days: int) -> ev.EvalCtx:
    """Kontekst bez epizodów i interwencji, CGM 150: każde włączenie alarmu jest wyraźnie fałszywe."""
    g = T0 + np.arange(days * 288, dtype="int64") * 5 * MIN_MS
    hour = np.array([dt.datetime.fromtimestamp(int(t) / 1000, TZ).hour for t in g])
    night = (hour >= 22) | (hour < 7)
    cgm_t = g.copy()
    return ev.EvalCtx(t=g, night=night, has_data=np.ones(g.size, dtype=bool), sensor=np.full(g.size, "x"), unknown=np.zeros(g.size, dtype=bool),
                      cgm_t=cgm_t, cgm_v=np.full(g.size, 150.0), eps=[], eps2=[], interventions=np.zeros(0, dtype="int64"),
                      insulin_t=np.zeros(0, dtype="int64"), carbs_t=np.zeros(0, dtype="int64"), b0_on=np.zeros(g.size, dtype=bool), b0_onsets=[])  # fmt: skip


def test_threshold_rule_factor_and_minimum_days():
    c = ctx_flat(40)
    hour = np.array([dt.datetime.fromtimestamp(int(t) / 1000, TZ).hour for t in c.t])
    minute = np.array([dt.datetime.fromtimestamp(int(t) / 1000, TZ).minute for t in c.t])
    score = np.zeros(c.t.size)
    score[(minute == 0) & (hour == 10)] = 3.0  # jedno krótkie włączenie dziennie przy progu ≤ 3
    score[(minute == 0) & (hour == 15) & (np.arange(c.t.size) // 288 % 5 < 4)] = 2.0  # 4 na 5 dni drugie przy progu ≤ 2
    cal = np.ones(c.t.size, dtype=bool)
    cands = np.array([1.0, 2.0, 3.0, 4.0])
    d1, _n1, _ = ev.threshold_rule(c, score, cal, cands, ev.MAIN, kind="wzgledna")
    d75, _n75, _ = ev.threshold_rule(c, score, cal, cands, ev.MAIN, kind="wzgledna", factor=0.75)
    assert d1 == 3.0 and d75 == 4.0  # przy pełnym budżecie 1 na dobę mieści się próg 3; przy 0,75 dopiero 4
    short = cal & (c.t < c.t[0] + 20 * 86_400_000)
    d, n, info = ev.threshold_rule(c, score, short, cands, ev.MAIN, kind="wzgledna", min_days=(30, 60))
    assert np.isnan(d) and np.isnan(n) and info["okno_niepelne_dzien"] and info["dni_kalibracji"] < 30


def test_every_baseline_and_model_has_a_hysteresis_kind():
    from ghml import track1 as t1

    assert set(t1.BASELINE_KIND) == set(t1.BASELINES) and set(t1.MODEL_KIND) == set(t1.MODELS)
    assert set(t1.BASELINE_KIND.values()) | set(t1.MODEL_KIND.values()) <= {"wzgledna", "mgdl"}


def test_stage2_gate_needs_same_thresholds_and_2_pp():
    from ghml import stage_c as sc

    a = {"ostrzezone": 0.41, "faldy": {f: {"prog_dzien": -70.0, "prog_noc": -60.0} for f in sc.CARD_FOLDS}}
    ref = {"warianty_progi": {"glowny": {"b3_uls": {f: {"dzien": -70.0, "noc": -60.0} for f in sc.CARD_FOLDS}}},
           "podsumowania": {"glowny": {"b3_uls": {sc.CARD_MASK: {"ostrzezone": 0.40, "wyprzedzenie_min": 11.0}}}}}  # fmt: skip
    assert sc.stage2_gate(a, ref)["zgodne"]
    assert not sc.stage2_gate({**a, "ostrzezone": 0.43}, ref)["zgodne"]  # 3 pp > 2 pp
    a["faldy"]["2025-11"]["prog_dzien"] = -69.0
    assert not sc.stage2_gate(a, ref)["zgodne"]


# --- reguła progu: kierunek szukania (PLAN 13.19) --------------------------------------------------------------------------

def test_scan_pick_from_conservative_side_stops_at_first_breach():
    day = [True, False, False, True, True]  # kandydat 0 (najczulszy): alarm prawie stale włączony, mało włączeń, koszt w budżecie
    night = [True, True, True, True, True]
    seen = []

    def within(i):
        seen.append(i)
        return day[i], night[i]

    assert ev.scan_pick(5, within, 2, "od_czulego") == [0, 0]  # etap 2: pierwszy w budżecie od najczulszego
    seen.clear()
    assert ev.scan_pick(5, within, 2, "od_ostroznego") == [3, 0]  # dzień: ostatni przed przekroczeniem; noc: wszystkie w budżecie
    assert seen == [4, 3, 2, 1, 0]
    assert ev.scan_pick(3, lambda i: ([True, True, False][i],), 1, "od_ostroznego") == [None]  # najmniej czuły już poza budżetem
    assert ev.scan_pick(3, lambda i: ([True, True, False][i],), 1, "od_czulego") == [0]
    with pytest.raises(ValueError):
        ev.scan_pick(3, lambda i: (True,), 1, "od_srodka")
    assert ev.SCAN == "od_ostroznego" and set(ev.SCANS) == {"od_czulego", "od_ostroznego"}


def hourly_spikes(c: ev.EvalCtx) -> np.ndarray:
    """Wynik 1,0 przez cały czas i 3,0 co godzinę: przy progu 0,5 alarm włączony bez przerwy (1 włączenie na cały okres), przy
    2,0 włączenie co godzinę, przy 4,0 żadnego."""
    minute = np.array([dt.datetime.fromtimestamp(int(t) / 1000, TZ).minute for t in c.t])
    return np.where(minute == 0, 3.0, 1.0)


def test_threshold_rule_conservative_scan_rejects_always_on_threshold():
    c = ctx_flat(40)
    score, cal, cands = hourly_spikes(c), np.ones(c.t.size, dtype=bool), np.array([0.5, 2.0, 4.0])
    d, n, info = ev.threshold_rule(c, score, cal, cands, ev.MAIN, kind="wzgledna")
    assert (d, n) == (0.5, 0.5)  # etap 2: alarm stale włączony mieści się w budżecie
    d, n, info = ev.threshold_rule(c, score, cal, cands, ev.MAIN, kind="wzgledna", scan="od_ostroznego")
    assert (d, n) == (4.0, 4.0) and not info["poza_budzetem_dzien"] and not info["poza_budzetem_noc"]


def test_conservative_scan_equals_stage2_rule_when_cost_is_monotone():
    c = ctx_flat(40)
    hour = np.array([dt.datetime.fromtimestamp(int(t) / 1000, TZ).hour for t in c.t])
    minute = np.array([dt.datetime.fromtimestamp(int(t) / 1000, TZ).minute for t in c.t])
    score = np.zeros(c.t.size)
    score[(minute == 0) & (hour == 10)] = 3.0
    score[(minute == 0) & (hour == 15) & (np.arange(c.t.size) // 288 % 5 < 4)] = 2.0
    cal, cands = np.ones(c.t.size, dtype=bool), np.array([1.0, 2.0, 3.0, 4.0])
    for factor, want in ((1.0, 3.0), (0.75, 4.0)):  # jak test_threshold_rule_factor_and_minimum_days
        got = [ev.threshold_rule(c, score, cal, cands, ev.MAIN, kind="wzgledna", factor=factor, scan=s)[:2] for s in ev.SCANS]
        assert got[0] == got[1] and got[0][0] == want
    tab = table()
    for factor in (1.0, 0.75):
        a, b = (thr.thresholds(tab, "90_dni", ["2026-03"], {}, 1.0, 2.0, factor=factor, scan=s)["2026-03"] for s in ev.SCANS)
        assert np.array_equal(a[0], b[0], equal_nan=True) and np.array_equal(a[1], b[1], equal_nan=True)


def test_daily_table_rules_scan_from_conservative_side():
    tab = table()
    tab.fd[0], tab.fn[0] = 0.0, 0.0  # kandydat 0: alarm prawie stale włączony, bez fałszywych włączeń
    i = thr.fold_dates(tab, "2026-03")
    old = thr.thresholds(tab, "90_dni", ["2026-03"], {}, 1.0, 2.0)["2026-03"]
    new = thr.thresholds(tab, "90_dni", ["2026-03"], {}, 1.0, 2.0, scan="od_ostroznego")["2026-03"]
    assert (old[0][i] == 0.0).all() and (new[0][i] == 3.0).all()  # dzień: kandydat 2 ma 7/6 > 1 na dobę, więc 3
    assert (old[1][i] == 0.0).all() and (new[1][i] == 3.0).all()  # noc: 2 × 7/6 = 2,33 > 2 na tydzień, więc 3
    assert thr._pick(tab, np.arange(tab.dates.size), -1.0, -1.0, scan="od_ostroznego") == (9.0, 9.0, True, True)


def test_stage_c_settings_keep_stage2_rule_only_for_the_stage2_card():
    from ghml import stage_c as sc

    assert sc.SETTINGS["etap2"]["scan"] == sc.SETTINGS["histereza"]["scan"] == "od_czulego"
    assert sc.SETTINGS["etap2"]["cost"] == sc.SETTINGS["histereza"]["cost"] == "wlaczenia"
    assert sc.SETTINGS["etap_c"]["scan"] == ev.SCAN and sc.SETTINGS["etap_c"]["cost"] == ev.COST == "powiadomienia"


def test_onsets_at_one_false_scans_from_conservative_side():
    from ghml import stage_d

    c = ctx_flat(40)
    month = np.array([dt.datetime.fromtimestamp(int(t) / 1000, TZ).strftime("%Y-%m") for t in c.t])
    r = stage_d.onsets_at_one_false({"ctx": c, "month": month}, hourly_spikes(c), ["2026-02"], kind="wzgledna", cand=np.array([0.5, 2.0, 4.0]))
    assert r["wlaczenia_na_dobe"] == 0.0 and r["falszywe_na_dobe"] == 0.0  # próg 4,0, nie 0,5 (alarm stale włączony)


# --- koszt do budżetu z powiadomień i polityka zdegenerowana (TRENING.md 5.4 po etapie D) ---------------------------------

def test_notification_cost_counts_repeats_of_false_alarms_at_their_own_time():
    c = ctx_flat(2)
    on = np.zeros(c.t.size, dtype=bool)
    on[156:170] = True  # 21:00–22:10 pierwszego dnia: powiadomienia 21:00, 21:30 (dzień) i 22:00 (noc)
    st, en = ev.onsets(on)
    steps, run = ev.notification_steps(c, st, en)
    assert steps.tolist() == [156, 162, 168] and run.tolist() == [0, 0, 0]
    assert c.t[steps].tolist() == ev.notifications(c, on).tolist()
    cls = c.classify(st, ev.MAIN)
    assert [x.size for x in ev.false_counts(c, st, en, cls, "wlaczenia")] == [1, 0]
    assert [x.size for x in ev.false_counts(c, st, en, cls, "powiadomienia")] == [2, 1]
    fd_w, fn_w, _ = ev.false_rates(c, on, np.ones(c.t.size, dtype=bool), ev.MAIN)
    fd_p, fn_p, _ = ev.false_rates(c, on, np.ones(c.t.size, dtype=bool), ev.MAIN, "powiadomienia")
    assert fd_p == 2 * fd_w and fn_w == 0 and fn_p > 0
    with pytest.raises(ValueError):
        ev.false_counts(c, st, en, cls, "minuty")


def test_threshold_rule_with_notification_cost_rejects_always_on_alarm_from_either_side():
    c = ctx_flat(40)
    score, cal, cands = hourly_spikes(c), np.ones(c.t.size, dtype=bool), np.array([0.5, 2.0, 4.0])
    for scan in ev.SCANS:  # przy 0,5 alarm stale włączony: 48 powiadomień na dobę, więc poza budżetem bez względu na kierunek
        d, n, info = ev.threshold_rule(c, score, cal, cands, ev.MAIN, kind="wzgledna", scan=scan, cost="powiadomienia")
        assert (d, n) == (4.0, 4.0) and not info["poza_budzetem_dzien"]


def _policy_inputs(days: int = 40):
    import pandas as pd

    c = ctx_flat(days)
    month = np.array([dt.datetime.fromtimestamp(int(t) / 1000, TZ).strftime("%Y-%m") for t in c.t])
    empty = pd.DataFrame({"fald": pd.Series([], dtype=object), "k": pd.Series([], dtype="int64"), "start": pd.Series([], dtype="int64"),
                          "noc": pd.Series([], dtype=bool)})  # fmt: skip
    return c, month, empty


def test_run_policy_flags_degenerate_policy_and_keeps_both_cost_units():
    from ghml import track1 as t1

    c, month, epf = _policy_inputs()
    cal = {"2026-03": month == "2026-02"}
    res = t1.run_policy(c, np.ones(c.t.size), ["2026-03"], cal, np.array([0.5]), ev.MAIN, epf, epf, month, kind="wzgledna",
                        scan=ev.SCAN, cost=ev.COST)  # fmt: skip
    k = t1.cost_on(res, ["2026-03"])
    assert res["progi"]["2026-03"]["poza_budzetem_dzien"]  # jedyny kandydat: alarm stale włączony, poza budżetem powiadomień
    assert k["zdegenerowane_faldy"] == ["2026-03"] and k["czas_wlaczony_max"] == 1.0 and k["jednostka_kosztu"] == "powiadomienia"
    assert k["falszywe_dzien_na_dobe"] == k["falszywe_powiadomienia_dzien_na_dobe"] == 30.0  # 15 h dnia × 2 powiadomienia na godzinę
    assert k["falszywe_wlaczenia_dzien_na_dobe"] < 1.0  # jedno włączenie na cały fałd
    quiet = t1.run_policy(c, hourly_spikes(c), ["2026-03"], cal, np.array([0.5, 2.0, 4.0]), ev.MAIN, epf, epf, month, kind="wzgledna",
                          scan=ev.SCAN, cost=ev.COST)  # fmt: skip
    q = t1.cost_on(quiet, ["2026-03"])
    assert q["zdegenerowane_faldy"] == [] and q["czas_wlaczony_max"] == 0.0 and q["falszywe_dzien_na_dobe"] == 0.0


def test_daily_table_and_curves_count_notifications():
    from ghml import curves as cv

    c, month, epf = _policy_inputs(3)
    score = np.ones(c.t.size)  # przy progu 0,5 jeden przebieg alarmu przez 3 doby
    n_notif = ev.notifications(c, ev.alarm_mask(score, 0.5, 0.5, c.night, kind="wzgledna")).size
    tab_w = thr.daily_table(c, score, np.ones(c.t.size, dtype=bool), kind="wzgledna", cands=np.array([0.5]))
    tab_p = thr.daily_table(c, score, np.ones(c.t.size, dtype=bool), kind="wzgledna", cands=np.array([0.5]), cost="powiadomienia")
    assert tab_w.fd.sum() + tab_w.fn.sum() == 1 and tab_p.fd.sum() + tab_p.fn.sum() == n_notif == 3 * 48
    fr = cv.frame(c, epf, ["2026-02"], month)
    d = cv.decompose(c, fr, score, ["2026-02"], month, epf, thresholds=[0.5], kind="wzgledna", cost="powiadomienia")
    assert d.fd.sum() + d.fn.sum() == n_notif
    assert cv.decompose(c, fr, score, ["2026-02"], month, epf, thresholds=[0.5], kind="wzgledna").fd.sum() == 1
