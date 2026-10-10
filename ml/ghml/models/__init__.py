"""Modele (ml/PLAN.md 5 i 6).

PyTorch i LightGBM nie mogą działać w jednym procesie: każdy ma własny `libomp.dylib` i na macOS proces pada albo się
zawiesza, zależnie od kolejności ładowania (sprawdzone 10.10.2026). Dlatego tor 1 nie importuje torcha, a TCN uczy się
w osobnym procesie (tcn_run.py), który nie ładuje LightGBM.
"""
