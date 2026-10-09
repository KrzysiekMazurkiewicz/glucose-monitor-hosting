import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Db } from '@/api/mock/db';
import { DEMO_SUB_ID, seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/*
 * Owner's decision 9.10.2026 (R2B-4): the alarm engine ignores the On-call schedule and the quiet hours of a person whose plan has no On-call / Notifications
 * screen – their alarm goes to everyone at once, and at night too. The pages say so next to the settings the engine then ignores.
 */

const A = DEMO_SUB_ID;
const B = 'sub_second';

/** A („iga”, older): every screen. B („olek”, the newest subscription of the account): a plan without `drop` */
function family(db: Db, drop: string[]) {
  seedCustomer(db, { menu: 'all' });
  db.others = [{ subscription: structuredClone(db.subscription!), instance: { ...structuredClone(db.instance!), subdomain: 'iga', url: 'https://iga.example.test' }, backups: [], provisioning: null }];
  db.subscription = { ...structuredClone(db.subscription!), id: B, entitlements: db.subscription!.entitlements.filter((e) => !drop.includes(e.key)) };
  db.instance = { ...structuredClone(db.instance!), id: 'ins_second', subdomain: 'olek', url: 'https://olek.example.test' };
  db.instanceOrder = [A, B];
}

describe('settings the alarm engine ignores without the plan screen (owner’s decision 9.10.2026)', () => {
  it('Notifications › quiet hours: the person whose plan has no Notifications gets the note that quiet hours do not work; the person with it does not', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => family(db, ['screen_alerts']));
    const first = renderApp(`/dashboard/alerts?i=${B}`, api);
    const note = await screen.findByTestId('alerts-quiet-no-plan');
    expect(note).toHaveTextContent('godziny ciszy nie działają');
    expect(note).toHaveTextContent('także w nocy');
    first.unmount();

    renderApp(`/dashboard/alerts?i=${A}`, api);
    expect(await screen.findByTestId('alerts-quiet')).toBeInTheDocument();
    expect(await screen.findByTestId('person-picker')).toBeInTheDocument();
    expect(screen.queryByTestId('alerts-quiet-no-plan')).not.toBeInTheDocument();
  });

  it('On-call: the page names the people whose plan has no On-call (their alarms go to everyone at once); with the screen for everybody there is no note', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => family(db, ['screen_shifts']));
    await api.addAlertRecipient({ name: 'Ciocia Ewa', locale: null, units: null, channel: { kind: 'sms', address: '+48 600 100 200' } });
    const first = renderApp('/dashboard/shifts', api);
    const note = await screen.findByTestId('shifts-no-plan');
    expect(note).toHaveTextContent('Olek');
    expect(note).not.toHaveTextContent('Iga');
    expect(note).toHaveTextContent('od razu do wszystkich');
    first.unmount();

    const all = makeApi((db) => family(db, []));
    await all.addAlertRecipient({ name: 'Ciocia Ewa', locale: null, units: null, channel: { kind: 'sms', address: '+48 600 100 200' } });
    renderApp('/dashboard/shifts', all);
    expect(await screen.findByTestId('shifts-switch')).toBeInTheDocument();
    expect(screen.queryByTestId('shifts-no-plan')).not.toBeInTheDocument();
  });
});
