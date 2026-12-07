#!/usr/bin/env python3
"""Buduje makieta.html: jeden samodzielny plik z wbudowanymi obrazami i czcionką.

Źródło to makieta.src.html (odwołuje się do plików w assets/). Wynik, makieta.html,
nie potrzebuje niczego obok siebie — można go otworzyć dwukliknięciem, wysłać mailem
albo wyświetlić w podglądzie, który widzi tylko jeden plik.

Użycie (z dowolnego katalogu):  python3 build.py
"""
import base64
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parent
SRC = ROOT / "makieta.src.html"
OUT = ROOT / "makieta.html"

MIME = {".webp": "image/webp", ".png": "image/png", ".jpg": "image/jpeg", ".woff2": "font/woff2"}
_cache = {}


def data_uri(rel: str) -> str:
    if rel not in _cache:
        path = ROOT / rel
        _cache[rel] = f"data:{MIME[path.suffix]};base64," + base64.b64encode(path.read_bytes()).decode("ascii")
    return _cache[rel]


html = SRC.read_text(encoding="utf-8")


# <picture> -> pojedynczy <img> z WebP (bez dublowania tych samych danych w srcset i fallbacku JPG)
def flatten_picture(m: re.Match) -> str:
    img = m.group(1)
    big = "fetchpriority" in img  # zdjęcie w hero jest duże, to w sekcji — mniejsze
    return img.replace("assets/img/sala-1600.jpg", "assets/img/sala-1600.webp" if big else "assets/img/sala-900.webp")


html = re.sub(r"<picture>.*?(<img [^>]*>).*?</picture>", flatten_picture, html, flags=re.S)

# wszystkie pozostałe odwołania do assets/... -> data URI
html = re.sub(r"assets/[A-Za-z0-9_./-]+", lambda m: data_uri(m.group(0)), html)

assert "assets/" not in html, "zostały odwołania do plików zewnętrznych"

html = html.replace(
    '<html lang="pl">',
    '<html lang="pl">\n<!-- Plik wygenerowany przez build.py z makieta.src.html — nie edytuj go ręcznie, zmieniaj źródło i uruchom build.py. -->',
    1,
)
OUT.write_text(html, encoding="utf-8")
print(f"{OUT.name}: {OUT.stat().st_size / 1024:.0f} KB (obrazy i czcionka wbudowane)")
