-- 041_locale_model.sql
-- Locale model (internationalization, IB2): the language and the formats a person reads their messages in, on the account and on whoever
-- receives them (a recipient of alarms), plus the language of the pages a link opens.
-- Same ADD only: every column is NULL or has a default that keeps today's behaviour, nothing is moved, rewritten or dropped.
-- A locale is a tag `language` or `language-REGION` (`pl`, `en-US`) and, next to it, the overrides a person chose: 12/24 h, the decimal sign and the
-- first day of the week, as jsonb with only the keys that were chosen ({"hourCycle":"h12","decimal":"comma","weekStart":7}).
-- NULL on a recipient means "the locale of the account" (language and overrides together; the overrides of the account do not leak into a recipient
-- that has a locale of its own). The migration can run before or after 043_alert_channels: both add alert_recipients.locale with the same definition.

-- 1. Accounts. accounts.locale is there since 001 (en, pl or de, a copy of the language of the browser at sign-up): it stays, and every row keeps
--    source 'default' until somebody chooses on the settings screen ('user'). The form of the tag is checked; the three languages written so far pass.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS locale_format jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS locale_source text NOT NULL DEFAULT 'default';
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_locale_fmt;
ALTER TABLE accounts ADD CONSTRAINT accounts_locale_fmt CHECK (locale ~ '^[a-z]{2,3}(-[A-Z]{2})?$');
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_locale_format_chk;
ALTER TABLE accounts ADD CONSTRAINT accounts_locale_format_chk CHECK (
  jsonb_typeof(locale_format) = 'object'
  AND locale_format - 'hourCycle' - 'decimal' - 'weekStart' = '{}'::jsonb
  AND (locale_format->'hourCycle' IS NULL OR locale_format->'hourCycle' IN ('"h12"'::jsonb, '"h23"'::jsonb))
  AND (locale_format->'decimal' IS NULL OR locale_format->'decimal' IN ('"point"'::jsonb, '"comma"'::jsonb))
  AND (locale_format->'weekStart' IS NULL OR locale_format->'weekStart' IN ('1'::jsonb, '6'::jsonb, '7'::jsonb))
);
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_locale_source_chk;
ALTER TABLE accounts ADD CONSTRAINT accounts_locale_source_chk CHECK (locale_source IN ('default', 'user'));

-- 2. Recipients of alarms. locale NULL = the locale of the account; locale_format only next to a locale; time_zone NULL = the zone of the person.
--    time_zone is checked by the application against the zones Intl knows (the database only bounds the length).
ALTER TABLE alert_recipients ADD COLUMN IF NOT EXISTS locale text;
ALTER TABLE alert_recipients ADD COLUMN IF NOT EXISTS locale_format jsonb;
ALTER TABLE alert_recipients ADD COLUMN IF NOT EXISTS time_zone text;
ALTER TABLE alert_recipients DROP CONSTRAINT IF EXISTS alert_recipients_locale_fmt;
ALTER TABLE alert_recipients ADD CONSTRAINT alert_recipients_locale_fmt CHECK (locale IS NULL OR locale ~ '^[a-z]{2,3}(-[A-Z]{2})?$');
ALTER TABLE alert_recipients DROP CONSTRAINT IF EXISTS alert_recipients_locale_format_chk;
ALTER TABLE alert_recipients ADD CONSTRAINT alert_recipients_locale_format_chk CHECK (
  locale_format IS NULL OR (
    locale IS NOT NULL
    AND jsonb_typeof(locale_format) = 'object'
    AND locale_format - 'hourCycle' - 'decimal' - 'weekStart' = '{}'::jsonb
    AND (locale_format->'hourCycle' IS NULL OR locale_format->'hourCycle' IN ('"h12"'::jsonb, '"h23"'::jsonb))
    AND (locale_format->'decimal' IS NULL OR locale_format->'decimal' IN ('"point"'::jsonb, '"comma"'::jsonb))
    AND (locale_format->'weekStart' IS NULL OR locale_format->'weekStart' IN ('1'::jsonb, '6'::jsonb, '7'::jsonb))
  )
);
ALTER TABLE alert_recipients DROP CONSTRAINT IF EXISTS alert_recipients_time_zone_chk;
ALTER TABLE alert_recipients ADD CONSTRAINT alert_recipients_time_zone_chk CHECK (time_zone IS NULL OR length(time_zone) BETWEEN 1 AND 64);

-- 3. The language of the page a link opens. NULL = the language of the account. A Telegram invitation carries the language of the person it is for.
ALTER TABLE telegram_link_codes ADD COLUMN IF NOT EXISTS locale text;
ALTER TABLE telegram_link_codes DROP CONSTRAINT IF EXISTS telegram_link_codes_locale_fmt;
ALTER TABLE telegram_link_codes ADD CONSTRAINT telegram_link_codes_locale_fmt CHECK (locale IS NULL OR locale ~ '^[a-z]{2,3}(-[A-Z]{2})?$');
ALTER TABLE share_links ADD COLUMN IF NOT EXISTS locale text;
ALTER TABLE share_links DROP CONSTRAINT IF EXISTS share_links_locale_fmt;
ALTER TABLE share_links ADD CONSTRAINT share_links_locale_fmt CHECK (locale IS NULL OR locale ~ '^[a-z]{2,3}(-[A-Z]{2})?$');
ALTER TABLE school_cards ADD COLUMN IF NOT EXISTS locale text;
ALTER TABLE school_cards DROP CONSTRAINT IF EXISTS school_cards_locale_fmt;
ALTER TABLE school_cards ADD CONSTRAINT school_cards_locale_fmt CHECK (locale IS NULL OR locale ~ '^[a-z]{2,3}(-[A-Z]{2})?$');

-- 4. The language of an ICE card: from 'pl' | 'en' to any language code (the form is checked; which ones the application offers is its business).
ALTER TABLE ice_cards DROP CONSTRAINT IF EXISTS ice_cards_lang_check;
ALTER TABLE ice_cards ADD CONSTRAINT ice_cards_lang_check CHECK (lang ~ '^[a-z]{2,3}$');

-- down:
-- ALTER TABLE ice_cards DROP CONSTRAINT IF EXISTS ice_cards_lang_check;
-- UPDATE ice_cards SET lang = 'en' WHERE lang NOT IN ('pl', 'en');   -- the old CHECK allows nothing else: set the card to English first
-- ALTER TABLE ice_cards ADD CONSTRAINT ice_cards_lang_check CHECK (lang IN ('pl', 'en'));
-- ALTER TABLE school_cards DROP CONSTRAINT IF EXISTS school_cards_locale_fmt;
-- ALTER TABLE school_cards DROP COLUMN IF EXISTS locale;
-- ALTER TABLE share_links DROP CONSTRAINT IF EXISTS share_links_locale_fmt;
-- ALTER TABLE share_links DROP COLUMN IF EXISTS locale;
-- ALTER TABLE telegram_link_codes DROP CONSTRAINT IF EXISTS telegram_link_codes_locale_fmt;
-- ALTER TABLE telegram_link_codes DROP COLUMN IF EXISTS locale;
-- ALTER TABLE alert_recipients DROP CONSTRAINT IF EXISTS alert_recipients_time_zone_chk;
-- ALTER TABLE alert_recipients DROP CONSTRAINT IF EXISTS alert_recipients_locale_format_chk;
-- ALTER TABLE alert_recipients DROP CONSTRAINT IF EXISTS alert_recipients_locale_fmt;
-- ALTER TABLE alert_recipients DROP COLUMN IF EXISTS time_zone;
-- ALTER TABLE alert_recipients DROP COLUMN IF EXISTS locale_format;
-- DO $$ BEGIN IF to_regclass('alert_channels') IS NULL THEN ALTER TABLE alert_recipients DROP COLUMN IF EXISTS locale; END IF; END $$;   -- conditional: 043_alert_channels adds the same column and its code uses it, so it stays while 043 is applied
-- ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_locale_source_chk;
-- ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_locale_format_chk;
-- ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_locale_fmt;
-- ALTER TABLE accounts DROP COLUMN IF EXISTS locale_source;
-- ALTER TABLE accounts DROP COLUMN IF EXISTS locale_format;
