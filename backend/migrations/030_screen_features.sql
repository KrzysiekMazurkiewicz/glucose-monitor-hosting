-- Ekrany menu konta jako funkcje planu (`screen_<ekran>`): panel admina ustawia, które ekrany wchodzą do którego planu,
-- a menu aplikacji i cennik czytają to z katalogu (GET /v1/plans, uprawnienia subskrypcji). AAPS zostaje pod `aaps_build`;
-- Start, Osoby i Plan i faktury są zawsze (bez klucza).
--
-- Wprowadzenie jest NEUTRALNE dla klientów: każdy plan dostaje wszystkie ekrany, a każda istniejąca subskrypcja wszystkie te
-- uprawnienia (source 'plan'), więc nikomu nic nie znika. Dopiero późniejsza edycja w panelu coś odbiera, z ochroną kupionych
-- planów (retained albo koniec opłaconego okresu).
-- Idempotentne: blok wykonuje się tylko przy pierwszym wprowadzeniu. Drugie uruchomienie nie przywraca tego, co panel usunął.

DO $$
DECLARE
  first_time boolean := NOT EXISTS (SELECT 1 FROM features WHERE key = 'screen_today');
BEGIN
  INSERT INTO features (key, label_pl, label_en) VALUES
    ('screen_today', 'Dziś', 'Today'),
    ('screen_journal', 'Dziennik', 'Logbook'),
    ('screen_reports', 'Raporty', 'Reports'),
    ('screen_meals', 'Karty posiłków', 'Meal cards'),
    ('screen_alerts', 'Powiadomienia', 'Notifications'),
    ('screen_shifts', 'Dyżury', 'On-call'),
    ('screen_share', 'Udostępnianie', 'Sharing'),
    ('screen_school', 'Pakiet szkolny', 'School pack'),
    ('screen_ice', 'Karta ICE', 'ICE card'),
    ('screen_therapy', 'Terapia', 'Therapy'),
    ('screen_meds', 'Leki i pomiary', 'Medication & readings'),
    ('screen_modes', 'Tryby', 'Modes'),
    ('screen_sources', 'Źródła danych', 'Data sources'),
    ('screen_gear', 'Sprzęt i zapasy', 'Devices & supplies'),
    ('screen_integrations', 'Integracje', 'Integrations')
  ON CONFLICT (key) DO NOTHING;

  IF first_time THEN
    INSERT INTO plan_features (plan_id, feature_key)
    SELECT p.id, f.key FROM plans p CROSS JOIN features f
     WHERE f.key LIKE 'screen\_%' ESCAPE '\'
    ON CONFLICT DO NOTHING;

    INSERT INTO subscription_entitlements (subscription_id, feature_key, source, created_at)
    SELECT s.id, pf.feature_key, 'plan', now()
      FROM subscriptions s
      JOIN plan_features pf ON pf.plan_id = s.plan_id
     WHERE pf.feature_key LIKE 'screen\_%' ESCAPE '\'
       AND s.status <> 'deleted'
    ON CONFLICT (subscription_id, feature_key) DO NOTHING;

    -- Snapshot zestawu funkcji z chwili zakupu: ekrany były wtedy dostępne dla wszystkich, więc dochodzą do snapshotu.
    UPDATE subscriptions s SET locked_feature_keys = (
      SELECT array_agg(DISTINCT k ORDER BY k)
        FROM unnest(s.locked_feature_keys || ARRAY(SELECT key FROM features WHERE key LIKE 'screen\_%' ESCAPE '\')) AS k
    )
    WHERE s.locked_feature_keys IS NOT NULL AND s.status <> 'deleted';
  END IF;
END $$;
