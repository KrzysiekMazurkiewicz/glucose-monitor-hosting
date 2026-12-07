# Szkoła Terapii Zabawą — makieta nowej strony

Interaktywna makieta (HTML5 + canvas, bez bibliotek). Treści pochodzą z obecnej strony
szkolaterapiizabawa.pl.

## Jak to zobaczyć

**Otwórz plik `makieta.html` w przeglądarce** (dwuklik). To jeden samodzielny plik —
zdjęcia i czcionka są w środku, nic więcej nie jest potrzebne. Na GitHubie kliknięcie pliku
pokazuje tylko kod; użyj „Download raw file” i otwórz pobrany plik.

Co reaguje na ruch: zabawki w nagłówku (odpychane przez kursor, można je złapać i rzucić),
iskry za kursorem i konfetti po kliknięciu, paralaksa zdjęcia, pochylane kafelki,
„magnetyczne” przyciski. Przełącznik **✨ Animacje** w górnym pasku wyłącza cały ruch.

## Jak to edytować

- `makieta.src.html` — źródło (odwołuje się do plików z `assets/`). Edytuj ten plik.
- `build.py` — składa z niego `makieta.html` z wbudowanymi obrazami i czcionką:

  ```bash
  python3 build.py
  ```

- `makieta.html` — wynik budowania. Nie edytuj go ręcznie.
- `assets/` — zoptymalizowane zdjęcia (hero 17 MB → ok. 85 KB), logo, plakietka PTTZ,
  favicony, czcionka Nunito.
