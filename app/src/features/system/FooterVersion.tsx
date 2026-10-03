import { useTranslation } from 'react-i18next';
import { useSystemVersion } from './useSystemVersion';

/** Quiet `v{version}` under the site footer. Nothing while loading or when the version call fails. */
export function FooterVersion() {
  const { t } = useTranslation();
  const q = useSystemVersion();
  if (!q.data) return null;
  return (
    <span className="mt-1 block text-[0.75rem] leading-snug text-muted" data-testid="site-version">
      <span className="sr-only">{t('version_name', { version: q.data.version })}</span>
      <span aria-hidden="true">v{q.data.version}</span>
    </span>
  );
}
