# GlucareHub – aplikacja mobilna (Android)

Plan: `backend/docs/plans/plan-mobile.md` na gałęzi `plans/2026-10`. Makiety: https://claude.ai/artifact/6Ds5R1oV6EeRbxrkPnVr6z

Decyzje właściciela z 10.10.2026:
- najpierw **tylko Android**, testy na Samsungu, iOS na razie odłożony;
- budowanie lokalnie na Macu.

## Stan (A1 + A2)

React Native 0.86 + Expo SDK 57, Expo Router, TypeScript.

Ekrany pierwszej wersji:
- powitanie, logowanie, kod od rodziny, „Czy ten telefon Cię obudzi?”;
- Dziś, Osoba (wykres), ekran alarmu, Alarmy, oś czasu, Dyżury, Więcej, Odbiorcy i telefony, Ustawienia;
- tryb opiekuna (na razie tylko dane przykładowe; parowanie z serwerem przyjdzie z B8).

**A2: prawdziwe dane.** Wersja zbudowana z `EXPO_PUBLIC_API_URL` loguje się kontem właściciela (sesja telefonu z backendu B3a, PR #191):
- czyta osoby, cukier, wykres, pętlę i sprzęt (`GET /v1/me/glucose`, co 60 s);
- czyta alarmy, historię z doręczeniami i dyżury (`GET /v1/me/alerts`, `GET /v1/me/shifts`) oraz dane telefonu (`GET /v1/app/device`);
- tokeny trzyma w Keystore (`expo-secure-store`);
- gdy serwer wyloguje telefon, pokazuje czerwony baner na ekranie powitania.

„Zajmuję się” z aplikacji, zamiana dyżuru, parowanie opiekunów i powiadomienia przyjdą z B6–B8 (A4–A8). Do tego czasu te ekrany na prawdziwych danych są tylko do odczytu. Przycisk „Wersja pokazowa” zostaje, a wersja bez `EXPO_PUBLIC_API_URL` działa jak w A1, tylko na danych przykładowych.

**A9: cukier na blokadzie i widżet (Android).** Moduł natywny `modules/glucose-live` (Kotlin):
- stałe, ciche powiadomienie z cukrem każdej osoby, widoczne na blokadzie; liczba cukru jest ikoną w pasku stanu;
- widżet ekranu głównego (do 3 osób, godzina odczytu, zmiana na 5 min, mini-wykres 3 h); w aplikacji przycisk „Dodaj widżet na ekran główny”;
- dane z `GET /v1/app/live` z tokenem podglądu `ghl1.` (tylko do odczytu, przypięty do telefonu; nie jest sesją);
- odświeżanie: push „są nowe dane” z Firebase (serwer po każdym odczycie i co 15 min; bez wartości cukru), zapasowo budzik co 5 min, a bez Firebase co minutę;
- po zalogowaniu aplikacja włącza podgląd i pyta o zgodę na powiadomienia oraz o pracę bez oszczędzania baterii; w Ustawieniach przełącznik, stan i przyciski;
- testy logiki: `cd android && ./gradlew :glucose-live:testReleaseUnitTest` (formatowanie jak w aplikacji, model, daty) i Jest (`src/live/live.test.ts`).

Firebase w wersji: `GOOGLE_SERVICES_JSON=~/glucarehub-android/google-services.json` przy `expo prebuild` i budowaniu (plik poza repo). Bez niego aplikacja działa, tylko podgląd odświeża się zapasowo.

## Wymagania

- Node 22 (np. `~/.nvm/versions/node/v22.22.3`). Domyślny Node 26 na tym Macu nie jest wspierany przez Expo SDK 57.
- Java 17: `brew install openjdk@17`, potem `JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home`.
- Android SDK w `~/Library/Android/sdk` (`ANDROID_HOME`): platform-tools, platforms;android-36, build-tools;36.0.0, emulator.

## Polecenia

```sh
npm install
npm test            # testy jednostkowe (Jest)
npm run typecheck   # TypeScript
npx expo prebuild -p android        # katalog android/ (generowany, nie w repo)
cd android && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a
# APK: android/app/build/outputs/apk/release/app-release.apk (podpisany kluczem debug – tylko do testów)
```

## Z lokalnym backendem (Mac)

Backend w trybie atrap (`backend/README.md`, tryb A). Nightscout jest udawany, co minutę dochodzi nowy odczyt.

```sh
cd backend
npm run dev:pg                       # osobny terminal; baza na porcie 54329
export DATABASE_URL=postgres://glucohost:glucohost@localhost:54329/glucohost
export JWT_SECRET=$(openssl rand -base64 48) ENCRYPTION_KEY=$(openssl rand -base64 32)
export NODE_ENV=development CORS_ORIGIN=http://localhost:5173 APP_URL=http://localhost:5173
npm run dev:api:fake                 # http://localhost:3000, słucha też w sieci domowej
```

Aplikacja pod ten serwer. `GH_ALLOW_HTTP=1` pozwala wersji testowej na zwykłe HTTP; wersje dla testerów i sklepu tego nie ustawiają.

```sh
cd mobile
export EXPO_PUBLIC_API_URL=http://<IP Maca w sieci domowej>:3000 GH_ALLOW_HTTP=1   # emulator: także http://10.0.2.2:3000
npx expo prebuild -p android --no-install
rm -rf android/app/build/generated/assets "$TMPDIR"/metro-*    # adres serwera jest wpisywany w kod przy budowaniu
cd android && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a
```

Konto testowe zakładasz w panelu WWW albo przez API: `POST /v1/signup`, kod z e-maila z logu serwera (`dev mail (not sent)`), `POST /v1/checkout` z planem `trial`. Telefon i Mac muszą być w tej samej sieci Wi-Fi.

## Instalacja na Samsungu

**Kablem USB:**
1. Na telefonie: Ustawienia › Informacje o telefonie › Informacje o oprogramowaniu › 7× „Numer wersji”. Włączą się opcje programisty.
2. Ustawienia › Opcje programisty › „Debugowanie USB”.
3. Na Macu: `adb install -r android/app/build/outputs/apk/release/app-release.apk`.

**Bez kabla:** prześlij plik APK na telefon i otwórz go. Samsung zapyta o zgodę na instalowanie z tego źródła.

To wersja testowa, podpisana kluczem debug. Do Google Play pójdzie osobny klucz wydania (później).
