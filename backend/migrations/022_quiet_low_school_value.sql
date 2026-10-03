-- Powiadomienia: zwykły „niski cukier” przebija godziny ciszy jak bardzo niski cukier i brak danych, chyba że rodzic
-- wyciszy go w nocy (quiet_mute_low). Dotąd godziny ciszy wyciszały niski zawsze; nikt nie miał jeszcze tej opcji,
-- więc wszystkie istniejące osoby dostają „nie wyciszaj” – niski cukier w nocy znowu dochodzi (zmiana zachowania).
ALTER TABLE alert_settings ADD COLUMN IF NOT EXISTS quiet_mute_low boolean NOT NULL DEFAULT false;

-- Pakiet szkolny: rodzic wybiera, czy nauczycielka widzi liczbę (wartość i zmianę w 5 min), czy tylko stan ze strzałką
-- trendu. Przy show_value = false widok nauczycielki (GET /v1/school/:token) w ogóle nie wysyła wartości. Domyślnie jak dotąd.
ALTER TABLE school_cards ADD COLUMN IF NOT EXISTS show_value boolean NOT NULL DEFAULT true;
