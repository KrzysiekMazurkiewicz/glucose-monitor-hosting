"""Podział v4 (PLAN 2.6, TRENING.md 1.1–1.3, 1.10): granica dzienna, poziomy fałdów, potwierdzenie prospektywne,
odcięcie w build.py po czasie zdarzenia. Tylko dane syntetyczne."""

import copy
import datetime as dt

import numpy as np
import pytest

from ghml.asof import grid
from ghml.build import cut_prepared, dev_grid, features, labels, prepare
from ghml.normalize import TZ, event_time_ms
from ghml.splits import Split, day_end_ms, day_start_ms, load_config

from synth_ns import HOUR, POLICY, T0, make_docs

CFG = load_config("osoba-testowa-1")
S = Split.from_config(CFG)
CUT = int(dt.datetime(2026, 10, 9, 23, 59, 59, 999000, tzinfo=TZ).timestamp() * 1000)


def ms(*a):
    return int(dt.datetime(*a, tzinfo=TZ).timestamp() * 1000)


def test_config_v4_keys():
    p = CFG["podzial"]
    assert p["rozwojowe"] == ["2025-08", "2026-10"] and p["rozwojowe_do_dnia"] == "2026-10-09"
    assert p["potwierdzenie"] == {"tryb": "prospektywne", "od_dnia": "2026-10-10"}
    assert p["faldy_strojenia"] == ["2025-12", "2026-04", "2026-06", "2026-09"]
    assert p["faldy_czyste"] == ["2026-03", "2026-05", "2026-07", "2026-08"]
    assert p["faldy_opisowe"] == ["2025-11", "2026-10"]
    sk = CFG["skalowanie_tcn"]
    assert sk == {"cgm": [140, 50], "d5": [0, 5], "iob": [0, 3], "cob": [0, 40], "iob_activity": [0, 0.02],
                  "target_bg": [100, 20], "basal_rel": [1, 1], "smb_krok": [0, 0.5], "carbs_krok": [0, 20]}


def test_config_second_person_v4():
    """osoba-testowa-2 (etap 0): ta sama granica dzienna i potwierdzenie prospektywne, kalendarz fałdów osoba-testowa-1
    plus styczeń i luty 2026, bez fałdów częściowo widzianych."""
    cfg = load_config("osoba-testowa-2")
    s2 = Split.from_config(cfg)
    assert s2.data_end_ms == S.data_end_ms and s2.confirm_from_ms == S.confirm_from_ms
    assert s2.folds_tune == S.folds_tune[:1] + ("2026-01",) + S.folds_tune[1:]
    assert s2.folds_clean == ("2026-02",) + S.folds_clean and s2.folds_descr == S.folds_descr
    assert s2.partially_seen == () and cfg["known_at"]["percentyl"] == 95
    assert cfg["skalowanie_tcn"] == CFG["skalowanie_tcn"]


def test_data_end_is_end_of_day_warsaw():
    assert S.data_end_ms == CUT == day_end_ms("2026-10-09")
    assert S.confirm_from_ms == CUT + 1 == ms(2026, 10, 10)
    assert dt.datetime.fromtimestamp(S.data_end_ms / 1000, TZ).strftime("%Y-%m-%d %H:%M:%S") == "2026-10-09 23:59:59"


def test_day_bounds_across_dst():
    assert day_end_ms("2026-03-29") - day_start_ms("2026-03-29") + 1 == 23 * HOUR  # zmiana na czas letni
    assert day_end_ms("2025-10-26") - day_start_ms("2025-10-26") + 1 == 25 * HOUR  # na zimowy


def test_assign_daily_boundary_by_event_time():
    t = np.array([ms(2025, 7, 31, 23, 55), ms(2025, 8, 1), ms(2026, 10, 9, 23, 55), CUT, CUT + 1, ms(2026, 10, 10, 0, 5), ms(2026, 11, 3)])
    assert S.assign(t).tolist() == ["", "rozwojowe", "rozwojowe", "rozwojowe", "potwierdzenie", "potwierdzenie", "potwierdzenie"]


def test_fold_levels_and_order():
    assert S.folds == ("2025-11", "2025-12", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10")
    assert [S.fold_level(f) for f in ("2025-12", "2026-03", "2025-11", "2026-10")] == ["strojenia", "czyste", "opisowe", "opisowe"]
    assert S.partially_seen == ("2026-08", "2026-09")
    with pytest.raises(KeyError):
        S.fold_level("2026-01")


def test_fold_masks_gap_and_cut():
    g = grid(ms(2025, 8, 6), ms(2026, 10, 12))  # siatka sięga za granicę: maski muszą ją odciąć
    masks = {f: (tr, ev) for f, tr, ev in S.fold_masks(g)}
    assert len(masks) == 10
    for f, (tr, ev) in masks.items():
        start = int(dt.datetime(int(f[:4]), int(f[5:]), 1, tzinfo=TZ).timestamp() * 1000)
        assert g[tr].max() < start - 86_400_000  # przerwa 1 dzień
        assert not (tr & ev).any()
        assert g[ev].max() <= CUT and g[tr].max() <= CUT
    tr, ev = masks["2026-10"]
    assert g[ev].min() == ms(2026, 10, 1) and g[ev].max() == ms(2026, 10, 9, 23, 55)
    # żaden fałd nie ocenia ani nie uczy na potwierdzeniu
    conf = S.assign(g) == "potwierdzenie"
    assert conf.any() and not any(((tr | ev) & conf).any() for tr, ev in masks.values())


def test_inner_validation_21_days_with_gaps():
    g = grid(ms(2025, 8, 6), ms(2026, 4, 30, 23, 55))
    days = {dt.datetime.fromtimestamp(x / 1000, TZ).date() for x in g if not (ms(2026, 1, 4) <= x < ms(2026, 3, 13))}
    tr, val = S.inner_validation_masks(g, "2026-04", days)
    vdays = sorted({dt.datetime.fromtimestamp(x / 1000, TZ).date() for x in g[val]})
    assert len(vdays) == 21 and vdays[-1] == dt.date(2026, 3, 30)  # 31.03 to przerwa przed fałdem
    assert g[tr].max() < day_start_ms(vdays[0]) - 86_400_000 + 1  # 1 dzień przerwy przed walidacją
    assert not (tr & val).any()
    # przy przerwie w danych walidacja przeskakuje dni bez danych
    tr, val = S.inner_validation_masks(g, "2026-03", days)
    vdays = sorted({dt.datetime.fromtimestamp(x / 1000, TZ).date() for x in g[val]})
    assert len(vdays) == 21 and vdays[-1] == dt.date(2026, 1, 3)


@pytest.mark.parametrize("bad", [
    {"faldy_czyste": ["2026-03", "2025-12"]},  # ten sam miesiąc na dwóch poziomach
    {"faldy_opisowe": ["2025-11", "2026-11"]},  # fałd poza rozwojowymi
    {"potwierdzenie": {"tryb": "prospektywne", "od_dnia": "2026-10-11"}},  # luka między częściami
    {"potwierdzenie": {"tryb": "prospektywne", "od_dnia": "2026-10-09"}},  # nakładanie
    {"potwierdzenie": ["2026-05", "2026-10"]},  # stary format v3
    {"rozwojowe_do_dnia": "2026-09-30"},  # granica poza ostatnim miesiącem
])
def test_invalid_configs_rejected(bad):
    cfg = copy.deepcopy(CFG)
    cfg["podzial"].update(bad)
    with pytest.raises(ValueError):
        Split.from_config(cfg)


# --- build.py: koniec siatki i data_end_ms na syntetycznym Nightscoucie ---

DOCS = make_docs()
FULL = prepare(DOCS["entries"], DOCS["treatments"], DOCS["devicestatus"], POLICY)
SYN_CUT = T0 + 30 * HOUR - 1  # granica w środku syntetycznych danych
SYN = Split(dev=("2026-02", "2026-02"), folds_tune=(), folds_clean=("2026-02",), dev_to_day="2026-02-11", confirm_from_day="2026-02-12")


def test_synthetic_split_end():
    assert SYN.data_end_ms == day_end_ms("2026-02-11")


def test_cut_prepared_drops_events_after_cut():
    cut = cut_prepared(FULL, SYN_CUT)
    for name in ("cgm", "tr", "loop"):
        df = getattr(cut, name)
        assert len(df) and df["t"].max() <= SYN_CUT and len(df) < len(getattr(FULL, name))


def test_dev_grid_ends_at_data_end():
    cut = cut_prepared(FULL, SYN.data_end_ms)
    g = dev_grid(cut, SYN)
    assert g.max() <= SYN.data_end_ms and g.max() > SYN.data_end_ms - 5 * 60_000
    assert g.min() >= SYN.dev_start_ms


def test_cut_equals_physically_truncated_raw():
    """Odcięcie w kodzie = surowe dokumenty bez zdarzeń po granicy (bez modyfikacji plików): cechy i etykiety identyczne."""
    trunc = {}
    for c in ("entries", "treatments", "devicestatus"):
        trunc[c] = [d for d in DOCS[c] if (e := event_time_ms(d, c)) is None or e <= SYN_CUT]
    a = cut_prepared(FULL, SYN_CUT)
    b = prepare(trunc["entries"], trunc["treatments"], trunc["devicestatus"], POLICY)
    g = grid(T0, SYN_CUT)
    fa, fb = features(a, g), features(b, g)
    assert fa.equals(fb)
    la, lb = labels(a, g, data_end_ms=SYN_CUT), labels(b, g, data_end_ms=SYN_CUT)
    assert la.equals(lb)
    assert la["wynik_nieznany"].iloc[-1]  # ostatnie 30 min przed granicą: wynik nieznany, nie podglądamy za granicę


def test_features_before_cut_ignore_data_after_cut():
    """Dodanie dokumentów po granicy nie zmienia cech ani etykiet zbioru rozwojowego."""
    a = cut_prepared(FULL, SYN_CUT)
    g = grid(T0, SYN_CUT)
    full_feats = features(FULL, g)
    assert features(a, g).equals(full_feats)
    assert labels(a, g, data_end_ms=SYN_CUT).equals(labels(FULL, g, data_end_ms=SYN_CUT))
