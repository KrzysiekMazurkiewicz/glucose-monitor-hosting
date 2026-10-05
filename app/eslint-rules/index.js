/**
 * Local ESLint plugin for the i18n rules, to be registered as `i18n`. One rule = one file in this directory + its test + one import line here.
 * They are rules of their own, not `no-restricted-*` ones: two of those with the same name override each other instead of adding up.
 * Not wired into eslint.config.js yet: the first rule brings the wiring, and legacyAreas.js says where each rule does not apply.
 */
export default {
  meta: { name: 'glucarehub-i18n' },
  rules: {},
};
