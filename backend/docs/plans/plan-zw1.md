# ZW1: zastrzeżenie „to nie wyrób medyczny” na ekranach Dziś, Leki, Tryby, Dyżury (plan do zatwierdzenia)

Status: **plan, bez implementacji** (właściciel prosił: najpierw lista plików i plan). Źródło decyzji: `zbiorczy-jednostki.md` §9.9 (zatwierdzone: osobne małe zadanie zaraz po UF0). Baza: `origin/main` be98f00. Zmiana tylko we froncie, bez backendu, bez migracji.

## 1. Cel i zakres
Na czterech ekranach panelu, które pokazują glikemię albo insulinę, ma być widoczne jedno, to samo, krótkie zastrzeżenie. Dziś mają tylko stopkę serwisu (`m_foot`, klucz w `i18n/locales/*.json`). Alarmy (`AlertsPage`) mają własny, dłuższy tekst `disclaimer` i go nie ruszamy.

Poza zakresem (do decyzji, patrz §6): Terapia, Dziennik, Posiłki, Raporty.

## 2. Jak to zrobić (jeden komponent, jeden klucz)
- Jeden wspólny komponent `MedicalNotice` i jeden klucz tekstu `med_notice` w `app/src/i18n/locales/{en,pl,de}.json`. Powód: test `i18n/locales.test.ts` wymaga tych samych kluczy w EN, PL i DE, posortowanych alfabetycznie; jeden klucz zamiast czterech kopii w `*Text.ts` znaczy jedno miejsce do przeglądu prawnika i jedno miejsce do przeniesienia przy konsolidacji katalogów (IF5 w P16).
- Komponent: `<p role="note" data-testid="medical-notice">` małym, stonowanym tekstem (`text-[0.8rem] text-muted`), bez ikony, bez zwijania, nie zasłania danych. Brak nowych zależności.
- Umiejscowienie: pod nagłówkiem strony (przed treścią), na każdym z czterech ekranów w tym samym miejscu. Na „Dziś” pod nagłówkiem i pod wyborem widoku, nad kartami osób (wartość glikemii zostaje pierwszą rzeczą w treści); widoczne w widokach telefon i noc, bo to element strony, nie widoku.

## 3. Lista plików
Nowe:
- `app/src/components/MedicalNotice.tsx`
- `app/src/components/MedicalNotice.test.tsx` (tekst w PL, EN i DE, rola `note`, ten sam tekst co klucz)

Zmieniane:
- `app/src/i18n/locales/en.json`, `pl.json`, `de.json`: po jednym kluczu `med_notice` (wstawiony alfabetycznie, jak wymaga `locales.test.ts`)
- `app/src/features/account/live/TodayPage.tsx` (nagłówek ok. linii 132–140, stan z danymi; także gałęzie „ładowanie” i „brak osoby”, żeby zastrzeżenie było zawsze)
- `app/src/features/account/live/MedsPage.tsx` (pod nagłówkiem, ok. linii 199)
- `app/src/features/account/live/ModesPage.tsx` (pod nagłówkiem, ok. linii 80, przed sekcją „Co tryb zmienia, a czego nigdy nie robi”)
- `app/src/features/account/live/ShiftsPage.tsx` (pod nagłówkiem, ok. linii 57)
- testy ekranów, tylko dopisane asercje `getByTestId('medical-notice')` (istniejących nie ruszam): `live.test.tsx` (Dziś), `meds.test.tsx`, `modes.test.tsx`, `shifts-share.test.tsx`

Bez zmian: backend, `openapi.yaml`, `CONTRACT-DIFF.md`, migracje, `.env*`, nginx, `AlertsPage`/`alertsText.ts`.

## 4. Brzmienie do przeglądu prawnika
Jedno zdanie-hasło plus jedno ograniczenie, bez obietnic i bez słowa „medyczny” użytego jako zapewnienie. Zdanie o decyzjach terapeutycznych powtarza sformułowanie z istniejących tekstów (`beta_short`, `c_adult`), żeby słownictwo było spójne w całym serwisie.

| Język | Tekst | Status |
|---|---|---|
| PL | To nie wyrób medyczny. Nie podejmuj decyzji terapeutycznych wyłącznie na podstawie tych danych. W razie wątpliwości skontaktuj się z lekarzem. | do przeglądu prawnika |
| EN | Not a medical device. Do not make treatment decisions based on this data alone. If in doubt, talk to your doctor. | do przeglądu prawnika |
| DE | Kein Medizinprodukt. Treffen Sie Therapieentscheidungen nicht allein auf Grundlage dieser Daten. Wenden Sie sich im Zweifel an Ihre Ärztin oder Ihren Arzt. | **draft**: weryfikacja native speakera i prawnika (zasada z i18n: niemiecki w panelu zostaje poza menu do kompletności; klucz jest w JSON, bo wymaga go test parytetu kluczy) |

W kodzie przy kluczu nie dopisuję komentarza o prawniku (plik JSON nie ma komentarzy); „do przeglądu prawnika” zostaje w tym planie i w opisie PR.

## 5. Testy i weryfikacja
- `MedicalNotice.test.tsx` oraz po jednej asercji na ekranach (§3); `locales.test.ts` bez zmian (klucz we wszystkich trzech językach, posortowany, bez znaczników `{{ }}`).
- Lokalnie: `tsc -b`, `eslint`, vitest tylko dla zmienianych plików (`TZ=UTC`, `nice`, `--maxWorkers=2`); pełny front na QNAP-ie `qnap-ci-front.sh` (TZ=UTC), jeden przebieg naraz.
- Wdrożenie: tylko przebudowa frontu (`build-front.sh`, kroki wdrożenia frontu, weryfikacja SHA każdego pliku); bez ruszania api, orchestratora i `.env.staging`. Najlepiej razem z UF0 w jednym wdrożeniu (jedna przebudowa frontu); jeśli UF0 pójdzie wcześniej, ZW1 idzie osobno.
- Rozmiar: ok. 60 linii kodu i ok. 40 linii testów; 1 mały PR, jeden commit.

## 6. Pytania do właściciela (jedna DECYZJA)
1. Zatwierdzasz plan i brzmienie z §4 (PL i EN do przeglądu prawnika, DE jako draft)? Rekomendacja: tak.
2. Czy dodać piąty ekran **Terapia**? Rekomendacja: tak, bo to ustawienia insuliny (ISF, przeliczniki, cele), które trafiają do Nightscouta; koszt: jedna linia w `TherapyPage.tsx` i jedna asercja. Dziennik, Posiłki i Raporty zostawiam na później (po konsolidacji tekstów w IF5, żeby nie dublować pracy).

## 7. Ryzyka
- Przy scalaniu P16 (IF5) klucz `med_notice` przechodzi do katalogu komunikatów; to jedna linia do przeniesienia, dlatego jeden klucz, nie cztery kopie.
- Konflikty: `TodayPage.tsx`, `MedsPage.tsx`, `ModesPage.tsx`, `ShiftsPage.tsx` dotyka też P16 (IF5) i P13 (UF); ZW1 jest mały i idzie wcześniej, więc to później tamte kroki robią rebase.
