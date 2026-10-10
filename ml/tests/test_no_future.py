"""Testy 1 i 2 z PLAN 9: cechy w chwili t nie zależą od dokumentów znanych później (także ze zdarzeniem ≤ t) i są takie
same na danych uciętych w chwili t. Cały ciąg: surowe → normalizacja → wartości w chwili t → etykiety → cechy. To samo dla
sekwencji wejściowych TCN (CGM, bolusy, SMB, węglowodany, stan pętli)."""

import copy
import math

import numpy as np
import pytest

from ghml.build import features, labels, prepare
from ghml.features import SEQ_CHANNELS, V2_STEPS, build_features, build_sequences, features_at, sequence_at, v2_matrix, v2_window_at, v2_windows
from ghml.normalize import doc_known_at, event_time_ms

from synth_ns import HOUR, POLICY, T0, make_docs

DOCS = make_docs()
FULL = prepare(DOCS["entries"], DOCS["treatments"], DOCS["devicestatus"], POLICY)
# chwile wokół pułapek: koniec importu, zaległa wysyłka, drugi uploader, posiłki wpisane później, duplikaty pętli, niski
TIMES = sorted({T0 + h * HOUR + m * 60_000 for h, m in [(1, 0), (6, 30), (9, 55), (12, 0), (16, 40), (17, 5), (18, 0), (19, 20), (20, 5),
                                                         (21, 0), (24, 7), (25, 10), (27, 33), (28, 5), (30, 0), (33, 20), (34, 0), (40, 40), (47, 55)]})  # fmt: skip
TIMES = [t - t % 300_000 for t in TIMES]


def same(a: dict, b: dict) -> bool:
    if a.keys() != b.keys():
        return False
    for k in a:
        x, y = a[k], b[k]
        if isinstance(x, float) and isinstance(y, float) and math.isnan(x) and math.isnan(y):
            continue
        if x != y:
            return False
    return True


def feats(prep, t):
    return features_at(t, prep.cgm_view, prep.loop_view, prep.tr_view, prep.src_class, prep.ins_view)


def known(doc, coll):
    return doc_known_at(doc, coll, POLICY)


def modify(doc: dict) -> dict:
    d = copy.deepcopy(doc)
    if "sgv" in d:
        d["sgv"] += 40
    for k in ("carbs", "insulin"):
        if k in d:
            d[k] *= 2
    sug = (d.get("openaps") or {}).get("suggested")
    if sug:
        sug["bg"] = sug.get("bg", 100) + 50
        sug["IOB"] = 9.9
        sug["COB"] = 77
        sug["carbsReq"] = 99
    iob = (d.get("openaps") or {}).get("iob")
    if isinstance(iob, dict) and "iob" in iob:
        iob["iob"] = 9.9
    for k, delta in (("absolute", 1.0), ("rate", 1.0), ("percent", 50), ("duration", 15)):  # bazy tymczasowe (etap B)
        if k in d:
            d[k] += delta
    if isinstance(d.get("configuration"), dict):
        d["configuration"]["insulin"] = 5
    if isinstance(d.get("icfg"), dict):
        d["icfg"]["insulinPeakTime"] += 10 * 60_000
    return d


@pytest.mark.parametrize("t", TIMES)
def test_features_do_not_see_documents_known_after_t(t):
    want = feats(FULL, t)
    kept = {c: [d for d in docs if (known(d, c) or 0) <= t] for c, docs in DOCS.items()}
    assert sum(map(len, kept.values())) < sum(map(len, DOCS.values()))
    got = feats(prepare(kept["entries"], kept["treatments"], kept["devicestatus"], POLICY), t)
    assert same(want, got)
    changed = {c: [d if (known(d, c) or 0) <= t else modify(d) for d in docs] for c, docs in DOCS.items()}
    got2 = feats(prepare(changed["entries"], changed["treatments"], changed["devicestatus"], POLICY), t)
    assert same(want, got2)


@pytest.mark.parametrize("t", TIMES)
def test_features_on_data_truncated_at_t(t):
    want = feats(FULL, t)
    cut = {c: [d for d in docs if (event_time_ms(d, c) or 0) <= t] for c, docs in DOCS.items()}
    got = feats(prepare(cut["entries"], cut["treatments"], cut["devicestatus"], POLICY), t)
    assert same(want, got)


def test_traps_are_really_there():
    """Pułapki działają: bez filtra po known_at cechy w chwili t byłyby inne (inaczej testy 1–2 nic by nie sprawdzały)."""
    t_late_carbs = T0 + 10 * 5 * 60_000 + 10 * 60_000  # 10 min po posiłku wpisanym 40 min po fakcie
    t_late_carbs -= t_late_carbs % 300_000
    f = feats(FULL, t_late_carbs)
    assert f["carbs_3h"] == 0.0  # węglowodany zjedzone, ale jeszcze niewpisane: niewidoczne
    later = feats(FULL, t_late_carbs + 45 * 60_000)
    assert later["carbs_3h"] == 40.0
    t_backfill = T0 + 205 * 5 * 60_000  # w środku 40 min odczytów, które dotrą 2 h później
    fb = feats(FULL, t_backfill)
    assert np.isnan(fb["cgm"]) and fb["cgm_age_min"] >= 25
    dup = FULL.loop[FULL.loop["carbs_req"].notna()].iloc[0]  # duplikat decyzji z `carbsReq`, znany 4 min po zdarzeniu
    ts = int(dup["sug_ts"])
    assert feats(FULL, ts + 100_000)["carbs_req"] == 0.0  # decyzja już znana, duplikat z carbsReq jeszcze nie
    assert feats(FULL, int(dup["known"]))["carbs_req"] == 12.0
    assert FULL.tr["dup"].sum() > 0 and FULL.cgm["synthetic"].any()


def test_whole_chain_runs_with_labels():
    g = np.arange(T0, T0 + 47 * HOUR, 300_000, dtype="int64")
    df = features(FULL, g).join(labels(FULL, g))
    assert len(df) == g.size and df["z1"].isin([0, 1]).all() and df["wynik_nieznany"].dtype == bool


def seq(prep, t):
    return sequence_at(prep.cgm_view, prep.tr_view, prep.loop_view, t)


@pytest.mark.parametrize("t", TIMES)
def test_tcn_sequence_does_not_see_documents_known_after_t(t):
    want = seq(FULL, t)
    kept = {c: [d for d in docs if (known(d, c) or 0) <= t] for c, docs in DOCS.items()}
    assert np.array_equal(want, seq(prepare(kept["entries"], kept["treatments"], kept["devicestatus"], POLICY), t))
    changed = {c: [d if (known(d, c) or 0) <= t else modify(d) for d in docs] for c, docs in DOCS.items()}
    assert np.array_equal(want, seq(prepare(changed["entries"], changed["treatments"], changed["devicestatus"], POLICY), t))


@pytest.mark.parametrize("t", TIMES)
def test_tcn_sequence_on_data_truncated_at_t(t):
    cut = {c: [d for d in docs if (event_time_ms(d, c) or 0) <= t] for c, docs in DOCS.items()}
    assert np.array_equal(seq(FULL, t), seq(prepare(cut["entries"], cut["treatments"], cut["devicestatus"], POLICY), t))


def test_tcn_sequence_traps_and_fast_path():
    ch = {c: i for i, c in enumerate(SEQ_CHANNELS)}
    t_late_carbs = T0 + 10 * 5 * 60_000 + 10 * 60_000
    t_late_carbs -= t_late_carbs % 300_000
    assert seq(FULL, t_late_carbs)[ch["wegle"]].sum() == 0.0  # posiłek zjedzony, jeszcze niewpisany
    assert seq(FULL, t_late_carbs + 45 * 60_000)[ch["wegle"]].sum() == 40.0
    fb = seq(FULL, T0 + 205 * 5 * 60_000)  # zaległe odczyty dotrą 2 h później: ostatnie kroki bez CGM
    assert fb[ch["cgm_brak"], -5:].all() and (fb[ch["cgm"], -5:] == 0).all()
    assert (seq(FULL, T0 + 30 * HOUR)[ch["iob"]] != 0).any()
    g = np.arange(T0, T0 + 47 * HOUR, 300_000, dtype="int64")
    assert np.array_equal(build_sequences(g, FULL.cgm_view, FULL.tr_view, FULL.loop_view), np.stack([seq(FULL, int(t)) for t in g]))


def test_profile_known_late_is_not_visible_before_upload():
    t_change = T0 + 300 * 5 * 60_000  # nowy profil od tej chwili, wysłany 3 h później
    before_upload = feats(FULL, t_change + HOUR)
    assert before_upload["p_carbratio"] == 10.0 and before_upload["p_sens"] in (50.0, 55.0)
    after_upload = feats(FULL, t_change + 3 * HOUR + 10 * 60_000)
    assert after_upload["p_carbratio"] == 8.0 and after_upload["p_sens"] in (40.0, 45.0)
    assert np.isnan(feats(FULL, T0 + 100 * 5 * 60_000)["p_sens"])  # przed pierwszym profilem


def v2(prep, t):
    return v2_window_at(prep.cgm_view, prep.loop_view, prep.tr_view, t)


@pytest.mark.parametrize("t", [t for t in TIMES if t >= T0 + 4 * HOUR])
def test_tcn_v2_window_does_not_see_documents_known_after_t(t):
    want = v2(FULL, t)
    kept = {c: [d for d in docs if (known(d, c) or 0) <= t] for c, docs in DOCS.items()}
    assert np.array_equal(want, v2(prepare(kept["entries"], kept["treatments"], kept["devicestatus"], POLICY), t))
    changed = {c: [d if (known(d, c) or 0) <= t else modify(d) for d in docs] for c, docs in DOCS.items()}
    assert np.array_equal(want, v2(prepare(changed["entries"], changed["treatments"], changed["devicestatus"], POLICY), t))
    cut = {c: [d for d in docs if (event_time_ms(d, c) or 0) <= t] for c, docs in DOCS.items()}
    assert np.array_equal(want, v2(prepare(cut["entries"], cut["treatments"], cut["devicestatus"], POLICY), t))


def test_tcn_v2_fast_windows_equal_direct_windows():
    g = np.arange(T0, T0 + 47 * HOUR, 300_000, dtype="int64")
    m = v2_matrix(build_features(g, FULL.cgm_view, FULL.loop_view, FULL.tr_view))
    idx = np.arange(V2_STEPS - 1, g.size, 7)
    fast = v2_windows(m, g, idx)
    assert fast.shape == (idx.size, V2_STEPS, 22)
    for k, i in enumerate(idx):
        assert np.array_equal(fast[k], v2(FULL, int(g[i])))
