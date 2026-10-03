import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/* Opieka › Pakiet szkolny: the card form, the teacher link (create / renew / turn off), the teacher view /s/:token */

describe('School pack (/dashboard/school)', () => {
  it('fills in the card, creates the teacher link with a QR, renews and turns it off', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    const save = vi.spyOn(api, 'saveSchool');
    renderApp('/dashboard/school', api);

    const form = await screen.findByTestId('school-form');
    await user.clear(within(form).getByLabelText('Imię i nazwisko'));
    await user.type(within(form).getByLabelText('Imię i nazwisko'), 'Zosia M.');
    await user.type(within(form).getByLabelText('Klasa'), '3b');
    await user.type(within(form).getByLabelText('Co zrobić przy niskim cukrze'), '3 tabletki glukozy z plecaka.');
    await user.type(within(form).getByLabelText('Gdzie jest glukagon'), 'Gabinet 12');
    await user.click(within(form).getByTestId('school-add-phone'));
    await user.type(within(form).getByLabelText('Kto 1'), 'Kamil');
    await user.type(within(form).getByLabelText('Numer 1'), '600 100 200');
    await user.click(within(form).getByTestId('school-save'));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ childName: 'Zosia M.', className: '3b', lowText: '3 tabletki glukozy z plecaka.', contacts: [{ name: 'Kamil', phone: '600 100 200' }], lowThreshold: 70, highThreshold: 250 }), expect.any(String)));

    // what the teacher sees: fine + the low state with the parent's words
    const prev = screen.getByTestId('school-preview');
    expect(within(prev).getAllByTestId('teacher-card')[0]).toHaveTextContent('W porządku. Nic nie trzeba robić.');
    expect(within(prev).getAllByTestId('teacher-card')[1]).toHaveTextContent(/Niski cukier.*3 tabletki glukozy z plecaka\..*Glukagon: Gabinet 12/);

    const link = screen.getByTestId('school-link');
    await user.click(within(link).getByTestId('school-create'));
    const url = await within(link).findByTestId('school-url');
    expect(url.textContent).toMatch(/\/s\/[A-Za-z0-9_-]{24}$/);
    expect(within(link).getByTestId('school-qr')).toBeInTheDocument();
    expect(within(link).getByTestId('school-viewed')).toHaveTextContent('Jeszcze nie otwarty');
    expect(within(link).getByTestId('school-expires')).toHaveTextContent(new RegExp(`^Ważny do .*${new Date(Date.now() + 180 * 86_400_000).getFullYear()}`));
    const first = url.textContent;
    await user.click(within(link).getByTestId('school-renew'));
    await waitFor(() => expect(within(link).getByTestId('school-url').textContent).not.toBe(first));
    await user.click(within(link).getByTestId('school-revoke'));
    expect(await within(link).findByTestId('school-create')).toBeInTheDocument();
    expect(screen.getByTestId('school-printcard')).toHaveTextContent('Zosia M.');
  });

  it('an empty name stays empty for the parent and the teacher sees „Dziecko”, never the subdomain', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => seedCustomer(db));
    renderApp('/dashboard/school', api);
    const form = await screen.findByTestId('school-form');
    expect(within(form).getByLabelText('Imię i nazwisko')).toHaveValue('');
    expect(form).not.toHaveTextContent('kasia-cgm');
    await userEvent.setup().click(screen.getByTestId('school-create'));
    const url = await screen.findByTestId('school-url');
    const token = url.textContent!.split('/s/')[1]!;
    const view = await api.getTeacherView(token);
    expect(view.childName).toBe('Dziecko');
    expect(JSON.stringify(view).toLowerCase()).not.toContain('kasia-cgm');
  });

  it('the teacher view (/s/:token): the state card and tap-to-call phones; an unknown link says it does not work', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => {
      seedCustomer(db);
      db.school = { [db.subscription!.id]: { card: { childName: 'Zosia', className: '3b', condition: '', lowText: 'Glukoza z plecaka.', highText: '', glucagon: 'Gabinet 12', contacts: [{ name: 'Kamil', phone: '600 100 200' }], lowThreshold: 70, highThreshold: 250 }, token: 'tokTeacherViewTest1234567', tokenAt: new Date().toISOString(), viewedAt: null } };
    });
    const { unmount } = renderApp('/s/tokTeacherViewTest1234567', api);
    const card = await screen.findByTestId('teacher-card');
    expect(card).toHaveTextContent('Zosia · 3b');
    expect(['ok', 'low', 'high']).toContain(card.dataset.status);
    expect(screen.getByRole('link', { name: /Kamil/ })).toHaveAttribute('href', 'tel:600100200');
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute('content', 'noindex');
    expect(api.getDb().school![api.getDb().subscription!.id]!.viewedAt).not.toBeNull();
    expect(document.head.querySelector('meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer');
    unmount();
    expect(document.head.querySelector('meta[name="robots"]')).toBeNull();
    expect(document.head.querySelector('meta[name="referrer"]')).toBeNull();
    renderApp('/s/nopeNopeNopeNopeNope00', api);
    expect(await screen.findByTestId('teacher-gone')).toHaveTextContent('Ten link nie działa');
    expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute('content', 'noindex');
  });

  it('what the teacher sees: the number by default; "only the state" saves, the preview and the teacher page show the trend without a number', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    const save = vi.spyOn(api, 'saveSchool');
    renderApp('/dashboard/school', api);

    const form = await screen.findByTestId('school-form');
    const show = within(form).getByTestId('school-show');
    expect(show).toHaveTextContent('Co widzi nauczycielka');
    expect(within(show).getByRole('radio', { name: /Cukier w liczbach/ })).toBeChecked();
    expect(within(show).getByRole('radio', { name: /Tylko stan, bez liczby/ })).not.toBeChecked();
    const prev = screen.getByTestId('school-preview');
    expect(within(prev).getByTestId('teacher-value')).toHaveTextContent('128 mg/dL');
    expect(screen.getByTestId('school-privacy')).toHaveTextContent('widzi imię, aktualny cukier i telefony');

    await user.click(within(show).getByRole('radio', { name: /Tylko stan, bez liczby/ }));
    expect(within(show).getByRole('radio', { name: /Tylko stan, bez liczby/ })).toBeChecked();
    await user.click(within(form).getByTestId('school-save'));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ showValue: false }), expect.any(String)));
    await waitFor(() => expect(within(screen.getByTestId('school-preview')).queryByTestId('teacher-value')).not.toBeInTheDocument());
    const card = within(screen.getByTestId('school-preview')).getAllByTestId('teacher-card')[0]!;
    expect(card).toHaveTextContent('W porządku. Nic nie trzeba robić.');
    expect(within(card).getByTestId('teacher-trend')).toHaveTextContent(/^→\s*stabilnie$/);
    expect(card).not.toHaveTextContent('mg/dL');
    expect(screen.getByTestId('school-privacy')).toHaveTextContent('stan cukru (bez liczby)');

    // the teacher page: the API answer itself has no number
    const link = screen.getByTestId('school-link');
    await user.click(within(link).getByTestId('school-create'));
    const token = (await within(link).findByTestId('school-url')).textContent!.split('/s/')[1]!;
    const answer = await api.getTeacherView(token);
    expect(answer).toMatchObject({ showValue: false, value: null, delta5: null });
    expect(answer.direction).not.toBeNull();
  });

  it('the teacher page with the number hidden: the state and the trend in words, no value', async () => {
    await setupI18n('en');
    const api = makeApi((db) => {
      seedCustomer(db);
      db.school = { [db.subscription!.id]: { card: { childName: 'Zosia', className: '3b', condition: '', lowText: '', highText: '', glucagon: '', contacts: [], lowThreshold: 70, highThreshold: 250, showValue: false }, token: 'tokHiddenValueTest12345678', tokenAt: new Date().toISOString(), viewedAt: null } };
    });
    renderApp('/s/tokHiddenValueTest12345678', api);
    const card = await screen.findByTestId('teacher-card');
    expect(['ok', 'low', 'high']).toContain(card.dataset.status);
    expect(within(card).queryByTestId('teacher-value')).not.toBeInTheDocument();
    expect(within(card).getByTestId('teacher-trend')).toHaveTextContent(/rising|falling|steady/);
    expect(card).not.toHaveTextContent(/mg\/dL|mmol/);
    expect(card).toHaveTextContent(/Reading/);
  });

  it('an expired link: the teacher gets "does not work", the parent sees when it expired and makes a new one', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const day = 86_400_000;
    const api = makeApi((db) => {
      seedCustomer(db);
      db.school = { [db.subscription!.id]: { card: { childName: 'Zosia', className: '3b', condition: '', lowText: '', highText: '', glucagon: '', contacts: [], lowThreshold: 70, highThreshold: 250 }, token: 'tokExpiredLinkTest12345678', tokenAt: new Date(Date.now() - 200 * day).toISOString(), viewedAt: null, expiresAt: new Date(Date.now() - 20 * day).toISOString() } };
    });
    const { unmount } = renderApp('/s/tokExpiredLinkTest12345678', api);
    expect(await screen.findByTestId('teacher-gone')).toHaveTextContent('Ten link nie działa');
    unmount();

    renderApp('/dashboard/school', api);
    const link = await screen.findByTestId('school-link');
    expect(await within(link).findByTestId('school-expired')).toHaveTextContent(/^Link wygasł .+ – nauczycielka widzi „Ten link nie działa”/);
    expect(within(link).queryByTestId('school-qr')).not.toBeInTheDocument();
    expect(within(link).queryByTestId('school-url')).not.toBeInTheDocument();
    expect(screen.queryByTestId('school-print-qr')).not.toBeInTheDocument();
    await user.click(within(link).getByTestId('school-renew'));
    expect(await within(link).findByTestId('school-url')).toHaveTextContent(/\/s\/[A-Za-z0-9_-]{24}$/);
    expect(within(link).queryByTestId('school-expired')).not.toBeInTheDocument();
    expect(within(link).getByTestId('school-expires')).toHaveTextContent(/^Ważny do /);
    expect(screen.getByTestId('school-print-qr')).toBeInTheDocument();
  });

  it('is translated (en)', async () => {
    await setupI18n('en');
    renderApp('/dashboard/school', makeApi((db) => seedCustomer(db)));
    expect(await screen.findByRole('heading', { level: 1, name: 'School pack' })).toBeInTheDocument();
    expect(await screen.findByTestId('school-link')).toHaveTextContent('The link is off.');
  });
});
