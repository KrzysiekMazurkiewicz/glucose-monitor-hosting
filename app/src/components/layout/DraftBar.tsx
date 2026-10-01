import { useTranslation } from 'react-i18next';
import { config } from '@/config';
import { useApiMode } from '@/api/context';

export function DraftBar() {
  const { t } = useTranslation();
  const mode = useApiMode();
  const draft = config.brandIsDraft;
  const mock = mode === 'mock'; // only when the in-memory mock API is really what the page talks to
  if (!draft && !mock) return null;
  return (
    <div data-testid="draft-bar" className="border-b border-border bg-warn-bg px-3 py-1.5 text-center text-[0.85rem] text-warn">
      {draft ? <span data-testid="draft-note">{t('draft_note', { brand: config.brand })}</span> : null}
      {mock ? <span data-testid="mock-note" className={draft ? 'ml-2 font-semibold' : 'font-semibold'}>{t('mock_bar')}</span> : null}
    </div>
  );
}
