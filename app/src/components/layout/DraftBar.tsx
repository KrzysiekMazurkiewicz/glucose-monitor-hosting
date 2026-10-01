import { useTranslation } from 'react-i18next';
import { config } from '@/config';
import { useApiMode } from '@/api/context';

export function DraftBar() {
  const { t } = useTranslation();
  const mode = useApiMode();
  return (
    <div className="border-b border-border bg-warn-bg px-3 py-1.5 text-center text-[0.85rem] text-warn">
      {config.brandIsDraft ? <span>{t('draft_note', { brand: config.brand })}</span> : null}
      {mode === 'mock' ? <span className="ml-2 font-semibold">{t('mock_bar')}</span> : null}
    </div>
  );
}
