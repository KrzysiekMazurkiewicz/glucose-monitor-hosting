import { Activity, Bell, BookOpen, Cpu, FileText, GraduationCap, HeartPulse, type LucideIcon, Package, Pill, Plug, Share2, Siren, SlidersHorizontal, Smartphone, Utensils } from 'lucide-react';
import { NAV_GROUPS } from '@/features/dashboard/AccountNav';
import { featureKeyForNav, screenRows } from '@/features/entitlements/screenCatalog';
import { lowestPlanForFeature, type FeaturePlan } from '@/features/entitlements/access';

/**
 * What the landing page says the product does – from the same catalogue the account menu and the plans use
 * (NAV_GROUPS + screenCatalog + GET /v1/plans), so a feature can never be "coming soon" on the site while it works in the panel.
 *
 * "Coming soon" is whatever the account menu marks `soon` (today only Integrations): such a row opens a preview instead of a
 * working screen. The site keeps no list of its own. `catalog.test.ts` ties the flag to the router: a module is "soon" exactly
 * when the router has no page of its own for it, so a module that gets its page cannot stay "soon" on the site.
 */

/** menu rows that are not product features (always on, no feature key) */
const NOT_A_FEATURE = new Set(['start', 'people', 'billing']);

export const MODULE_ICONS: Record<string, LucideIcon> = {
  today: Activity,
  journal: BookOpen,
  reports: FileText,
  meals: Utensils,
  alerts: Bell,
  shifts: Siren,
  share: Share2,
  school: GraduationCap,
  ice: HeartPulse,
  therapy: SlidersHorizontal,
  meds: Pill,
  modes: SlidersHorizontal,
  sources: Plug,
  aaps: Smartphone,
  gear: Package,
  integrations: Cpu,
};

export interface LandingModule {
  /** nav key, also the `an_<key>` label and `lf_<key>_p` description */
  key: string;
  group: string;
  featureKey: string;
  /** the account menu marks the row `soon`: it opens a preview, not a working screen */
  soon: boolean;
  /** AAPS is built only in the eu-central region (flag per region, P14) */
  euOnly: boolean;
  to: string;
}

/** every product module in menu order */
export function landingModules(): LandingModule[] {
  return screenRows(NAV_GROUPS)
    .filter((r) => !NOT_A_FEATURE.has(r.navKey))
    .map((r) => ({ key: r.navKey, group: r.group, featureKey: featureKeyForNav(r.navKey) ?? '', soon: r.soon, euOnly: r.navKey === 'aaps', to: r.to }));
}

export function availableModules(): LandingModule[] {
  return landingModules().filter((m) => !m.soon);
}

export function soonModules(): LandingModule[] {
  return landingModules().filter((m) => m.soon);
}

/** the cheapest *paid* plan that includes the module (the badge on a feature card); undefined when the catalogue does not say */
export function planBadgeFor<T extends FeaturePlan>(plans: readonly T[] | undefined, featureKey: string): T | undefined {
  if (!plans?.length || !featureKey) return undefined;
  return lowestPlanForFeature(plans.filter((p) => p.tier !== 'trial'), featureKey);
}

export interface Persona {
  key: 'parents' | 'adults' | 'seniors';
  tone: string;
  /** 2–3 modules this persona lives in (P1 §3) */
  modules: readonly string[];
}

export const PERSONAS: readonly Persona[] = [
  { key: 'parents', tone: 'text-primary', modules: ['shifts', 'school', 'alerts'] },
  { key: 'adults', tone: 'text-info', modules: ['reports', 'therapy', 'meals'] },
  { key: 'seniors', tone: 'text-accent', modules: ['alerts', 'share', 'gear'] },
];

/**
 * What the old "coming soon" tiles promised and where it works today – kept so the test proves nothing working is
 * advertised as future again: Telegram alarms with escalation → alerts + shifts; link for grandma and school → share + school;
 * AGP report → reports; the whole family on one screen → today.
 */
export const FORMERLY_SOON_NOW_LIVE: readonly string[] = ['alerts', 'shifts', 'share', 'school', 'reports', 'today'];
