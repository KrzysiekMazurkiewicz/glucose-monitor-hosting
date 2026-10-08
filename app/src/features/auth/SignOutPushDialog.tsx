import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';

/** the answer to the push question of a sign-out: keep the alarms on this device or turn them off here */
export type PushOnSignOut = 'keep' | 'off';

/**
 * Sign-out on a browser that gets the account's push alarms (AUD-026). "Keep" is the default (first, so it gets the focus and Enter): a parent's own phone keeps
 * the night alarms after signing out. "Turn off" is for someone else's or a shared computer. Closing the dialog (Esc, ×, outside) answers `null`: no sign-out.
 */
export function SignOutPushDialog({ onChoice }: { onChoice: (choice: PushOnSignOut | null) => void }) {
  const { t } = useTranslation();
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onChoice(null); }}>
      <DialogContent title={t('signout_push_h')} description={t('signout_push_p')} data-testid="signout-push-dialog">
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button onClick={() => onChoice('keep')} data-testid="signout-push-keep">{t('signout_push_keep')}</Button>
          <Button variant="secondary" onClick={() => onChoice('off')} data-testid="signout-push-off">{t('signout_push_off')}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
