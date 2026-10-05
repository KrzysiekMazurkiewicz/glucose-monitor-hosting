import { ListChecks } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useLive } from '@/components/Live';
import { cn } from '@/lib/utils';
import { firstStepsNavText } from '../firstStepsNavText';
import { useOnboarding } from './useOnboarding';

/**
 * "Pokaż pierwsze kroki": the way back to the list after it was hidden (or after it left the menu 3 days after "all done").
 * Shown only while the list is hidden. It restores the list (PUT dismissed=false, so the 3 days count from scratch) and opens it.
 * `nav` sits in the Help section of the account menu, `inline` is the quiet link at the bottom of the Start screen.
 */
export function ShowFirstStepsLink({ variant }: { variant: 'nav' | 'inline' }) {
  const { i18n } = useTranslation();
  const F = firstStepsNavText(i18n.language);
  const ob = useOnboarding();
  const nav = useNavigate();
  const { toast } = useLive();
  if (!ob.state || ob.state.visible) return null;

  async function show() {
    const next = await ob.update({ dismissed: false });
    if (!next) return;
    toast(F.shownToast);
    nav('/dashboard/steps');
  }
  return (
    <button
      type="button"
      onClick={() => void show()}
      disabled={ob.busy}
      data-testid={`first-steps-show-${variant}`}
      className={cn(
        'inline-flex items-center gap-2 text-left disabled:opacity-60',
        variant === 'nav'
          ? 'min-h-[44px] w-full rounded-[9px] px-3 py-2 text-[0.875rem] font-medium text-muted hover:bg-surface2 hover:text-foreground'
          : 'min-h-[44px] self-start rounded-[9px] px-1 text-[0.875rem] font-semibold text-primary hover:underline',
      )}
    >
      <ListChecks aria-hidden="true" className="h-4 w-4 shrink-0" />
      {F.showLink}
    </button>
  );
}
