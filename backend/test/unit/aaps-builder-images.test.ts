import { describe, expect, it } from 'vitest';
import { parseBuilderImages } from '../../src/config.js';
import { builderImageFor } from '../../src/services/aaps/versions.js';

const image = (prefix: string) => ({ prefix, image: `glucohost-apk-builder:aaps-${prefix}` });

describe('AAPS_BUILDER_IMAGES', () => {
  it('domyślnie obejmuje tylko linię 3.4; 4.0.0 nie jest wyłączone w kodzie, tylko brakuje mu wpisu', () => {
    const images = parseBuilderImages('3.4=glucohost-apk-builder:aaps-3.4');
    expect(builderImageFor('3.4.2.0', images)?.image).toBe('glucohost-apk-builder:aaps-3.4');
    expect(builderImageFor('3.4.3.0-rc1', images)?.image).toBe('glucohost-apk-builder:aaps-3.4');
    expect(builderImageFor('3.3.2.1', images)).toBeNull();
    expect(builderImageFor('3.40.0', images)).toBeNull();
    expect(builderImageFor('4.0.0', images)).toBeNull();
    const withFour = parseBuilderImages('3.4=glucohost-apk-builder:aaps-3.4,4.0=glucohost-apk-builder:aaps-4.0');
    expect(builderImageFor('4.0.0', withFour)).toEqual(image('4.0'));
    expect(builderImageFor('4.0.1', withFour)?.image).toBe('glucohost-apk-builder:aaps-4.0');
  });

  it('wygrywa najdłuższy prefiks; pusty napis = brak obrazów; zły wpis zatrzymuje start', () => {
    const images = parseBuilderImages('3.4=glucohost-apk-builder:aaps-3.4, 3.4.2=glucohost-apk-builder:aaps-3.4.2');
    expect(builderImageFor('3.4.2.0', images)?.prefix).toBe('3.4.2');
    expect(builderImageFor('3.4.1.0', images)?.prefix).toBe('3.4');
    expect(parseBuilderImages('')).toEqual([]);
    expect(parseBuilderImages('  ,  ')).toEqual([]);
    expect(() => parseBuilderImages('3.4')).toThrow(/AAPS_BUILDER_IMAGES/);
    expect(() => parseBuilderImages('3=glucohost-apk-builder:aaps-3')).toThrow(/AAPS_BUILDER_IMAGES/);
    expect(() => parseBuilderImages('3.4=glucohost-apk-builder:aaps-3.4,3.4=other:tag')).toThrow(/duplicate/);
    expect(() => parseBuilderImages('4.0.0=obraz;rm -rf')).toThrow(/AAPS_BUILDER_IMAGES/);
  });
});
