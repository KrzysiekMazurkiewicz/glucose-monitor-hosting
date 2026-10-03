-- Cennik z panelu admina i kody promocyjne.
-- plans.edited_at: cenę zmienił admin – seed (npm run seed) już jej nie nadpisuje.
ALTER TABLE plans ADD COLUMN IF NOT EXISTS edited_at timestamptz;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS edited_by uuid;

-- kwoty, które przyjmujemy dla subskrypcji (poza aktualną ceną planu): cena z chwili zakupu (odnowienia cykliczne
-- po zmianie cennika) i kwota otwartej płatności (rabat, cena sprzed zmiany) – inaczej wpłata trafia do ręcznej weryfikacji
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS locked_price_minor integer;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS expected_amount_minor integer;

CREATE TABLE IF NOT EXISTS promo_codes (
  code              text PRIMARY KEY CHECK (code ~ '^[A-Z0-9_-]{3,32}$'),
  percent_off       integer CHECK (percent_off BETWEEN 1 AND 90),
  amount_off_minor  integer CHECK (amount_off_minor > 0),
  currency          text CHECK (currency ~ '^[A-Z]{3}$'),
  plan_ids          text[],                          -- NULL = każdy płatny plan
  max_redemptions   integer CHECK (max_redemptions > 0),
  redemptions       integer NOT NULL DEFAULT 0,      -- opłacone użycia
  valid_until       timestamptz,
  active            boolean NOT NULL DEFAULT true,
  note              text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  CHECK ((percent_off IS NULL) <> (amount_off_minor IS NULL)),
  CHECK (amount_off_minor IS NULL OR currency IS NOT NULL)
);

-- użycie kodu przez konto (raz na konto): `pending` przy otwarciu płatności, `used` po wpłacie
CREATE TABLE IF NOT EXISTS promo_redemptions (
  id               bigserial PRIMARY KEY,
  code             text NOT NULL REFERENCES promo_codes(code),
  account_id       uuid NOT NULL REFERENCES accounts(id),
  subscription_id  uuid NOT NULL REFERENCES subscriptions(id),
  discount_minor   integer NOT NULL,
  currency         text NOT NULL,
  status           text NOT NULL CHECK (status IN ('pending', 'used')),
  created_at       timestamptz NOT NULL,
  used_at          timestamptz,
  UNIQUE (code, account_id)
);
