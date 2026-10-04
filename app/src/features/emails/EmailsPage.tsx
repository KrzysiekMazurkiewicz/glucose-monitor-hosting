import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { EmailAddress } from '@/components/EmailAddress';
import { PageHeading } from '@/components/PageHeading';
import { Page } from '@/components/PageShell';
import { config, instanceHost } from '@/config';
import { addDaysIso, addMonthsIso, formatDate, formatMoney } from '@/lib/format';

/** Static preview of the transactional e-mails the backend sends (light "e-mail client" frame, theme independent). */
function Mail({ subject, to, children, testId }: { subject: string; to: string; children: ReactNode; testId: string }) {
  const { t } = useTranslation();
  return (
    <article aria-label={subject} className="overflow-hidden rounded-lg border border-border bg-surface" data-testid={testId}>
      <div className="grid gap-0.5 border-b border-border bg-surface2 px-[18px] py-3.5 text-[0.92rem]">
        <div><b>{t('m_from')}:</b> {config.brand} &lt;<EmailAddress email={config.supportEmail} />&gt;</div>
        <div><b>{t('m_to')}:</b> {to}</div>
        <div><b>{t('m_subj')}:</b> {subject}</div>
      </div>
      {/* Fixed light palette on purpose: real e-mail clients render the mail the same way regardless of site theme */}
      <div className="bg-[#eef2f1] px-3.5 py-[22px] text-[#172a2e]">
        <div className="mx-auto max-w-[520px] rounded-xl border border-[#d5dcda] bg-white p-7 text-[#172a2e]">
          <div className="flex items-center gap-2 font-extrabold"><i className="inline-block h-7 w-7 rounded-lg bg-[#0a6b67]" />{config.brand}</div>
          {children}
          <div className="mt-[18px] border-t border-[#e1e6e5] pt-3 text-[0.82rem] text-[#4b5f64]">{t('m_foot')}</div>
        </div>
      </div>
    </article>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <tr>
      <td className="border-b border-[#e1e6e5] py-2 text-[#172a2e]">{k}</td>
      <td className="border-b border-[#e1e6e5] py-2 text-right font-bold text-[#172a2e]">{v}</td>
    </tr>
  );
}

const btn = 'my-2 inline-block rounded-[10px] bg-[#0a6b67] px-6 py-3.5 font-bold text-white no-underline hover:text-white';

export function EmailsPage() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const to = 'krzysztof@example.com';
  const eur = 349;
  const pln = 1499;
  const d3 = formatDate(addDaysIso(3), lang);
  return (
    <Page>
      <PageHeading title={t('emails_h')} />
      <p className="text-muted">{t('emails_p')} {t('mail_preview_note')}</p>
      <div className="grid items-start gap-7 lg:grid-cols-2">
        <section aria-labelledby="m1-h">
          <h2 id="m1-h" className="mb-2 text-[1.2rem]">1 · {t('m1_name')}</h2>
          <Mail testId="mail-1" to={to} subject={t('m1_subj', { brand: config.brand })}>
            <h3 className="my-2.5 text-[1.4rem]">{t('m1_h')}</h3>
            <p className="text-[#31474c]">{t('m1_p')}</p>
            <table className="my-3 w-full border-collapse text-[0.95rem]"><tbody>
              <Row k={t('address')} v={instanceHost('kasia-cgm')} />
              <Row k={t('plan')} v="Standard" />
              <Row k={t('paid')} v={formatMoney(eur, 'EUR', lang)} />
              <Row k={t('next_payment')} v={formatDate(addMonthsIso(1), lang)} />
            </tbody></table>
            <a className={btn} href="#/" onClick={(e) => e.preventDefault()}>{t('open_ns')}</a>
            <p className="text-[0.9rem] text-[#31474c]">{t('m1_p2')}</p>
          </Mail>
        </section>
        <section aria-labelledby="m2-h">
          <h2 id="m2-h" className="mb-2 text-[1.2rem]">2 · {t('m2_name')}</h2>
          <Mail testId="mail-2" to={to} subject={t('m2_subj')}>
            <h3 className="my-2.5 text-[1.4rem]">{t('m2_h')}</h3>
            <p className="text-[#31474c]">{t('m2_p', { d: d3, p: formatMoney(eur, 'EUR', lang) })}</p>
            <div className="border-l-4 border-[#7a4300] bg-[#ffefd0] px-3.5 py-2.5 text-[#3a2200]">{t('m2_warn')}</div>
            <table className="my-3 w-full border-collapse text-[0.95rem]"><tbody>
              <Row k={t('plan')} v="Standard" />
              <Row k={t('amount')} v={formatMoney(eur, 'EUR', lang)} />
              <Row k={t('pay_method')} v="PayPal" />
            </tbody></table>
            <a className={btn} href="#/" onClick={(e) => e.preventDefault()}>{t('m2_btn')}</a>
          </Mail>
        </section>
        <section aria-labelledby="m3-h">
          <h2 id="m3-h" className="mb-2 text-[1.2rem]">3 · {t('m3_name')}</h2>
          <Mail testId="mail-3" to={to} subject={t('m3_subj')}>
            <h3 className="my-2.5 text-[1.4rem]">{t('m3_h')}</h3>
            <p className="text-[#31474c]">{t('m3_p', { d: d3, p: formatMoney(pln, 'PLN', lang) })}</p>
            <table className="my-3 w-full border-collapse text-[0.95rem]"><tbody>
              <Row k={t('plan')} v="Standard" />
              <Row k={t('amount')} v={formatMoney(pln, 'PLN', lang)} />
              <Row k={t('pay_method')} v="BLIK" />
            </tbody></table>
            <a className={btn} href="#/" onClick={(e) => e.preventDefault()}>{t('m3_btn')}</a>
          </Mail>
        </section>
        <section aria-labelledby="m4-h">
          <h2 id="m4-h" className="mb-2 text-[1.2rem]">4 · {t('m4_name')}</h2>
          <Mail testId="mail-4" to={to} subject={t('m4_subj')}>
            <h3 className="my-2.5 text-[1.4rem]">{t('m4_h')}</h3>
            <p className="text-[#31474c]">{t('m4_p', { p: formatMoney(eur, 'EUR', lang), d: formatDate(addDaysIso(5), lang) })}</p>
            <div className="border-l-4 border-[#7a4300] bg-[#ffefd0] px-3.5 py-2.5 text-[#3a2200]">{t('m2_warn')}</div>
            <a className={btn} href="#/" onClick={(e) => e.preventDefault()}>{t('m4_btn')}</a>
          </Mail>
        </section>
      </div>
    </Page>
  );
}
