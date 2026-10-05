// SPIKE (throw-away): minimal ICU engine on top of i18next + i18next-icu, plus a rich() helper for ICU tags -> React elements.
// Not production code: it shows what the plan's useT()/rich()/parseErrorHandler would need.
import i18next, { type i18n, type Resource } from 'i18next';
import ICU, { type IcuConfig } from 'i18next-icu';
import IntlMessageFormat from 'intl-messageformat';
import { Children, Fragment, createElement, type ReactNode } from 'react';

export type SpikeOpts = {
  lng?: string;
  icu?: IcuConfig;
  defaultVariables?: Record<string, unknown>;
  fallbackLng?: string | false;
};

/** Fresh instance (never the global singleton), flat keys with dots, no namespace separator, ICU format plugin. */
export async function makeI18n(resources: Resource, o: SpikeOpts = {}): Promise<i18n> {
  const inst = i18next.createInstance();
  await inst.use(new ICU(o.icu ?? {})).init({
    lng: o.lng ?? 'en',
    fallbackLng: o.fallbackLng ?? false,
    keySeparator: false,
    nsSeparator: false,
    resources,
    interpolation: { escapeValue: false, defaultVariables: o.defaultVariables ?? {} },
    react: { useSuspense: false },
  });
  return inst;
}

const memo = new Map<string, IntlMessageFormat>();

/**
 * rich(): the message is read from the i18next store and formatted with intl-messageformat DIRECTLY (tags enabled),
 * because i18next-icu hard-codes ignoreTag:true (tags stay literal text in t()).
 * - tag functions   <b>..</b>            -> opts.tags.b(chunks)
 * - object values   {mail}               -> any ReactNode passed as a plain argument
 * Result is a keyed ReactNode (Children.toArray gives the array stable keys).
 */
export function rich(
  inst: i18n,
  key: string,
  vars: Record<string, unknown> = {},
  tags: Record<string, (chunks: ReactNode[]) => ReactNode> = {},
  lng: string = inst.language,
): ReactNode {
  const raw = (inst.getResource(lng, 'translation', key) ?? inst.getResource('en', 'translation', key)) as string | undefined;
  if (raw === undefined) return key;
  const memoKey = `${lng}\u0000${key}\u0000${raw}`;
  let mf = memo.get(memoKey);
  if (!mf) {
    mf = new IntlMessageFormat(raw, lng); // tags ON (default)
    memo.set(memoKey, mf);
  }
  const defaults = (inst.options.interpolation?.defaultVariables ?? {}) as Record<string, unknown>;
  // chunks go through Children.toArray: nested tag results get keys, otherwise React warns "Each child in a list should have a unique key"
  const wrapped = Object.fromEntries(Object.entries(tags).map(([name, fn]) => [name, (chunks: unknown[]) => fn(Children.toArray(chunks as ReactNode[]))]));
  const out = mf.format<ReactNode>({ ...defaults, ...vars, ...wrapped } as never);
  return Array.isArray(out) ? createElement(Fragment, null, ...Children.toArray(out as ReactNode[])) : (out as ReactNode);
}
