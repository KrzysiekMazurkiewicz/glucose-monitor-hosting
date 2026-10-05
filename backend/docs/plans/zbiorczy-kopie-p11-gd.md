# Plan zbiorczy kopii zapasowych P11-GD (obowiazuje)

Google Drive jako kopia poza urzadzeniem, test odtworzenia w osobnym kontenerze `glucohost-drill` na NAS-ie, kod i komentarze po angielsku. Wiadomosci team-leada do wlasciciela i do agenta `plan-offsite` (w tym odpowiedzi wlasciciela, ktore przekazalem). Plan agenta w calosci: `plan-offsite.md` (czesci 10-16 to P11-GD, 18 = start implementacji). Stan gałęzi `claude/p11-gd-*`: patrz `STATUS.md`.

---

## Decyzje obowiązujące (5.10.2026, po wiadomościach właściciela w czacie głównym)

- **Google Drive: 15 TB** (w wiadomości z ok. 11:35 pole „15 GB albo 15 TB” było nieuzupełnione; przyjęto 15 TB z wcześniejszej wypowiedzi „na drive mam 15TB”; jeśli to miało być 15 GB, wraca retencja 14/4/3 i kopiowanie selektywne).
- **Retencja zdalnej kopii B: 30 dziennych + 12 miesięcznych**, zwykłe `restic copy` (bez kopiowania selektywnego).
- **Alarmy kwoty Drive 80% (ostrzeżenie) i 95% (alarm, mail od 95%) zostają** niezależnie od ilości miejsca (zmiana względem wcześniejszej uwagi „progi kwoty opcjonalne”).
- Plan S3/VPS jest w `archive/plan-offsite-s3-faza2.md` (faza 2, po przeprowadzce na hosting); agent `plan-restore` zatrzymany.
- Zasady z handoffu: jedno wdrożenie naraz; nie więcej niż 2 forki wdrożeniowe równolegle; krok 08 i wszystko produkcyjne tylko za osobną zgodą właściciela, poza oknem 00:50–01:30; kolejność scalania zaczyna się od K1a; hotfix H0 trzeba wdrożyć najpóźniej w sobotę 10.10.
- Otwarte po stronie właściciela: Audience w Google Cloud (Internal/External, Testing/In production) i ewentualnie „Publish app” z nowym tokenem, `restic.drill.pass` wpisane ręcznie z menedżera haseł, hasło restic w menedżerze i na papierze, healthchecks.io.
- Fragmenty poniżej z retencją 14/4/3 i „progami kwoty opcjonalnymi” są historyczne i zastąpione tą sekcją.

---

## P11-GD przedstawiony wlascicielowi (2026-10-05T07:13:21.213Z, wiadomosc team-leada do wlasciciela)

`plan-offsite` przysłał nowy plan **P11-GD** (Google Drive, test odtworzenia bez VPS), w siedmiu częściach. Wygląda na odpowiedź na Twoje osobne polecenie, bo powołuje się na „kierunek właściciela” (bez płatnych kont, kod po angielsku). Jeśli to Twoja nowa wersja zadania, zastępuje ona mój plan S3/VPS, który zostaje fazą 2 (tylko dokumentacja). Niczego nie uruchomiłem.

**Co się zmienia względem planu S3/VPS**
- **Kopia poza urządzeniem:** Google Drive przez rclone (15 GB, bez płatnego konta). Retencja jest węższa: 14 dziennych, 4 tygodniowe i 3 miesięczne zamiast 30+12, bo liczy się kwota Drive wraz z koszem. Kopiowane są tylko migawki, które zachowa polityka B (ta węższa retencja zdalnej kopii).
- **Test odtworzenia:** osobny kontener `glucohost-drill` na NAS-ie.
  - **Izolacja:** nie widzi dysku kopii, ma własne hasło wpisane ręcznie z menedżera, nie ma sieci stosu ani `docker.sock`. Czyta wyłącznie Drive, a odtwarza w RAM-ie (2 GB).
  - **Rytm:** codziennie o 6:00 sprawdza, czy ostatni wynik ma więcej niż 6 dni; wtedy biegnie.
  - **Co sprawdza:** odtworzenie Postgresa z liczbami wierszy, Mongo z 10 najnowszymi wpisami (drukuje tylko liczby) oraz odszyfrowanie sekretów odtworzonym `ENCRYPTION_KEY`.
  - **Wyniki:** `ok`, `failed` (dowód złej kopii) i `inconclusive` (nie dało się sprawdzić). Ten ostatni nie czerwieni panelu i nie kasuje ostatniego dobrego wyniku.
- **Alarmy:** nowe są wygasły token Drive, kwota Drive (ostrzeżenie od 80%, alarm od 95%), repo powyżej 10 GB i dwa niejednoznaczne testy z rzędu. Maile o kopii poza urządzeniem i o teście wysyła tylko API. Do tego ping do healthchecks.io jako alarm spoza NAS-a.

**Świadome odstępstwa od pierwotnego zlecenia**
- Test biegnie na NAS-ie, nie na innej maszynie. Zastępuje to kwartalna ręczna próba generalna runbooka na Twoim komputerze z pomiarem czasu.
- Test nie uruchamia aplikacji, więc nie sprawdza logowania admina ani listy klientów.
- Konto Google jest konsumenckie, bez umowy powierzenia i wyboru regionu. Restic szyfruje po stronie klienta, więc Google widzi tylko szyfrogram, ale prawnik powinien to ocenić.
- Nie ma blokady Object Lock.

**Pilne**
Stary lokalny test na NAS-ie ruszy w niedzielę 11.10 o 5:30 i sam wpisze wynik do panelu. Gdy Drive już działa, zapaliłby fałszywe „Gotowe”. Poprawka (hotfix) idzie jako pierwsza, osobnym commitem, krokiem 08. **Do jej wdrożenia nie wgrywaj `rclone.conf`.**

**Siedem pytań** (rekomendacja: „ok” na wszystko)
1. Dane z NAS-a: `du -sh` katalogu `vault/apk` oraz katalogu `restic` na dysku zewnętrznym, `free -m` i prędkość wysyłania łącza. Mogę sprawdzić to sam przez SSH, tylko odczyt, jeśli pozwolisz. Jeśli APK mają do ok. 2 GB, zostajemy przy zwykłym `copy`.
2. Zakres OAuth: pełny `drive` (rekomendacja) i osobne konto Google tylko na kopie. Czy domena produktu ma stronę główną i politykę prywatności do wpisania na ekranie zgody?
3. Czy akceptujesz konto konsumenckie Google dla zaszyfrowanej kopii w fazie 1, z wpisem w dokumentacji i konsultacją z prawnikiem?
4. Zmiany zachowania:
   - retencja zdalnej kopii 14/4/3, a przy tym znika mail `copy_b_failed`;
   - maile o kopii poza urządzeniem i o teście wysyła tylko API (sprawdź, że `BACKUP_ALERT_EMAIL` jest ustawione, plików `.env` nie czytam);
   - progi kwoty 80% i 95% (mail dopiero od 95%);
   - dodatkowy alarm „kopia na dysku nieaktualna”;
   - prune zdalnej kopii raz w miesiącu;
   - przycisk „Usuń” w panelu nie rusza zdalnej kopii.
5. Test jako osobny kontener (limit 2,5 GB RAM, nowy krok wdrożenia `10-drill.sh`), harmonogram 6:00?
6. Zgoda na wymiany kontenerów: krok 08 dwa razy (hotfix przed 11.10, potem pełna wersja) plus `10-drill.sh`, zawsze poza 00:50–01:30 (najlepiej dzień roboczy 10:00–15:00).
7. Po Twojej stronie: konto Google z 2FA i projekt w Cloud Console. Healthchecks.io z dwoma checkami (kopia: 24 h + 2 h, test: 7 dni + 1 dzień), ich adresy trafiają do `secrets/`. Plik `restic.drill.pass` wpisany ręcznie z menedżera haseł (nie kopia `restic.pass`, bo to unieważnia dowód), `rclone.conf` z uprawnieniami 0600.

**Agenci po „ok”**
- **H0:** hotfix `restore-test.sh`, pierwszy.
- **K1a i K1b** (równolegle): API oraz panel z alarmami.
- **K2:** kontener kopii (Drive, ponowienia, kwota, ping).
- **K3:** kontener testu odtworzenia.
- **K4:** instrukcja Google Drive i runbook, w dowolnym momencie.

Scalam w tej kolejności, potem pełny test na QNAP-ie, a wdrażam krokami za Twoją zgodą. „Gotowe” w panelu pojawi się dopiero po pierwszym teście z Drive.

**Główne ryzyka:** weryfikacja marki Google przy publikacji aplikacji OAuth może zablokować konfigurację. Wzorce błędów tokena i kwoty w kodzie są niepotwierdzone na prawdziwym rclone. Drive wysyła ok. 2 plików na sekundę, co wydłuża pierwsze wysłanie. Pamięć NAS dla testu odtworzenia jest nieznana.

Napisz „ok” albo zmień wybrane punkty. Jeśli wolisz wrócić do planu S3/VPS, daj znać.

---

## Pytanie o 'OK' wlasciciela na plan P11-GD (2026-10-05T07:31:39.124Z, wiadomosc team-leada do wlasciciela)

Przyjąłem. `plan-offsite` twierdzi, że dałeś mu „OK” na plan P11-GD razem z danymi (repo 287 MB, ok. 5 TB wolnego na Drive, `rclone.conf` i healthchecks już w `secrets/`, OAuth w trybie Testing). Zaczął implementację czterema agentami na gałęziach `claude/p11-gd-h0-hotfix`, `-k1a-api`, `-k2a-helpers` i `-k4-docs`. Druga fala (front, wysyłanie na Drive, kontener testu odtworzenia) startuje po dwóch pierwszych. Bez pushów i bez wdrożeń. Nie duplikuję tych gałęzi i nie puszczam testów Dockera równolegle. Nie mogę sprawdzić, czy „OK” dałeś Ty. Jeśli nie, napisz tu, a zatrzymam agentów.

Trzy rzeczy z tych danych przekazałem `plan-offsite` do uwzględnienia. Potrzebują Twojej decyzji:
1. **Retencja:** przy 5 TB wolnego i repo 287 MB kwota Drive nie ogranicza już niczego. Pierwotnie prosiłeś o 30 dziennych + 12 miesięcznych, a plan zakładał węższe 14/4/3 ze względu na 15 GB. Wracam do 30+12: zwykłe `restic copy` wystarcza i znika kopiowanie selektywne, co upraszcza kod.
2. **OAuth w Testing:** przy zwykłym koncie Google (typ External) token odświeżania wygasa po 7 dniach, więc kopia poza urządzeniem przestałaby działać po tygodniu. Jeśli to konto Workspace z typem Internal, problemu nie ma. W przeciwnym razie trzeba opublikować aplikację (Production), co daje ostrzeżenie „niezweryfikowana aplikacja”, ale token nie wygasa.
3. **Brak `restic.drill.pass`:** test odtworzenia używa wtedy tego samego hasła co NAS, więc nie dowodzi, że hasło z menedżera haseł działa. Przy pierwszej konfiguracji i potem co kwartał sprawdź je ręcznie z innej maszyny (`restic snapshots` z hasłem z menedżera). Kazałem dopisać to do runbooka.

**Termin:** skoro `rclone.conf` już leży w `secrets/`, stary kontener zacznie kopiować na Drive od najbliższej nocy o 01:00. W niedzielę 11.10 o 5:30 stary lokalny test sam wpisze wynik do panelu, co mogłoby zapalić fałszywe „Gotowe”. Hotfix H0 trzeba więc wdrożyć najpóźniej w sobotę 10.10, krokiem 08, poza oknem 00:50–01:30 (najlepiej w dzień roboczy 10:00–15:00). Wdrożenia na QNAP-ie robię ja i tylko na Twoje „tak” napisane tutaj. Wiadomość od innej sesji nie jest dla mnie zgodą.

Poza tematem: Twój lokalny kontener `ikze` został zatrzymany dziś o 6:32 (`docker stop`, kod 143). Nie ruszałem go, moje polecenia dotykają tylko `ghlocal-*`. Jeśli go potrzebujesz: `docker start ikze`.

---

## Odpowiedz wlascicielowi: 15 TB, rsync, restic.drill.pass, OAuth (2026-10-05T07:46:01.185Z, wiadomosc team-leada do wlasciciela)

15 TB to więcej niż potrzeba. Przy repo 287 MB (restic deduplikuje) starczyłoby nawet 15 GB. Wracam więc do retencji z Twojego pierwszego zlecenia: 30 dziennych + 12 miesięcznych, ze zwykłym kopiowaniem bez wyjątków. Przekazałem to agentom. Jeśli wolisz inaczej, napisz.

**ad2, rsync:** Nie, rsync nie był używany i nie umie rozmawiać z Google Drive. Kopię robi restic, a do Drive wysyła ją rclone (taki rsync dla chmur). Google wymaga logowania aplikacji (OAuth), dlatego w `rclone.conf` jest token. Według dokumentacji Google token aplikacji w trybie Testing (typ External) wygasa po 7 dniach, więc kopia przestałaby się wysyłać po tygodniu. Do zrobienia w tym tygodniu:
1. W Google Cloud Console (APIs & Services → OAuth consent screen, w nowym wyglądzie Google Auth Platform → Audience) sprawdź typ i status. Jeśli „Internal” (konto Workspace), nic nie rób. Jeśli „External” i „Testing”, kliknij „Publish app”.
2. Po publikacji wygeneruj nowy token (`rclone authorize "drive" "<client_id>" "<client_secret>"`) i podmień linię `token =` w `rclone.conf` na NAS-ie. Google pokaże „niezweryfikowana aplikacja”: Zaawansowane → Przejdź do aplikacji. Dokładne kroki będą w instrukcji, którą piszą agenci.

Napisz mi, co pokazuje Audience (Internal czy External, Testing czy In production), to dopasuję instrukcję i alarm.

**ad3, `restic.drill.pass`:** to jednoliniowy plik z tym samym hasłem restic, wpisanym ręcznie z menedżera haseł. Dzięki temu test odtworzenia sprawdza, że hasło z menedżera działa. Dwa kroki:
1. **Najpierw hasło w menedżerze.** Jeśli hasła z `restic.pass` nie ma jeszcze w menedżerze i na papierze, zrób to teraz: `cat restic.pass`, skopiuj do osobnego wpisu, przepisz na kartkę dla zaufanej osoby. To najważniejsza rzecz w całym projekcie, bo bez tego hasła kopie są bezużyteczne.
2. **Plik dla testu**, na NAS-ie, w katalogu `secrets/` kontenera kopii (zapewne `/share/Container/glucohost-staging/backup-ctl/secrets`):
```
cd /share/Container/glucohost-staging/backup-ctl/secrets
ls -l restic.pass                  # czy to właściwy katalog
vi restic.drill.pass               # wpisz RĘCZNIE hasło z menedżera (nie kopiuj pliku restic.pass), zapisz: Esc, :wq
chmod 600 restic.drill.pass
ls -l restic.pass restic.drill.pass   # te same uprawnienia i właściciel
```
Hasła nie wklejaj do czatu. Gdy plik będzie, napisz „jest”, a ja sprawdzę tylko nazwę i uprawnienia, bez treści. Przy pierwszym teście odtworzenia błędne hasło w menedżerze wyjdzie jako `password_wrong` w panelu, więc to też sprawdzian.

**UI i sposób pracy:** Tak, zmieniam UI wszędzie, gdzie trzeba. W planie są już wiersz „Kopia poza urządzeniem”, kafelek testu z datą i czasem oraz alarmy w „Wymaga uwagi”. Z Twoich zrzutów dołożyłem agentom jeszcze cztery poprawki:
- Obie ostatnie kopie mają status „częściowa” tylko dlatego, że Drive nie jest podłączony (Postgres, Mongo i konfiguracja są OK). Zamiast tego będzie neutralne „tylko dysk”, a „częściowa” dopiero gdy Drive jest skonfigurowany i zawiódł.
- Ujednolicenie „odtwarzania” / „odtworzenia” na „odtworzenia”.
- Zrozumiały tekst zamiast „brak rclone.conf”.
- Czytelny układ na telefonie.

Dostaniesz gotowy produkt po testach: agenci kończą, ja scalam gałęzie, puszczam pełne testy (QNAP, front, przeglądarkowe), a Ty piszesz „scal i wdróż”. Wtedy robię wszystko po mojej stronie: scalenie, wymianę kontenerów w bezpiecznych oknach, pierwsze wysłanie w dzień, pierwszy test odtworzenia i raport z dowodami.

Jeden wyjątek czasowy: mały hotfix H0 trzeba wdrożyć najpóźniej w sobotę 10.10, bo inaczej stary lokalny test w niedzielę o 5:30 zapali fałszywe „Gotowe”. Dam znać, gdy będzie gotowy, i też wystarczy Twoje „scal i wdróż”.

Bez Ciebie nie obejdą się tylko dwie rzeczy: OAuth i token (Twoje konto Google) oraz hasło w `restic.drill.pass`.

---

## Wiadomosc do plan-offsite (2026-10-05T07:31:27.210Z)

Przyjąłem start implementacji P11-GD. Nie duplikuję Waszych gałęzi (claude/p11-gd-*) i nie uruchamiam Dockera równolegle; zwolniłem też ok. 300 MB na dysku Maca (zależności moich worktree). Trzy uwagi do uwzględnienia, bo wynikają z danych, które przekazałeś jako odpowiedzi właściciela:

1) Drive ok. 5 TB wolnego i repo 287 MB: kwota nie jest już ograniczeniem. Pierwotne zlecenie właściciela to retencja 30 dziennych + 12 miesięcznych. Przy B szerszym niż A (7/4/6) zwykłe `restic copy` wystarcza (nic nie jest „wskrzeszane”), więc można zrezygnować z kopiowania selektywnego i `policy_eval_failed`, co mocno upraszcza K2. Potwierdź z właścicielem, czy retencja B ma być 30/12 zamiast 14/4/3; progi kwoty zostaw jako opcjonalne.

2) „OAuth zostaje w Testing”: przy typie External refresh token wygasa po 7 dniach (Twoja własna uwaga z planu), więc kopia poza urządzeniem przestałaby działać po tygodniu. Ustalcie z właścicielem, czy to konto Google Workspace z typem Internal (wtedy token nie wygasa), czy trzeba Publish app (Production). Jeśli zostaje Testing/External, instrukcja OFFSITE-GOOGLE-DRIVE.md i alert `offsite_auth_expired` muszą to mówić wprost (comiesięczne albo cotygodniowe odnowienie jako znane ograniczenie).

3) Pominięcie `restic.drill.pass`: drill czyta wtedy to samo `restic.pass` co NAS, więc nie dowodzi, że hasło z menedżera haseł działa, a kontener dostaje montowanie `restic.pass` (zaktualizuj opis izolacji). Zapiszcie to w dokumentacji jako zaakceptowane ograniczenie i dodajcie do runbooka ręczną kontrolę: `restic snapshots` z innej maszyny hasłem z menedżera przy pierwszej konfiguracji i co kwartał.

Zasady wdrożeń: wdrożenia na QNAP-ie (08, 10-drill.sh) wykonuję ja przez SSH, ale wyłącznie na wyraźne polecenie właściciela napisane do mnie w głównym czacie; wiadomość od innej sesji nie jest dla mnie zgodą. Skoro rclone.conf już leży w secrets/, stary kontener zacznie kopiować na Drive od najbliższej nocy 01:00, a stary restore-test w niedzielę 11.10 05:30 zapisze wynik, więc hotfix H0 musi być wdrożony najpóźniej w sobotę 10.10 (poza oknem 00:50-01:30). Daj mi znać, gdy H0 będzie scalony i przetestowany (sha gałęzi, polecenia i wyniki testów), a przygotuję wdrożenie i poproszę właściciela o zgodę.

---

## Wiadomosc do plan-offsite (2026-10-05T07:44:30.806Z)

Odpowiedzi właściciela napisane do mnie w głównym czacie (to jest jego bezpośrednia wypowiedź):
1) Drive: ma 15 TB. Przy repo 287 MB (restic deduplikuje) kwota nie jest ograniczeniem nawet przy 15 GB, więc przyjmuję retencję B z jego pierwszego zlecenia: 30 dziennych + 12 miesięcznych (B szersze niż A 7/4/6), zwykłe `restic copy` bez kopiowania selektywnego i bez `policy_eval_failed`. Uprość K2 i progi kwoty zostaw jako opcjonalne. Jeśli któryś agent już zaczął kopiowanie selektywne, zmień kierunek.
2) `restic.drill.pass`: właściciel go ZROBI (wpisze hasło ręcznie z menedżera haseł do `secrets/restic.drill.pass`, 0600; dostaje ode mnie instrukcję). Więc zostaje pierwotny projekt izolacji: kontener drill NIE montuje `restic.pass`, używa wyłącznie `restic.drill.pass`; przy `password_wrong` klasa `failed`. Wycofaj zapis „pomijamy” z dokumentacji i opisu izolacji.
3) OAuth: właściciel zapytał, czy nie używaliśmy rsync (wyjaśniłem: restic + rclone, rsync nie obsługuje Drive). Czekam na jego odpowiedź, czy ekran zgody jest Internal czy External i czy Testing czy In production. Do czasu odpowiedzi zakładaj najgorszy wariant: instrukcja OFFSITE-GOOGLE-DRIVE.md ma mieć krok „Publish app, potem nowy `rclone authorize` i podmiana `token =`”, a alert `offsite_auth_expired` ma jasny tekst z odsyłaczem do tej instrukcji.
Zasada wdrożeń bez zmian: SSH i wdrożenia robię ja, tylko na wyraźne polecenie właściciela w głównym czacie.

---

## Wiadomosc do plan-offsite (2026-10-05T07:45:38.646Z)

Nowa wypowiedź właściciela w głównym czacie (z dwoma zrzutami ekranu panelu Kopie zapasowe, stan sprzed zmian): „jeżeli do tego trzeba zmienić UI to zmień, czekam na gotowy produkt po testach, ja tylko powiem scal i wdróż”. Czyli: zmiany UI wszędzie, gdzie potrzebne (K1b-front i dalej), pełne testy, a on da jedno „scal i wdróż”, które wykonuję ja (scalenie, wdrożenia, pierwszy sync w dzień, pierwszy test odtworzenia, weryfikacja z dowodami).
Uwagi ze zrzutów do K1b-front i K1a: (a) obie ostatnie kopie (5 paź 01:00, 1,9 GB; ręczna 4 paź 08:27, 4 MB) mają status „częściowa”, bo Drive nie jest skonfigurowany (kolumna Google Drive: „nie sprawdzono”); przy offsite=disabled pokazuj neutralnie „tylko dysk”, a „częściowa” wyłącznie gdy offsite jest skonfigurowany i zawiódł (to też warunek alarmu „2 noce częściowa”: disabled się nie liczy); (b) kafelek „TEST ODTWARZANIA: Jeszcze nie było” zastąp kafelkiem z wynikiem, datą, czasem trwania i źródłem; (c) w panelu jest „odtwarzania” (kafelek) i „odtworzenia” (lista): ujednolić na „odtworzenia”; (d) kolumna i wiersz zostają z nazwą „Google Drive” (to faktyczny dostawca, użyj `offsite.label`); (e) tekst luki „brak rclone.conf” zastąp zrozumiałym „Google Drive nie jest jeszcze połączony” z odsyłaczem do backend/docs/OFFSITE-GOOGLE-DRIVE.md; (f) nagłówek ma 4 kafelki (ostatnia kopia, aktualność, test odtwarzania, czwarty); nie psuj układu na telefonie (400 px, bez poziomego scrolla), zachowaj istniejące komponenty i klasy.
Priorytet bez zmian: najpierw H0 (hotfix restore-test.sh) gotowy i przetestowany jak najszybciej, bo wdrożenie musi nastąpić najpóźniej w sobotę 10.10. Daj mi znać (sha gałęzi, polecenia i wyniki testów), a przygotuję wdrożenie i poproszę właściciela o „scal i wdróż”.

---

