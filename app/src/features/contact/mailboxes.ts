import type { TFunction } from 'i18next';
import { config, type ContactMailboxId } from '@/config';

export interface ContactMailboxView {
  id: ContactMailboxId;
  title: string;
  body: string;
  email: string;
}

/** The five public inboxes, in display order. Copy is translated; addresses come from config. */
export function contactMailboxes(t: TFunction): ContactMailboxView[] {
  return [
    { id: 'support', title: t('contact_support_h'), body: t('contact_support_p'), email: config.contactEmails.support },
    { id: 'hello', title: t('contact_hello_h'), body: t('contact_hello_p'), email: config.contactEmails.hello },
    { id: 'billing', title: t('contact_billing_h'), body: t('contact_billing_p'), email: config.contactEmails.billing },
    { id: 'privacy', title: t('contact_privacy_h'), body: t('contact_privacy_p'), email: config.contactEmails.privacy },
    { id: 'security', title: t('contact_security_h'), body: t('contact_security_p'), email: config.contactEmails.security },
  ];
}
