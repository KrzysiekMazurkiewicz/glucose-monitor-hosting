import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * GlucareHub can be added to the home screen (Android, iPhone, desktop Chrome): a manifest with icons, the head tags that iOS needs,
 * and icons that really are the size the manifest says. Files only: nothing here starts a browser.
 */

const root = join(__dirname, '..');
const pub = (f: string) => join(root, 'public', f);
const manifest = JSON.parse(readFileSync(pub('manifest.webmanifest'), 'utf8')) as {
  id: string; name: string; short_name: string; start_url: string; scope: string; display: string;
  background_color: string; theme_color: string; icons: { src: string; sizes: string; type: string; purpose: string }[];
};
const html = readFileSync(join(root, 'index.html'), 'utf8');

/** width and height from the PNG header (IHDR), and whether it is a PNG at all */
function png(file: string): { width: number; height: number } {
  const b = readFileSync(file);
  expect(b.subarray(0, 8).toString('hex'), `${file} is not a PNG`).toBe('89504e470d0a1a0a');
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

describe('manifest.webmanifest', () => {
  it('opens as an app (standalone) on the Start screen of the whole site and carries the brand', () => {
    expect(manifest).toMatchObject({ name: 'GlucareHub', short_name: 'GlucareHub', display: 'standalone', scope: '/', start_url: '/dashboard', id: '/' });
    expect(manifest.start_url.startsWith(manifest.scope)).toBe(true);
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(JSON.stringify(manifest)).not.toMatch(/glucohost|xyz-365/i);
  });

  it('has the 192 and 512 icons Chrome requires plus a maskable one, and every file exists with exactly the declared size', () => {
    const find = (sizes: string, purpose: string) => manifest.icons.find((i) => i.sizes === sizes && i.purpose === purpose);
    expect(find('192x192', 'any')).toBeDefined();
    expect(find('512x512', 'any')).toBeDefined();
    expect(find('512x512', 'maskable')).toBeDefined();
    for (const icon of manifest.icons) {
      expect(icon.src.startsWith('/'), icon.src).toBe(true);
      expect(icon.type).toBe('image/png');
      const file = pub(icon.src.slice(1));
      expect(existsSync(file), `${icon.src} is missing in app/public`).toBe(true);
      const [w, h] = icon.sizes.split('x').map(Number);
      expect(png(file)).toEqual({ width: w, height: h });
    }
  });
});

describe('index.html', () => {
  it('links the manifest and the iPhone icon (180 × 180, a file that exists) and asks for the app mode on both platforms', () => {
    expect(html).toMatch(/<link rel="manifest" href="\/manifest\.webmanifest"/);
    const touch = /<link rel="apple-touch-icon" href="\/([^"]+)"/.exec(html);
    expect(touch, 'apple-touch-icon link').not.toBeNull();
    expect(png(pub(touch![1]!))).toEqual({ width: 180, height: 180 });
    expect(html).toMatch(/<meta name="apple-mobile-web-app-capable" content="yes"/);
    expect(html).toMatch(/<meta name="mobile-web-app-capable" content="yes"/);
    expect(html).toMatch(/<meta name="apple-mobile-web-app-title" content="GlucareHub"/);
  });

  it('colours the browser bar like the page in both themes', () => {
    expect(html).toMatch(/<meta name="theme-color" content="#f6f4ef" media="\(prefers-color-scheme: light\)"/);
    expect(html).toMatch(/<meta name="theme-color" content="#0d191c" media="\(prefers-color-scheme: dark\)"/);
  });

  it('still has exactly one inline script (the CSP in nginx.conf allows only the theme script by its hash)', () => {
    const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/g)];
    expect(inline).toHaveLength(1);
  });
});
