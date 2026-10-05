import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MedicalNotice } from '@/components/MedicalNotice';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import pl from '@/i18n/locales/pl.json';
import { setupI18n } from '@/test/render';

const TEXT = { pl, en, de } as const;
// the claim itself has to survive any rewording of the rest of the sentence
const CLAIM = { pl: 'To nie wyrób medyczny.', en: 'Not a medical device.', de: 'Kein Medizinprodukt.' } as const;

describe('MedicalNotice', () => {
  it.each(['pl', 'en', 'de'] as const)('%s: a note that opens with the claim and says not to decide on treatment on this data alone', async (lang) => {
    await setupI18n(lang);
    render(<MedicalNotice />);
    const note = screen.getByRole('note');
    expect(note).toHaveAttribute('data-testid', 'medical-notice');
    expect(note).toHaveAttribute('data-legal-review', 'med_notice');
    expect(note).toHaveTextContent(TEXT[lang].med_notice);
    expect(note.textContent?.startsWith(CLAIM[lang])).toBe(true);
  });
});
