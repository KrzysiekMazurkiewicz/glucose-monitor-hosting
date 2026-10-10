"""Testy 1 i 2 z PLAN 9: cechy w chwili t nie zależą od dokumentów znanych później (także ze zdarzeniem ≤ t) i są takie
same na danych uciętych w chwili t. Cały ciąg: surowe → normalizacja → wartości w chwili t → etykiety → cechy."""

import copy
import math

import numpy as np
import pytest

from ghml.build import features, labels, prepare
from ghml.features import features_at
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
    return features_at(t, prep.cgm_view, prep.loop_view, prep.tr_view, prep.src_class)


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
        sug["carbsReq"] = 99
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
