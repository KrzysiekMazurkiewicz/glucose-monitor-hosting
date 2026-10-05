# plan-region-dataplane: wszystkie otrzymane wiadomosci (pelna tresc, kolejnosc chronologiczna)

Zrodlo: zapis rozmowy sesji d0df3691 (JSONL), wiadomosci typu `teammate-message`. Kolejne wiadomosci tego samego agenta (czesc 1/N, 2/N, korekty, aktualizacje, idle) sa polaczone tutaj bez skracania; pozniejsze korekty maja pierwszenstwo przed wczesniejszymi czesciami planu.

Liczba wiadomosci: 11

---

## [1/11] 2026-10-05T08:22:18.937Z | Plan region data plane 1/8: stan repo i założenia pod jeden serwer

Plan region (data plane, domeny, transport) 1/8: co jest w repo i co jest zaszyte pod jeden serwer (tylko odczyt, nic nie zmieniałem)
Zakres: czyste drzewo main 6dc6de3, bez ssh, Dockera i .env. Uwaga porządkowa: mój pierwszy grep objął przypadkiem 3 linie z szablonów .env*.example (HOST_ID, bez sekretów); nie cytuję ich.
Jak jest dziś: orchestrator -> DockerContainerRuntime -> docker-guard (HTTP w sieci back, deny-by-default) -> docker.sock. Kontener ns-<slug> w sieci glucohost-ns, bez wolumenów (guard zabrania bindów), logi json-file 10 MB x 3 na węźle; wspólny Mongo (baza ns_<slug>, użytkownik u_<slug>); routing: orchestrator pisze traefik/dynamic/ns-<slug>.yml, Traefik (tylko file provider) czyta katalog.
Certyfikaty dziś: NPM na QNAP wystawia wildcard (Let's Encrypt, DNS-01, token Cloudflare), Cloudflare terminuje brzeg (proxy), Traefik nie robi TLS (TRAEFIK_TLS=false, only-npm). Wzorcowy backend/docker-compose.yml (Traefik ACME) nigdy nie był uruchomiony.
JUŻ JEST: podział po węzłach w danych (instances.host_id z 001, heartbeaty i próbki CPU per host, blokada pojemności per host w provisioning.ts:98); większość zadań filtruje host_id=HOST_ID (glucose.ts:304, ns-sync.ts:142, scheduler.ts:317/338/373/385, routing.ts:56/74). ORCHESTRATOR.md:13 przyznaje, że wielowęzłowość nie jest zaimplementowana.
JUŻ JEST: mechanizm adresów P5: canonical_host, legacy_host, legacy_until (028/029), FileRouteWriter z drugim routerem i primaryHost, domain:cutover z oknem 60 dni i wygaszaniem w ticku. Nie wiem, czy cutover wykonano (pytanie 1).
BRAK: pojęcia regionu (uwaga: „region” w kodzie to już region chmury CGM w instance_data_sources i S3_REGION; proponuję nazwę data_region w kodzie i DB), rejestru serwerów, transportu do zdalnego węzła, DNS per instancja, wielu domen instancji, celu kopii per region.
ZASZYTE POD JEDEN SERWER (do uogólnienia):
- Porty są singletonami procesu: runtime.ts:46-47,59,72 (jeden Docker, jedno Mongo, jeden katalog tras, jeden czytnik NS).
- docker-runtime.ts:21 tworzy dockerode bez ca/cert/key; guard to HTTP bez TLS na 0.0.0.0 (docker-guard-main.ts:16), bezpieczny tylko w sieci internal.
- Sonda i odczyty NS idą po nazwie kontenera w sieci Dockera (docker-runtime.ts:122, nightscout-reader.ts:16): przez internet nie zadziałają.
- Wyboru serwera nie ma: customer.ts:230-232 wpisuje host_id=HOST_ID procesu API oraz mem_limit i canonical_host z configu. Pojemność (capacity.ts:36-45) jest globalna (admin_settings.beta_seats albo NODE_MEMORY_MB procesu), a usedSlots liczy jeden host.
- Kolejka: jedna kolejka BullMQ (bullmq.ts:4), JobData bez hosta, saga nie sprawdza host_id: drugi orchestrator wykonałby cudzy job na własnym Dockerze.
- Purge: scheduler.ts:231 bez filtra hosta, purge.ts:35-38 na portach lokalnych: orchestrator węzła A oznaczyłby instancję węzła B jako usuniętą, zostawiając jej kontener i Mongo (czyli dane klienta po „usunięciu”).
- Domeny: routing.ts:17-28 akceptuje canonical_host tylko z BASE_DOMAIN procesu. Zmiana BASE_DOMAIN na ns.glucarehub.com przepisałaby pliki zmigrowanych instancji i zgubiła host z P5, a API dalej pokazywałoby stary canonical_host z bazy (adres klienta przestaje działać). Uogólnić PRZED zmianą.
- TLS: przy TRAEFIK_TLS=true FileRouteWriter wpisuje certResolver (domyślnie cf, config.ts:315) w każdy router; wg dokumentacji Traefika własna sekcja tls routera zastępuje ustawienia wejścia, więc byłby cert na host, nie wildcard.
- Status i metryki: system-status.ts:25 (DISTINCT ON loop) pozwala świeżemu węzłowi maskować martwy; admin-console.ts:561-596 czyta /proc hosta API i zapisuje próbki tylko dla HOST_ID.
- Kopie: jedno S3_* (runtime.ts:48); panel kopii czyta lokalny manifest i pisze do lokalnego katalogu zleceń (host-requests.ts); snapshot stosu miesza Postgres (control plane) z Mongo (data plane).
- Skrypty: deploy/release, deploy/staging, ops/test są QNAP-owe (ssh, /share/Container, nazwy glucohost-staging-*); generycznej paczki węzła nie ma. config.ts: DOCKER_HOST_URL, MONGO_*, DOCKER_NETWORK, TRAEFIK_*, NS_IMAGE, NODE_*_MB, HOST_*, S3_*, BASE_DOMAIN są per proces, nie per serwer.

---

## [2/11] 2026-10-05T08:22:18.937Z | Plan region data plane 2/8: transport do węzłów, rekomendacja agent push

Plan region 2/8: transport do węzłów data plane (porównanie wariantów, rekomendacja, kształt interfejsu)
Wariant A, control plane woła zdalny Docker: trzeba wystawić guard (własny kod, root i docker.sock) przez TLS albo SSH; dokumentacja Dockera: kto ma klucze, ma roota na hoście. Zdalnie potrzebne są też Mongo admin, zapis tras Traefika, sondy i odczyty NS (nie ma DNS Dockera) oraz kopie: cztery dalsze powierzchnie, czyli „agent” złożony z kawałków.
Wariant B, agent pull (węzeł sam pobiera zlecenia): brak portów przychodzących, działa za NAT, węzeł autonomiczny. Ale zlecenia z sekretami (hasło Mongo, API_SECRET) leżałyby w kolejce lub bazie, a saga musiałaby stać się asynchronicznym „zleć i czekaj na wynik”: największy koszt pracy i najwięcej nowych stanów awarii.
Wariant C, pełny orchestrator na węźle (najbliższy dzisiejszemu kodowi): węzeł dostaje przez internet Postgresa, Redisa i ENCRYPTION_KEY, więc kompromitacja węzła to kompromitacja całości. Odrzucam.
REKOMENDACJA: agent węzła w trybie push. Mały proces (ten sam obraz co orchestrator, inny entrypoint, bez roota i bez docker.sock), HTTPS z mTLS i przypiętymi certyfikatami (bez własnego CA), dodatkowo firewall dla IP control plane, gdy IP jest stały (CP na domowym QNAP-ie ma zmienny IP: wtedy samo mTLS albo WireGuard). Wystawia wąskie operacje zamiast API Dockera; lokalnie woła guarda (zostaje w sieci internal) z tą samą polityką (validateCreateBody wydzielone do wspólnego modułu). Postgres i Redis nie wychodzą na świat.
Bezpieczeństwo: z internetu widać wąską usługę bez uprawnień, węzeł nie ma bazy ani klucza szyfrującego. Awarie sieci: saga zostaje synchroniczna i idempotentna (withRetries plus 8 prób BullMQ jak dziś), sonda i odczyty NS działają lokalnie, a kontenery i trasy działają dalej bez control plane. Zgodność z sagą i kolejką: kroki sagi bez zmian, ctx.runtime/mongo/routes/nightscout zastępuje ctx.nodes.ports(inst.host_id); węzeł lokalny to te same obiekty w procesie (transport=local), więc QNAP działa jak dziś. Kolejka zostaje jedna i znika klasa błędów „zły orchestrator”.
Wersjonowanie: GET /v1/status zwraca protocol, agentVersion (sha) i profil; agent rozumie N i N-1, control plane nie szereguje na węźle z niezgodnym protokołem; aktualizacja: najpierw agenty, potem CP. Koszt pracy: agent push M (agent, klient, adaptery, testy), pull L plus, remote Docker M w kodzie, ale największy koszt operacyjny. Pull zostaje opcją dla serwera za NAT (ten sam kanał otwarty w drugą stronę); teraz go nie robię.
Kształt interfejsu (kod po angielsku): NodeDirectory.ports(hostId) zwraca {runtime, mongo, routes, nightscout} (istniejące porty bez zmian), describe(hostId) zwraca NodeInfo. Błąd łącza to osobna klasa NodeUnavailable, nie „niezdrowa instancja”: healthCheck nie ustawia health_ok=false przy braku kontaktu z węzłem (inaczej chwilowy brak łącza to „awaria” na publicznym statusie).
HTTP agenta v1 (JSON, mTLS, nagłówek protokołu, ciało do 64 KB, redakcja jak w API): GET /v1/status; PUT/GET/DELETE /v1/containers/{name} i POST .../start|stop|restart|probe; PUT/GET/DELETE /v1/mongo/tenants/{db}; PUT/DELETE /v1/routes/{slug}, GET /v1/routes, POST /v1/routes/sync (uzgadnianie jednym wywołaniem zamiast N na tick); POST /v1/ns/{slug}/get|send (allowlista ścieżek /api/v1/..., api-secret w ciele, nigdy w logu). Agent ma admina Mongo węzła, jak dziś orchestrator.
Profil węzła (nie-sekretny) nakłada się na config w buildContainerSpec: sieć Dockera, host Mongo, tryb Traefika (nowe węzły tylko file, bez czytania Dockera), opcjonalnie obraz. Agent raportuje go w /status, control plane zapisuje w rejestrze.

---

## [3/11] 2026-10-05T08:22:18.937Z | Plan region data plane 3/8: wymagania wobec rejestru serwerów

Plan region 3/8: wymagania wobec rejestru serwerów (punkt styku z plan-region-model) i dodanie serwera bez zmian w kodzie
Tabela servers: id (= dzisiejsze instances.host_id, niezmienne; backfill z DISTINCT host_id), label, location_text, provider, region (FK do regions, niezmienne, gdy są instancje), status (planned|active|draining|disabled), accepts_new, transport (local|agent).
Pojemność per serwer: memory_mb, reserve_mb, instance_mem_limit_mb, opcjonalnie max_instances (zastępuje env NODE_*_MB w capacity.ts); beta_seats zostaje globalnym limitem produktu (suma po flocie). Rekomenduję przypisywać host_id w kroku capacity sagi (pod blokadą), a nie przy checkoucie: lista oczekujących działa wtedy na region, nie na jeden pełny serwer.
Łączność: agent_url, agent_cert_sha256 (pin), public_hostname (cel DNS), dns_mode (record|wildcard), profile jsonb. Zdrowie: agent_version, protocol, last_seen_at, unreachable_since, last_status jsonb (zsanityzowane, bez danych zdrowotnych). Bez sekretów w tabeli (klucz klienta CP i klucz serwera węzła leżą w secrets/ po swojej stronie). CHECK: transport=agent wymaga agent_url i agent_cert_sha256.
Tabela regions (nie enum): id, status (preparing|active), dns_zone (wspólne ns.glucarehub.com), backup_target jsonb (bez sekretów: rodzaj, lokalizacja, ścieżka), allows_central_ingest bool (bramka danych zdrowotnych; us-east=false).
Dodanie serwera bez zmian w kodzie (po krokach I1-I3 z części 8): (1) rekord DNS węzła i firewall (80/443 publicznie, agent tylko dla CP); (2) enroll-node.sh generuje certy i wypisuje pola rejestru; (3) wiersz w /admin/resources (transport=agent, pin, pojemność, dns_mode=record, accepts_new=false); (4) deploy-node.sh podnosi paczkę (Traefik z wildcardem, Mongo, guard, agent); (5) kontrola /status z CP, osoba testowa wymuszona na ten serwer, dopiero potem accepts_new=true.

---

## [4/11] 2026-10-05T08:22:28.842Z | Plan region data plane 4/8: domeny, DNS, certyfikat wildcard, stare adresy

Plan region 4/8: domeny {slug}.ns.glucarehub.com, DNS, certyfikat wildcard, stare adresy P5
Kto rozstrzyga serwer. (i) Warstwa wejściowa z tablicą z bazy (globalny proxy SNI albo Worker): wspólny punkt awarii wszystkich regionów, przeskok (dla USA ruch przez UE), nowy komponent w HA. (ii) Traefik regionu jako forwarder do węzłów: węzeł frontowy to SPOF regionu i dodatkowy przeskok. (iii) Proxy w control plane: najprościej, ale SPOF, opóźnienie, a dane zdrowotne USA szłyby przez UE. Odrzucam wszystkie trzy.
REKOMENDACJA: DNS jako tablica routingu generowana z bazy, a w węźle Traefik. Nowy krok sagi „dns” (po route, przed finalize; rollback i purge go cofają) tworzy rekord {slug}.ns.glucarehub.com wskazujący public_hostname serwera z instances.host_id; pętla reconcileDns (jak reconcileRoutes) naprawia rozjazdy i usuwa osierocone rekordy (znacznik w komentarzu rekordu). Port DnsPublisher (Cloudflare i fake) pozwala zmienić dostawcę bez zmian kodu.
Wildcard *.ns.glucarehub.com zostaje jako siatka bezpieczeństwa (TTL 60 s, strona 404) i jedyny wpis dla serwerów dns_mode=wildcard (QNAP, węzeł domyślny). Latencja: klient łączy się wprost z serwerem regionu; niezawodność: awaria CP albo innego węzła nie rusza istniejących instancji; dla klienta: jedna nazwa, region niewidoczny.
Cloudflare (sprawdzone w dokumentacji 5.10.2026): strefa Free założona od 1.09.2024 ma limit 200 rekordów (Pro 3500), a token DNS:Edit obejmuje całą strefę, nie pojedyncze rekordy. Dlatego rekordy tylko dla serwerów „record”, a docelowo delegacja strefy ns. do osobnej strefy (limit i zasięg tokenu CP); port DNS to umożliwia.
Proxy Cloudflare dla hostów ns.: nie rekomenduję. Universal SSL nie obejmuje drugiego poziomu bez płatnego ACM, a proxy terminuje TLS i widzi dane zdrowotne (tak samo HOSTING-RESEARCH.md:103). Rekordy „DNS only”, TLS na węźle; cena: widoczny IP węzła i słabsza osłona DDoS (pytanie 2).
Certyfikat wildcard na węźle brzegowym regionu (dziś węzeł = brzeg): Traefik z ACME DNS-01, sekrety w plikach secrets/ węzła przez zmienne *_FILE (lego to wspiera), nigdy w repo ani w CP. Token węzła tylko do strefy wyzwań: CNAME _acme-challenge.ns do strefy pomocniczej (Traefik: CNAME są wspierane i zalecane). Odnawia Traefik; agent raportuje notAfter, alarm poniżej 14 dni; acme.json w kopii węzła. Limity Let's Encrypt: 5 duplikatów na tydzień i 50 certów na domenę na tydzień, więc nowe węzły po jednym (wspólny rekord wyzwania).
Pułapka: router z własnym tls zastępuje ustawienia wejścia (dokumentacja Traefika), więc w trybie wildcard FileRouteWriter pisze tls: {} bez resolvera, a wildcard trzyma stały plik 00-wildcard.yml z routerem-nośnikiem tls.domains. Reużycie certu przez inne routery przy file providerze trzeba potwierdzić próbą w kontenerze Traefika (dokumentacja nie mówi tego wprost).
Stare adresy P5 i nowe w jednym schemacie: kolumny bez zmian. Nowe instancje: canonical_host=<slug>.ns.glucarehub.com, bez legacy. Istniejące zostają na swoich hostach i swoim węźle (nie przenosimy), więc ich wildcardy dalej wskazują ten węzeł. Zmiana kodu: lista INSTANCE_DOMAINS (pierwsza dla nowych, reszta akceptowana w canonicalAccepted/legacyAccepted, domain-cutover i docker-guard-main; BASE_DOMAIN zostaje aliasem). Ograniczenie: legacy_host to jedna kolumna, więc drugi hop dla już zmigrowanych wymagałby listy (zmiana schematu): pytanie 1.

---

## [5/11] 2026-10-05T08:22:32.162Z | Plan region data plane 5/8: dane w regionie, kopie, metryki, logi, styk z P11

Plan region 5/8: dane nie opuszczają regionu (kopie, metryki, logi) i punkt styku z P11
Trzy klasy danych. (1) Dane instancji (Mongo ns_*, logi kontenerów, kopie Mongo, metryki na instancję): tylko na węzłach regionu i w celu kopii regionu. Logi nie wychodzą z węzła: guard odrzuca zdalne sterowniki logów (docker-guard.ts:99) i endpoint logs (deny-by-default, :134), a agent nie wystawia logów kontenerów ns-*. (2) Metadane i agregaty do CP: host_id, status, liczniki, CPU/RAM/dysk, wersje, notAfter certu, streszczenie manifestu kopii (wiek, rozmiar, wynik testu), bez treści. (3) Pochodne dane zdrowotne w Postgresie CP (glucose_*, ns_treatments, alert_*, dziennik, ICE, leki; lista w purge.ts:40-79): dziś w UE i płyną z węzła przez RPC ns/get do bazy CP.
Wniosek: dla eu-central bez zmian; dla us-east to BRAMKA, której ten plan nie rozwiązuje: region nie może być active, dopóki te tabele nie mają magazynu regionalnego (osobny projekt). Do tego czasu zostaje „w przygotowaniu, dane trafią do UE ze zgodą” z zadania. Zabezpieczenie w kodzie: regions.allows_central_ingest=false blokuje tworzenie instancji w regionie i pętle ns/get (fail closed). Dla prawnika: zdalny dostęp z kraju trzeciego to „udostępnienie” wg wytycznych EDPB 05/2021.
Region zasobu: wszystko niesie host_id, a servers.region daje region (instancje, próbki, heartbeaty, kopie przez instance_id); w obiektach kopii prefiks <region>/<host_id>/. Cel kopii z regions.backup_target, poświadczenia tylko na węzłach regionu; walidacja w kodzie i teście: lokalizacja celu = region. Google Drive (P11-GD) nie pozwala wybrać regionu na koncie osobistym (wybór US/Europe tylko w wybranych edycjach Workspace, wg dokumentacji Google), więc dla UE to decyzja właściciela, a dla us-east cel musi być osobny.
STYK Z P11 (bez planowania zmian w plikach tamtych agentów): kontener kopii działa na każdym węźle (Mongo i konfiguracja węzła do celu regionu) i osobno na CP (Postgres i konfiguracja do celu UE); manifest per host_id; agent oddaje streszczenie manifestu w /status tym samym parserem (host-manifest.ts), a panel kopii czyta je z rejestru zamiast z lokalnego pliku. Stary runBackups i ObjectStorage zostają lokalne dla węzła i NIE włączam ich na węzłach zdalnych.
Metryki (P8): agent zbiera CPU/RAM/dysk/liczbę kontenerów, CP co 30-60 s zapisuje próbki (host_metric_samples plus kolumny w 038) i pokazuje per węzeł i region; szczegóły per instancja zostają na węźle. Publiczny status liczony per host (najgorszy wynik); węzeł nieosiągalny to osobny stan „pogorszenie”, nie „instancje offline”.

---

## [6/11] 2026-10-05T08:22:41.172Z | Plan region data plane 6/8: pliki, schemat, testy, REGIONS.md

Plan region 6/8: pliki, schemat, testy, docs/REGIONS.md (część infra)
NOWE (wszystkie [EN]: kod i komentarze po angielsku):
- backend/src/nodes/{types,directory,agent-client,remote-ports}.ts: NodeDirectory (baza plus fallback local = dzisiejsze porty, więc obecne testy bez zmian), klient mTLS (timeouty, klasyfikacja błędów, bez logowania ciał), adaptery czterech portów.
- backend/src/agent/{main,server,handlers,status,policy}.ts: agent węzła; policy.ts wydzielone z infra/docker-guard.ts (zachowanie guarda bez zmian) plus allowlista ścieżek NS.
- backend/src/infra/dns.ts, fakes/fake-dns.ts, orchestrator/dns.ts (port DnsPublisher, publish/unpublish/reconcile), orchestrator/nodes.ts (zadanie nodeStatus: odpyt /status, nieosiągalność, próbki).
- backend/deploy/dataplane/ (docker-compose.yml, traefik/traefik.yml, traefik/dynamic/00-wildcard.yml, szablon env węzła, enroll-node.sh, deploy-node.sh, README); backend/docs/NODE-AGENT.md (kontrakt API); docs/REGIONS.md.
- testy: test/unit/{agent-policy,remote-ports,node-directory,dns-reconcile,route-domains}.test.ts, test/integration/{two-node-provisioning,node-unreachable,purge-remote-node,public-status-hosts}.test.ts.
ZMIENIANE: ports.ts (+DnsPublisher), ctx.ts (+nodes), runtime.ts, dev-runtime.ts, config.ts (+INSTANCE_DOMAINS, AGENT_*, DNS_*), infra/docker-guard.ts (tylko eksport polityki), infra/traefik-file.ts (tryb wildcard), orchestrator/{provisioning,reconcile,purge,routing,scheduler,capacity}.ts (porty z ctx.nodes, iteracja po węzłach, krok dns), services/{glucose,ns-sync,restore-instances,domain-cutover,system-status}.ts, scripts/{domain-cutover,restore-instances}.ts, services/admin-console.ts (adminServers z rejestru; możliwy konflikt z planami modelu i produktu).
NIE RUSZAM: src/backup/*, ops/backup/*, deploy/release/08-*, admin-backups.ts (P11) oraz deploy/staging/* (QNAP zostaje węzłem transport=local).
SCHEMAT: ostatnia migracja na main to 036 (034 nie istnieje; na żadnej gałęzi nikt nie ma 037 ani wyżej). 037 należy do plan-region-model (regions, servers z polami z części 3, instances.data_region, backfill z DISTINCT host_id na eu-central). Moja 038_node_telemetry.sql: host_metric_samples plus kolumny ram_used_mb, ram_total_mb, disk_used_gb, disk_total_gb, instances_running (NULL, addytywne); rollback w komentarzu -- down: (DROP COLUMN, ginie tylko historia metryk). Tabeli na DNS nie ma (stan z bazy i listingu dostawcy). Istniejące 10 instancji dostaje serwer qnap-test-1 (transport local) i region eu-central bez przenoszenia i bez zmiany adresów.
TESTY (vitest, backend/): harness z drugim węzłem; agent testowany prawdziwym HTTPS na loopbacku (wygenerowane certy, fake runtime); kontrakt API w obie strony (Ajv); sagi na węźle B (host_id, trasa na B, rekord DNS, rollback po błędzie dns i route, purge, reconcile); brak flipu health_ok przy nieosiągalnym węźle; status per host; pojemność per serwer; routeFileOpts z wieloma domenami (w tym zmiana BASE_DOMAIN bez gubienia hosta z P5). Uruchomienie: npm run test:unit i test:int; pełny zestaw runnerem Dockera (embedded-postgres nie działa na gołym Macu).
docs/REGIONS.md (część infra, [EN]): wymagania regionu (dostawca, DPA, lokalizacja); serwer (hartowanie, firewall); paczka dataplane i enroll; DNS (wildcard, dns_mode, strefa wyzwań, TTL); cert i monitoring; cel kopii i test odtworzenia; wpis rejestru i pojemność; flagi regionu; checklista odbioru; drain i wyłączanie serwera. Część prawną i produktową pisze plan-region-product (jeden plik, osobne nagłówki).

---

## [7/11] 2026-10-05T08:22:51.182Z | Plan region data plane 7/8: ryzyka, czego nie robię, 6 pytań do właściciela

Plan region 7/8: ryzyka, czego nie robię, kontrola ręczna i pytania do właściciela
NIE ROBIĘ: infrastruktury us-east, przenoszenia instancji, regionalnego Postgresa i ingestu zdrowotnego, transportu pull, wysyłki logów, własnego CA, proxy Cloudflare dla ns., listy legacy_hosts (zmiana schematu), zmian w plikach P11.
RYZYKA: pochodne dane zdrowotne w CP (bramka us-east); alarmy zależą od łącza węzeł-CP (ocena i odczyty są centralne), więc „węzeł nieosiągalny” musi alarmować admina; agent to nowa powierzchnia (przegląd bezpieczeństwa jak dla guarda); wildcard z file providerem do potwierdzenia w kontenerze Traefika; limit 200 rekordów Cloudflare; purge woła sieć w transakcji z FOR UPDATE (timeouty RPC krótsze niż okno blokady); rozjazd wersji agent/CP; jeden orchestrator = SPOF sag (dziś też); negatywny cache DNS przy nowym rekordzie (łagodzi wildcard z TTL 60 s).
RĘCZNIE PO WDROŻENIU: sumy plików traefik/dynamic i lista ns-* na QNAP bez zmian; enroll serwera 2 i /status z CP; osoba testowa wymuszona na serwer 2: rekord DNS, cert w przeglądarce, /api/v1/status 200 lub 401; odcięcie łącza CP-serwer 2: instancja działa, CP pokazuje „nieosiągalny”, publiczny status bez „awarii”; purge osoby testowej: rekord, kontener, tenant Mongo i trasa znikają na serwerze 2; odnowienie certu na stagingu Let's Encrypt; stare adresy P5 dalej odpowiadają.
PYTANIA (z rekomendacją):
1. Czy cutover P5 (xyz-365 na glucarehub.com) jest już wykonany? Jeśli nie: zrób go od razu na ns.glucarehub.com (jedna zmiana adresu dla klientów; ten sam skrypt, inna wartość BASE_DOMAIN, wildcard i cert NPM na *.ns). Jeśli tak: istniejące zostają na *.glucarehub.com, ns. tylko dla nowych; drugi hop to osobna decyzja (kolumna legacy_host jest pojedyncza).
2. Hosty instancji bez proxy Cloudflare (DNS only, TLS na naszym węźle)? Rekomendacja: tak (brak płatnego ACM, brak podmiotu trzeciego w ścieżce danych zdrowotnych); cena: widoczny IP węzła i słabsza osłona DDoS. Proxy dla panelu i API to osobna decyzja z prawnikiem (DPA).
3. Jaki jest drugi serwer testowy (dostawca, lokalizacja, publiczny IP czy za NAT) i gdzie stanie control plane po wyprowadzce z QNAP-a? Rekomendacja: VM w UE z publicznym IP; CP i węzeł 1 razem (transport local), węzeł 2 przez agenta push; serwer za NAT wymagałby trybu pull.
4. Akceptujesz, że pochodne dane zdrowotne w Postgresie CP zostają w UE, więc us-east pozostaje „w przygotowaniu” (bramka allows_central_ingest=false), dopóki nie powstanie magazyn regionalny (osobny projekt)? Rekomendacja: tak; prawnik ocenia transfer UE-USA dla trybu przejściowego ze zgodą.
5. Sekrety DNS-01: (a) CNAME _acme-challenge do pomocniczej strefy z tokenem tylko do niej (mała domena za kilka euro rocznie; rekomendacja na start), (b) delegacja całej strefy ns. do osobnego dostawcy DNS (zdejmuje też limit 200 rekordów i zawęża token CP), czy (c) certy wystawiane centralnie i wysyłane na węzły (token tylko w CP, ale klucze prywatne podróżują)?
6. Co z QNAP-em, gdy ruszy pierwszy serwer zewnętrzny? Rekomendacja: węzeł legacy (10 instancji i hosty P5), accepts_new=false, nowe osoby tylko na serwerach zewnętrznych; inaczej schemat ns. wymaga na QNAP-ie ręcznego vhosta regex w NPM i płatnego ACM Cloudflare albo ujawnienia domowego IP.

---

## [8/11] 2026-10-05T08:22:59.188Z | Plan region data plane 8/8: kroki implementacji, zależności, styki

Plan region 8/8: kroki implementacji (gałęzie od main, wielkość S/M/L), zależności, kolejność scalania i styki
M1 (plan-region-model): migracja 037, pickServer, trasy admina rejestru. Warunek dla I1.
I1 claude/region-nodes-directory (M): NodeDirectory z fallbackiem local, wszystkie wywołania portów po inst.host_id, iteracja po węzłach (glucose, ns-sync, health, waitlist, sweep, purge, routing, restore), pojemność per serwer, status per host; zachowanie dla jednego węzła bez zmian; testy z dwoma fake'owymi węzłami (łapią klasę błędów z części 1: zły host w purge, kolejce i sondzie). Scalamy pierwsze po M1.
I2 claude/region-agent (L): agent, klient, adaptery, wspólna polityka z guardem, testy HTTPS na loopbacku, NODE-AGENT.md. Po I1.
I4 claude/region-dns-domains (M, równolegle z I2): DnsPublisher, krok sagi dns, reconcileDns, INSTANCE_DOMAINS (najpierw ta zmiana, potem jakakolwiek zmiana BASE_DOMAIN), tryb wildcard w FileRouteWriter. Po I1 i polach rejestru.
I3 claude/region-node-bundle (M): deploy/dataplane, enroll-node.sh, deploy-node.sh, runbook; próba na serwerze 2 dopiero po „ok” właściciela (wtedy dotykamy infrastruktury). Po I2 i I4.
I5 claude/region-telemetry (S): nodeStatus, migracja 038, status publiczny per host, adminServers z rejestru; DTO listy serwerów uzgodnić z planem produktu. Po I2.
I6 (S, po scaleniu P11): bramka allows_central_ingest, walidacja celu kopii, streszczenie manifestu per węzeł, tylko w nowych plikach. I7 (S): docs/REGIONS.md (część infra) i NODE-AGENT.md; szkic od I2, wersja końcowa po I3.
Kolejność scalania: M1, I1, I2 i I4, I3, I5, I6, I7. Minimum do kryterium „drugi serwer testowy w eu-central działa bez zmian w kodzie”: M1, I1, I2, I3 plus ręczny rekord DNS i cert dla serwera testowego; I4 domyka punkt 3 zadania (domeny po rekordzie w bazie).
STYKI z plan-region-model: pola servers i regions (część 3), pickServer i moment przypisania host_id (krok capacity), nazwa data_region, backfill istniejących host_id na eu-central. Z plan-region-product: kolumny regions (flagi funkcji, teksty prawne), DTO serwerów w Zasobach i licznik per region w Przeglądzie (z rejestru i próbek z I5), filtr regionu, INSTANCE_BASE_DOMAIN=ns.glucarehub.com w buildzie frontu (podgląd nazwy w kreatorze), jeden plik docs/REGIONS.md z osobnymi nagłówkami.
Koniec raportu (8 części). Czekam na decyzje z pytań 1-6; niczego nie zmieniałem w repo.

---

## [9/11] 2026-10-05T08:24:13.295Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]

Wysłałem do `team-lead` pełny raport w 8 częściach. Nic nie zmieniałem w repo ani poza nim. Czytałem tylko drzewo `main` w scratchpadzie (`wt-deploy`, sha 6dc6de3) i dokumentację Cloudflare, Traefika, lego, Let's Encrypt, Dockera i Google.

Najważniejsze ustalenia:
- **Transport:** rekomenduję agenta węzła w trybie push (mTLS z przypiętymi certyfikatami). Wystawia wąskie operacje zamiast API Dockera, więc kroki sagi i kolejka zostają bez zmian.
  - Odrzucam „control plane woła zdalny Docker”: zostawia cztery dalsze powierzchnie do zabezpieczenia.
  - Odrzucam agenta pull: wymaga przepisania sagi na asynchroniczną.
  - Odrzucam pełny orchestrator na węźle: węzeł dostałby dostęp do Postgresa, Redisa i `ENCRYPTION_KEY`.
- **Domeny:** DNS generowany z bazy jako tablica routingu (rekord `{slug}.ns.glucarehub.com`), a w węźle Traefik z wildcardem. Port `DnsPublisher` pozwala zmienić dostawcę bez zmian kodu. Rekordy bez proxy Cloudflare.
- **Dane w regionie:** dla eu-central bez zmian. Dla us-east jest bramka: pochodne dane zdrowotne (glukoza, alarmy, dziennik, ICE, leki) leżą w Postgresie control plane w UE. Region nie może być `active`, dopóki nie powstanie magazyn regionalny (osobny projekt).
- **Błędy w obecnym kodzie, które ujawnią się przy drugim węźle:**
  - `purgeDue` nie filtruje hosta, więc orchestrator węzła A oznaczyłby instancję węzła B jako usuniętą, zostawiając jej kontener i Mongo.
  - Kolejka BullMQ nie zna hosta.
  - Zmiana `BASE_DOMAIN` na `ns.glucarehub.com` zgubiłaby host z P5, a API pokazywałoby stary adres.
  - Publiczny status pozwala świeżemu węzłowi maskować martwy.
- **Limity Cloudflare (dokumentacja, 5.10.2026):** strefa Free założona od 1.09.2024 ma limit 200 rekordów (Pro 3500). Universal SSL nie obejmuje drugiego poziomu `*.ns.` bez płatnego ACM.
- **Migracje:** ostatnia na `main` to 036, a 034 nie istnieje. Żadna gałąź nie ma 037 ani wyższej. 037 należy do `plan-region-model`, moja będzie 038 (metryki węzłów).

Zostało sześć pytań do właściciela, każde z rekomendacją (część 7/8). Najważniejsze: czy cutover P5 jest już wykonany, bo od tego zależy, czy `ns.glucarehub.com` ma być celem od razu, oraz jaki jest drugi serwer testowy (publiczny IP czy za NAT).

Porządkowa uwaga: mój pierwszy grep objął przypadkiem 3 linie z szablonów `.env*.example` (`HOST_ID`, bez sekretów). Nie cytuję ich w raporcie.

---

## [10/11] 2026-10-05T08:40:06.252Z | Potwierdzenie nazw 037, numer 039, egzekwowanie allows_central_ingest

Potwierdzam nazwy z 037; mam jedną poprawkę numeracji i jedno doprecyzowanie, reszta bez sprzeciwu.
1. Poprawki u mnie: servers.region -> servers.data_region, regions.id -> regions.key (części 3/8 i 5/8), NodeInfo.dataRegion w kodzie, a w DTO region i requestedRegion. Złożony FK (host_id, data_region) zastępuje moje „region niezmienne, gdy są instancje”. Moja migracja to 039_node_telemetry.sql, nie 038 (części 5/8, 6/8, 8/8).
2. Kolumny regions: dns_zone text NULL (nazwa strefy, np. ns.glucarehub.com; publisher odrzuca host spoza niej), backup_target jsonb NOT NULL DEFAULT '{}' (dozwolone klucze kind: gdrive|s3|disk, location: kod regionu składowania, path: prefiks; bez sekretów), allows_central_ingest boolean NOT NULL DEFAULT false (seed eu-central true, us-east false): bez korekt. Pola łączności i zdrowia serwera z części 3/8 (transport, agent_url, agent_cert_sha256, public_hostname, dns_mode, profile, agent_version, protocol, last_seen_at, unreachable_since, last_status): jeśli 037 ich nie ma jako kolumn (a nie w servers.meta), dodam je w 039 jako nullable ADD COLUMN plus CHECK dla transport=agent.
3. Egzekwowanie allows_central_ingest (krok I1, mój zakres, działa od następnego ticku bez restartu): (a) filtr w SQL w trzech miejscach, które zasilają centralny Postgres z węzła (glucose.ts:302 pollGlucose, ns-sync.ts:140/177/224 syncJournal): JOIN regions r ON r.key = i.data_region AND r.allows_central_ingest; klucz to instances.data_region, nie requested_region, więc osoba z requestedRegion=us-east trzymana w eu-central za zgodą dalej jest obsługiwana; (b) druga linia: NodeDirectory dla regionu z false zwraca czytnik NS, który rzuca CentralIngestDisabled bez wywołania sieci (fail closed); (c) trasy admina rejestru (model, krok D) odrzucają 409 ustawienie regions.status='active' albo servers.accepts_new=true przy false, a pickServer pomija takie regiony; wspólny helper w src/nodes/guards.ts dostarczam w I1. Test: przy false zero wywołań czytnika i zero zapisów do glucose_* i ns_*.
4. Punkt zapalny adminServers: przyjęte, I5 (039) scalam po kroku D i robię rebase na jego adminServers; do tego czasu nie dotykam admin-console.ts.

---

## [11/11] 2026-10-05T08:40:06.252Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]

Odpowiedziałem `team-lead` w jednej wiadomości. Nic nie zmieniałem w repo.

- **Nazwy z 037:** przyjmuję `servers.data_region`, `regions.key` i złożony FK. Moje odwołania do `servers.region` i `regions.id` (części 3/8 i 5/8) są poprawione.
- **Numer migracji:** moja telemetria węzłów to 039, nie 038. Dotyczy to odwołań w częściach 5/8, 6/8 i 8/8.
- **Kolumny `regions`:** nazwy i typy potwierdzone bez korekt. Doprecyzowałem tylko, że `dns_zone` to nazwa strefy, a `backup_target` ma klucze `kind`, `location` i `path`.
- **Pola łączności i zdrowia serwera:** jeśli 037 nie ma ich jako kolumn, dodam je w 039 jako nullable `ADD COLUMN` plus `CHECK` dla `transport=agent`.
- **`allows_central_ingest`:** egzekwuję w kroku I1 na trzy sposoby:
  - filtr SQL w `glucose.ts:302` i `ns-sync.ts:140/177/224`, kluczowany po `instances.data_region` (nie `requested_region`);
  - czytnik NS, który dla regionu z `false` rzuca błąd bez wywołania sieci;
  - walidacja 409 w trasach admina rejestru (krok D modelu).
- **Konflikt `adminServers`:** przyjęte, I5 (039) scalam po kroku D i do tego czasu nie dotykam `admin-console.ts`.

---

