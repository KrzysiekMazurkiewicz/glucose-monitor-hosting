# Plany z października 2026: historia decyzji

Pełne raporty planistów (agenci tylko do odczytu) i plany zbiorcze lidera dla czterech zadań: kopie zapasowe poza urządzeniem (P11-GD), model regionu, jednostka glikemii jako cecha osoby i internacjonalizacja (P16). Stan na 5.10.2026. Katalog trafił do repo po to, żeby plany przeżyły restart komputera, żeby kolejni agenci czytali je stąd, a nie z pamięci lidera, i żeby po wdrożeniu zostały jako historia decyzji.

Plany nie są zatwierdzoną specyfikacją, dopóki właściciel nie powie „ok” dla danego zestawu. **Zatwierdzone (5.10.2026): `zbiorczy-i18n.md`, w całości, z rekomendacjami na wszystkie 16 pytań.** Pozostałe zestawy czekają na „ok”.

## Pakiet promptów właściciela (punkt startu)

`PROMPTY-CLAUDE-CODE-v3.md`: pakiet promptów właściciela (wersja 3, 5.10.2026, stan na commit 5edecda): blok wspólny z kierunkiem produktu (rynki Europa → USA, angielski jako baza, jednostka i region per osoba, hosting zewnętrzny) i zasadami pracy, szesnaście zadań P1–P16 z kryteriami akceptacji oraz tabela kolejności i zależności. **To jest zlecenie, z którego wynikają plany w tym katalogu.** Lider i każdy nowy agent czytają go przed planami: lepszy punkt startu niż skompaktowana pamięć sesji. Plany agentów uszczegóławiają prompty; przy sprzeczności pytanie idzie do właściciela, a do tego czasu obowiązuje prompt.

`HANDOFF-2026-10-05.md`: stan prac i decyzje właściciela z 5.10.2026 (fakty o produkcie, siedem obowiązujących decyzji, tabela stanu zadań, zasady pracy z liderem, kolejne kroki). Przy sprzeczności z planami agentów obowiązuje handoff, a po nim pakiet promptów. Uwaga z handoffu: raport, który wyglądał na wykonanie P1, dotyczył P11; P1 nie został rozpoczęty.

Stan realizacji względem tabeli z pakietu (5.10.2026): P11 w implementacji (wariant P11-GD, patrz niżej); P16 ma zatwierdzony plan zbiorczy, spike IB0/IF0 wykonany (GO, `spike-i18n-wynik.md`), następny krok IF1a; P13 ma plan zbiorczy do przeglądu; P14 ma plan zbiorczy w zakresie „lite” do przeglądu. Pozostałe (P2, P15, P4, P1, P3, P9, P12, P5, P8, P6, P7, P10) nie zostały jeszcze rozpoczęte.

## Jak to czytać

- `plan-<agent>.md`: wszystkie wiadomości danego agenta w kolejności chronologicznej, bez skracania (części 1/N…N/N, korekty, aktualizacje, końcowe podsumowania agenta). Późniejsza korekta ma pierwszeństwo przed wcześniejszą częścią tego samego planu. Dwa pierwsze raporty kopii (`plan-offsite`, `plan-restore`, dziś w `archive/plan-offsite-s3-faza2.md`) doszły obcięte; resztę agent dosłał kolejnymi częściami, a znacznik `[result truncated …]` w tekście jest tylko śladem po obcięciu.
- `archive/plan-offsite-s3-faza2-pelny-raport.md`: dosłowny, pełny tekst pierwszego raportu `plan-offsite` (S3/VPS, OVH, B2, Hetzner; 21 440 znaków) bez ucięć, zapisany na polecenie właściciela; uzupełnia kopię powyżej.
- `zbiorczy-*.md`: plany łączone przez lidera: tekst przedstawiony właścicielowi oraz rozstrzygnięcia wysłane planistom po prezentacji. `zbiorczy-i18n.md`, `zbiorczy-jednostki.md` i `zbiorczy-regiony.md` są pisane ręcznie i są punktem wejścia do każdego zestawu; `plan-*.md` to materiał źródłowy. Przy sprzeczności rozstrzygnięcia lidera (te pliki i `zbiorczy-dziennik-wiadomosci-team-leada.md`) mają pierwszeństwo przed planami agentów.
- `STATUS.md`: migawka stanu prac, zasad i kolejności działań w chwili zapisu.
- `archive/`: wersje nieaktualne, zachowane jako historia.
- Ścieżki plików w raportach są względne do drzewa `origin/main` z commita 6dc6de3 (lokalne prefiksy katalogu roboczego usunięto z tekstu).

## Kolejność przeglądu: i18n, jednostki, regiony (potem kopie)

### 1. Internacjonalizacja (P16)
- `plan-i18n-recipients.md`: locale odbiorców alarmów, e-maile, Telegram, strefa, formaty. Kompletny, razem z korektą po kontraktach kraju konta i formatera glikemii.
- `plan-i18n-mechanism.md`: mechanizm (klucze EN, ICU, lint, katalogi, admin po angielsku, wytyczne dla tłumacza). Kompletny.
- `plan-i18n-site.md`: strona główna `/pl /en /de`, hreflang, kształt locale i formatery frontu, ekran ustawień, słownik terminów per rynek. Kompletny, razem z aktualizacją po kontrakcie kraju konta.
- `zbiorczy-i18n.md`: **plan zbiorczy do przeglądu (zacznij od niego):** połączenie trzech planów, rozstrzygnięcia lidera, kroki, kryteria i 16 decyzji do właściciela z rekomendacjami.
- `spike-i18n-wynik.md` i `spike-i18n/code/`: wynik spike’u IB0/IF0 (GO dla frontu i backendu: dokładne wersje, rozmiar, pułapki ICU, korekty planu) oraz prototypy (silnik, adapter legacy, `msg()`, testy) dla implementatorów IF1b i IB1.
- `zbiorczy-jednostki-i18n-uzgodnienia.md`: uzgodnienia wspólne z jednostkami (kraj konta, numery migracji 037–041, właściciel formaterów glikemii).

### 2. Jednostka glikemii (P13)
- `plan-units-backend.md`: backend (moduł konwersji, kolumna jednostki osoby, synchronizacja z Nightscoutem, definicje, test regresji). Kompletny, razem z aktualizacjami 1 i 2.
- `plan-units-front.md`: front (warstwa `lib/glucose`, generator list, wybór jednostki, test statyczny). Kompletny, razem z korektą po kontrakcie kraju konta.
- `zbiorczy-jednostki.md`: **plan zbiorczy do przeglądu:** połączenie backendu i frontu, rozstrzygnięcia lidera, kroki, kryteria i 9 decyzji do właściciela (w tym błąd istniejący do hotfixu).
- `p1-i18n-uzgodnienie.md`: porządek P1 ↔ i18n (`qa-p1`, 5.10): co strona główna per rynek dubluje z IF2/IF4/IF6 i rejestrem języków, stan docelowy i kolejność (agent `i18n-p1-reconcile` po scaleniu P1).
- `plan-zw1.md`: ZW1 (zastrzeżenie „to nie wyrób medyczny” na Dziś, Leki, Tryby, Dyżury): lista plików, brzmienie PL/EN/DE do przeglądu prawnika, testy; **plan do zatwierdzenia, bez implementacji**.

### 3. Model regionu (P14)
- `plan-region-model.md`: model danych, rejestr serwerów, wybór regionu i serwera, kraj konta.
- `plan-region-dataplane.md`: transport do węzłów, domeny, DNS i certyfikaty, dane w regionie.
- `plan-region-product.md`: reguły prawne i zgody, flagi funkcji (AAPS), ceny, panel admina, front.
- `zbiorczy-regiony.md`: **plan zbiorczy w zakresie „lite”** (handoff, decyzja 5: kraj konta, pole regionu, rejestr z jednym serwerem, flaga AAPS, kolumna w adminie, inwentarz danych zdrowotnych, USA/Kanada na liście oczekujących) z 4 decyzjami do właściciela; Załącznik A na końcu to pełny plan (wielowęzłowy orkiestrator, agent, domeny, dziennik zgód, USA), odroczony do przeprowadzki na hosting i otwarcia USA.

### 4. Kopie zapasowe (P11)
- `plan-offsite.md`: obowiązujący wariant P11-GD (Google Drive, test odtworzenia w kontenerze na NAS-ie, bez VPS): części 10–16 to plan, 17–18 start implementacji. Decyzje właściciela: Drive 5 TB (korekta, nie 15 TB), retencja zdalnej kopii 30 dziennych + 12 miesięcznych, alarmy kwoty 80/95% zostają.
- `archive/plan-offsite-s3-faza2.md`: plan S3/VPS jako faza 2 (raport `plan-restore` w całości + części 1–9 raportu `plan-offsite`); agent `plan-restore` zatrzymany.
- `zbiorczy-kopie-p11-gd.md`: obowiązujący plan zbiorczy i odpowiedzi właściciela.
- `archive/zbiorczy-kopie-s3-vps-nieaktualny.md`, `archive/zbiorczy-kopie-s3-vps-spec.md`: wariant S3/VPS, nieaktualny.
- `h0-analiza.md`: niezależna analiza hotfixu H0 (`qa-h0`, 5.10): czy potrzebny, trzy równoważne zabezpieczenia przed fałszywym „Gotowe” w niedzielę 11.10 05:30, zerowanie błędu w manifeście, kroki wdrożenia.
- `p11-gd-przeglad-qa-h0.md`: niezależny przegląd integracji P11-GD (`qa-h0`, 5.10): werdykt OK po poprawkach F1–F4, ustalenia F1–F12, zmienione asercje, ryzyka wdrożeniowe w kolejności kroków 05/07/08/10.
- Implementacja trwa na gałęziach `claude/p11-gd-*`. Hotfix H0 trzeba wdrożyć najpóźniej w sobotę 10.10.2026.

### 5. Wspólne
- `plan-wdrozenia.md`: plan JEDNEGO wdrożenia na staging wszystkiego, co jest w `main` (kandydat 11c6a54, 5.10 wieczorem): skład, dowody (QNAP pełny backend, front, e2e, nginx, werdykty QA), warunki wstępne, kroki 01–10 i test alarmu po wdrożeniu, ryzyka z przeglądów QA, co potwierdza właściciel. **Gotowy do uruchomienia na „wdróż”, nic nie jest wdrożone.**
- `e2e-kandydat-uwagi.md`: werdykt e2e kandydata (`qa-p2a-95`, 5.10): OK z uwagami (342 testy, 25 czerwonych = punkt odniesienia, zero nowych), uwagi S1–S9 (S1 naprawione w #123, reszta backlog frontu po wdrożeniu), przegląd ekranu Dyżurów PL/EN/DE.
- `p15-przeglad-qa-p15.md`: niezależny przegląd integracji P15 (`qa-p15`, 5.10; trzy przeglądy, trzeci dotyczy eskalacji Dyżurów z e-mailami odbiorców): werdykt OK po poprawkach Q1–Q6, ustalenia Q1–Q16, F1–F8 z P3, potwierdzenia, ryzyka wdrożeniowe w kolejności kroków i warunki przed włączeniem SMS.
- `p15-integracja-raport.md`: P15 (kanały alarmów: push, SMS, Telegram, e-mail), raport końcowy integracji z P3 i main (`p15-integrate`, 5.10): commity, rozwiązania duplikatów, zmienione asercje, wyniki testów, ryzyka dostarczania alarmów i luki pokrycia, otwarte decyzje.
- `zbiorczy-dziennik-wiadomosci-team-leada.md`: wszystkie wiadomości lidera do agentów (decyzje koordynacyjne), chronologicznie.

### 6. Aplikacja mobilna Android + iOS (10.10.2026)

`plan-mobile.md`: plan aplikacji mobilnej, **zatwierdzony 10.10.2026**. Decyzje właściciela z 10.10:
- wersja 1 = właściciel konta + opiekunowie parujący telefon kodem/QR;
- aplikacja zastępuje SMS: wartość cukru w powiadomieniach, cukier stale na blokadzie (Live Activity / stałe powiadomienie), widżety w pierwszej wersji;
- SMS tylko w trybie awaryjnym, gdy telefon nie potwierdzi odbioru alarmu (np. brak internetu).

Technologia: React Native + Expo SDK 57. Backend: PR-y B1–B11, migracje 069–073 (planowane). Klikalne makiety: https://claude.ai/artifact/6Ds5R1oV6EeRbxrkPnVr6z

## Zasady dla kolejnych agentów

- Czytaj plany z tego katalogu (gałąź `plans/2026-10`, po scaleniu `main`), nie z pamięci lidera.
- Numery migracji (decyzja właściciela 5.10.2026): 037 regiony (lite, z `accounts.country`), **038 zarezerwowana** (dziennik zgód, wchodzi przy otwarciu USA), **039 zarezerwowana** (telemetria węzłów, wchodzi przy przeprowadzce na hosting), 040 `person_glucose_units`, 041 model locale. Luki są dopuszczalne (brakuje też 034). Przed utworzeniem pliku sprawdź ostatni numer na `origin/main`.
- Gałęzie implementacyjne zakładaj od `origin/main`, w osobnym worktree, bez pusha przed poleceniem właściciela.
- Kolejność scalania (handoff): K1a (P11) → faza A regionów (lite) → P16 → P13; wyjątek wewnątrz P16: moduł liczb jednostek UB1 wchodzi przed IB1 (formatery i18n wołają `toDisplay`). Jedno wdrożenie naraz, nie więcej niż 2 forki wdrożeniowe równolegle.
- Wiadomości do właściciela zaczynają się od „DECYZJA:” albo „INFO:”, najwyżej jedna DECYZJA naraz, bez raportów agentów w kawałkach.
