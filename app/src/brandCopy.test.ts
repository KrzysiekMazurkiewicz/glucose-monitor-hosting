import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { config, PRODUCTION_API_ORIGIN, PRODUCTION_DOMAIN, resolveApiBaseUrl, resolveDomain } from '@/config';
import { aapsText } from '@/features/account/live/aapsText';
import { alertsText } from '@/features/account/live/alertsText';
import { gearText } from '@/features/account/live/gearText';
import { journalText } from '@/features/account/live/journalText';
import { mealsText } from '@/features/account/live/mealsText';
import { nsText } from '@/features/account/live/nsText';
import { schoolText } from '@/features/account/live/schoolText';
import { shareText } from '@/features/account/live/shareText';
import { shiftsText } from '@/features/account/live/shiftsText';
import { sourcesText } from '@/features/account/live/sourcesText';
import { liveText } from '@/features/account/live/text';
import { therapyText } from '@/features/account/live/therapyText';
import { previewText } from '@/features/account/previews/text';
import { consoleText } from '@/features/admin/consoleText';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import pl from '@/i18n/locales/pl.json';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Old spelling that is still an identifier, not product copy.
 * A new GlucoHost in PL/EN/DE copy must fail the test — do not extend this list to hide it.
 */
export const ALLOWED_GLUCOHOST_IDENTIFIERS = [
  'admin@glucohost.example',
  'glucohost-backup.sh',
  'glucohost-clients.csv',
  'glucohost-${',
  'GlucoHostBot',
  'glucohost:api-mode-guard',
] as const;

const COPY = [aapsText, alertsText, gearText, journalText, mealsText, nsText, schoolText, shareText, shiftsText, sourcesText, liveText, therapyText, previewText, consoleText] as const;
const LOCALES = { pl, en, de } as const;

function leaves(value: unknown, out: string[]): void {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) leaves(item, out);
  else if (value && typeof value === 'object') for (const item of Object.values(value)) leaves(item, out);
}

function residual(text: string): string {
  let out = text;
  for (const id of ALLOWED_GLUCOHOST_IDENTIFIERS) out = out.split(id).join('');
  return out;
}

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...filesUnder(path));
    else out.push(path);
  }
  return out;
}

describe('visible brand GlucareHub', () => {
  it('the default name is GlucareHub; production build uses glucarehub.com and api.glucarehub.com', () => {
    expect(config.brand).toBe('GlucareHub');
    expect(config.domain).toBe('example.test');
    expect(config.apiBaseUrl).toBe('');
    expect(resolveDomain({ MODE: 'production' })).toBe(PRODUCTION_DOMAIN);
    expect(resolveDomain({ MODE: 'production' })).toBe('glucarehub.com');
    expect(resolveDomain({ MODE: 'production', VITE_DOMAIN: 'xyz-365.com' })).toBe('xyz-365.com');
    expect(resolveDomain({ MODE: 'test' })).toBe('example.test');
    expect(resolveDomain({})).toBe('example.test');
    expect(resolveApiBaseUrl({ MODE: 'production' })).toBe(PRODUCTION_API_ORIGIN);
    expect(resolveApiBaseUrl({ MODE: 'production' })).toBe('https://api.glucarehub.com');
    expect(resolveApiBaseUrl({ MODE: 'production', VITE_API_BASE_URL: '' })).toBe('');
    expect(resolveApiBaseUrl({ MODE: 'production', VITE_API_BASE_URL: 'https://api.glucarehub.com/' })).toBe('https://api.glucarehub.com');
    expect(resolveApiBaseUrl({ MODE: 'e2e' })).toBe('');
    const prod = readFileSync(join(APP, '.env.production'), 'utf8');
    expect(prod).toMatch(/^VITE_API_MODE=http$/m);
    expect(prod).toMatch(/^VITE_API_BASE_URL=https:\/\/api\.glucarehub\.com$/m);
    expect(prod).toMatch(/^VITE_BRAND=GlucareHub$/m);
    expect(prod).toMatch(/^VITE_DOMAIN=glucarehub\.com$/m);
    expect(prod).toMatch(/^VITE_INSTANCE_BASE_DOMAIN=glucarehub\.com$/m);
  });

  it('PL/EN/DE copy, the document title and the meta description do not say GlucoHost', () => {
    const strings: string[] = [];
    for (const lang of ['pl', 'en', 'de'] as const) {
      leaves(LOCALES[lang], strings);
      for (const textOf of COPY) leaves(textOf(lang), strings);
    }
    const html = readFileSync(join(APP, 'index.html'), 'utf8');
    const title = html.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';
    const metas = [...html.matchAll(/<meta\b[^>]*>/gi)].map((m) => m[0]);
    strings.push(title, ...metas, config.brand);
    const bad = strings.filter((s) => /glucohost/i.test(s));
    expect(bad).toEqual([]);
    expect(title).toContain('GlucareHub');
    expect(metas.join('\n')).toContain('GlucareHub');
    expect(pl.l2_soon_h).toBe('Wkrótce w GlucareHub');
    expect(en.l2_soon_h).toBe('Coming soon to GlucareHub');
    expect(de.l2_soon_h).toBe('Bald bei GlucareHub');
  });

  it('rg -i glucohost over app source leaves only the identifier allowlist', () => {
    const paths = [...filesUnder(join(APP, 'src')), join(APP, 'index.html')];
    const bad: string[] = [];
    for (const path of paths) {
      if (/\.test\.tsx?$/.test(path)) continue;
      if (!/\.(tsx?|json|html|md)$/.test(path)) continue;
      const lines = readFileSync(path, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (/glucohost/i.test(residual(line))) bad.push(`${relative(APP, path)}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(bad).toEqual([]);
  });
});
