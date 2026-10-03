-- Buildy APK: diagnostyka błędu tylko dla admina (konsola › Buildy APK › szczegóły błędu).
-- detail = techniczny powód z dispatchera (np. „host exit 1”, „build timeout”), host_tail = do 60 ostatnich linii build.log
-- hosta (te same maskowania co w dzienniku klienta: hasła klucza i ścieżki hosta). Klient widzi dalej tylko swój dziennik.
ALTER TABLE aaps_builds ADD COLUMN IF NOT EXISTS admin_diag jsonb;
