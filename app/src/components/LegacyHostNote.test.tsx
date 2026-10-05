import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LegacyHostNote } from '@/components/LegacyHostNote';
import { setupI18n } from '@/test/render';

describe('LegacyHostNote', () => {
  beforeEach(async () => {
    await setupI18n('pl');
  });

  it('po skopiowaniu aria-label jest taki jak napis, a przycisk nie leży w akapicie', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(<LegacyHostNote host="kasia-gh.old.example" until="2026-12-03T00:00:00.000Z" lang="pl" />);
    const button = screen.getByTestId('legacy-copy');
    expect(button.closest('p')).toBeNull();
    expect(screen.getByTestId('legacy-host').tagName).toBe('DIV');
    expect(button).toHaveAccessibleName(/kasia-gh\.old\.example/);
    await user.click(button);
    expect(writeText).toHaveBeenCalledWith('kasia-gh.old.example');
    expect(button).toHaveTextContent('Skopiowano do schowka');
    expect(button).toHaveAccessibleName('Skopiowano do schowka');
    expect(button).toHaveAttribute('aria-live', 'polite');
  });
});
