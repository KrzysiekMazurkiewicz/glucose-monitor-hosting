import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';

interface LiveCtx {
  /** polite announcement for screen readers (no visual output) */
  announce: (msg: string) => void;
  /** visible toast (role=status) – also announced */
  toast: (msg: string) => void;
}
const Ctx = createContext<LiveCtx | null>(null);

export function LiveProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [polite, setPolite] = useState('');
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const flip = useRef(false);

  const announce = useCallback((msg: string) => {
    // toggle an invisible character so identical consecutive messages are re-announced
    flip.current = !flip.current;
    setPolite(msg + (flip.current ? '\u200B' : ''));
  }, []);

  const toast = useCallback(
    (msg: string) => {
      setToastMsg(msg);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setToastMsg(null), 6000);
      announce(msg);
    },
    [announce],
  );

  const value = useMemo(() => ({ announce, toast }), [announce, toast]);

  return (
    <Ctx.Provider value={value}>
      {children}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="live-region">
        {polite}
      </div>
      {toastMsg ? (
        <div
          data-testid="toast"
          className="fixed bottom-6 left-1/2 z-[90] flex max-w-[calc(100%-32px)] -translate-x-1/2 items-center gap-2 rounded-xl bg-foreground py-2 pl-5 pr-2 font-semibold text-background shadow-card animate-fade-in"
        >
          <span>{toastMsg}</span>
          <button
            type="button"
            onClick={() => setToastMsg(null)}
            aria-label={t('toast_close')}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-lg hover:bg-white/15"
          >
            <X aria-hidden="true" className="h-5 w-5" />
          </button>
        </div>
      ) : null}
    </Ctx.Provider>
  );
}

export function useLive(): LiveCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('LiveProvider missing');
  return v;
}
