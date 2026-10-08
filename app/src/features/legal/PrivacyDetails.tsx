import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { EmailAddress } from '@/components/EmailAddress';
import type { LegalController } from '@/config';
import { tl } from '@/lib/i18nHelpers';
import { PROCESSORS, retentionParams } from './dataFlows';

/* The parts of the privacy policy that come from data, not from one paragraph of a locale: the controller (config.ts), the recipients and processors
   and the retention periods (dataFlows.ts). The wording of every part is in the locales (privacy_ctrl_*, privacy_proc_*, privacy_ret_*). */

/** true when the owner has entered at least one detail of the controller */
export function hasController(c: LegalController): boolean {
  return [c.name, c.address, c.registerIds, c.email].some((v) => v.trim() !== '');
}

/** Section 1: who the controller is. Nothing at all while the owner has not filled in the configuration (the general sentence privacy_p1 stays). */
export function PrivacyController({ controller }: { controller: LegalController }) {
  const { t } = useTranslation();
  if (!hasController(controller)) return null;
  const email = controller.email.trim();
  const rows: { id: string; label: string; value: ReactNode }[] = [
    { id: 'name', label: t('privacy_ctrl_name'), value: controller.name.trim() },
    { id: 'address', label: t('privacy_ctrl_address'), value: controller.address.trim() },
    { id: 'ids', label: t('privacy_ctrl_ids'), value: controller.registerIds.trim() },
    {
      id: 'email',
      label: t('privacy_ctrl_email'),
      value: email ? <a href={`mailto:${email}`} className="inline-block max-w-full align-baseline"><EmailAddress email={email} /></a> : '',
    },
  ].filter((r) => r.value !== '');
  return (
    <div className="mt-2" data-testid="privacy-controller">
      <p className="m-0">{t('privacy_ctrl_intro')}</p>
      <dl className="mb-0 mt-1.5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {rows.map((r) => (
          <div key={r.id} className="contents">
            <dt className="text-muted">{r.label}</dt>
            <dd className="m-0 break-words" data-testid={`privacy-controller-${r.id}`}>{r.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** Section 5: every recipient from PROCESSORS with what it receives and why, then the sentence about transfers outside the EEA. */
export function PrivacyProcessors() {
  const { t } = useTranslation();
  return (
    <div data-testid="privacy-processors">
      <h3 className="mb-1 mt-5 text-[1.05rem]">{t('privacy_proc_h')}</h3>
      <p className="m-0">{t('privacy_proc_intro')}</p>
      <ul className="mb-0 mt-2 list-disc pl-5">
        {PROCESSORS.map((p) => (
          <li key={p.id} className="mt-1.5" data-testid={`privacy-processor-${p.id}`}>
            <strong>{p.name}</strong> – {tl(t, `privacy_proc_${p.id}`)}
          </li>
        ))}
      </ul>
      <p className="mb-0 mt-2" data-testid="privacy-transfers">{t('privacy_proc_eea')}</p>
    </div>
  );
}

/** Section 5: how long we keep what; the numbers come from RETENTION, the defaults of the code. */
export function PrivacyRetention() {
  const { t } = useTranslation();
  const p = retentionParams();
  const items: { id: string; text: string }[] = [
    { id: 'suspend', text: t('privacy_ret_suspend', p.suspend) },
    { id: 'gdpr', text: t('privacy_ret_gdpr', p.gdpr) },
    { id: 'unverified', text: t('privacy_ret_unverified', p.unverified) },
    { id: 'logs', text: t('privacy_ret_logs', p.logs) },
    { id: 'archive', text: t('privacy_ret_archive', p.archive) },
    { id: 'links', text: t('privacy_ret_links', p.links) },
    { id: 'backup', text: t('privacy_ret_backup', p.backup) },
  ];
  return (
    <div data-testid="privacy-retention">
      <h3 className="mb-1 mt-5 text-[1.05rem]">{t('privacy_ret_h')}</h3>
      <ul className="mb-0 mt-2 list-disc pl-5">
        {items.map((i) => (
          <li key={i.id} className="mt-1.5" data-testid={`privacy-retention-${i.id}`}>{i.text}</li>
        ))}
      </ul>
    </div>
  );
}
