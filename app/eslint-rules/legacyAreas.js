/**
 * Where an i18n rule does not apply yet: rule name (without the `i18n/` prefix) → globs relative to app/, e.g. `{ 'no-raw-intl': ['src/features/admin/**'] }`.
 * eslint.config.js turns every entry into one config object for that rule, whose `ignores` are the permanent exclusions (tests, mocks, src/lib/locale/**)
 * plus these globs. An area leaves its list when its violations are gone, and the lists end empty.
 * A list of areas instead of per-file suppression counters, because counters in one committed file clash in every parallel branch.
 *
 * @type {Record<string, string[]>}
 */
export const LEGACY_AREAS = {};
