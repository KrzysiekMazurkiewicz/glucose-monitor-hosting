-- Starsze telefony budują przypiętą wersję AAPS (release notes: 11 → 3.3.2.1, 9–10 → 3.2.0.4, 8 → 2.8.2.1, 7 → 2.6.2).
-- '10-11' zostaje w CHECK, żeby istniejące wiersze nie wypadły; nowe zlecenia go nie przyjmują.
ALTER TABLE aaps_builds DROP CONSTRAINT aaps_builds_android_check;
ALTER TABLE aaps_builds ADD CONSTRAINT aaps_builds_android_check
  CHECK (android IN ('12+', '11', '9-10', '8', '7', '10-11', 'unknown'));
