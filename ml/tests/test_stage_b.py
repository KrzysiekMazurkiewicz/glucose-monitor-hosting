"""Etap B (TRENING.md 3, 4 i 7): etykiety wielohoryzontowe i maski, cechy „do dodania”, macierz cech bez etykiet,
okno TCN `window_at(t)` liczone w całości w chwili t (testy 1 i 2 z PLAN 9). Tylko dane syntetyczne."""

import numpy as np
import pandas as pd
import pytest

from ghml import baselines as bl
from ghml.asof import WINDOW_CHANNELS, WINDOW_STEPS, last_known, window_at
from ghml.build import H_CLASSES, features, labels, prepare, targets
from ghml.features import EXTRA_KEYS, MODEL_FEATURES, b3_uls_min_to_55, feature_matrix, features_at, is_excluded
from ghml.labels import Episode, horizon_classes
from ghml.normalize import MIN_MS, doc_known_at, event_time_ms
from ghml.splits import load_config

from synth_ns import HOUR, POLICY, T0, make_docs
from test_no_future import TIMES, modify

DOCS = make_docs()
FULL = prepare(DOCS["entries"], DOCS["treatments"], DOCS["devicestatus"], POLICY)
SCALE = load_config("osoba-testowa-1")["skalowanie_tcn"]
CH = {c: i for i, c in enumerate(WINDOW_CHANNELS)}


def feats(prep, t):
    return features_at(t, prep.cgm_view, prep.loop_view, prep.tr_view, prep.src_class, prep.ins_view)


def at(i: int, minutes: int = 0) -> int:
    return T0 + i * 5 * MIN_MS + minutes * MIN_MS


# --- etykiety i maski (TRENING.md 3) --------------------------------------------------------------------------------------

def ep(start: int) -> Episode:
    return Episode(start_ms=start, confirmed_ms=start + 15 * MIN_MS, end_ms=start + 30 * MIN_MS, end_confirmed_ms=start + 45 * MIN_MS,
                   last_below_ms=start + 25 * MIN_MS, n_below=6, censored=False)  # fmt: skip


def test_horizon_classes_are_one_hot_with_15_minute_bins():
    s = T0 + 10 * HOUR
    g = np.array([s - 15 * MIN_MS, s - 15 * MIN_MS - 60_000, s - 30 * MIN_MS, s - 45 * MIN_MS, s - 60 * MIN_MS, s - 61 * MIN_MS, s, s + 5 * MIN_MS])
    h = horizon_classes(g, [ep(s), ep(s + 50 * MIN_MS)])
    assert (h.sum(axis=1) == 1).all()
    assert [H_CLASSES[k] for k in h.argmax(axis=1)] == ["y_h0", "y_h1", "y_h1", "y_h2", "y_h3", "y_brak", "y_h3", "y_h2"]
    assert (horizon_classes(g, []).argmax(axis=1) == 4).all()


def test_targets_masks_and_changes():
    df = pd.DataFrame({"cgm": [100.0, 65.0, np.nan, 120.0, 150.0], "z1": [1, 0, 0, 0, 0], "z4_30": [80.0, 70.0, 90.0, np.nan, 140.0],
                       "z4_60": [60.0, 75.0, 90.0, 110.0, 170.0], "w_epizodzie": [False, False, False, True, False],
                       "wynik_nieznany": [False, False, False, False, True], "wynik_nieznany_75": [True, False, False, False, False]})  # fmt: skip
    y = targets(df)
    assert y["y_d30"].iloc[0] == pytest.approx(-0.4) and y["y_d60"].iloc[4] == pytest.approx(0.4) and np.isnan(y["y_d30"].iloc[3])
    assert y["wiersz_treningowy_45"].tolist() == [True, False, False, False, False]  # cgm < 70, brak cgm, epizod, nieznany 45
    assert y["wiersz_treningowy_75"].tolist() == [False, False, False, False, True]
    assert (y["y_z1"] == df["z1"]).all() and y["wynik_nieznany_45"].equals(df["wynik_nieznany"])


def test_label_frame_has_unique_columns_and_one_hot_classes():
    g = np.arange(T0 + 12 * HOUR, T0 + 47 * HOUR, 300_000, dtype="int64")
    df = features(FULL, g).join(labels(FULL, g))
    df = pd.concat([df, targets(df)], axis=1)
    assert not df.columns.duplicated().any()
    assert (df[list(H_CLASSES)].sum(axis=1) == 1).all() and df["y_z1"].equals(df["z1"])
    assert df["wynik_nieznany_75"].sum() >= df["wynik_nieznany"].sum()  # dłuższy horyzont: nieznany co najmniej tak często


# --- cechy „do dodania” (TRENING.md 4) ------------------------------------------------------------------------------------

def test_temp_basal_features():
    assert feats(FULL, at(150, 10))["basal_rel"] == pytest.approx(0.4)  # 0,4 j./h przy bazie profilu 1,0 (od 06:00)
    f = feats(FULL, at(168, 10))  # zerowa baza od 10 min
    assert f["basal_rel"] == 0.0 and f["zero_basal_min_30"] == pytest.approx(10.0)
    assert feats(FULL, at(168, 30))["zero_basal_min_30"] == pytest.approx(30.0)
    assert feats(FULL, at(300, 10))["basal_rel"] == 1.0  # baza z i = 300 dotrze 2 h później: w chwili t działa baza profilu
    assert feats(FULL, at(324, 10))["basal_rel"] == pytest.approx(0.4)
    assert np.isnan(feats(FULL, at(100))["basal_rel"])  # przed pierwszą bazą tymczasową i profilem


def test_site_and_sensor_age_respect_known_at():
    assert np.isnan(feats(FULL, at(170))["site_age_h"]) and feats(FULL, at(180, 120))["site_age_h"] == pytest.approx(2.0)
    early = feats(FULL, at(260, 20))  # wymiana sensora zgłoszona 3 h po fakcie: jeszcze niewidoczna
    assert np.isnan(early["sensor_age_h"]) and early["sensor_first2h"] is False
    assert feats(FULL, at(260, 200))["sensor_age_h"] == pytest.approx(200 / 60)


def test_insulin_model_features():
    assert feats(FULL, at(150, 5))["insulin_dia_min"] == pytest.approx(540.0)  # DIA 9 h z profilu obowiązującego
    assert np.isnan(feats(FULL, at(140))["insulin_dia_min"])
    assert feats(FULL, at(406))["insulin_peak_min"] == 75.0  # Ultra-Rapid od i = 400, ale pierwszy taki dokument dotrze 2 h później
    assert feats(FULL, at(414, 1))["insulin_peak_min"] == 55.0
    f = feats(FULL, at(500, 5))  # bolus z `icfg` nowszy niż konfiguracja i profil
    assert f["insulin_peak_min"] == 45.0 and f["insulin_dia_min"] == pytest.approx(360.0)
    later = feats(FULL, at(510, 5))  # nowsza konfiguracja wraca do Ultra-Rapid, DIA dalej z `icfg`
    assert later["insulin_peak_min"] == 55.0 and later["insulin_dia_min"] == pytest.approx(360.0)


def test_bolus_and_carb_windows():
    f = feats(FULL, at(10, 50))  # 50 min po posiłku z i = 10: węglowodany wpisane po 40 min, bolus od razu
    assert f["carbs_60m"] == 40.0 and f["carbs_30m"] == 0.0 and f["bolus_normal_60m"] == 3.0 and f["bolus_normal_30m"] == 0.0
    assert f["smb_60m"] == pytest.approx(0.8)  # SMB co 15 min: i = 9, 12, 15, 18 w ostatniej godzinie
    assert feats(FULL, at(10, 30))["carbs_120m"] == 0.0  # 30 min po posiłku węglowodany jeszcze niewpisane


def test_b3_uls_minutes_to_55():
    assert b3_uls_min_to_55(85.0, -2.0) == pytest.approx(15.0)
    assert b3_uls_min_to_55(50.0, 1.0) == 0.0 and b3_uls_min_to_55(120.0, 0.5) == 60.0 and b3_uls_min_to_55(300.0, -1.0) == 60.0
    assert np.isnan(b3_uls_min_to_55(np.nan, -1.0)) and np.isnan(b3_uls_min_to_55(100.0, np.nan))


def test_b5_pred_min30_matches_stage2_definition():
    now = at(320)
    rec = FULL.loop_view.at(now)
    cv = FULL.cgm_view
    j = last_known(cv.t, cv.known, int(rec["sug_ts"]), now)
    want = bl.b5_horizon_min({c: rec.get(f"curve_{c}") for c in ("iob", "cob", "uam")}, int(rec["sug_ts"]), int(cv.t[j]), now,
                             float(cv.v[j]) - float(rec["bg"]))  # fmt: skip
    assert feats(FULL, now)["b5_pred_min30"] == pytest.approx(want) and want < feats(FULL, now)["cgm"]


def test_feature_matrix_never_contains_labels_or_split_columns():
    assert not [k for k in MODEL_FEATURES if is_excluded(k)] and set(EXTRA_KEYS) <= set(MODEL_FEATURES)
    assert len(set(MODEL_FEATURES)) == len(MODEL_FEATURES)
    g = np.arange(T0 + 12 * HOUR, T0 + 20 * HOUR, 300_000, dtype="int64")
    df = features(FULL, g).join(labels(FULL, g))
    df = pd.concat([df, targets(df)], axis=1)
    for c in df.columns:
        if c.startswith(("y_", "z4_", "wynik_nieznany", "wiersz_treningowy")) or c in ("z1", "z1_poziom2", "w_epizodzie", "po_zmianie_rezimu", "sensor", "t"):
            assert is_excluded(c) and c not in MODEL_FEATURES, c
    assert list(feature_matrix(df).columns) == list(MODEL_FEATURES)
    with pytest.raises(ValueError):
        feature_matrix(df, keys=MODEL_FEATURES + ("y_h1",))


# --- okno TCN window_at(t) (TRENING.md 4 i 7 B) ------------------------------------------------------------------------------

def win(prep, t):
    return window_at(t, prep.cgm_view, prep.loop_view, prep.tr_view, SCALE)


def known(doc, coll):
    return doc_known_at(doc, coll, POLICY)


@pytest.mark.parametrize("t", [t for t in TIMES if t >= T0 + 4 * HOUR])
def test_window_ignores_documents_known_after_t(t):
    """Test 1: usunięcie albo zmiana dokumentów z `known_at` > t (także ze zdarzeniem w (t − 4 h, t]) nie zmienia okna."""
    want = win(FULL, t)
    kept = {c: [d for d in docs if (known(d, c) or 0) <= t] for c, docs in DOCS.items()}
    assert np.array_equal(want, win(prepare(kept["entries"], kept["treatments"], kept["devicestatus"], POLICY), t))
    changed = {c: [d if (known(d, c) or 0) <= t else modify(d) for d in docs] for c, docs in DOCS.items()}
    assert np.array_equal(want, win(prepare(changed["entries"], changed["treatments"], changed["devicestatus"], POLICY), t))


@pytest.mark.parametrize("t", [t for t in TIMES if t >= T0 + 4 * HOUR])
def test_window_on_data_truncated_at_t(t):
    """Test 2: okno z danych uciętych w chwili t (po czasie zdarzenia) jest takie samo."""
    cut = {c: [d for d in docs if (event_time_ms(d, c) or 0) <= t] for c, docs in DOCS.items()}
    assert np.array_equal(win(FULL, t), win(prepare(cut["entries"], cut["treatments"], cut["devicestatus"], POLICY), t))


def test_window_production_semantics_and_scaling():
    meal = at(58)  # posiłek z i = 58 (i % 48 == 10): węglowodany wpisane 40 min po fakcie
    before = win(FULL, meal + 30 * MIN_MS)
    assert before.shape == (WINDOW_STEPS, len(WINDOW_CHANNELS)) and before[:, CH["carbs_krok"]].sum() == 0.0
    after = win(FULL, meal + 60 * MIN_MS)
    step = WINDOW_STEPS - 1 - 12  # krok kończący się w chwili posiłku: 60 min przed końcem okna
    assert after[step, CH["carbs_krok"]] == pytest.approx(40 / 20) and after[:, CH["carbs_krok"]].sum() == pytest.approx(2.0)
    f = feats(FULL, meal + 60 * MIN_MS)
    assert after[-1, CH["cgm"]] == pytest.approx((f["cgm"] - 140) / 50, abs=1e-6) and after[-1, CH["brak_cgm"]] == 0.0
    assert after[-1, CH["iob"]] == pytest.approx((f["iob"] - 0) / 3, abs=1e-6)
    backfill = win(FULL, at(205))  # zaległe odczyty (od i = 200) dotrą 2 h później: odczyt z i = 199 świeży jeszcze 10 min
    assert backfill[-4:, CH["brak_cgm"]].all() and (backfill[-4:, CH["cgm"]] == 0).all() and backfill[-5, CH["brak_cgm"]] == 0.0
    zero = win(FULL, at(168, 10))
    assert zero[-1, CH["basal_rel"]] == pytest.approx((0.0 - 1) / 1) and zero[-1, CH["brak_wpisow"]] == 0.0
