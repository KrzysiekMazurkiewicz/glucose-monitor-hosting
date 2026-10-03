import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StatusDto } from '@/api/types';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/* public status page: overall banner and components come from GET /v1/status (real backend), uptime and incidents are mock-only */

const dto = (over: Partial<StatusDto>): StatusDto => ({
  status: 'operational',
  beta: true,
  capacity: { total: 60, taken: 12, free: 48 },
  instances: { online: 12, offline: 0 },
  components: [{ code: 'web', state: 'operational' }, { code: 'instances', state: 'operational' }],
  checkedAt: '2026-10-03T12:00:00.000Z',
  ...over,
});

/** what the http adapter gives: /v1/status, no mock-only extras */
const withStatus = (s: StatusDto) => {
  const api = makeApi();
  vi.spyOn(api, 'getStatus').mockResolvedValue(s);
  vi.spyOn(api, 'getStatusExtras').mockResolvedValue(null);
  return api;
};

beforeEach(async () => {
  await setupI18n('en');
});

describe('status page', () => {
  it('real backend, no orchestrator heartbeat yet: "all systems operational", web + instances only, no mock-only sections', async () => {
    renderApp('/status', withStatus(dto({})), false, 'http');
    expect(await screen.findByText('All systems operational')).toBeInTheDocument();
    expect(screen.queryByTestId('status-overall')).not.toBeInTheDocument();
    const comps = screen.getByRole('region', { name: 'Components' });
    expect(within(comps).getAllByRole('listitem').map((li) => li.dataset.testid)).toEqual(['sc-web', 'sc-instances']);
    expect(within(comps).getByText(/^Checked /)).toBeInTheDocument();
    expect(screen.queryByTestId('uptime')).not.toBeInTheDocument();
  });

  it('degraded: warning banner and the affected component (alarms) marked as degraded', async () => {
    renderApp('/status', withStatus(dto({
      status: 'degraded',
      components: [
        { code: 'web', state: 'operational' }, { code: 'instances', state: 'operational' },
        { code: 'alerts', state: 'degraded' }, { code: 'background', state: 'operational' },
      ],
    })), false, 'http');
    const banner = await screen.findByTestId('status-overall');
    expect(banner).toHaveTextContent('Partial disruption');
    expect(banner).toHaveTextContent('Some components are not working fully');
    expect(within(screen.getByTestId('sc-alerts')).getByText('Degraded')).toBeInTheDocument();
    expect(screen.getByTestId('sc-alerts')).toHaveTextContent('Alarms & glucose readings');
    expect(within(screen.getByTestId('sc-background')).getByText('Operational')).toBeInTheDocument();
  });

  it('outage: alert banner, outage badges; Polish labels', async () => {
    await setupI18n('pl');
    renderApp('/status', withStatus(dto({
      status: 'outage',
      instances: { online: 2, offline: 10 },
      components: [
        { code: 'web', state: 'operational' }, { code: 'instances', state: 'outage' },
        { code: 'alerts', state: 'outage' }, { code: 'background', state: 'outage' },
      ],
    })), false, 'http');
    const banner = await screen.findByTestId('status-overall');
    expect(banner).toHaveAttribute('role', 'alert');
    expect(banner).toHaveTextContent('Poważna awaria');
    expect(screen.getByTestId('sc-instances')).toHaveTextContent('Instancje Nightscout');
    expect(screen.getByTestId('sc-instances')).toHaveTextContent('Awaria');
    expect(screen.getByTestId('sc-background')).toHaveTextContent('Rozliczenia i zakładanie instancji');
    expect(screen.getByText('10')).toBeInTheDocument();
  });

  it('mock adapter: components from getStatus plus the mock-only uptime history and incidents', async () => {
    renderApp('/status');
    expect(await screen.findByTestId('status-overall')).toHaveTextContent('Partial disruption');
    expect(screen.getAllByTestId(/^sc-/)).toHaveLength(4);
    expect(screen.getByTestId('uptime')).toBeInTheDocument();
  });
});
