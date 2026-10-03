-- Pakiet szkolny (Opieka › Pakiet szkolny): karta dziecka wypełniona przez rodzica i link dla nauczycielki bez logowania.
-- Link pokazuje tylko stan „w porządku / niski / wysoki / brak danych”, aktualną wartość i instrukcję rodzica – bez wykresów.
-- Token: 24 losowe bajty (base64url); nowy link unieważnia stary, wyłączenie = token NULL.
CREATE TABLE IF NOT EXISTS school_cards (
  instance_id     uuid PRIMARY KEY REFERENCES instances(id) ON DELETE CASCADE,
  child_name      text NOT NULL DEFAULT '',
  class_name      text NOT NULL DEFAULT '',
  condition       text NOT NULL DEFAULT '',             -- np. „cukrzyca typu 1 · pompa insulinowa”
  low_text        text NOT NULL DEFAULT '',             -- co zrobić przy niskim cukrze (słowa rodzica)
  high_text       text NOT NULL DEFAULT '',             -- co zrobić przy wysokim
  glucagon        text NOT NULL DEFAULT '',             -- gdzie jest glukagon
  contacts        jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{ name, phone }]
  low_threshold   smallint NOT NULL DEFAULT 70 CHECK (low_threshold BETWEEN 55 AND 100),
  high_threshold  smallint NOT NULL DEFAULT 250 CHECK (high_threshold BETWEEN 140 AND 400),
  token           text UNIQUE,
  token_at        timestamptz,
  viewed_at       timestamptz,                          -- ostatnie otwarcie linku (rodzic widzi, że działa)
  updated_at      timestamptz NOT NULL DEFAULT now()
);
