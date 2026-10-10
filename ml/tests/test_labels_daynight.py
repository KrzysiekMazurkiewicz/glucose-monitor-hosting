"""Dzień i noc według lokalnego czasu początku epizodu (noc 22:00–07:00), także w dniu zmiany czasu."""

import datetime as dt

import numpy as np

from ghml.labels import LEVEL1, episodes_frame, find_episodes
from ghml.normalize import MIN_MS, TZ


def episode_at(local: dt.datetime):
    start = int(local.replace(tzinfo=TZ).timestamp() * 1000)
    t = np.array([start + i * 5 * MIN_MS for i in range(8)], dtype="int64")
    v = np.array([60, 60, 60, 60, 90, 95, 100, 100], dtype=float)
    return episodes_frame(find_episodes(t, v, threshold=LEVEL1), level=1)


def test_night_window_edges():
    assert not episode_at(dt.datetime(2025, 6, 2, 21, 55))["night"].iloc[0]
    assert episode_at(dt.datetime(2025, 6, 2, 22, 0))["night"].iloc[0]
    assert episode_at(dt.datetime(2025, 6, 3, 6, 55))["night"].iloc[0]
    assert not episode_at(dt.datetime(2025, 6, 3, 7, 0))["night"].iloc[0]


def test_local_time_across_dst_change():
    # 30.03.2025 w Polsce zegar przeskakuje z 02:00 na 03:00; 06:30 czasu lokalnego to 04:30 UTC
    df = episode_at(dt.datetime(2025, 3, 30, 6, 30))
    assert df["night"].iloc[0] and df["month"].iloc[0] == "2025-03"
    utc = dt.datetime.fromtimestamp(df["start_ms"].iloc[0] / 1000, dt.timezone.utc)
    assert (utc.hour, utc.minute) == (4, 30)


def test_month_follows_local_time():
    # 31.12, 23:30 czasu lokalnego to jeszcze grudzień, choć w UTC 22:30
    assert episode_at(dt.datetime(2025, 12, 31, 23, 30))["month"].iloc[0] == "2025-12"
    # 1.01, 00:30 czasu lokalnego to już styczeń, choć w UTC jeszcze 31.12
    assert episode_at(dt.datetime(2026, 1, 1, 0, 30))["month"].iloc[0] == "2026-01"


def test_empty_frame_has_columns():
    df = episodes_frame([], level=2)
    assert list(df.columns) == ["level", "start_ms", "end_ms", "censored", "duration_min", "n_below", "month", "night"]
