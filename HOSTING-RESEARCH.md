# Research: hosting usługi „Nightscout jako usługa" (płatna, rynek zagraniczny)

Data pobrania danych: **2026-09-30 (środa), ~18:15 CEST**. Wszystkie ceny „ze strony" pobrano tego dnia (WebFetch/WebSearch/curl). Tylko odczyt publicznych danych – bez zakupów i zmian.
Kursy NBP z 2026-09-30: **1 EUR = 4,3672 PLN; 1 USD = 3,8449 PLN (=0,8804 EUR); 1 GBP = 5,1040 PLN (=1,1687 EUR)**.

Konwencja: **FAKT** = wynik z danych/strony; **WNIOSEK** = interpretacja; **ZAŁOŻENIE** = przyjęte do rachunków; „nie da się ustalić" = brak podstaw w publicznych danych.

Uwagi metodyczne: na boxie nie ma `dig` ani `whois`, a ipinfo.io zwraca HTTP 429 (limit). Zamiast tego: DNS przez Cloudflare DoH (`cloudflare-dns.com/dns-query`), geolokalizacja/ASN z `ip-api.com` (geo-IP jest przybliżone), subdomeny z Certificate Transparency (`crt.sh`). Jedna komenda batchowa (resolwowanie ~60 subdomen) została przerwana – wynik częściowy (patrz niżej).

---

## CZĘŚĆ 1. Gdzie stoi infrastruktura diab.ninja

### 1.1 FAKTY – diab.ninja
| Obserwacja | Wynik |
|---|---|
| A (apex) | 104.21.58.44, 172.67.200.54 → ASN AS13335 **Cloudflare, Inc.** (ip-api pokazuje „Toronto" = lokalizacja anycast, nie serwera) |
| AAAA | 2606:4700:3033::6815:3a2c, 2606:4700:3037::ac43:c836 (zakresy Cloudflare) |
| NS | amber.ns.cloudflare.com, hans.ns.cloudflare.com (DNS w Cloudflare) |
| MX | `10 mail0.mydevil.net` (MyDevil – poczta poza Cloudflare) |
| SPF | `v=spf1 mx a include:mail0.mydevil.net -all` |
| Nagłówki `curl -sI` | HTTP/2 200, `server: cloudflare`, `cf-ray: …-IAD` (IAD = punkt Cloudflare obsługujący MÓJ box, nie origin), `cf-cache-status: DYNAMIC`, HSTS preload, `x-served-by: diab.ninja`, `alt-svc: h3` |
| Strona główna | SPA (Vite; `/assets/index-*.js`), Cloudflare Rocket Loader, analityka `stats.diab.ninja/script.js`; wersje PL/EN/DE; linki: /pl/docs, /pl/blog/, /login/, /privacy, /terms |
| Subdomeny klientów | W CT (crt.sh) ~200 unikalnych nazw `*.diab.ninja`, z czego **155 w formacie `imię-NNNNN`** (np. `adam-10185`, `agnieszka-10600`) + kilkanaście `imięX` (np. `tomasz`, `zosiam`) + techniczne: `adm`, `db`, `stats`, `blog`, `www` |
| Gdzie wskazują | Każda subdomena, która się rozwiązuje (próba: adam-10185, agnieszka-10600, agnieszkaj, artur-10599, daniil-10083, dariusz-10124, dawid-10286, adm, db, stats, www) → **te same IP Cloudflare co apex** (104.21.58.44 / 172.67.200.54). Część nazw z CT (np. `tomasz`, `agnieszka`, `adam-10052`, `blog`) **nie ma już rekordu A** (nieaktywne/usunięte konta). |
| `adm.diab.ninja` | HTTP 403 od Cloudflare (panel admin za WAF/Access – zgadywanie) |
| `/status` | Zwraca 200, ale to SPA (każda ścieżka zwraca 200) – **nie ma dowodu na osobną stronę statusu** |
| Oferta (strona) | „Standard: **45 PLN/rok**", 7 dni próby, „monitoring uptime 99.9%", „codzienne backupy przez 30 dni", subdomena `nazwa.diab.ninja`, wsparcie e-mail po polsku, „od 2020 na rynku – setki użytkowników", dostępne też przez jakicukier.pl, płatność kartą/przelewem, bez umów |
| Privacy (aktualizacja 2026-03-28) | Administrator: „diab.ninja", NIP 632-191-14-06, Jaworzno (to adres firmy, nie serwerów). Odbiorcy: „dostawcy hostingu, IT, e-mail…" – **bez nazwy dostawcy**. Transfery poza EOG „jeśli występują" – SCC. Podstawa dla danych zdrowotnych: art. 9(2)(a) – zgoda. |
| Terms (2025-01-19) | Szkielet „Content coming soon" – brak SLA, brak nazwy hostingu |
| Nie udało się pobrać | /faq, /regulamin (timeout WebFetch); FAQ jest na stronie głównej (odczytane z surowego HTML); brak osobnych About/Status |

### 1.2 WNIOSKI – diab.ninja
- **Cały ruch HTTP idzie przez Cloudflare (proxy)** – FAKT. Adres origin (faktyczny serwer Nightscoutów) jest ukryty → **dostawcy hostingu i lokalizacji serwerów NIE DA SIĘ USTALIĆ** z publicznych danych. Nie da się też wykluczyć Cloudflare Tunnel (serwer za NAT, np. własny/domowy).
- Wniosek (pewny): DNS + proxy/TLS = Cloudflare (firma USA – dla GDPR trzeba mieć DPA/DPF z Cloudflare, bo TLS jest terminowany u nich, więc widzą dane w tranzycie).
- Wniosek (średnio pewny): poczta biznesowa na MyDevil.net (polski shared hosting) – nie musi oznaczać, że tam stoją Nightscouty.
- Wniosek: model = **jedna subdomena = jedna instancja**, rekord per klient w Cloudflare (nie wildcard – niektóre nazwy nie mają A). Skala: ~150+ (liczba nazw z CT; ważne konta – nieznane, strona mówi „setki").
- „Własne serwery czy wynajęte?" → **nie da się ustalić.**

### 1.3 FAKTY – pozostali (szybko: IP / ASN / kraj)
| Domena | A / AAAA | ASN / organizacja | Kraj (geo-IP) | Inne fakty | Wniosek |
|---|---|---|---|---|---|
| **nightscout.cloud** | 185.66.200.99 / 2a05:980:26::1 | AS201702 **skHosting.eu s.r.o.** | Słowacja (Kľačany) | NS Cloudflare, ale A **nie** za proxy (DNS-only); MX `mail.skhosting.eu`; SPF ip4:185.66.200.2; strona: „own servers and network infrastructure… within EU", 2 EUR/mc, SLA 99.9%, limit bazy 10 GB, domeny nightscout.cloud/.sk | Operator prawdopodobnie związany z skHosting.eu (własny ASN) → „własna infrastruktura" wiarygodna; potwierdzenia brak |
| **nightscout.pro** | 104.21.73.234, 172.67.193.89 (Cloudflare) | AS13335 Cloudflare | – | MX `mail.onewebemail.com`; cena £3.99/mc; założyciel z UK | Origin **nie da się ustalić** |
| **nightscout4u.com** | 162.0.223.78 | AS22612 **Namecheap, Inc.** | USA (Chicago) | NS Cloudflare, A DNS-only; MX privateemail.com (Namecheap); strona: roczna subskrypcja, do 5 instancji, własny lub zarządzany MongoDB | Strona/panel na Namecheap (USA); gdzie stoją instancje – nie da się ustalić. Cena: brak na stronie głównej. |
| **ns.10be.de** | 49.13.123.212 / 2a01:4f8:c17:274b::1 | AS24940 **Hetzner Online GmbH** | Niemcy (Falkenstein) | SPF wymienia 3 IPv4 (46.224.36.106, 49.13.123.212, 95.217.119.233) + 2 IPv6 → kilka serwerów (zakresy wyglądają na Hetzner – niezweryfikowane); strona: „EU-Server w Niemczech, DSGVO", od 2017, 4,99 €/mc, backupy co 4–6 h, status.ns.10be.de | Konkurent działa na **wynajętych serwerach Hetzner (DE)** – to jest FAKT dla IP panelu; instancje najpewniej tam samo |

---

## CZĘŚĆ 2. Gdzie opłaca się hostować

### 2.1 Ceny (pobrane 2026-09-30)
Wszystkie ceny netto (bez VAT) o ile nie zaznaczono.

**Hetzner Cloud** (docs.hetzner.com „Price Adjustment 15 June 2026", DE/FI; ceny wzrosły 15.06.2026): CX23 5,49 €; CX33 8,49 €; CX43 15,99 €; CX53 29,49 €; CAX11 5,99 €; CPX22 19,49 €; CPX32 35,49 €; CCX13 42,99 €; CCX23 85,99 €. + Primary IPv4 **0,50 €/mc** (IPv6 gratis). Na stronie hetzner.com/cloud/cost-optimized CX23 = 2 vCPU / 4 GB / 40 GB; strona zawiera znaczniki „not available / currently not available" przy części planów shared → **dostępność w lokalizacji sprawdzić w konsoli**. Specyfikacje CX33/CX43/CX53 (8/16/32 GB RAM) podaję z pamięci – nie zweryfikowane na pobranej stronie. SLA: „99.9% uptime z kredytami", wsparcie 24/7 e-mail; DC Falkenstein/Norymberga/Helsinki ISO 27001; lokalizacje też USA/Singapur (wybierać DE/FI).
**Hetzner Dedicated** (ta sama strona docs, Falkenstein/Helsinki, bez IPv4): **AX42-1 97,30 €/mc + setup 49 €** (Ryzen 7 PRO 8700GE 8C, 64 GB DDR5 ECC); AX102-1 257,30 € (16C, 128 GB); „limited" AX41-1-LTD 57,30 € (Ryzen 5 3600, 64 GB DDR4, setup 0), AX42-1-LTD 77,30 € (setup 39 €) – dostępność zmienna. Primary IPv4 dla dedyka: 1,70 €/mc. Ruch bez limitu, sieć „min. 99,9%", brak minimalnego okresu, wypowiedzenie natychmiast (strona produktu). Server Auction (hetzner.com/sb): używane serwery, bez setup – ceny dynamiczne (nie pobrane).
**Hetzner – warunki (Terms 2021-10-27)**: DPA art. 28 RODO „**nie jest zawierana automatycznie**", trzeba ją zawrzeć w koncie (pkt 6.2; bez niej Hetzner zakłada, że nie przetwarzasz danych osobowych – 6.3); **backupy to obowiązek klienta** (5.5); dostępność sieci – „starania o 99,9% średniorocznie" (3.3); odpowiedzialność ograniczona do ~100% miesięcznej opłaty (9.1); umowa wypowiadalna 30 dni na koniec miesiąca (dla dedyków wg opisu produktu – natychmiast).
**OVHcloud VPS** (ovhcloud.com/en/vps, ceny „from", w USD): VPS-1 4,54 $ (2 vC/4 GB); **VPS-2 8,50 $ (4 vC/8 GB/75 GB NVMe)**; VPS-3 12,32 $ (6 vC/12 GB); **VPS-4 23,37 $ (8 vC/24 GB/200 GB)**. W cenie: dzienny backup (rolling – „previous 24 h"; Premium backup opcjonalny), anti-DDoS, ruch bez limitu, **SLA 99,9%**, deklaracja zgodności z RODO i braku podlegania CLOUD Act. Lokalizacje/DPA: strona nie podaje listy w pobranym fragmencie (sprawdzić UE).
**DigitalOcean Droplets** (digitalocean.com/pricing/droplets): 4 GiB/2 vCPU **24 $**; 8 GiB/4 vCPU 48 $; 16 GiB/8 vCPU **96 $**; Memory-Optimized 64 GiB 336 $; General Purpose 8 GiB 63 $. Backup: 20% (tygodniowo) lub 30% (codziennie) ceny; DC m.in. Amsterdam, Frankfurt, Londyn. DPA – nie sprawdzano.
**Railway** (railway.com/pricing): Hobby 5 $ (limit 50 usług, wolumen ≤5 GB), Pro 20 $ (100 usług); użycie: RAM **10 $/GB/mc**, CPU **20 $/vCPU/mc**, wolumen 0,15 $/GB, egress 0,05 $/GB. Regiony UE i DPA – **brak danych** na pobranej stronie.
**Render** (render.com/pricing): Hobby 0 $ (25 usług), Pro 25 $/mc; usługa 512 MB **7 $/mc**, 1 CPU/2 GB 25 $, 2 CPU/4 GB 85 $, 2 CPU/8 GB 135 $; dysk 0,25 $/GB; **brak zarządzanego MongoDB** (tylko Postgres/Key-Value) → Mongo jako własna usługa z dyskiem; „GDPR DPA ✓" na wszystkich planach; SOC2/ISO 27001.
**Fly.io** (fly.io/docs/about/pricing): wolumen 0,15 $/GB, snapshoty 0,08 $/GB, egress UE 0,02 $/GB, dedykowany IPv4 2 $/mc, wsparcie od 29 $/mc; **ceny maszyn – brak danych** (tabela nie została zwrócona przez fetch). Brak zarządzanego Mongo.
**AWS / GCP** (aws.amazon.com/ec2/pricing nie zwróciło tabeli; ceny z agregatorów cloudquell 2026-09-14, aws-pricing.com, devzero, eucloudcost): AWS **t4g.large (2 vCPU, 8 GiB) Frankfurt 0,0768 $/h ≈ 56,06 $/mc** (t4g.medium 4 GiB ≈ 28,03 $); GCP **e2-standard-2 (8 GB)** Frankfurt ≈ 66 $ (Berlin ≈ 63 $) – bez dysku, ruchu, bazy. Egress i EBS drogie – nie liczone.
**MongoDB Atlas** (mongodb.com/pricing): Free M0 512 MB; **Flex 8–30 $/mc** (5 GB, do 100–500 ops/s; „do dev/test"); **Dedicated M10 od 56,94 $/mc (0,08 $/h; 2 GB RAM, 10 GB)**; M20 0,20 $/h (4 GB, ≈146 $/mc); M30 0,54 $/h (8 GB, ≈394 $/mc). Backup, transfer i regiony – płatne osobno/zależne od regionu.
**Prąd i łącze (Polska)**: G11 2026 – energia ~0,50 zł/kWh netto (URE, 495,16 zł/MWh); koszt całkowity brutto **1,04 zł/kWh (zatrzymajlicznik.pl, PGE)** do **1,18–1,32 zł/kWh (elektryka.edu.pl)** – źródła rozbieżne, przyjmuję zakres 1,04–1,32. Łącze firmowe ze stałym IP: Systemia 300/300 Mb/s 74 zł + IP 19 zł = **93 zł/mc**; Fiber Media symetryczne 300M ze stałym IP **109,90 zł brutto**; Orange dla Firm 41,26 zł + Paczka L 55 zł (stały IP + SLA naprawy 8 h) netto ≈ **118 zł brutto**.

### 2.2 Założenia do rachunków
- Instancja Nightscout: **200 MB RAM** (widełki 150–250; limit kontenera 256 MB, `--max-old-space-size≈192`) – założenie użytkownika, **niezmierzone**.
- Jeden **współdzielony MongoDB**, osobna baza + osobny użytkownik Mongo na klienta; `wiredTigerCacheSizeGB` ograniczone (domyślnie WiredTiger bierze 50% (RAM−1 GB) – bez limitu zje serwer). Cache: 1 GB @10, 3 GB @50, 8 GB @200 klientów.
- System + reverse proxy + monitoring: 1 / 1,5 / 2,5 GB. Zapas ≥15% RAM.
- Stały narzut **5 €/mc** (IPv4 + zewnętrzny backup + monitoring zewn.) dla Hetznera – ZAŁOŻENIE (cena np. Storage Boxa nie została pobrana: „brak danych").
- Koszty nie zawierają: VAT, opłat płatniczych (brak danych), Twojej pracy, wsparcia, domeny.
- Potrzeba RAM: 10 kl. ≈ 4–5 GB; 50 kl. ≈ 15 GB (przy 200 MB) lub ≈12,5 GB (przy 150 MB); 200 kl. ≈ 50 GB.

### 2.3 Koszt na klienta (EUR/mc; kurs NBP z 30.09.2026)
| Wariant | 10 klientów (suma → /klient) | 50 klientów | 200 klientów |
|---|---|---|---|
| **Hetzner Cloud** (Mongo w kontenerze na tym samym serwerze) | CX33 (8 GB) 8,49+5 = **13,5 → 1,35** | CX43 (16 GB, tylko przy ~150 MB/inst.) 16+5 = **21 → 0,42**; przy 200 MB: CX53 (32 GB) 29,5+5 = **34,5 → 0,69** | – (za dużo na cloud; patrz dedyk) |
| **Hetzner Dedicated** AX42 (64 GB) | – | – | 97,3 + ~10 narzut = **107 → 0,54**; z drugim serwerem (standby/replika) 2×97,3+10 = **205 → 1,02**; + setup 49 € jednorazowo |
| **OVH VPS** | VPS-2 8,50 $ = **7,5 → 0,75** | VPS-4 23,37 $ = **20,6 → 0,41** | 3× VPS-4 = **61,7 → 0,31** (2 węzły Node + 1 Mongo); bez zewn. backupu |
| **DigitalOcean** (+20% backup) | 4 GiB 24 $ → **25,4 → 2,54** | 16 GiB 96 $ → **101 → 2,03** | Mem-Opt 64 GiB 336 $ → **355 → 1,77** |
| **AWS** (tylko compute, ~7 $/GiB) | t4g.large 56 $ = **49 → 4,94** | ~16 GiB ≈ 112 $ = **99 → 1,97** | ~64 GiB ≈ 448 $ = **395 → 1,97** (+dysk, egress); GCP ≈ +10–15% |
| **Railway** (250 MB/inst., 0,05 vCPU, 1 GB wolumen, Mongo 1/2/4 GB) | Hobby: **49 → 4,89** | Pro: **205 → 4,09** | **713 → 3,57** (przekracza limity Pro 100 usług – wiele projektów/Enterprise) |
| **Render** (512 MB/inst. 7 $ + Mongo jako usługa) | Hobby: 70+25 $ = **84 → 8,4** | Pro: 350+25+85 $ = **405 → 8,1** | **1373 → 6,9** |
| **Atlas + tani serwer Node** | CX23 + M10: 5,49+50,1 = **55,6 → 5,56** (Flex 8–30 $ tanszy, ale „dev/test") | CX43 + M20: 16+128,5 = **144,5 → 2,89** | AX42 + M30: 97,3+347 = **444 → 2,22** |
| **Fly.io** | brak danych | brak danych | brak danych |
| **QNAP (patrz sekcja 3)** – łącze domowe / firmowe | prąd+backup **~0,6–1,6** / **~3–4,3** | **~0,3–0,4 / ~0,6–0,9** | nie mieści się (limit ~45–60 inst.) |

Wniosek z tabeli: **koszt infrastruktury per klient na Hetznerze/OVH to ~0,3–1,4 €/mc**, hyperscalerzy i PaaS (DO, AWS, Railway, Render) 2–8 €/mc, Atlas dokłada 2–5 €/klient. Własny/współdzielony Mongo na tanim serwerze jest ~3–10× tańszy niż wariant „PaaS + Atlas".

### 2.4 Ceny konkurencji (ze stron, 2026-09-30)
| Usługa | Cena | w EUR/mc | Uwagi |
|---|---|---|---|
| diab.ninja | 45 PLN/rok (brutto/netto – nie podano) | **≈0,86** (≈0,70 netto bez VAT 23%) | 7 dni próby, backupy 30 dni, PL |
| nightscout.cloud | 2 EUR/mc | **2,00** | 1 plan, 10 GB bazy, 99,9%, UE; 1 tydz. gratis |
| nightscout.pro | £3,99/mc | **≈4,66** | UK, „unlimited storage" |
| ns.10be.de | 4,99 €/mc (podwyżka do +1 €/mc od 01.10.2026 przy odnowieniach) | **4,99 → do ~5,99** | Hetzner DE, backup co 4–6 h, -25% od 2. serwera |
| nightscout4u.com | roczna subskrypcja | **brak danych** (cena nie jest na stronie głównej) | do 5 instancji na konto |

WNIOSEK cenowy: rynek zagraniczny płaci realnie **2–5 €/mc**; diab.ninja (≈0,86 €) to cena lokalna, na której zagraniczny biznes z wsparciem się nie spina. Przy koszcie infry 0,4–1,4 €/klient cena 2–4 € daje marżę brutto, ale opłaty płatnicze, VAT (OSS), wsparcie i awarie zjadają ją przy <50 klientów.

### 2.5 GDPR, backupy, SLA
- Dane CGM = **dane zdrowotne (art. 9 RODO)**. Potrzebne: hosting w UE (Hetzner DE/FI, OVH FR – ok; unikać regionów US), **umowa powierzenia (DPA, art. 28) z każdym dostawcą** – u Hetznera trzeba ją aktywnie zawrzeć (nie jest automatyczna), Render podaje „GDPR DPA" na każdym planie, OVH/DO/Atlas – zweryfikować; rejestr czynności, prawdopodobnie **DPIA** (przetwarzanie danych szczególnych kategorii na dużą skalę), procedura naruszeń (72 h), szyfrowanie dysków (LUKS) i transmisji, usuwanie danych po rezygnacji, eksport danych. Cloudflare jako proxy widzi dane w tranzycie (firma USA) – potrzebna DPA/ocena transferu albo rezygnacja z proxy. Klienci spoza UE/UK – dodatkowe reżimy (do sprawdzenia z prawnikiem). To nie jest porada prawna.
- **Backupy**: u Hetznera to obowiązek klienta; robić `mongodump`/snapshot co 4–6 h + dziennie off-site u **innego dostawcy/lokalizacji**, szyfrowane (restic), **test odtwarzania**. Dzienny backup OVH obejmuje tylko VPS i 24 h wstecz – nie zastępuje dumpu Mongo. Atlas/Managed – backup w cenie planu (Dedicated).
- **SLA**: Hetzner 99,9% (kredyty; realnie odpowiedzialność ≤ miesięczna opłata), OVH VPS 99,9%, Atlas – wg planu. Nie obiecuj klientom więcej niż sam możesz zmierzyć (konkurenci deklarują 99,9%). Pojedynczy serwer = brak HA (awaria hosta = przestój do czasu odtworzenia).

---

## CZĘŚĆ 3. Scenariusz: QNAP tylko dla Nightscoutów klientów
Założenia sprzętowe (od użytkownika): **24 GB RAM, AMD Ryzen Embedded V1500B (4 rdzenie/8 wątków, 2,2 GHz)**, nic poza Nightscoutami i Mongo. Dane mocy z karty QNAP **TS-873A-8G** (ta sama platforma V1500B; Twój model może się różnić): HDD standby **25,7 W**, praca typowa pełne zatoki **54,1 W**, zasilacz 250 W.

### 3.1 Ile instancji się zmieści (RAM)
| Pozycja | GB | Uwaga |
|---|---|---|
| QTS/QuTS + usługi systemowe | 2,0 | QuTS hero (ZFS/ARC) może chcieć więcej – ograniczyć ARC lub użyć QTS |
| Docker/Container Station + reverse proxy + monitoring + zadania backupu | 1,5 | |
| MongoDB: cache WiredTiger 4 GB + narzut 1 GB | 5,0 | limit `wiredTigerCacheSizeGB=4`; bez limitu wziąłby ~11,5 GB |
| Zapas (page cache, piki RAM, restart-storm) 15% | 3,6 | |
| **Zostaje na kontenery Node** | **≈11,9** | |

| RAM/instancję | Instancji (max teoretyczne) | Rekomendowany limit produkcyjny (~80% max) |
|---|---|---|
| 150 MB | ~79 | ~60 |
| **200 MB** | **~59** | **~45–50** |
| 250 MB | ~47 | ~35–40 |

CPU (ZAŁOŻENIE, niezmierzone): ~0,03 rdzenia średnio/instancję (polling mostów Dexcom/Libre co 1–5 min, websockety, alarmy) → 50–60 instancji ≈ 1,5–2 rdzenie ze średnio 4 – OK. Problem to **piki**: restart po awarii zasilania/aktualizacji uruchamia kilkadziesiąt procesów Node naraz (chwilowo +100 MB/proces, CPU 100%) – trzeba startować **falami**. Dyski: Mongo na SSD (cache SSD lub wolumen SSD), RAID ≠ backup. Przed decyzją zrobić **test obciążeniowy na 30–50 instancjach**.
**Realny wynik: ~45–50 klientów komfortowo, ~60 absolutny sufit** (przy 150 MB/inst. – zależy od realnego RSS; zmierzyć).

### 3.2 Koszt prądu/łącza vs VPS (miesięcznie)
| Pozycja | QNAP | Uwaga |
|---|---|---|
| Prąd 30–54 W (+5–10 W straty UPS – założenie) | 22–39,5 kWh → **23–52 zł ≈ 5,2–11,9 €** (przy 1,04–1,32 zł/kWh) | dodać UPS ~+5–10 zł |
| Łącze – domowe istniejące | 0 zł krańcowo | zwykle brak stałego IP/CGNAT, regulamin często zabrania usług dla osób trzecich (do sprawdzenia u swojego ISP) |
| Łącze – firmowe symetryczne ze stałym IP | **93–118 zł ≈ 21–27 €** | Orange z SLA naprawy 8 h ≈ 118 zł |
| Backup zewnętrzny | ~3–5 € (założenie; brak danych) | i tak wymagany |
| Amortyzacja UPS/dysków/QNAP | brak danych | pominięta (sprzęt już jest) |
| **Razem (łącze domowe)** | **~8–17 €** | |
| **Razem (łącze firmowe)** | **~29–44 €** | |
| Porównanie: Hetzner CX43 ~50 kl. | **≈21 €** (0,42 €/klient) | z SLA 99,9%, redundantne zasilanie/sieć |
| Porównanie: Hetzner CX33 ~10 kl. | ≈13,5 € | |

WNIOSEK: **QNAP wygrywa kosztowo tylko na domowym łączu** (~10 € tańszej niż VPS), ale wtedy nie ma stałego IP, SLA ani legalnie „hostingu komercyjnego". Z łączem firmowym i UPS jest **droższy lub równy** VPS-owi (~30–44 € vs ~21 €) przy mniejszej pojemności (~50) i zerowym SLA.

### 3.3 Ryzyka niezależne od mocy
- **Jedno łącze**: awaria ISP / zmiana IP / CGNAT = wszystkie instancje offline; alarmy hipo/hiperglikemii przestają docierać (ryzyko zdrowotne, nie tylko wizerunkowe). Brak łącza zapasowego (LTE) → dodatkowy koszt.
- **Zasilanie**: jeden zasilacz (250 W, bez redundancji), zanik prądu, przepięcia; UPS wymaga baterii i sprawdzania; po zaniku restart-storm i ryzyko uszkodzenia Mongo bez czystego zamknięcia (journal pomaga, nie gwarantuje).
- **Brak SLA i brak reakcji 24/7**: awaria dysku/płyty – wymiana sprzętu u Ciebie, dni przestoju; wakacje/choroba = brak obsługi.
- **Wystawianie usługi z domowej sieci**: otwarte porty (lub Cloudflare Tunnel), atak na Node/Mongo/NAS-a (QNAP jest częstym celem ransomware/CVE) → segmentacja VLAN/DMZ, brak dostępu do reszty domu, twardy firewall, aktualizacje, brak QTS wystawionego na świat, Mongo tylko w sieci Dockera. Domowy adres IP ujawnia Twój adres; DDoS na domowe łącze = całe łącze domu.
- **Dane zdrowotne obcych osób (RODO art. 9)**: fizyczny sprzęt w mieszkaniu (kradzież/włamanie/dostęp domowników), brak DPA z „dostawcą" (bo to Ty), brak certyfikacji DC (ISO 27001 u Hetznera), trudne wykazanie zabezpieczeń organizacyjnych organowi/klientowi; odpowiedzialność osobista/firmowa za wyciek; ubezpieczenie OC zwykle nie obejmuje takich ryzyk (sprawdzić).
- Regulamin operatora łącza (zakaz serwerów/odsprzedaży), podatki i formalności (usługa komercyjna z domu), brak DDoS-ochrony, ograniczony upload (asymetryczne łącze).
- Ryzyko koncentracji: jeden człowiek + jedno urządzenie dla płatnych klientów = brak ciągłości działania.

---

## CZĘŚĆ 4. Rekomendacja
1. **QNAP: tylko dev/staging i cel backupu (pull)**. Nie jako produkcja dla płacących obcych osób; ewentualnie zamknięta beta znajomych z jasną informacją „bez SLA" i zgodą na dane zdrowotne.
2. **Produkcja start (1. płacący klient → ~50)**: **1× Hetzner Cloud w DE/FI** (CX33/CX43/CX53 zależnie od RAM/inst.; ~14–35 €/mc), Docker Compose lub **Coolify** + Caddy/Traefik, jeden Mongo z limitem cache, baza+użytkownik per klient, limity pamięci per kontener, backup Mongo co 4–6 h + dzienny off-site (inny dostawca, np. OVH/S3 UE), zewnętrzny monitoring uptime, **DPA z Hetznerem zawarta przed pierwszym klientem**. OVH VPS-4 (24 GB, ~20 €) to tańsza alternatywa z SLA 99,9% – warto przetestować.
3. **Skalowanie (50–200+)**: **dedykowany Hetzner AX42** (64 GB, ~97 € + IPv4 + 49 € setup) + drugi węzeł/standby lub oddzielny węzeł Mongo z replikacją; Kubernetes (k3s) dopiero przy wielu węzłach i automatyzacji – wcześniej to narzut operacyjny bez korzyści. Atlas ma sens tylko, gdy chcesz oddać HA/backup Mongo (+2–5 €/klient) – przy cenie 2–5 €/mc marża znika.
4. **Kiedy z prototypu na produkcję** – przenieść, gdy spełnione: (a) pierwszy klient płaci lub ≥ ~5–10 realnych użytkowników spoza kręgu znajomych; (b) DPA z hostingiem + polityka prywatności/regulamin/DPIA gotowe; (c) backup off-site z **przetestowanym odtworzeniem**; (d) monitoring i procedura awarii; (e) zmierzone realne RSS/CPU instancji (test 30–50 instancji). Nie składaj obietnic SLA 99,9% bez tych elementów.
5. Cena docelowa: 2–5 €/mc (jak nightscout.cloud–10BE) przy koszcie infry ~0,4–1,4 €/klient; konkurowanie ceną z diab.ninja (≈0,86 €/mc) na rynku zagranicznym nieopłacalne.

## Ograniczenia i luki
- Origin/hosting diab.ninja i nightscout.pro: nie da się ustalić (Cloudflare proxy). Geo-IP i ASN z ip-api.com (bez whois/ipinfo).
- Pobranie nieudane: diab.ninja /faq, /regulamin (timeout); Fly.io tabela cen maszyn; aws.amazon.com/ec2 (tylko agregatory); ceny Storage Box, opłaty płatnicze, UPS – brak danych. Specyfikacje Hetzner CX33/CX43/CX53 i „20% backup" z pamięci/nieweryfikowane.
- RAM/CPU instancji Nightscout, wolumen danych i cache Mongo to założenia – nie pomiary.
- To nie jest porada prawna (RODO/DPIA/OSS VAT do potwierdzenia z prawnikiem).
