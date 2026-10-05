import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Check, ChevronDown, Globe } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { changeLang, isLang } from '@/i18n';
import { languageOf, menuLanguages, type LanguageMenuScope } from '@/i18n/languages';
import { cn } from '@/lib/utils';
import { splitLangPrefix, withLang } from '@/seo/publicRoutes';

/**
 * Compact language switcher: the bar only shows a globe + the language code (fixed width, so nothing moves when the language changes);
 * the full names live in the list. Radix gives roving focus, type-ahead, Esc and focus return.
 * What the list offers comes from the language registry and depends on where the switcher sits: the public site's bar lists the languages
 * published on the site (German too), the panel's lists the complete ones (`enabled`, German not yet); announced languages show as "soon".
 */
export function LanguageMenu({ scope, className }: { scope: LanguageMenuScope; className?: string }) {
  const { t, i18n } = useTranslation();
  const loc = useLocation();
  const navigate = useNavigate();
  const lang = isLang(i18n.language) ? i18n.language : 'en';
  const current = languageOf(lang);
  const pick = (v: string) => {
    if (!isLang(v)) return;
    changeLang(v);
    // on a language-prefixed page (/pl, /de/migrate) the address follows the language, so the URL and hreflang stay truthful
    if (splitLangPrefix(loc.pathname).lang) navigate(`${withLang(loc.pathname, v)}${loc.search}${loc.hash}`, { replace: true });
  };
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        id="langsel"
        data-testid="lang-switch"
        aria-label={`${t('language')}: ${current.label}`}
        className={cn(
          'inline-flex h-11 w-[84px] shrink-0 max-[379px]:w-[60px] max-[379px]:px-1 items-center justify-center gap-1 whitespace-nowrap rounded-[10px] border border-input-border bg-surface px-2 text-[0.95rem] font-bold uppercase tabular-nums text-foreground hover:bg-surface2 data-[state=open]:bg-surface2',
          className,
        )}
      >
        <Globe aria-hidden="true" className="h-[18px] w-[18px] shrink-0" />
        <span aria-hidden="true" className="w-[1.6em] text-center">{lang}</span>
        <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 max-[379px]:hidden" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={8}
          collisionPadding={8}
          className="z-90 min-w-[200px] max-w-[calc(100vw-16px)] rounded-lg border border-border bg-surface p-1.5 text-foreground shadow-card"
        >
          <DropdownMenu.Label className="px-3 py-1.5 text-[0.8rem] font-bold uppercase tracking-wide text-muted">{t('lang_menu_hint')}</DropdownMenu.Label>
          <DropdownMenu.RadioGroup value={lang} onValueChange={pick}>
            {menuLanguages(scope).map((l) => {
              const soon = l.status === 'planned';
              return (
                <DropdownMenu.RadioItem
                  key={l.code}
                  value={l.code}
                  disabled={soon}
                  lang={l.code}
                  data-testid={`lang-option-${l.code}`}
                  className="relative flex min-h-[44px] cursor-pointer select-none items-center gap-3 whitespace-nowrap rounded-lg py-2 pl-9 pr-3 text-[0.97rem] outline-hidden data-disabled:cursor-not-allowed data-disabled:opacity-60 data-highlighted:bg-surface2 data-[state=checked]:font-bold"
                >
                  <DropdownMenu.ItemIndicator className="absolute left-3 grid h-4 w-4 place-items-center text-primary">
                    <Check aria-hidden="true" className="h-4 w-4" strokeWidth={3} />
                  </DropdownMenu.ItemIndicator>
                  <span className="flex-1">{l.label}</span>
                  <span aria-hidden="true" className="text-[0.8rem] font-bold uppercase text-muted">{soon ? t('soon') : l.code}</span>
                </DropdownMenu.RadioItem>
              );
            })}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
