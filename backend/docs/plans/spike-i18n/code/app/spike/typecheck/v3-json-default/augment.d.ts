import 'i18next';
import type flat from '../flat.json';
declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation';
    resources: { translation: typeof flat };
  }
}
