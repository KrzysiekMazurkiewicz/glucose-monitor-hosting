-- Karta ICE (Opieka › Karta ICE): karta na wypadek, gdy osoba nie może sama powiedzieć, co jej pomaga, plus link awaryjny tylko do odczytu.
-- Jedna karta na osobę (instancję), kasowana razem z instancją. Pola zdrowotne to dane z art. 9 RODO: kasuje je purge osoby (orchestrator/purge.ts).
-- Link: token 24 losowe bajty (base64url), w bazie SHA-256 (wyszukiwanie) i szyfrogram SecretBox (właściciel może go znów pokazać i wydrukować kod QR),
-- nigdy jawny token. Nowy link unieważnia stary, wyłączenie zeruje kolumny tokenu. Link NIE wygasa sam: karta ma działać także po latach na wydruku;
-- wyłącza go właściciel albo usunięcie danych osoby. Bez adresów IP i user-agentów: tylko licznik i czas ostatniego otwarcia.
-- Widok publiczny pokazuje wyłącznie grupy pól oznaczone w `public_fields` (domyślnie: imię, typ cukrzycy, co pomaga, sprzęt, alergie, leki, kontakty;
-- domyślnie ukryte: data urodzenia, lekarz, uwagi).
-- Idempotentne: IF NOT EXISTS, nic nie zmienia w istniejących wierszach.
CREATE TABLE IF NOT EXISTS ice_cards (
  instance_id      uuid PRIMARY KEY REFERENCES instances(id) ON DELETE CASCADE,
  full_name        text NOT NULL DEFAULT '' CHECK (char_length(full_name) <= 80),
  birth_date       date,
  diabetes_type    text NOT NULL DEFAULT 'unspecified' CHECK (diabetes_type IN ('type1', 'type2', 'other', 'unspecified')),
  helps_text       text NOT NULL DEFAULT '' CHECK (char_length(helps_text) <= 1000),   -- co pomaga (np. przy niskim cukrze, gdzie jest glukagon)
  equipment        text NOT NULL DEFAULT '' CHECK (char_length(equipment) <= 300),     -- pompa, CGM
  allergies        text NOT NULL DEFAULT '' CHECK (char_length(allergies) <= 300),
  medications      text NOT NULL DEFAULT '' CHECK (char_length(medications) <= 500),   -- ważne leki, zwykły tekst
  doctor_name      text NOT NULL DEFAULT '' CHECK (char_length(doctor_name) <= 80),
  doctor_phone     text NOT NULL DEFAULT '' CHECK (char_length(doctor_phone) <= 20),   -- znormalizowany (cyfry, opcjonalny +)
  contacts         jsonb NOT NULL DEFAULT '[]'::jsonb
                   CHECK (jsonb_typeof(contacts) = 'array' AND jsonb_array_length(contacts) <= 5), -- [{ name, relation, phone }]
  notes            text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 500),
  lang             text NOT NULL DEFAULT 'pl' CHECK (lang IN ('pl', 'en')),            -- język karty w widoku publicznym
  public_fields    jsonb NOT NULL DEFAULT '{"name": true, "birthDate": false, "diabetesType": true, "helps": true, "equipment": true, "allergies": true, "medications": true, "doctor": false, "contacts": true, "notes": false}'::jsonb
                   CHECK (jsonb_typeof(public_fields) = 'object'),
  token_hash       text UNIQUE,
  token_enc        text,
  link_created_at  timestamptz,
  last_viewed_at   timestamptz,
  view_count       integer NOT NULL DEFAULT 0 CHECK (view_count >= 0),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ice_cards_token_pair CHECK ((token_hash IS NULL) = (token_enc IS NULL))
);

-- down:
-- DROP TABLE IF EXISTS ice_cards;
