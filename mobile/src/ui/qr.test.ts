import { qrPath } from './qr';

describe('qrPath', () => {
  it('a link becomes a square of modules drawn as one SVG path', () => {
    const { n, d } = qrPath('https://app.glucarehub.com/i/abc123');
    expect(n).toBeGreaterThanOrEqual(21);
    expect((n - 17) % 4).toBe(0);
    expect(d.startsWith('M0,0h1v1h-1z')).toBe(true); // finder pattern in the corner
    expect(qrPath('https://app.glucarehub.com/i/abc123').d).toBe(d);
  });
});
