import * as DialogPrimitive from '@radix-ui/react-dialog';
import { LogIn, LogOut, Menu, Moon, Sun, UserRound, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, useLocation } from 'react-router';
import { config } from '@/config';
import { useLive } from '@/components/Live';
import { useAuth } from '@/features/auth/AuthContext';
import { useCapacity } from '@/features/landing/useCapacity';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { useLangPath } from '@/seo/useLangPath';
import { BetaTag } from '../BetaTag';
import { LogoMark, LogoText } from '../Logo';
import { buttonVariants } from '../ui/button';
import { LanguageMenu } from './LanguageMenu';

/** From this width the full navigation is shown in the bar; below it everything lives in the hamburger sheet. */
const DESKTOP_QUERY = '(min-width: 1024px)';

const iconBtn =
  'grid h-11 w-11 shrink-0 place-items-center rounded-[10px] border border-input-border bg-surface text-foreground hover:bg-surface2';

// mock-up "Strona glowna v2": quiet 14 px links, a soft pill on hover / for the current section
const barLink = ({ isActive }: { isActive: boolean }) =>
  cn(
    'inline-flex min-h-[44px] items-center whitespace-nowrap rounded-lg px-2.5 text-[0.9rem] font-medium text-muted no-underline hover:bg-surface2 hover:text-foreground xl:px-[11px]',
    isActive && 'bg-surface2 text-foreground',
  );

const sheetLink = ({ isActive }: { isActive: boolean }) =>
  cn(
    'flex min-h-[48px] items-center rounded-lg px-3 text-[1.05rem] font-semibold text-foreground no-underline hover:bg-surface2 hover:text-foreground',
    isActive && 'bg-surface2 shadow-[inset_3px_0_0_var(--primary)]',
  );

export function Header() {
  const { t } = useTranslation();
  const { theme, toggle } = useTheme();
  const { session, signOut } = useAuth();
  const { toast } = useLive();
  const { full } = useCapacity();
  const loc = useLocation();
  const langPath = useLangPath();
  // the sheet is "open for this location": navigating anywhere closes it without an effect
  const place = `${loc.pathname}${loc.hash}`;
  const [openAt, setOpenAt] = useState<string | null>(null);
  const open = openAt === place;
  const setOpen = (v: boolean) => setOpenAt(v ? place : null);
  const dark = theme === 'dark';

  // leaving the "mobile" range with the sheet open (rotation, window resize) closes it
  useEffect(() => {
    if (!open || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(DESKTOP_QUERY);
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) setOpenAt(null);
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [open]);

  const authed = session?.authenticated === true;
  const isAdmin = session?.role === 'admin';
  // POST /auth/logout revokes the tokens of the account on ALL devices (token_version) – say so honestly
  async function doSignOut() {
    setOpenAt(null);
    const revoked = await signOut();
    if (revoked === null) return; // the push question was closed: still signed in (AUD-026)
    toast(revoked ? t(isAdmin ? 'a_signout_done' : 'signout_done') : t(isAdmin ? 'a_signout_failed' : 'signout_failed'));
  }
  const cta = full ? t('cta_waitlist') : t('nav_try');
  const ctaShort = full ? t('cta_waitlist_short') : t('nav_try');
  const ctaHref = full ? '/waitlist' : '/order/1';
  // a visitor gets "Sign in", a signed-in customer "My account" (signing out lives in the account menu); an admin keeps the sign-out button
  const account = !authed ? { to: '/login', label: t('signin'), icon: LogIn } : !isAdmin ? { to: '/dashboard', label: t('nav_dash'), icon: UserRound } : null;

  // the sections of the landing page (/who, /features, /how, /pricing, /faq scroll to them), as in the mock-up
  const links = [
    { to: '/who', label: t('nav_who') },
    { to: '/features', label: t('nav_features') },
    { to: '/how', label: t('nav_how') },
    { to: '/pricing', label: t('nav_pricing') },
    { to: '/faq', label: t('nav_faq') },
    ...(isAdmin ? [{ to: '/admin', label: t('nav_admin') }] : []),
  ];

  const themeIcon = dark ? <Sun aria-hidden="true" className="h-5 w-5" /> : <Moon aria-hidden="true" className="h-5 w-5" />;
  const themeLabel = dark ? t('theme_light') : t('theme_dark');

  return (
    <header className="sticky top-0 z-40 border-b border-border/80 bg-background/80 backdrop-blur-md supports-[not(backdrop-filter:blur(1px))]:bg-background/95" data-testid="site-header">
      <div className="wrap flex h-16 flex-nowrap items-center gap-2 max-[379px]:px-3 sm:gap-3">
        <Link
          to={langPath('/')}
          aria-label={`${config.brand} – ${t('nav_home')}`}
          className="flex shrink-0 flex-nowrap items-center gap-2 whitespace-nowrap rounded-lg text-foreground no-underline hover:text-foreground sm:gap-2.5"
        >
          <LogoMark />
          <LogoText />
          <BetaTag className="max-[339px]:hidden" />
        </Link>

        <nav aria-label={t('nav_main')} className="ml-2 hidden min-w-0 flex-1 flex-nowrap items-center gap-0.5 lg:flex xl:ml-4">
          {links.map((l) => (
            <NavLink key={l.to} to={l.to} className={barLink}>{l.label}</NavLink>
          ))}
        </nav>

        <div className="ml-auto flex shrink-0 flex-nowrap items-center gap-1.5 max-[379px]:gap-1 sm:gap-2 lg:ml-0">
          <LanguageMenu scope="site" />
          <button
            type="button"
            onClick={toggle}
            aria-pressed={dark}
            aria-label={themeLabel}
            data-testid="theme-toggle"
            className={cn(iconBtn, 'hidden sm:grid')}
          >
            {themeIcon}
          </button>
          {/* "Sign in" / "My account": a plain text link from 1440 px (fixed width: nothing moves when the language changes), an icon below */}
          {account ? (
            <Link
              to={account.to}
              title={account.label}
              aria-label={account.label}
              data-testid="header-account"
              className={cn(
                'hidden h-11 w-11 shrink-0 items-center justify-center whitespace-nowrap rounded-[10px] border border-input-border bg-surface text-[0.9rem] font-semibold text-foreground no-underline hover:bg-surface2 hover:text-foreground lg:inline-flex',
                'min-[1440px]:w-28 min-[1440px]:border-transparent min-[1440px]:bg-transparent',
              )}
            >
              <account.icon aria-hidden="true" className="h-5 w-5 min-[1440px]:hidden" />
              <span aria-hidden="true" className="hidden min-[1440px]:inline">{account.label}</span>
            </Link>
          ) : null}
          {isAdmin ? (
            <button
              type="button"
              onClick={() => void doSignOut()}
              title={t('signout_hint')}
              aria-label={t('signout')}
              className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'hidden w-11 whitespace-nowrap px-0 lg:inline-flex')}
            >
              <LogOut aria-hidden="true" className="h-5 w-5" />
            </button>
          ) : null}
          <Link
            to={ctaHref}
            aria-label={cta}
            className={cn(buttonVariants({ size: 'sm' }), 'hidden w-42 whitespace-nowrap px-2 no-underline md:inline-flex lg:hidden xl:inline-flex')}
          >
            {ctaShort}
          </Link>

          <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
            <DialogPrimitive.Trigger aria-label={t('menu')} data-testid="menu-toggle" className={cn(iconBtn, 'lg:hidden')}>
              <Menu aria-hidden="true" className="h-5 w-5" />
            </DialogPrimitive.Trigger>
            <DialogPrimitive.Portal>
              <DialogPrimitive.Overlay className="fixed inset-0 z-80 bg-[rgba(6,16,18,0.55)] backdrop-blur-xs" />
              <DialogPrimitive.Content
                aria-describedby={undefined}
                data-testid="mobile-menu"
                className="fixed inset-y-0 right-0 z-81 flex w-[min(88vw,360px)] flex-col gap-4 overflow-y-auto border-l border-border bg-surface p-4 text-foreground shadow-[0_20px_60px_rgba(0,0,0,0.35)]"
              >
                <div className="flex h-11 items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <DialogPrimitive.Title className="text-[1.1rem] font-bold">{t('menu')}</DialogPrimitive.Title>
                    {/* the bar hides the Beta tag below 340 px – keep it visible here */}
                    <BetaTag className="min-[340px]:hidden" />
                  </div>
                  <DialogPrimitive.Close aria-label={t('menu_close')} className={iconBtn}>
                    <X aria-hidden="true" className="h-5 w-5" />
                  </DialogPrimitive.Close>
                </div>
                <nav aria-label={t('nav_main')} className="flex flex-col gap-0.5">
                  {links.map((l) => (
                    <NavLink key={l.to} to={l.to} className={sheetLink}>{l.label}</NavLink>
                  ))}
                </nav>
                <div className="mt-auto grid gap-2.5 border-t border-border pt-4">
                  <button
                    type="button"
                    onClick={toggle}
                    aria-pressed={dark}
                    className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'w-full justify-start sm:hidden')}
                  >
                    {themeIcon}
                    {themeLabel}
                  </button>
                  {authed && !isAdmin ? (
                    <Link to="/dashboard" className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'w-full no-underline')}>
                      <UserRound aria-hidden="true" className="h-4 w-4" />
                      {t('nav_dash')}
                    </Link>
                  ) : null}
                  {authed ? (
                    <button type="button" onClick={() => void doSignOut()} title={t('signout_hint')} className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'w-full')}>
                      <LogOut aria-hidden="true" className="h-4 w-4" />
                      {t('signout')}
                    </button>
                  ) : (
                    <Link to="/login" className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'w-full no-underline')}>
                      <LogIn aria-hidden="true" className="h-4 w-4" />
                      {t('signin')}
                    </Link>
                  )}
                  <Link to={ctaHref} className={cn(buttonVariants({ size: 'md' }), 'w-full no-underline')}>
                    {cta}
                  </Link>
                </div>
              </DialogPrimitive.Content>
            </DialogPrimitive.Portal>
          </DialogPrimitive.Root>
        </div>
      </div>
    </header>
  );
}
