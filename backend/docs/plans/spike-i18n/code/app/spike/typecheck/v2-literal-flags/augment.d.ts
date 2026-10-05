import 'i18next';
declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation';
    keySeparator: false;
    nsSeparator: false;
    parseInterpolation: false;
    resources: { translation: {
      'account.alerts.rule.low.title': 'Low glucose';
      'account.days': '{count, plural, one {# day} other {# days}}';
      'rows': '{count, plural, one {{count} row} other {{count} rows}}';
      'greeting': 'Hi {name}, {n, plural, one {# alert} other {# alerts}}';
      'legal.contact': 'Write to <mail>support@glucarehub.com</mail>';
    } };
  }
}
