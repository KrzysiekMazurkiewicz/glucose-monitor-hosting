import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyScenario } from '@/api/mock/bootstrap';
import type { Db } from '@/api/mock/db';
import { seedCustomer } from '@/api/mock/seed';
import { ApiError, makeProblem } from '@/api/problem';
import type { IceCardInput, IcePublicFields } from '@/api/types';
import { makeApi, renderApp, setupI18n } from '@/test/render';

afterEach(() => vi.restoreAllMocks());

/* Opieka › Karta ICE: the card form with per-group "public" switches, the stranger's preview, the emergency link (consent, new, off),
 * the A6 print card and the public view /i/:token */

const TOKEN = 'tokIceViewTest1234567890abcdef1'; // a fixture; the mock itself makes 32-character tokens
const SECRET = 'TAJNA-UWAGA';
type Card = IceCardInput & { publicFields: IcePublicFields };
const CARD: Card = {
  fullName: 'Zosia Kowalska', birthDate: '2012-05-01', diabetesType: 'type1', helps: 'Podaj 3 tabletki glukozy.', equipment: 'pompa, sensor', allergies: 'penicylina',
  medications: 'insulina szybka', doctorName: 'dr Nowak', doctorPhone: '+48221234567', contacts: [{ name: 'Kamil', relation: 'tata', phone: '+48600100200' }],
  notes: SECRET, lang: 'pl',
  publicFields: { name: true, birthDate: false, diabetesType: true, helps: true, equipment: true, allergies: true, medications: true, doctor: false, contacts: true, notes: false },
};
const NOW = '2026-10-05T10:00:00.000Z';

/** a customer who already saved a card; `token` = an emergency link exists */
function withCard(db: Db, token: string | null = TOKEN, card: Partial<Card> = {}) {
  seedCustomer(db);
  db.ice = { [db.subscription!.id]: { card: { ...CARD, ...card }, token, linkCreatedAt: token ? NOW : null, lastViewedAt: null, viewCount: 0, updatedAt: NOW } };
}

describe('Karta ICE (/dashboard/ice): the card form', () => {
  it('a new card starts with an empty name and a hint; wrong fields are caught before the server and the first one gets the focus', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    const save = vi.spyOn(api, 'saveIce');
    renderApp('/dashboard/ice', api);

    const form = await screen.findByTestId('ice-form');
    const name = within(form).getByTestId('ice-fullname');
    // CONTRACT CHANGE (decyzja właściciela 5.10.2026): wcześniej pole było wypełnione nazwą subdomeny ('Kasia-cgm'); teraz nowa karta ma puste imię z podpowiedzią.
    expect(name).toHaveValue('');
    expect(name).toHaveAttribute('placeholder', 'np. Anna Kowalska');
    expect(screen.getByTestId('ice-preview-none')).toHaveTextContent('Zapisz kartę, aby zobaczyć podgląd.');

    await user.clear(name);
    await user.click(within(form).getByTestId('ice-save'));
    expect(await screen.findByText('Wpisz imię i nazwisko.')).toBeInTheDocument();
    expect(screen.getByTestId('ice-fix')).toHaveTextContent('Popraw zaznaczone pola.');
    expect(name).toHaveFocus();
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(save).not.toHaveBeenCalled();

    await user.type(name, 'Zosia');
    await user.click(within(form).getByTestId('ice-contact-add'));
    await user.type(within(form).getByTestId('ice-contact-phone-0'), 'abc');
    await user.type(within(form).getByTestId('ice-doctor-phone-input'), '12345');
    fireEvent.change(within(form).getByTestId('ice-birth-input'), { target: { value: '2999-01-01' } });
    await user.click(within(form).getByTestId('ice-save'));
    expect(await screen.findByText('Wpisz, kto to jest.')).toBeInTheDocument();
    expect(screen.getAllByText('Numer: 6 do 15 cyfr, na początku może być +.')).toHaveLength(2);
    expect(screen.getByText('Podaj poprawną datę z przeszłości.')).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();

    // fixed: the phones go to the server as typed and come back normalised
    await user.type(within(form).getByTestId('ice-contact-name-0'), 'Kamil');
    await user.clear(within(form).getByTestId('ice-contact-phone-0'));
    await user.type(within(form).getByTestId('ice-contact-phone-0'), '600 100 200');
    await user.clear(within(form).getByTestId('ice-doctor-phone-input'));
    await user.type(within(form).getByTestId('ice-doctor-phone-input'), '+48 22 123-45-67');
    fireEvent.change(within(form).getByTestId('ice-birth-input'), { target: { value: '' } });
    await user.click(within(form).getByTestId('ice-save'));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
      fullName: 'Zosia', birthDate: null, doctorPhone: '+48 22 123-45-67', contacts: [{ name: 'Kamil', relation: '', phone: '600 100 200' }],
    }), expect.any(String)));
    await waitFor(() => expect(within(form).getByTestId('ice-contact-phone-0')).toHaveValue('600100200'));
    expect(within(form).getByTestId('ice-doctor-phone-input')).toHaveValue('+48221234567');
    expect(screen.queryByTestId('ice-fix')).not.toBeInTheDocument();
  });

  it('keeps empty contact rows out of the payload, allows five contacts and removes one', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => withCard(db, null, { contacts: [] }));
    const save = vi.spyOn(api, 'saveIce');
    renderApp('/dashboard/ice', api);
    const form = await screen.findByTestId('ice-form');
    for (let i = 0; i < 5; i++) await user.click(within(form).getByTestId('ice-contact-add'));
    expect(within(form).queryByTestId('ice-contact-add')).not.toBeInTheDocument(); // the sixth is not offered
    await user.type(within(form).getByTestId('ice-contact-name-1'), 'Ola');
    await user.type(within(form).getByTestId('ice-contact-phone-1'), '500 600 700');
    await user.click(within(form).getByTestId('ice-contact-remove-4'));
    expect(within(form).getByTestId('ice-contact-add')).toBeInTheDocument();
    await user.click(within(form).getByTestId('ice-save'));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ contacts: [{ name: 'Ola', relation: '', phone: '500 600 700' }] }), expect.any(String)));
    await waitFor(() => expect(within(screen.getByTestId('ice-preview')).getByTestId('ice-contact-0')).toHaveTextContent('Ola'));
  });

  it('the preview is the stranger’s view: hidden groups are not in it, each switch changes it after saving, unsaved edits are flagged', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    renderApp('/dashboard/ice', api);
    const form = await screen.findByTestId('ice-form');

    await user.clear(within(form).getByTestId('ice-fullname'));
    await user.type(within(form).getByTestId('ice-fullname'), 'Zosia Kowalska');
    fireEvent.change(within(form).getByTestId('ice-birth-input'), { target: { value: '2012-05-01' } });
    await user.selectOptions(within(form).getByTestId('ice-diabetes-input'), 'type1');
    await user.type(within(form).getByTestId('ice-helps-input'), 'Podaj 3 tabletki glukozy.');
    await user.type(within(form).getByTestId('ice-allergies-input'), 'penicylina');
    await user.type(within(form).getByTestId('ice-notes-input'), SECRET);
    await user.type(within(form).getByTestId('ice-doctor-name-input'), 'dr Nowak');
    await user.type(within(form).getByTestId('ice-doctor-phone-input'), '221234567');

    // defaults: name, type, helps, equipment, allergies, medication and contacts are public; birth date, doctor and notes are not
    for (const k of ['name', 'diabetesType', 'helps', 'equipment', 'allergies', 'medications', 'contacts']) expect(within(form).getByTestId(`ice-public-${k}`)).toBeChecked();
    for (const k of ['birthDate', 'doctor', 'notes']) expect(within(form).getByTestId(`ice-public-${k}`)).not.toBeChecked();

    await user.click(within(form).getByTestId('ice-save'));
    const prev = await screen.findByTestId('ice-card');
    expect(within(prev).getByTestId('ice-name')).toHaveTextContent('Zosia Kowalska');
    expect(within(prev).getByTestId('ice-diabetes')).toHaveTextContent('Cukrzyca: typ 1');
    expect(within(prev).getByTestId('ice-helps')).toHaveTextContent('Podaj 3 tabletki glukozy.');
    expect(within(prev).getByTestId('ice-allergies')).toHaveTextContent('penicylina');
    for (const hidden of ['ice-birth', 'ice-notes', 'ice-doctor']) expect(within(prev).queryByTestId(hidden)).not.toBeInTheDocument();
    for (const text of [SECRET, 'Nowak', '2012', '221234567']) expect(prev.textContent).not.toContain(text);
    // the saved card is shown first, the "unsaved" note leaves with the next render (the page is told about the form afterwards)
    await waitFor(() => expect(screen.queryByTestId('ice-unsaved')).not.toBeInTheDocument());

    // a switch alone is an unsaved change: the preview keeps showing the saved card until the owner saves
    await user.click(within(form).getByTestId('ice-public-notes'));
    expect(await screen.findByTestId('ice-unsaved')).toHaveTextContent('Masz niezapisane zmiany. Podgląd pokazuje ostatnio zapisaną kartę.');
    expect(within(prev).queryByTestId('ice-notes')).not.toBeInTheDocument();
    await user.click(within(form).getByTestId('ice-public-doctor'));
    await user.click(within(form).getByTestId('ice-public-birthDate'));
    await user.click(within(form).getByTestId('ice-public-name'));
    await user.click(within(form).getByTestId('ice-save'));
    await waitFor(() => expect(within(screen.getByTestId('ice-card')).getByTestId('ice-notes')).toHaveTextContent(SECRET));
    const after = screen.getByTestId('ice-card');
    expect(within(after).getByTestId('ice-doctor')).toHaveTextContent('dr Nowak');
    expect(within(after).getByTestId('ice-birth')).toHaveTextContent('1 maja 2012');
    expect(within(after).queryByTestId('ice-name')).not.toBeInTheDocument(); // the name switched off disappears too
    expect(within(after).queryAllByRole('link')).toHaveLength(0); // the panel preview never dials
    await waitFor(() => expect(screen.queryByTestId('ice-unsaved')).not.toBeInTheDocument());
    expect(api.getDb().ice![api.getDb().subscription!.id]!.card.publicFields).toMatchObject({ name: false, birthDate: true, doctor: true, notes: true });
  });

  it('turning every switch off leaves a card that says the owner shared nothing', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    renderApp('/dashboard/ice', makeApi((db) => withCard(db, null)));
    const form = await screen.findByTestId('ice-form');
    for (const k of ['name', 'diabetesType', 'helps', 'equipment', 'allergies', 'medications', 'contacts']) await user.click(within(form).getByTestId(`ice-public-${k}`));
    await user.click(within(form).getByTestId('ice-save'));
    await waitFor(() => expect(within(screen.getByTestId('ice-card')).getByTestId('ice-empty')).toHaveTextContent('Właściciel nie udostępnił na tej karcie żadnych danych.'));
  });
});

describe('Karta ICE: the emergency link', () => {
  it('needs a saved card and the owner’s consent; then shows the link with a QR and the print card', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    renderApp('/dashboard/ice', api);

    // nothing saved yet: no link
    const link = await screen.findByTestId('ice-link');
    expect(within(link).getByTestId('ice-need-save')).toHaveTextContent('Najpierw zapisz kartę z imieniem i nazwiskiem.');
    expect(within(link).getByTestId('ice-consent')).toBeDisabled();
    expect(within(link).getByTestId('ice-create')).toBeDisabled();
    // CONTRACT CHANGE (decyzja właściciela 5.10.2026): imię nie jest już wstępnie wypełnione nazwą subdomeny, więc właściciel je wpisuje
    await user.type(within(screen.getByTestId('ice-form')).getByTestId('ice-fullname'), 'Kasia Nowak');
    await user.click(within(screen.getByTestId('ice-form')).getByTestId('ice-save'));
    await within(screen.getByTestId('ice-preview')).findByTestId('ice-card');

    // saved, but the link needs the explicit consent
    expect(within(link).queryByTestId('ice-need-save')).not.toBeInTheDocument();
    expect(within(link).getByTestId('ice-create')).toBeDisabled();
    expect(link).toHaveTextContent('Rozumiem: każdy, kto ma link, zobaczy pola oznaczone jako publiczne.');
    await user.click(within(link).getByTestId('ice-consent'));
    expect(within(link).getByTestId('ice-create')).toBeEnabled();
    await user.click(within(link).getByTestId('ice-create'));

    const url = await within(link).findByTestId('ice-url');
    expect(url.textContent).toMatch(/\/i\/[A-Za-z0-9_-]{32}$/);
    expect(within(link).getByTestId('ice-qr')).toBeInTheDocument();
    expect(within(link).getByTestId('ice-stats')).toHaveTextContent('Otwarć: 0 · Jeszcze nie otwarty');
    expect(within(link).queryByTestId('ice-consent')).not.toBeInTheDocument();
    expect(within(link).getByTestId('ice-privacy')).toHaveTextContent('Każdy, kto ma link, widzi pola oznaczone jako publiczne.');
    // the A6 print card carries the same QR and the public groups only
    const printCard = screen.getByTestId('ice-printcard');
    expect(within(printCard).getByTestId('ice-print-qr')).toBeInTheDocument();
    expect(printCard).toHaveTextContent('Kasia Nowak');
    expect(printCard.querySelector('style')?.textContent).toContain('size: A6');
    // and what the link serves is that card
    const token = url.textContent!.split('/i/')[1]!;
    await expect(api.getIcePublicCard(token)).resolves.toMatchObject({ name: 'Kasia Nowak', notes: null, doctor: null, birthDate: null });
  });

  it('a new link and turning the link off ask first; cancelling changes nothing, confirming kills the old link at once', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => withCard(db));
    renderApp('/dashboard/ice', api);
    const link = await screen.findByTestId('ice-link');
    expect((await within(link).findByTestId('ice-url')).textContent).toMatch(new RegExp(`/i/${TOKEN}$`));

    // new link: Back keeps the old one
    await user.click(within(link).getByTestId('ice-renew'));
    const dialog = await screen.findByTestId('ice-confirm');
    expect(dialog).toHaveTextContent('Utworzyć nowy link?');
    expect(dialog).toHaveTextContent('wydrukowane karty z dotychczasowym kodem QR przestaną działać');
    await user.click(within(dialog).getByRole('button', { name: 'Wróć' }));
    await waitFor(() => expect(screen.queryByTestId('ice-confirm')).not.toBeInTheDocument());
    expect(within(link).getByTestId('ice-url').textContent).toMatch(new RegExp(`/i/${TOKEN}$`));
    await expect(api.getIcePublicCard(TOKEN)).resolves.toMatchObject({ name: 'Zosia Kowalska' });

    // new link: confirmed, the old token is a 404 and the new one works
    await user.click(within(link).getByTestId('ice-renew'));
    await user.click(await screen.findByTestId('ice-confirm-go'));
    await waitFor(() => expect(within(link).getByTestId('ice-url').textContent).not.toMatch(new RegExp(`/i/${TOKEN}$`)));
    const second = within(link).getByTestId('ice-url').textContent!.split('/i/')[1]!;
    expect(second).toMatch(/^[A-Za-z0-9_-]{32}$/);
    await expect(api.getIcePublicCard(TOKEN)).rejects.toMatchObject({ problem: { status: 404 } });
    await expect(api.getIcePublicCard(second)).resolves.toMatchObject({ name: 'Zosia Kowalska' });

    // turn off: asks, then the link, the QR and the print card are gone
    await user.click(within(link).getByTestId('ice-revoke'));
    const off = await screen.findByTestId('ice-confirm');
    expect(off).toHaveTextContent('Wyłączyć link?');
    await user.click(within(off).getByTestId('ice-confirm-go'));
    expect(await within(link).findByTestId('ice-create')).toBeInTheDocument();
    expect(within(link).queryByTestId('ice-url')).not.toBeInTheDocument();
    expect(within(link).queryByTestId('ice-qr')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ice-printcard')).not.toBeInTheDocument();
    expect(within(link).getByTestId('ice-create')).toBeDisabled(); // a fresh link needs a fresh consent
    await expect(api.getIcePublicCard(second)).rejects.toMatchObject({ problem: { status: 404 } });
  });

  it('the demo scenario ?mock=ice is a filled-in card with a live link whose public view hides the private groups', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => void applyScenario(db, ['ice']));
    renderApp('/dashboard/ice', api);
    const link = await screen.findByTestId('ice-link');
    expect(await within(link).findByTestId('ice-url')).toHaveTextContent(/\/i\/demoIceCardZosiaKowalska7Qp2xR9vL4$/);
    expect(within(link).getByTestId('ice-stats')).toHaveTextContent(/^Otwarć: 2/);
    expect(within(screen.getByTestId('ice-preview')).getByTestId('ice-name')).toHaveTextContent('Zosia Kowalska');
    const open = await api.getIcePublicCard('demoIceCardZosiaKowalska7Qp2xR9vL4');
    expect(open).toMatchObject({ birthDate: null, doctor: null, notes: null });
    expect(open.contacts).toHaveLength(2);
  });

  it('shows the opens counter and the time of the last open', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => {
      withCard(db);
      const row = db.ice![db.subscription!.id]!;
      row.viewCount = 3;
      row.lastViewedAt = '2026-10-04T08:30:00.000Z';
    });
    renderApp('/dashboard/ice', api);
    const stats = await screen.findByTestId('ice-stats');
    expect(stats).toHaveTextContent(/^Otwarć: 3 · Ostatnio otwarty: /);
  });

  it('says so when the address is off because the account waits for deletion, and the owner can still turn the link off', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => withCard(db));
    const real = api.listIce.bind(api);
    vi.spyOn(api, 'listIce').mockImplementation(async (...a) => {
      const r = await real(...a);
      return { items: r.items.map((x) => ({ ...x, link: x.link ? { ...x.link, active: false } : null })) };
    });
    renderApp('/dashboard/ice', api);
    const link = await screen.findByTestId('ice-link');
    expect(await within(link).findByTestId('ice-link-inactive')).toHaveTextContent('Ten link nie działa, bo konto czeka na usunięcie.');
    expect(within(link).getByTestId('ice-revoke')).toBeEnabled();
    // nie zachęcamy do wydruku karty z martwym adresem
    expect(within(link).queryByTestId('ice-print')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ice-printcard')).not.toBeInTheDocument();
  });

  it('shows no such note while the link works', async () => {
    await setupI18n('pl');
    renderApp('/dashboard/ice', makeApi((db) => withCard(db)));
    const link = await screen.findByTestId('ice-link');
    expect(await within(link).findByTestId('ice-url')).toBeInTheDocument();
    expect(within(link).queryByTestId('ice-link-inactive')).not.toBeInTheDocument();
  });

  it('a failed link action shows the problem and keeps the page', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => withCard(db));
    vi.spyOn(api, 'revokeIceLink').mockRejectedValueOnce(new ApiError(makeProblem('internal_error', 500, 'x')));
    renderApp('/dashboard/ice', api);
    const link = await screen.findByTestId('ice-link');
    await user.click(await within(link).findByTestId('ice-revoke'));
    await user.click(await screen.findByTestId('ice-confirm-go'));
    expect(await within(link).findByTestId('problem-alert')).toHaveAttribute('data-problem-code', 'internal_error');
    expect(within(link).getByTestId('ice-url')).toBeInTheDocument(); // still on
  });
});

describe('Karta ICE: people and the plan', () => {
  async function twoPeople() {
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const first = api.getDb().subscription!.id;
    await api.checkout({ planId: 'trial-14d', subdomain: 'second-kid', apiSecret: 'free-secret-1234567', method: 'card' }, 'ice-person-0001');
    const second = api.getDb().subscription!.id;
    return { api, first, second };
  }

  it('each person has their own card and link; another person’s or a foreign subscription is a 404', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const { api, first, second } = await twoPeople();
    await api.saveIce({ ...CARD, fullName: 'Pierwsza' }, first);
    await api.saveIce({ ...CARD, fullName: 'Druga', notes: '' }, second);
    const one = await api.createIceLink(first);
    expect((await api.listIce(second)).items[0]!.link).toBeNull(); // a link of the first person is not the second one's
    await expect(api.listIce('f'.repeat(8) + '-0000-4000-8000-' + 'f'.repeat(12))).rejects.toMatchObject({ problem: { status: 404 } });

    renderApp('/dashboard/ice', api);
    const picker = await screen.findByTestId('person-picker');
    await waitFor(() => expect(screen.getByTestId('ice-name')).toHaveTextContent('Pierwsza'));
    expect(screen.getByTestId('ice-url').textContent).toBe(one.link!.url);
    await user.click(within(picker).getByRole('button', { name: 'Second-kid' }));
    await waitFor(() => expect(screen.getByTestId('ice-name')).toHaveTextContent('Druga'));
    expect(screen.getByTestId('ice-fullname')).toHaveValue('Druga');
    expect(screen.queryByTestId('ice-url')).not.toBeInTheDocument(); // the second person has no link
    expect(screen.queryByTestId('ice-printcard')).not.toBeInTheDocument();
  });

  it('a person whose plan has no ICE screen gets the plan message, never another person’s card', async () => {
    await setupI18n('pl');
    const { api, first, second } = await twoPeople();
    await api.saveIce({ ...CARD, fullName: 'Druga' }, second);
    const other = api.getDb().others!.find((o) => o.subscription.id === first)!;
    other.subscription.entitlements = other.subscription.entitlements.filter((e) => e.key !== 'screen_ice');
    // the screen lists only the people whose plan has it (AUD-025): the second person, with no picker, is the default
    const page = renderApp('/dashboard/ice', api);
    await waitFor(() => expect(screen.getByTestId('ice-fullname')).toHaveValue('Druga'));
    expect(screen.queryByTestId('person-picker')).not.toBeInTheDocument();
    expect(screen.queryByTestId('problem-alert')).not.toBeInTheDocument();
    page.unmount();
    // the first person named in the address: the plan message, not the second person's card
    renderApp(`/dashboard/ice?i=${first}`, api);
    expect(await screen.findByTestId('plan-upgrade-prompt')).toHaveTextContent('Karta ICE');
    expect(screen.queryByTestId('ice-form')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ice-link')).not.toBeInTheDocument();
  });

  it('a plan without the screen: the page asks for a plan, the owner calls are 403, but the public link and turning it off still work', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => withCard(db));
    const sub = api.getDb().subscription!;
    expect(sub.entitlements.some((e) => e.key === 'screen_ice')).toBe(true); // the plan has the screen to begin with
    sub.entitlements = sub.entitlements.filter((e) => e.key !== 'screen_ice');
    const { unmount } = renderApp('/dashboard/ice', api);
    expect(await screen.findByTestId('plan-upgrade-prompt')).toHaveTextContent('Karta ICE');
    expect(screen.queryByTestId('ice-form')).not.toBeInTheDocument();
    unmount();

    const no = { problem: { status: 403, code: 'screen_not_entitled' } };
    await expect(api.listIce()).rejects.toMatchObject(no);
    await expect(api.listIce(sub.id)).rejects.toMatchObject(no);
    await expect(api.saveIce(CARD, sub.id)).rejects.toMatchObject(no);
    await expect(api.createIceLink(sub.id)).rejects.toMatchObject(no);
    // what was already printed keeps working, and the owner can still switch it off
    await expect(api.getIcePublicCard(TOKEN)).resolves.toMatchObject({ name: 'Zosia Kowalska' });
    await api.revokeIceLink(sub.id);
    await expect(api.getIcePublicCard(TOKEN)).rejects.toMatchObject({ problem: { status: 404 } });
  });

  it('shows the ICE link in Udostępnianie › Kto jeszcze widzi dane, as a status only', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => withCard(db));
    renderApp('/dashboard/share', api);
    const ice = await screen.findByTestId('share-others-ice');
    expect(ice).toHaveTextContent(/Link do karty ICE \(Kasia-cgm\) – aktywny od /);
    expect(ice).toHaveTextContent('Zarządzaj w Karcie ICE');
    expect(screen.getByTestId('share-others').textContent).not.toContain(TOKEN);
    expect(screen.getByTestId('share-others').textContent).not.toContain('Kowalska');
    expect(within(ice).getByRole('link', { name: 'Zarządzaj w Karcie ICE' })).toHaveAttribute('href', '/dashboard/ice');
  });
});

describe('Karta ICE: the public view (/i/:token)', () => {
  it('shows only the public groups with tap-to-call phones, no site chrome, noindex, and counts the visit', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => withCard(db));
    document.title = 'before';
    const { unmount } = renderApp(`/i/${TOKEN}`, api);
    const card = await screen.findByTestId('ice-card');
    expect(within(card).getByTestId('ice-name')).toHaveTextContent('Zosia Kowalska');
    expect(within(card).getByTestId('ice-diabetes')).toHaveTextContent('Cukrzyca: typ 1');
    expect(within(card).getByTestId('ice-helps')).toHaveTextContent('Podaj 3 tabletki glukozy.');
    expect(within(card).getByTestId('ice-allergies')).toHaveTextContent('penicylina');
    expect(within(card).getByTestId('ice-medications')).toHaveTextContent('insulina szybka');
    expect(within(card).getByTestId('ice-equipment')).toHaveTextContent('pompa, sensor');
    const call = within(card).getByRole('link', { name: /Kamil/ });
    expect(call).toHaveAttribute('href', 'tel:+48600100200');
    expect(call).toHaveTextContent('tata');
    expect(call).toHaveTextContent('+48 600 100 200');
    expect(within(card).getByTestId('ice-updated')).toHaveTextContent('Karta zaktualizowana: 5 października 2026');
    expect(card).toHaveTextContent('To nie jest porada medyczna.');

    // the groups the owner kept private are nowhere in the page
    for (const hidden of ['ice-birth', 'ice-notes', 'ice-doctor']) expect(screen.queryByTestId(hidden)).not.toBeInTheDocument();
    for (const text of [SECRET, 'Nowak', '2012', '221234567']) expect(document.body.textContent).not.toContain(text);

    expect(screen.queryByRole('navigation')).not.toBeInTheDocument(); // no site header, no account menu
    expect(screen.queryByTestId('account-nav')).not.toBeInTheDocument();
    expect(document.title).toBe('Karta ICE'); // never the person’s name
    expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute('content', 'noindex');
    expect(document.head.querySelector('meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer');
    expect(api.getDb().ice![api.getDb().subscription!.id]).toMatchObject({ viewCount: 1 });
    expect(api.getDb().ice![api.getDb().subscription!.id]!.lastViewedAt).not.toBeNull();

    unmount();
    expect(document.title).toBe('before');
    expect(document.head.querySelector('meta[name="robots"]')).toBeNull();
    expect(document.head.querySelector('meta[name="referrer"]')).toBeNull();
  });

  it('shows what the owner switched on (birth date, doctor with a call button, notes)', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => withCard(db, TOKEN, { publicFields: { ...CARD.publicFields, birthDate: true, doctor: true, notes: true } }));
    renderApp(`/i/${TOKEN}`, api);
    const card = await screen.findByTestId('ice-card');
    expect(within(card).getByTestId('ice-birth')).toHaveTextContent('1 maja 2012');
    expect(within(card).getByTestId('ice-notes')).toHaveTextContent(SECRET);
    expect(within(card).getByTestId('ice-doctor-call')).toHaveAttribute('href', 'tel:+48221234567');
    expect(within(card).getByTestId('ice-doctor-call')).toHaveTextContent('dr Nowak');
  });

  it('a card in English, switchable to Polish; the page language follows the card, not the browser', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    renderApp(`/i/${TOKEN}`, makeApi((db) => withCard(db, TOKEN, { lang: 'en' })));
    const card = await screen.findByTestId('ice-card');
    expect(card).toHaveAttribute('lang', 'en');
    expect(card).toHaveTextContent('Emergency card');
    expect(within(card).getByTestId('ice-diabetes')).toHaveTextContent('Diabetes: type 1');
    expect(within(card).getByTestId('ice-allergies')).toHaveTextContent('Allergies');
    expect(within(card).getByTestId('ice-updated')).toHaveTextContent('Card updated: October 5, 2026');
    await user.click(screen.getByTestId('ice-lang'));
    expect(screen.getByTestId('ice-card')).toHaveAttribute('lang', 'pl');
    expect(screen.getByTestId('ice-card')).toHaveTextContent('Karta awaryjna');
    expect(screen.getByTestId('ice-lang')).toHaveTextContent('English');
  });

  it('a card with every group switched off says that nothing is shared', async () => {
    await setupI18n('en');
    const off = Object.fromEntries(Object.keys(CARD.publicFields).map((k) => [k, false])) as unknown as IcePublicFields;
    renderApp(`/i/${TOKEN}`, makeApi((db) => withCard(db, TOKEN, { publicFields: off, lang: 'en' })));
    expect(await screen.findByTestId('ice-empty')).toHaveTextContent('The owner has not shared any data on this card.');
  });

  it('an unknown or turned-off link says it does not work, without a hint which; a failure offers a retry', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => withCard(db, null)); // a card exists, its link is off
    const first = renderApp(`/i/${TOKEN}`, api);
    expect(await screen.findByTestId('ice-gone')).toHaveTextContent('Ten link nie działa');
    expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute('content', 'noindex');
    expect(document.body.textContent).not.toContain('Zosia');
    first.unmount();

    const second = renderApp('/i/nopeNopeNopeNopeNope00', api);
    expect(await screen.findByTestId('ice-gone')).toHaveTextContent('Ten link nie działa');
    second.unmount();

    const ok = makeApi((db) => withCard(db));
    vi.spyOn(ok, 'getIcePublicCard').mockRejectedValueOnce(new ApiError(makeProblem('network_error', 0, 'x')));
    renderApp(`/i/${TOKEN}`, ok);
    expect(await screen.findByTestId('ice-failed')).toHaveTextContent('Nie udało się wczytać karty');
    await user.click(screen.getByRole('button', { name: 'Spróbuj ponownie' }));
    expect(await screen.findByTestId('ice-card')).toBeInTheDocument();
  });

  it('prints from the page', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    renderApp(`/i/${TOKEN}`, makeApi((db) => withCard(db)));
    await user.click(await screen.findByTestId('ice-print-public'));
    expect(print).toHaveBeenCalledTimes(1);
  });
});

describe('Karta ICE: translated', () => {
  it('the panel in English', async () => {
    await setupI18n('en');
    renderApp('/dashboard/ice', makeApi((db) => withCard(db)));
    expect(await screen.findByRole('heading', { level: 1, name: 'ICE card' })).toBeInTheDocument();
    expect(await screen.findByTestId('ice-link')).toHaveTextContent('Emergency link');
    expect(screen.getByTestId('ice-preview')).toHaveTextContent('What a stranger sees');
    expect(screen.getByTestId('ice-public-name')).toHaveAccessibleName('Show on the public card: Name on the card');
  });

  it('the panel in German', async () => {
    await setupI18n('de');
    renderApp('/dashboard/ice', makeApi((db) => withCard(db)));
    expect(await screen.findByRole('heading', { level: 1, name: 'ICE-Karte' })).toBeInTheDocument();
    expect(await screen.findByTestId('ice-link')).toHaveTextContent('Notfalllink');
    // the emergency card itself is shown in the language of the card, not of the panel: Polish here
    expect(screen.getByTestId('ice-preview')).toHaveTextContent('Karta awaryjna');
  });
});
