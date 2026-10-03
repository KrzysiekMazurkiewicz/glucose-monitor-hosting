import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatBuiltAt, sidebarVersionText, systemVersionCopyLine, versionTooltip } from '@/features/system/format';
import { useSystemVersion } from '@/features/system/useSystemVersion';
import { btnGhost, card } from './console/shared';
import { cn } from '@/lib/utils';

/** Small label at the bottom of the admin sidebar: `v{version} · {env}`, with commit and build time on hover and focus. */
export function SidebarVersion() {
  const { t, i18n } = useTranslation();
  const q = useSystemVersion();
  const labelId = useId();
  const tipId = useId();
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const data = q.data;
  if (!data) return null;

  const open = (hover || focus) && !dismissed;
  const tip = versionTooltip(data, i18n.language, t('version_built'), t('version_built_unknown'));
  return (
    <button
      type="button"
      className="relative mt-1 max-w-full self-start rounded-md bg-transparent px-1.5 py-1 text-left text-[0.75rem] font-medium leading-snug text-[#C9D3D1] hover:bg-white/5 hover:text-white focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-[#9FE0C4]"
      aria-labelledby={labelId}
      aria-describedby={tipId}
      data-testid="admin-version"
      onMouseEnter={() => {
        setHover(true);
        setDismissed(false);
      }}
      onMouseLeave={() => {
        setHover(false);
        setDismissed(false);
      }}
      onFocus={() => {
        setFocus(true);
        setDismissed(false);
      }}
      onBlur={() => {
        setFocus(false);
        setDismissed(false);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') setDismissed(true);
      }}
    >
      <span id={labelId}>
        <span className="sr-only">{t('version')}</span>{' '}
        <span data-testid="admin-version-label">{sidebarVersionText(data)}</span>
      </span>
      <span
        id={tipId}
        role="tooltip"
        data-state={open ? 'open' : 'closed'}
        className={
          open
            ? 'absolute bottom-full left-0 z-20 mb-1 w-max max-w-[13.5rem] whitespace-normal rounded-md border border-[#9FE0C4] bg-[#1B2E2B] px-2 py-1 text-left text-[0.75rem] font-medium leading-snug text-[#E7F2F0] shadow-card'
            : 'sr-only'
        }
      >
        {tip}
      </span>
    </button>
  );
}

/** Admin → Settings: version, commit, build time, environment, and a one-line copy action. Hidden when the version call fails. */
export function AboutSystem() {
  const { t, i18n } = useTranslation();
  const q = useSystemVersion();
  const [notice, setNotice] = useState<{ text: string; tone: 'ok' | 'bad' } | null>(null);
  const flip = useRef(false);
  const data = q.data;
  if (!data) return null;
  const current = data;

  const lang = i18n.language;
  const formattedBuilt = current.builtAt ? formatBuiltAt(current.builtAt, lang) : '';
  const built = formattedBuilt || t('version_built_unknown');
  const row = 'flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-border py-3 text-[0.875rem] last:border-b-0';

  async function copy() {
    const line = systemVersionCopyLine(current, lang, {
      version: t('version'),
      commit: t('version_commit'),
      builtAt: t('version_built'),
      builtAtUnknown: t('version_built_unknown'),
      env: t('version_env'),
    });
    const mark = () => {
      flip.current = !flip.current;
      return flip.current ? '\u200B' : '';
    };
    try {
      if (typeof navigator.clipboard?.writeText !== 'function') throw new Error('clipboard');
      await navigator.clipboard.writeText(line);
      setNotice({ text: `${t('version_copied')}${mark()}`, tone: 'ok' });
    } catch {
      setNotice({ text: `${t('version_copy_fail')}${mark()}`, tone: 'bad' });
    }
  }

  return (
    <section className={cn(card, 'gap-3 px-[22px] py-5')} aria-labelledby="adm-about-h" data-testid="admin-about">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="adm-about-h" className="m-0 text-[1rem] font-extrabold">{t('version_about')}</h2>
        <button type="button" onClick={() => void copy()} className={btnGhost} data-testid="admin-version-copy">
          {t('version_copy')}
        </button>
      </div>
      <p
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="admin-version-copy-status"
        className={notice ? cn('m-0 text-[0.8rem] font-semibold', notice.tone === 'ok' ? 'text-ok' : 'text-bad') : 'sr-only'}
      >
        {notice?.text ?? ''}
      </p>
      <dl className="m-0">
        <div className={row}>
          <dt className="text-muted">{t('version')}</dt>
          <dd className="m-0 font-semibold tabular-nums" data-testid="admin-version-number">{current.version}</dd>
        </div>
        <div className={row}>
          <dt className="text-muted">{t('version_commit')}</dt>
          <dd className="m-0 min-w-0 break-all text-end font-mono text-[0.8125rem] font-medium" data-testid="admin-version-commit">{current.commit}</dd>
        </div>
        <div className={row}>
          <dt className="text-muted">{t('version_built')}</dt>
          <dd className="m-0 font-semibold" data-testid="admin-version-built">
            {current.builtAt && formattedBuilt ? <time dateTime={current.builtAt}>{built}</time> : built}
          </dd>
        </div>
        <div className={row}>
          <dt className="text-muted">{t('version_env')}</dt>
          <dd className="m-0 font-semibold" data-testid="admin-version-env">{current.env}</dd>
        </div>
      </dl>
    </section>
  );
}
