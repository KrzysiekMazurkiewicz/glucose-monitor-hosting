import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '@/api/context';
import { MockApi } from '@/api/mock/mockApi';
import { emptyDb } from '@/api/mock/seed';
import { config, resolveBrandIsDraft } from '@/config';
import i18n from '@/i18n';
import { setupI18n } from '@/test/render';
import { DraftBar } from './DraftBar';

const api = new MockApi(emptyDb({ latencyMs: 0 }), () => undefined);
const show = (mode: 'mock' | 'http') =>
  render(
    <I18nextProvider i18n={i18n}>
      <ApiProvider api={api} control={undefined} mode={mode}>
        <DraftBar />
      </ApiProvider>
    </I18nextProvider>,
  );

describe('resolveBrandIsDraft (build-time switch VITE_BRAND_DRAFT)', () => {
  it('explicit value wins', () => {
    expect(resolveBrandIsDraft({ VITE_BRAND_DRAFT: 'true', VITE_API_MODE: 'http' })).toBe(true);
    expect(resolveBrandIsDraft({ VITE_BRAND_DRAFT: 'false', VITE_API_MODE: 'mock', DEV: true })).toBe(false);
    expect(resolveBrandIsDraft({ VITE_BRAND_DRAFT: ' 0 ' })).toBe(false);
  });
  it('unset: shown for the dev server and mock/demo builds, hidden for builds against the real API (staging / production)', () => {
    expect(resolveBrandIsDraft({ VITE_API_MODE: 'http' })).toBe(false);
    expect(resolveBrandIsDraft({ VITE_API_MODE: 'http', DEV: false })).toBe(false);
    expect(resolveBrandIsDraft({ VITE_API_MODE: 'mock' })).toBe(true);
    expect(resolveBrandIsDraft({})).toBe(true);
    expect(resolveBrandIsDraft({ VITE_API_MODE: 'http', DEV: true })).toBe(true);
  });
});

describe('DraftBar', () => {
  const original = config.brandIsDraft;
  beforeEach(async () => {
    await setupI18n('en');
  });
  afterEach(() => {
    (config as { brandIsDraft: boolean }).brandIsDraft = original;
    vi.restoreAllMocks();
  });

  it('mock API: the demo note is shown', () => {
    (config as { brandIsDraft: boolean }).brandIsDraft = false;
    show('mock');
    expect(screen.getByTestId('mock-note')).toHaveTextContent(/mock API|no real backend/i);
    expect(screen.queryByTestId('draft-note')).not.toBeInTheDocument();
  });

  it('real API (http) and not a draft: NO bar at all', () => {
    (config as { brandIsDraft: boolean }).brandIsDraft = false;
    const { container } = show('http');
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId('draft-bar')).not.toBeInTheDocument();
  });

  it('real API but the draft switch on: only the working-name note, never the "mock API" note', () => {
    (config as { brandIsDraft: boolean }).brandIsDraft = true;
    show('http');
    expect(screen.getByTestId('draft-note')).toBeInTheDocument();
    expect(screen.queryByTestId('mock-note')).not.toBeInTheDocument();
  });
});
