import type { IcePublicCardDto } from '@/api/dto';
import { esc, iceCardHtml, qrSvg, schoolCardHtml } from './printHtml';

const pub: IcePublicCardDto = {
  lang: 'pl', name: 'Zosia <b>Kowalska</b>', birthDate: '2016-04-12', diabetesType: 'type1', helps: 'Sok\n3 tabletki', equipment: 'Pompa', allergies: null, medications: 'Insulina',
  doctor: null, contacts: [{ name: 'Anna', relation: 'mama', phone: '+48600100200' }], notes: null, updatedAt: '2026-10-11T10:00:00.000Z',
};
const t = (k: string) => `[${k}]`;

describe('printed cards', () => {
  it('escapes everything the parent typed – a card text can never become page code', () => {
    expect(esc(`<script>alert("x")</script> & 'y'`)).toBe('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39;');
    const html = iceCardHtml(pub, 'https://app.glucarehub.com/i/abc', t);
    expect(html).toContain('Zosia &lt;b&gt;Kowalska&lt;/b&gt;');
    expect(html).not.toContain('<b>Kowalska</b>');
  });

  it('the ICE card: A6, QR code of the link, only what the public projection has, in the card language keys', () => {
    const html = iceCardHtml(pub, 'https://app.glucarehub.com/i/abc', t);
    expect(html).toContain('size: A6');
    expect(html).toContain('max-width: 96mm');
    expect(html).toContain('<svg');
    expect(html).toContain('[diabetes]: [types.type1]');
    expect(html).toContain('Sok<br>3 tabletki');
    expect(html).toContain('12.04.2016');
    expect(html).toContain('Anna (mama) +48 600 100 200');
    expect(html).not.toContain('[allergies]');
    expect(html).not.toContain('[doctor]');
  });

  it('the school card: QR only with a working link, thresholds in the person’s unit', () => {
    const card = { childName: 'Zosia', className: '3b', condition: 'Typ 1', lowText: 'Tabletki', highText: '', glucagon: 'Plecak', contacts: [{ name: 'Anna', phone: '600' }], lowThreshold: 70, highThreshold: 250, showValue: true };
    const tr = (k: string, o?: Record<string, string>) => `[${k}${o?.n ? ` ${o.n}` : ''}]`;
    const live = schoolCardHtml(card, 'https://app.glucarehub.com/s/x', tr, (n) => `${(n / 18).toFixed(1)} mmol/L`, 'pl');
    expect(live).toContain('<svg');
    expect(live).toContain('[school.printCard.low 3.9 mmol/L]');
    expect(live).not.toContain('[school.printCard.high');
    expect(live).toContain('3b · Typ 1');
    expect(schoolCardHtml(card, null, tr, String, 'pl')).not.toContain('<svg');
  });

  it('the QR code is a square of the requested size', () => {
    expect(qrSvg('https://x', 26)).toMatch(/width="26mm" height="26mm"/);
  });
});
