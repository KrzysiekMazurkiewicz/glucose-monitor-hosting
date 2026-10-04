/* GlucoHost prototype – konfiguracja. Nazwa robocza i domena zmieniane TYLKO tutaj. */
window.GH = window.GH || {};
GH.cfg = {
  brand: 'GlucoHost',          // NAZWA ROBOCZA – podmień tutaj (używana w {brand} w tłumaczeniach)
  brandDraft: true,            // pokazuje pasek "nazwa robocza"
  domain: 'example.test', // domena podglądu: <subdomena>.<domain>; istniejąca instancja bierze adres z API
  supportEmail: 'support@glucarehub.com', // skrzynka support; to samo co CONTACT_EMAILS.support w app/src/config.ts (prototyp ładuje ten plik)
  currencies: ['EUR', 'PLN', 'USD'],
  /* ceny: [waluta][plan][okres]; trial = 0 */
  prices: {
    EUR: { trial: { m: 0, y: 0 }, standard: { m: 3.49, y: 34.9 }, plus: { m: 5.99, y: 59.9 } },
    PLN: { trial: { m: 0, y: 0 }, standard: { m: 14.99, y: 149 }, plus: { m: 24.99, y: 249 } },
    USD: { trial: { m: 0, y: 0 }, standard: { m: 3.99, y: 39 }, plus: { m: 6.99, y: 69 } }
  },
  trialDays: 14,
  /* limit miejsc (beta): total = limit instancji, taken = zajęte, waitlist = osoby na liście */
  capacity: { total: 100, taken: 83, waitlist: 14 },
  statusHost: 'status',
  plans: {
    trial: { feat: ['f_inst1', 'f_gb1', 'f_bk7', 'f_ssl', 'f_alerts', 'f_sources', 'f_support_c'] },
    standard: { feat: ['f_inst1', 'f_gb5', 'f_bk30', 'f_ssl', 'f_alerts', 'f_sources', 'f_export', 'f_support_e'], popular: true },
    plus: { feat: ['f_inst3', 'f_gb20', 'f_bk90', 'f_ssl', 'f_followers', 'f_domain', 'f_reports', 'f_support_p'] }
  },
  langs: [
    { code: 'en', label: 'English', locale: 'en-GB' },
    { code: 'pl', label: 'Polski', locale: 'pl-PL' },
    { code: 'de', label: 'Deutsch', locale: 'de-DE' },
    { code: 'es', label: 'Español', soon: true },
    { code: 'fr', label: 'Français', soon: true },
    { code: 'nl', label: 'Nederlands', soon: true }
  ]
};
GH.dict = {};
