import { LogIn, LogOut, Menu, Moon, Sun, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { config, type LangCode } from '@/config';
import { useLive } from '@/components/Live';
import { useAuth } from '@/features/auth/AuthContext';
import { useCapacity } from '@/features/landing/useCapacity';
import { changeLang, isLang } from '@/i18n';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { BetaTag } from '../BetaTag';
import { LogoMark, LogoText } from '../Logo';
import { buttonVariants } from '../ui/button';

const navLink = ({ isActive }: { isActive: boolean }) =>
  cn(
    'whitespace-nowrap rounded-lg px-3 py-2.5 font-semibold text-foreground no-underline transition-colors hover:bg-surface2 hover:text-foreground min-[1180px]:px-2 min-[1180px]:text-[0.95rem] min-[1360px]:px-2.5',
    isActive && 'bg-surface2',
  );

export function Header() {
  const { t, i18n } = useTranslation();
  const { theme, toggle } = useTheme();
  const { session, signOut } = useAuth();
  const { toast } = useLive();
  const { full } = useCapacity();
  const loc = useLocation();
  // the menu is "open for this location": navigating anywhere closes it without an effect
  const place = `${loc.pathname}${loc.hash}`;
  const [openAt, setOpenAt] = useState<string | null>(null);
  const open = openAt === place;
  const setOpen = (v: boolean | ((o: boolean) => boolean)) => {
    const next = typeof v === 'function' ? v(open) : v;
    setOpenAt(next ? place : null);
  };
  const navId = useId();
  const menuBtn = useRef<HTMLButtonElement>(null);
  const dark = theme === 'dark';
  const lang = (isLang(i18n.language) ? i18n.language : 'en') as LangCode;

  // Escape closes the mobile menu and returns focus to its button
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenAt(null);
        menuBtn.current?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  const authed = session?.authenticated === true;
  // POST /auth/logout revokes the tokens of the account on ALL devices (token_version) – say so honestly
  const isAdmin = session?.role === 'admin';
  async function doSignOut() {
    const revoked = await signOut();
    toast(revoked ? t(isAdmin ? 'a_signout_done' : 'signout_done') : t(isAdmin ? 'a_signout_failed' : 'signout_failed'));
  }
  const cta = full ? t('cta_waitlist') : t('cta_start');
  const themeButton = (display: string) => (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={dark}
      aria-label={dark ? t('theme_light') : t('theme_dark')}
      className={cn('h-11 w-11 shrink-0 place-items-center rounded-[10px] border border-input-border bg-surface text-foreground hover:bg-surface2', display)}
    >
      {dark ? <Sun aria-hidden="true" className="h-5 w-5" /> : <Moon aria-hidden="true" className="h-5 w-5" />}
    </button>
  );
  const ctaHref = full ? '/waitlist' : '/order/1';

  return (
    <header className="sticky top-0 z-40 border-b border-border bg-[color-mix(in_srgb,var(--bg)_82%,transparent)] backdrop-blur-md backdrop-saturate-150">
      <div className="wrap flex min-h-[68px] items-center gap-2 min-[1180px]:gap-3">
        <Link to="/" aria-label={`${config.brand} – ${t('nav_home')}`} className="flex shrink-0 items-center gap-2.5 text-foreground no-underline hover:text-foreground">
          <LogoMark />
          <LogoText />
          {/* the hero and the footer repeat "Beta"; on the narrowest phones the bar needs the room */}
          <span className="max-[420px]:hidden"><BetaTag /></span>
        </Link>

        <nav
          id={navId}
          aria-label={t('nav_main')}
          className={cn(
            'min-[1180px]:ml-2 min-[1180px]:flex min-[1180px]:min-w-0 min-[1180px]:flex-1 min-[1180px]:gap-0.5',
            open
              ? 'absolute inset-x-0 top-full flex flex-col gap-0.5 border-b border-border bg-surface px-4 py-2.5 shadow-card'
              : 'hidden',
          )}
        >
          <NavLink to="/how" className={navLink}>{t('nav_how')}</NavLink>
          <NavLink to="/pricing" className={navLink}>{t('nav_pricing')}</NavLink>
          <NavLink to="/faq" className={navLink}>{t('nav_faq')}</NavLink>
          <NavLink to="/status" className={navLink}>{t('nav_status')}</NavLink>
          {/* an admin has no customer account (/dashboard sends them to /admin): one link instead of two keeps the bar on one line */}
          {isAdmin ? <NavLink to="/admin" className={navLink}>{t('nav_admin')}</NavLink> : <NavLink to="/dashboard" className={navLink}>{t('nav_dash')}</NavLink>}
          <div className="mt-2 flex gap-2 min-[1180px]:hidden">
            {themeButton('grid sm:hidden')}
            {authed ? (
              <button type="button" onClick={() => void doSignOut()} title={t('signout_hint')} className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'flex-1')}>
                <LogOut aria-hidden="true" className="h-4 w-4" />
                {t('signout')}
              </button>
            ) : (
              <Link to="/login" className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'flex-1 no-underline')}>
                <LogIn aria-hidden="true" className="h-4 w-4" />
                {t('signin')}
              </Link>
            )}
          </div>
        </nav>

        <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
          <label htmlFor="langsel" className="sr-only">{t('language')}</label>
          <select
            id="langsel"
            value={lang}
            onChange={(e) => {
              if (isLang(e.target.value)) changeLang(e.target.value);
            }}
            className="min-h-[44px] max-w-[104px] rounded-[10px] border border-input-border bg-surface px-1.5 text-[0.95rem] text-foreground sm:max-w-[118px] sm:px-2.5"
          >
            {config.langs.map((l) => (
              <option key={l.code} value={l.code} disabled={'soon' in l && l.soon === true}>
                {l.label}
                {'soon' in l && l.soon ? ` (${t('soon')})` : ''}
              </option>
            ))}
          </select>
          {/* below sm the bar has no room for it (logo + language + menu): it moves into the mobile menu */}
          {themeButton('hidden sm:grid')}
          <div className="hidden min-[1180px]:block">
            {authed ? (
              <button type="button" onClick={() => void doSignOut()} title={t('signout_hint')} className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
                {t('signout')}
              </button>
            ) : (
              <Link to="/login" className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'no-underline')}>
                {t('signin')}
              </Link>
            )}
          </div>
          <Link to={ctaHref} className={cn(buttonVariants({ size: 'sm' }), 'hidden whitespace-nowrap no-underline sm:inline-flex')}>
            {cta}
          </Link>
          <button
            ref={menuBtn}
            type="button"
            aria-expanded={open}
            aria-controls={navId}
            aria-label={t('menu')}
            onClick={() => setOpen((v) => !v)}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-[10px] border border-input-border bg-surface text-foreground hover:bg-surface2 min-[1180px]:hidden"
          >
            {open ? <X aria-hidden="true" className="h-5 w-5" /> : <Menu aria-hidden="true" className="h-5 w-5" />}
          </button>
        </div>
      </div>
    </header>
  );
}
