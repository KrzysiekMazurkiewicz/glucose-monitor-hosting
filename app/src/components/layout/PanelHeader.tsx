import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { ArrowLeft, LogOut, Moon, Sun } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { config } from '@/config';
import { useLive } from '@/components/Live';
import { useAuth } from '@/features/auth/AuthContext';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { BetaTag } from '../BetaTag';
import { LogoMark, LogoText } from '../Logo';
import { LanguageMenu } from './LanguageMenu';

/** "krzysztof.mazurkiewicz@…" → "KM", "anna@…" → "AN" */
export function initialsOf(email: string): string {
  const local = email.split('@')[0] ?? '';
  const parts = local.split(/[._+-]+/).filter(Boolean);
  const two = parts.length >= 2 ? `${parts[0]![0]}${parts[1]![0]}` : local.slice(0, 2);
  return two.toUpperCase();
}

/**
 * Header of the customer account (mock-up "Moje konto v4"): logo, "Customer panel", a way back to the home page and the
 * account's initials. Language and theme stay reachable here too (the mock-up has no switcher, the product needs one).
 * The initials open the account menu: who is signed in and "Sign out" (the same sign-out as at the bottom of the side menu).
 */
export function PanelHeader() {
  const { t } = useTranslation();
  const { theme, toggle } = useTheme();
  const { session, signOut } = useAuth();
  const { toast } = useLive();
  const nav = useNavigate();
  const dark = theme === 'dark';
  const email = session?.authenticated ? (session.email ?? '') : '';
  // POST /auth/logout revokes the tokens of the account on ALL devices (token_version) – the toast says so honestly
  async function doSignOut() {
    const revoked = await signOut();
    if (revoked === null) return; // the push question was closed: still signed in (AUD-026)
    toast(revoked ? t('signout_done') : t('signout_failed'));
    nav('/login', { replace: true });
  }
  return (
    <header className="sticky top-0 z-40 border-b border-border bg-background/85 backdrop-blur-md supports-[not(backdrop-filter:blur(1px))]:bg-background/95" data-testid="panel-header">
      <div className="mx-auto flex h-16 w-full max-w-[1320px] items-center gap-2 px-4 sm:gap-3.5 sm:px-7">
        <Link
          to="/"
          aria-label={`${config.brand} – ${t('nav_home')}`}
          className="flex shrink-0 items-center gap-2 rounded-lg text-foreground no-underline hover:text-foreground sm:gap-2.5"
        >
          <LogoMark />
          <LogoText />
          <BetaTag className="max-[339px]:hidden" />
        </Link>
        <span className="hidden whitespace-nowrap border-l border-border pl-3.5 text-[0.82rem] font-semibold text-muted sm:inline">{t('panel_h')}</span>
        <div className="flex-1" />
        <Link
          to="/"
          className="hidden min-h-[44px] items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[0.85rem] font-semibold text-muted no-underline hover:bg-surface2 hover:text-foreground md:inline-flex"
        >
          <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          {t('nav_home')}
        </Link>
        <LanguageMenu scope="panel" />
        <button
          type="button"
          onClick={toggle}
          aria-pressed={dark}
          aria-label={dark ? t('theme_light') : t('theme_dark')}
          data-testid="theme-toggle"
          className="hidden h-11 w-11 shrink-0 place-items-center rounded-[10px] border border-input-border bg-surface text-foreground hover:bg-surface2 sm:grid"
        >
          {dark ? <Sun aria-hidden="true" className="h-5 w-5" /> : <Moon aria-hidden="true" className="h-5 w-5" />}
        </button>
        {email ? (
          <DropdownMenu.Root>
            <DropdownMenu.Trigger
              aria-label={t('panel_account_menu', { email })}
              title={email}
              data-testid="panel-avatar"
              className={cn(
                'grid h-[34px] w-[34px] shrink-0 place-items-center rounded-full bg-primary-soft text-[0.8rem] font-bold text-primary',
                'hover:ring-2 hover:ring-primary/30 data-[state=open]:ring-2 data-[state=open]:ring-primary/40',
              )}
            >
              <span aria-hidden="true">{initialsOf(email)}</span>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                align="end"
                sideOffset={8}
                collisionPadding={8}
                data-testid="panel-account-menu"
                className="z-90 min-w-[220px] max-w-[calc(100vw-16px)] rounded-lg border border-border bg-surface p-1.5 text-foreground shadow-card"
              >
                <DropdownMenu.Label className="px-3 py-1.5 text-[0.8rem] text-muted">
                  <span className="block truncate" title={email}>{t('panel_signed_in', { email })}</span>
                </DropdownMenu.Label>
                <DropdownMenu.Separator className="my-1 h-px bg-border" />
                <DropdownMenu.Item
                  onSelect={() => void doSignOut()}
                  title={t('signout_hint')}
                  data-testid="panel-signout"
                  className="flex min-h-[44px] cursor-pointer select-none items-center gap-2.5 rounded-lg px-3 text-[0.95rem] font-semibold outline-hidden data-highlighted:bg-surface2 data-highlighted:text-accent"
                >
                  <LogOut aria-hidden="true" className="h-4 w-4" />
                  {t('signout')}
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        ) : null}
      </div>
    </header>
  );
}
