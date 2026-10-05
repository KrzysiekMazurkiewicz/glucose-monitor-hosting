# Off-device backup copy on Google Drive (phase 1) / Kopia poza urządzeniem na Google Drive (faza 1)

Status: transitional. Until hosting moves to a production provider, the nightly backup is copied off the device to a Google Drive account (restic over rclone). Phase 2 (object storage in the EU, restore test on a foreign machine) is summarised in section 16 of [`../ops/backup/RUNBOOK-ODTWARZANIE.md`](../ops/backup/RUNBOOK-ODTWARZANIE.md).

The two language sections say the same thing. English is the base text; the Polish section follows it.

Jump to: [English](#english) | [Polski](#polski)

---

## English

### 0. Read this first

- Use a **dedicated Google account that is used only for these backups**, protected with 2-step verification. Never use a personal or shared account.
- **Never run `rclone cleanup`** (on this remote or any other). It permanently empties the Drive trash, and the trash is the only safety net of this setup.
- **Never revoke the app's access, never delete the OAuth client and never change the client id or secret** while the backup repository exists. With the `drive.file` scope this orphans the repository: rclone can no longer see its own files.
- The OAuth app must be **published ("In production"), not left in "Testing"**. In Testing the refresh token expires 7 days after each authorization and the off-device copy then stops working (the panel raises the "expired token" alert, code `offsite_auth_expired`). Assume this worst case until the app is published. The repair is always the same three moves, written out in section 5: **"Publish app"**, a **new `rclone authorize`**, and replacing the **`token =`** line. If you cannot publish yet, renew the token every 6 days.
- Do not paste `rclone.conf`, the token, the client secret, the restic password or the healthchecks URLs into chats, tickets, logs or screenshots.
- Do not rename, move, edit or delete files in the Drive folder `glucohost-restic` by hand. The only manual action allowed there is restoring from the trash (section 6).

### 1. What you are setting up

Every night the backup container copies the encrypted restic repository from the local disk to the Drive folder `glucohost-restic` (restic with the rclone backend, remote name `gdrive`). Everything is encrypted on the host with the restic password before it leaves; Google only sees ciphertext and file metadata.

You need: a new Google account, a computer with a web browser and `rclone` 1.75.x (the version in the backup image; check with `rclone version`), and write access to the host directory that holds the backup container's `secrets/` (`$BACKUP_HOST_DIR/secrets`). Plan about 30-45 minutes, once.

Also part of the setup: two checks on healthchecks.io (section 3, recommended) and a separate password file for the restore drill (section 4, **required** for the drill). The restore drill is a weekly test that restores the latest off-device copy into memory and checks it; it runs in its own container and reads only from Drive. Until the first successful drill the panel shows the restore test as not done and disaster recovery as not ready.

**What stays on Drive, and the space alarm.** The nightly run copies every snapshot that Drive does not hold yet (a plain `restic copy`). Drive keeps its own, wider retention than the local disk (7 daily, 4 weekly, 6 monthly): **30 daily and 12 monthly** snapshots, so Drive never forgets a snapshot that the disk still holds. The values can be changed in `$BACKUP_HOST_DIR/secrets/offsite.env` (`KEEP_B_DAILY`, `KEEP_B_MONTHLY`); keep them at least as wide as the disk's. Old snapshots are forgotten after a good nightly copy, and the weekly `prune` (Sunday 03:30, never in the nightly window) frees the space. Twelve monthly snapshots reach back about 13 months: take that into account in the retention statement (section 9). The panel watches the quota (the trash counts): a **warning above 80%** used and an **alarm from 95%**. Only the alarm is also e-mailed (to the admin alert address, when one is set). Section 7 says what to do.

### 2. Step by step

Menu names in the Google Cloud console change from time to time. Follow the goal of each step; the wording below is a guide.

**Step 1. The Google account.** Create a new Google account used only for backups. Turn on 2-step verification. Save the password and the backup (recovery) codes in the password manager, not on the host.

**Step 2. Project and Drive API.** Sign in to the Google Cloud console with that account, create a project (any name, for example "backup"), then open "APIs & Services", "Library", find "Google Drive API" and click "Enable".

**Step 3. Consent screen ("Google Auth Platform").**
- Branding: the app name is the product name; add a support e-mail and links to the product home page and privacy policy (on the product domain).
- Audience: user type **External**. If the account belongs to a Google Workspace organisation you can choose **Internal**: such an app has no 7-day token limit and needs no verification (see section 5).
- Data access: add the scope `https://www.googleapis.com/auth/drive` (recommended, see "Scope" below).
- Publishing status: click **"Publish app"** so that the status is **"In production"**. Do not leave it in "Testing".
- Google may ask you to verify the brand (name, home page and privacy policy on a domain you own). This is not confirmed for a single-user app; prepare the links in advance. With the full `drive` scope Google also shows "Google hasn't verified this app" at every authorization. That is expected for a single-user app (the unverified limit is 100 users per project; we use one).

**Step 4. OAuth client.** In "Clients" create a client of type **Desktop app**. Copy the client ID and the client secret into the password manager immediately: the secret is shown in full only when the client is created.

**Step 5. Authorize (on a computer with a browser, not on the host).** Install rclone 1.75.x. Run the command below with the values from the password manager. Start the line with a space (shells that ignore space-prefixed commands keep it out of the history) or delete it from the history afterwards.

```sh
rclone authorize "drive" "<client_id>" "<client_secret>"
```

A browser window opens (the address is 127.0.0.1:53682). Sign in as the backup account, pass the warning screen ("Advanced", "Go to <app name> (unsafe)") and allow access. The terminal then prints **one line of JSON** that starts with `{"access_token":`. This is the token. It is a secret: copy the whole line, nothing else. (The default scope of the rclone `drive` backend is full `drive`. If you chose another scope in step 3, check `rclone authorize --help` for how to pass it, and use the same value in `rclone.conf`.)

**Step 6. Put the file on the host.** Copy `backend/ops/backup/container/secrets.example/rclone.conf.example` to `$BACKUP_HOST_DIR/secrets/rclone.conf`, fill in `client_id`, `client_secret` and `token`, and set `chmod 600` and the owner used by the other files in `secrets/` (uid 1000, gid 100). The container keeps a working copy in `private/` (rclone refreshes the access token in it) and picks up a newer `secrets/rclone.conf` on its own; no restart is needed.

**Step 7. Test.** Run this on the host. It copies the config to a temporary file inside the container, asks Drive for the quota and removes the copy:

```sh
docker exec glucohost-backup sh -c 'cp /run/secrets/rclone.conf /tmp/rclone-test.conf && RCLONE_CONFIG=/tmp/rclone-test.conf rclone about gdrive: --json; rm -f /tmp/rclone-test.conf'
```

You should see JSON with `total`, `used`, `trashed`, `other` and `free` (bytes). `invalid_grant` or "couldn't fetch token" means that the token is wrong or expired: repeat step 5 and section 5. The output contains no secrets. `rclone about` is also what feeds the quota shown in the panel.

**Step 8. First copy.** Run it in the daytime, never between 00:50 and 01:30 (the nightly backup window). Use the panel button "Run backup now" or `docker exec glucohost-backup /app/backup.sh manual`, and watch `docker logs -f glucohost-backup`. The first run uploads everything: minutes for a small repository, hours for a large one (Drive handles roughly 2 files per second). Then check the panel row "Off-device copy": status OK and a fresh "last OK" time.

**Step 9. Alerts and drill.** Do sections 3 and 4.

**Step 10. Keep outside the host.** In the password manager: the Google account login and recovery codes, the client id and secret, the restic password, the healthchecks.io login. You do not need to store `rclone.conf` itself: after a disaster you authorize again (step 5).

### Scope: `drive` (recommended) or `drive.file`

- **`drive`** (full access to the backup account's Drive). With a dedicated account this exposes nothing but the backups. After a disaster any OAuth client can read the repository, so recovery is only a new authorization. Cost: Google calls this a restricted scope, so every authorization shows the "unverified app" screen and the project is limited to 100 users (we use one).
- **`drive.file`**: rclone only sees files that were created by this same OAuth client. No restricted-scope warnings. But if you lose or change the client id or secret, or revoke the app's access, rclone can no longer see the existing repository (you can still download it by hand from the Drive web page). Keep the same client for as long as the repository exists. Quota reporting with this scope has not been verified.

Record the choice in section 10.

### 3. Healthchecks.io (alerts from outside the host)

If the host or its internet connection dies, nothing on the host can send an alert. Healthchecks.io fills that gap: it alerts you when an expected ping does not arrive.

1. Create a free account on healthchecks.io and add your notification channel (e-mail or another).
2. Create two checks. **copy**: period 1 day, grace time 2 hours (alert after 26 hours without a ping). **drill**: period 7 days, grace time 1 day (alert after 8 days).
3. Copy each check's ping URL into a one-line file on the host: `$BACKUP_HOST_DIR/secrets/hc.copy.url` and `$BACKUP_HOST_DIR/secrets/hc.drill.url`, `chmod 600`, owner uid 1000, gid 100. The URL is a secret (anyone who knows it can send pings). If you already keep the addresses under the older names `healthchecks.daily.url` (copy) and `healthchecks.restore.url` (drill), nothing has to be renamed: they are used when the new name is not there or holds no URL line (the new name wins when both exist).
4. To test a URL, open it once in a browser: the check turns green.
5. The restore drill container mounts `hc.drill.url` as a single file too (the same inode rule as in section 5). After you **change** the file: `docker restart glucohost-drill`. After you **create** it when the drill was deployed without it (the container then holds an empty placeholder): restart is not enough, deploy again with `10-drill.sh` (the same `SHA` and `COPY`, see `backend/ops/backup/container/DRILL.md`).

The scripts send a plain HTTP GET with **no body** after a fully successful off-device copy and after a successful restore drill. Nothing identifying is sent: no names, no e-mail addresses, no sub-domains, no glucose values. A missing file means no ping and nothing breaks; a failed ping never changes the result of the backup.

### 4. `restic.drill.pass` (required for the restore drill)

The restore drill needs its own password file: `$BACKUP_HOST_DIR/secrets/restic.drill.pass` (one line, `chmod 600`, owner uid 1000, gid 100). The drill container never mounts `restic.pass`, and `10-drill.sh` stops with a message while the file is missing or empty, so there is no fallback to the shared password.

**Type the password by hand from the password manager.** Then a successful drill proves that the password in the manager really opens the copy on Drive, and a wrong or mistyped password shows up as a failed drill (`password_wrong`: the panel shows the restore test as failed, not as inconclusive). Do not copy `restic.pass` into the file: the content would be the same and the proof worthless (nothing can detect this, see section 8). The result field `password_source` is always `separate`.

### 5. Token lifetime: Testing, Production, Internal

Assume the worst case: a new OAuth project starts in **Testing**, so its token dies 7 days after each authorization.

- **Testing** (External app, not published): the refresh token **expires 7 days after authorization**. The off-device copy then fails with `invalid_grant` and the panel shows the "expired token" alert (code `offsite_auth_expired`, the text points to this guide) once the checks run. Until you publish, set a reminder every 6 days and renew the token (below).
- **In production** (External app, published): no 7-day limit. Recommended. See step 3 about a possible brand verification request.
- **Internal** (Google Workspace organisation only): no 7-day limit and no verification.

**Renewing the token** (about 5 minutes; about 10 with step 1). The repair is always the same three moves: Publish app, a new `rclone authorize`, replace `token =`.
1. Only while the status is still "Testing": in the Google Cloud console open "Google Auth Platform", "Audience", click **"Publish app"** and confirm. The status must read "In production" (step 3). Do not rely on the old token: a token issued while the app was in Testing may still expire after 7 days, so always get a new one after publishing.
2. Run a **new `rclone authorize`** (step 5) on the computer with the browser to get a new token line.
3. On the host edit `$BACKUP_HOST_DIR/secrets/rclone.conf` and **replace only the `token =` line**. Keep `chmod 600`.
4. Delete the working copy `$BACKUP_HOST_DIR/private/rclone.conf` (the container re-creates it from `secrets/rclone.conf`, which makes sure the new token is used).
5. Run the test from step 7. The next hourly retry or nightly copy resumes on its own; you can also start a copy by hand (step 8). Write the date in section 10.
6. If the restore drill container (`glucohost-drill`) is deployed: **`docker restart glucohost-drill`**. It mounts `rclone.conf` as a single file, and Docker binds a file by its inode: an edit that replaces the file (`sed -i`, `mv`, many editors) stays invisible in the running container until it restarts, so without the restart the next drill still has the old token and ends as `inconclusive` with `auth_expired` (the backup container needs nothing: it sees the whole `secrets/` directory).

Other reasons a token stops working: you revoked the app's access; 6 months without use (not a problem with a nightly copy); more than 100 tokens issued for one client (each `rclone authorize` creates a new one and the oldest is invalidated, so do not run it repeatedly); an admin policy in Workspace. A password change alone does not invalidate Drive tokens.

### 6. The Drive trash: recovering deleted files

Files deleted through the API go to the Drive trash for 30 days and still count against the quota. This is the safety net against a mistaken or malicious deletion. Never empty the trash by hand without a clear decision, and never run `rclone cleanup`.

To restore: either open drive.google.com as the backup account, open "Trash", select the folder or files and choose "Restore", or use rclone. First look at what would be restored (`--dry-run`), then do it. In the container (same temporary config as in step 7):

```sh
docker exec glucohost-backup sh -c 'cp /run/secrets/rclone.conf /tmp/rclone-test.conf && RCLONE_CONFIG=/tmp/rclone-test.conf rclone backend untrash gdrive:glucohost-restic --dry-run; rm -f /tmp/rclone-test.conf'
docker exec glucohost-backup sh -c 'cp /run/secrets/rclone.conf /tmp/rclone-test.conf && RCLONE_CONFIG=/tmp/rclone-test.conf rclone backend untrash gdrive:glucohost-restic; rm -f /tmp/rclone-test.conf'
```

On a new machine (no container yet) run the same `rclone backend untrash gdrive:glucohost-restic --dry-run` with your own `rclone.conf` (runbook, section 2). Then verify the repository (runbook, section 13).

**If the whole folder `glucohost-restic` is gone.** The panel then shows the off-device copy as failed with the code `repo_missing`, and the container writes nothing to the Drive: it does not create a new, empty repository under the same name, because that would upload only what the local disk holds (7 daily, 4 weekly, 6 monthly) and silently lose the history on the Drive (30 daily, 12 monthly). First restore the folder from the trash as above; the next hourly retry continues on its own. Only when the folder cannot be restored (the trash was emptied, or more than 30 days passed), say so on purpose: `docker exec glucohost-backup /app/offsite.sh allow-new-repo`. The next sync (within the hour, or `docker exec glucohost-backup /app/offsite.sh sync`) creates a NEW repository in the same place and uploads what the disk holds; the old history is lost. The same command is needed after you point `REPO_B` at a new folder on purpose (runbook, section 13).

### 7. Troubleshooting

- `invalid_grant`, "Token has been expired or revoked", "couldn't fetch token", HTTP 401: the token is expired or revoked. Section 5.
- `repo_missing` (the code the panel shows): the Drive folder with the repository is gone and nothing was written. Section 6, "If the whole folder `glucohost-restic` is gone".
- `storageQuotaExceeded`: the account is full. Check `rclone about` (`free`, `trashed`). Free space in a deliberate way; never run `rclone cleanup`. Deleted files stay in the trash for 30 days and still count, so the quick remedy is a larger Google plan, not deleting.
- The panel warns before that: a warning above 80% of the quota used and an alarm from 95% (only the alarm is e-mailed). The quota counts the trash and everything else on the account, not only the repository. Act on the warning: look at `rclone about`, decide about a larger plan, and write the value in section 10.
- `rateLimitExceeded`, `userRateLimitExceeded`: Drive is throttling. It is temporary; the next hourly retry continues.
- "didn't find section in config file": rclone looks at the wrong config file. Use `RCLONE_CONFIG=<path>` as in step 7.
- Slow runs: Drive handles about 2 files per second, so the first upload, `prune`, `check` and the drill take longer than on object storage.

### 8. Limits of phase 1

- No Object Lock. Whoever holds the token in `secrets/rclone.conf` can delete or overwrite the repository and empty the trash. The 30-day trash is the only net; the account must therefore be dedicated and protected with 2-step verification.
- No restore test on a foreign machine. The drill runs on the same host (in a separate container that reads only from Drive and works in memory). It cannot detect problems that are specific to a new machine; the manual rehearsal does (runbook, section 15).
- The drill proves that the password in the manager opens the copy only as long as `restic.drill.pass` was typed by hand from the manager (section 4). Nothing can tell a typed file from a copied one.
- The token needs manual renewal while the app is in Testing (section 5).
- The space depends on the Google plan, not on this setup (a free consumer account has 15 GB, too little for a growing repository). Check `rclone about` and watch the 80% and 95% alerts (section 1).
- No data processing agreement and no data-region choice on a consumer account (section 9).
- The only alert that works when the host itself is down is the healthchecks.io one.

### 9. Privacy (GDPR) note

restic encrypts on the host before anything is uploaded, so Google stores ciphertext and file metadata only (number, size and times of files). The key stays with us, so the data are still personal data (health data) of the controller. Drive keeps 30 daily and 12 monthly snapshots (section 1), so data deleted from the product can stay in an older snapshot for up to about 13 months; the lawyer should confirm that this fits the retention statement.

A consumer Google account has no data processing agreement with us (Art. 28 GDPR) and no data-region choice; this is not confirmed in detail. For Google Workspace the Cloud Data Processing Addendum applies to customers with a Workspace agreement, and data-region options depend on the edition (not confirmed here). Phase 1 is therefore a transitional solution only; the decision is for the lawyer. Phase 2 replaces it with EU object storage and a processing agreement.

### 10. Setup record (fill in; no identifiers)

- Google account type: consumer / Workspace (keep one).
- OAuth user type and status: External, Testing / External, In production / Internal (keep one).
- Date of "Publish app" (External only; empty while the app is in Testing):
- Scope in `rclone.conf`: `drive` / `drive.file` (keep one).
- Date of the last authorization (the token line):
- Free space reported by `rclone about` (date and value):
- healthchecks.io checks created: copy / drill (keep those that exist).
- Date `secrets/restic.drill.pass` was typed by hand from the manager (required):

---

## Polski

### 0. Przeczytaj najpierw

- Użyj **osobnego konta Google, wyłącznie na te kopie**, z weryfikacją dwuetapową. Nigdy konta prywatnego ani wspólnego.
- **Nigdy nie uruchamiaj `rclone cleanup`** (na tym remote ani na żadnym innym). Trwale opróżnia kosz Drive, a kosz to jedyna siatka bezpieczeństwa tego rozwiązania.
- **Nigdy nie cofaj dostępu aplikacji, nie kasuj klienta OAuth i nie zmieniaj client id ani sekretu**, dopóki istnieje repozytorium kopii. Przy zakresie `drive.file` osierociłoby to repozytorium: rclone przestaje widzieć własne pliki.
- Aplikacja OAuth ma być **opublikowana („In production”), a nie w trybie „Testing”**. W Testing refresh token wygasa 7 dni po każdej autoryzacji i kopia poza urządzeniem przestaje wtedy działać (panel pokazuje alarm „token wygasł”, kod `offsite_auth_expired`). Przyjmij ten najgorszy przypadek, dopóki aplikacja nie jest opublikowana. Naprawa to zawsze te same trzy ruchy, rozpisane w sekcji 5: **„Publish app”**, **nowe `rclone authorize`** i podmiana wiersza **`token =`**. Jeśli nie możesz jeszcze opublikować, odnawiaj token co 6 dni.
- Nie wklejaj `rclone.conf`, tokena, sekretu klienta, hasła restic ani adresów healthchecks do czatu, zgłoszeń, logów ani zrzutów ekranu.
- Nie zmieniaj nazw, nie przenoś, nie edytuj i nie kasuj ręcznie plików w folderze Drive `glucohost-restic`. Jedyna dozwolona ręczna czynność to przywracanie z kosza (sekcja 6).

### 1. Co konfigurujesz

Co noc kontener kopii kopiuje zaszyfrowane repozytorium restic z dysku lokalnego do folderu Drive `glucohost-restic` (restic z backendem rclone, remote o nazwie `gdrive`). Wszystko jest szyfrowane na hoście hasłem restic, zanim opuści urządzenie; Google widzi tylko szyfrogram i metadane plików.

Potrzebujesz: nowego konta Google, komputera z przeglądarką i `rclone` 1.75.x (wersja z obrazu kopii; sprawdź `rclone version`) oraz zapisu w katalogu hosta z `secrets/` kontenera kopii (`$BACKUP_HOST_DIR/secrets`). Zaplanuj 30-45 minut, jednorazowo.

W konfiguracji są też: dwa checki w healthchecks.io (sekcja 3, zalecane) i osobny plik z hasłem dla drilla (sekcja 4, **wymagany** do drilla). Drill to cotygodniowy test, który odtwarza ostatnią kopię poza urządzeniem do pamięci i ją sprawdza; działa we własnym kontenerze i czyta wyłącznie z Drive. Do pierwszego udanego drilla panel pokazuje test odtworzenia jako niewykonany, a gotowość do odtworzenia po awarii jako „niegotowe”.

**Co zostaje na Drive i alarm miejsca.** Nocny przebieg przesyła każdy snapshot, którego Drive jeszcze nie ma (zwykły `restic copy`). Drive ma własną, szerszą retencję niż dysk lokalny (7 dziennych, 4 tygodniowe, 6 miesięcznych): **30 dziennych i 12 miesięcznych** snapshotów, więc Drive nigdy nie zapomina snapshotu, który dysk jeszcze trzyma. Wartości zmienisz w `$BACKUP_HOST_DIR/secrets/offsite.env` (`KEEP_B_DAILY`, `KEEP_B_MONTHLY`); trzymaj je co najmniej tak szerokie jak na dysku. Stare snapshoty są zapominane po udanej nocnej kopii, a miejsce zwalnia cotygodniowy `prune` (niedziela 03:30, nigdy w oknie nocnej kopii). Dwanaście snapshotów miesięcznych sięga ok. 13 miesięcy wstecz: uwzględnij to w oświadczeniu o retencji (sekcja 9). Panel pilnuje limitu miejsca (kosz się liczy): **ostrzeżenie powyżej 80%** zajętości i **alarm od 95%**. Tylko alarm idzie też mailem (na adres alertów administratora, jeśli jest ustawiony). Co robić: sekcja 7.

### 2. Krok po kroku

Nazwy menu w konsoli Google Cloud zmieniają się co jakiś czas. Kieruj się celem kroku; podane nazwy są wskazówką.

**Krok 1. Konto Google.** Załóż nowe konto Google tylko na kopie. Włącz weryfikację dwuetapową. Hasło i kody zapasowe (odzyskiwania) zapisz w menedżerze haseł, nie na hoście.

**Krok 2. Projekt i Drive API.** Zaloguj się do konsoli Google Cloud tym kontem, utwórz projekt (dowolna nazwa, np. „backup”), potem „APIs & Services”, „Library”, znajdź „Google Drive API” i kliknij „Enable”.

**Krok 3. Ekran zgody („Google Auth Platform”).**
- Branding: nazwa aplikacji to nazwa produktu; dodaj e-mail wsparcia i linki do strony głównej i polityki prywatności produktu (na domenie produktu).
- Odbiorcy (Audience): typ **External**. Jeśli konto należy do organizacji Google Workspace, możesz wybrać **Internal**: taka aplikacja nie ma limitu 7 dni dla tokena i nie wymaga weryfikacji (sekcja 5).
- Dostęp do danych (Data access): dodaj zakres `https://www.googleapis.com/auth/drive` (zalecany, zob. „Zakres” niżej).
- Status publikacji: kliknij **„Publish app”**, żeby status brzmiał **„In production”**. Nie zostawiaj „Testing”.
- Google może poprosić o weryfikację marki (nazwa, strona główna i polityka prywatności na domenie, którą posiadasz). Dla aplikacji jednoosobowej nie jest to potwierdzone; przygotuj linki wcześniej. Przy pełnym zakresie `drive` Google pokazuje też „Google nie zweryfikował tej aplikacji” przy każdej autoryzacji. To oczekiwane dla aplikacji jednoosobowej (limit niezweryfikowanej to 100 użytkowników na projekt; używamy jednego).

**Krok 4. Klient OAuth.** W „Clients” utwórz klienta typu **Desktop app**. Client ID i client secret od razu zapisz w menedżerze haseł: sekret jest widoczny w całości tylko przy tworzeniu klienta.

**Krok 5. Autoryzacja (na komputerze z przeglądarką, nie na hoście).** Zainstaluj rclone 1.75.x. Uruchom polecenie z wartościami z menedżera haseł. Zacznij linię od spacji (powłoki pomijające polecenia ze spacją nie zapiszą jej w historii) albo usuń ją potem z historii.

```sh
rclone authorize "drive" "<client_id>" "<client_secret>"
```

Otworzy się przeglądarka (adres 127.0.0.1:53682). Zaloguj się na konto z kopiami, przejdź ostrzeżenie („Zaawansowane”, „Przejdź do <nazwa aplikacji> (niebezpieczne)”) i zezwól. Terminal wypisze **jedną linię JSON** zaczynającą się od `{"access_token":`. To jest token i jest to sekret: skopiuj całą linię i nic więcej. (Domyślny zakres backendu `drive` w rclone to pełny `drive`. Jeśli w kroku 3 wybrano inny zakres, sprawdź `rclone authorize --help`, jak go podać, i wpisz tę samą wartość w `rclone.conf`.)

**Krok 6. Plik na hoście.** Skopiuj `backend/ops/backup/container/secrets.example/rclone.conf.example` do `$BACKUP_HOST_DIR/secrets/rclone.conf`, uzupełnij `client_id`, `client_secret` i `token`, ustaw `chmod 600` i właściciela jak przy pozostałych plikach w `secrets/` (uid 1000, gid 100). Kontener trzyma kopię roboczą w `private/` (rclone odświeża w niej token dostępu) i sam podchwytuje nowszy `secrets/rclone.conf`; restart nie jest potrzebny.

**Krok 7. Test.** Uruchom na hoście. Polecenie kopiuje konfigurację do pliku tymczasowego w kontenerze, pyta Drive o limit i usuwa kopię:

```sh
docker exec glucohost-backup sh -c 'cp /run/secrets/rclone.conf /tmp/rclone-test.conf && RCLONE_CONFIG=/tmp/rclone-test.conf rclone about gdrive: --json; rm -f /tmp/rclone-test.conf'
```

Powinieneś zobaczyć JSON z polami `total`, `used`, `trashed`, `other` i `free` (bajty). `invalid_grant` albo „couldn't fetch token” oznacza zły lub wygasły token: powtórz krok 5 i sekcję 5. Wynik nie zawiera sekretów. `rclone about` zasila też kwotę pokazywaną w panelu.

**Krok 8. Pierwsza kopia.** Zrób ją w dzień, nigdy między 00:50 a 01:30 (okno nocnej kopii). Użyj przycisku „Zrób kopię teraz” w panelu albo `docker exec glucohost-backup /app/backup.sh manual` i obserwuj `docker logs -f glucohost-backup`. Pierwszy przebieg wysyła wszystko: minuty dla małego repozytorium, godziny dla dużego (Drive przyjmuje ok. 2 pliki na sekundę). Potem sprawdź w panelu wiersz „Kopia poza urządzeniem”: status OK i świeża godzina „ostatnio OK”.

**Krok 9. Alarmy i drill.** Zrób sekcje 3 i 4.

**Krok 10. Trzymaj poza hostem.** W menedżerze haseł: login i kody odzyskiwania konta Google, client id i secret, hasło restic, login do healthchecks.io. Samego `rclone.conf` nie musisz przechowywać: po awarii autoryzujesz od nowa (krok 5).

### Zakres: `drive` (zalecany) albo `drive.file`

- **`drive`** (pełny dostęp do Dysku konta z kopiami). Przy dedykowanym koncie nie ujawnia niczego poza kopiami. Po awarii każdy klient OAuth może odczytać repozytorium, więc odzyskanie to tylko nowa autoryzacja. Koszt: Google traktuje to jako zakres restricted, więc każda autoryzacja pokazuje ekran „niezweryfikowana aplikacja”, a projekt jest ograniczony do 100 użytkowników (używamy jednego).
- **`drive.file`**: rclone widzi tylko pliki utworzone przez tego samego klienta OAuth. Brak ostrzeżeń zakresu restricted. Ale jeśli zgubisz lub zmienisz client id albo sekret, albo cofniesz dostęp aplikacji, rclone przestaje widzieć istniejące repozytorium (nadal możesz je pobrać ręcznie ze strony Drive). Trzymaj tego samego klienta, dopóki istnieje repozytorium. Raportowanie limitu przy tym zakresie nie zostało sprawdzone.

Zapisz wybór w sekcji 10.

### 3. Healthchecks.io (alarmy spoza hosta)

Gdy host albo jego łącze padnie, nic z hosta nie wyśle alarmu. Healthchecks.io wypełnia tę lukę: alarmuje, gdy oczekiwany ping nie przychodzi.

1. Załóż darmowe konto na healthchecks.io i dodaj kanał powiadomień (e-mail albo inny).
2. Utwórz dwa checki. **copy**: okres 1 dzień, czas tolerancji 2 godziny (alarm po 26 godzinach bez pingu). **drill**: okres 7 dni, czas tolerancji 1 dzień (alarm po 8 dniach).
3. Adres pingu każdego checka zapisz w jednoliniowym pliku na hoście: `$BACKUP_HOST_DIR/secrets/hc.copy.url` i `$BACKUP_HOST_DIR/secrets/hc.drill.url`, `chmod 600`, właściciel uid 1000, gid 100. Adres jest sekretem (każdy, kto go zna, może wysyłać pingi). Jeśli adresy leżą już pod starszymi nazwami `healthchecks.daily.url` (kopia) i `healthchecks.restore.url` (drill), nic nie trzeba przemianowywać: są czytane, gdy nowej nazwy nie ma albo plik nie ma linii z adresem (przy obu wygrywa nowa nazwa).
4. Żeby sprawdzić adres, otwórz go raz w przeglądarce: check zmieni kolor na zielony.
5. Kontener drilla montuje `hc.drill.url` także jako pojedynczy plik (ta sama zasada inode co w sekcji 5). Po **zmianie** pliku: `docker restart glucohost-drill`. Po **założeniu** pliku, gdy drill wdrożono bez niego (kontener ma wtedy pusty plik zastępczy): sam restart nie wystarczy, wdróż ponownie `10-drill.sh` (te same `SHA` i `COPY`, zob. `backend/ops/backup/container/DRILL.md`).

Skrypty wysyłają zwykły HTTP GET **bez treści** po w pełni udanej kopii poza urządzeniem i po udanym teście odtworzenia. Nie wysyłają niczego, co identyfikuje: ani nazw, ani e-maili, ani subdomen, ani wartości glikemii. Brak pliku oznacza brak pingu i nic się nie psuje; nieudany ping nigdy nie zmienia wyniku kopii.

### 4. `restic.drill.pass` (wymagany do drilla)

Drill ma własny plik z hasłem: `$BACKUP_HOST_DIR/secrets/restic.drill.pass` (jedna linia, `chmod 600`, właściciel uid 1000, gid 100). Kontener drilla nigdy nie montuje `restic.pass`, a `10-drill.sh` zatrzymuje się z komunikatem, gdy pliku brak albo jest pusty, więc nie ma powrotu do wspólnego hasła.

**Wpisz hasło ręcznie z menedżera haseł.** Wtedy udany drill dowodzi, że hasło z menedżera naprawdę otwiera kopię na Drive, a błędne albo z literówką wychodzi jako nieudany drill (`password_wrong`: panel pokazuje test odtworzenia jako nieudany, nie jako niejednoznaczny). Nie kopiuj do pliku `restic.pass`: zawartość byłaby ta sama, a dowód bezwartościowy (nic tego nie wykryje, zob. sekcja 8). Pole wyniku `password_source` ma zawsze wartość `separate`.

### 5. Ważność tokena: Testing, Production, Internal

Przyjmij najgorszy przypadek: nowy projekt OAuth startuje w trybie **Testing**, więc token umiera 7 dni po każdej autoryzacji.

- **Testing** (aplikacja External, nieopublikowana): refresh token **wygasa 7 dni po autoryzacji**. Kopia poza urządzeniem kończy się wtedy błędem `invalid_grant`, a panel pokazuje alarm „token wygasł” (kod `offsite_auth_expired`, tekst odsyła do tej instrukcji), gdy tylko przejdą kontrole. Do czasu publikacji ustaw przypomnienie co 6 dni i odnawiaj token (niżej).
- **In production** (aplikacja External, opublikowana): bez limitu 7 dni. Zalecane. O możliwej prośbie o weryfikację marki zob. krok 3.
- **Internal** (tylko organizacja Google Workspace): bez limitu 7 dni i bez weryfikacji.

**Odnawianie tokena** (ok. 5 minut; z krokiem 1 ok. 10). Naprawa to zawsze te same trzy ruchy: Publish app, nowe `rclone authorize`, podmiana `token =`.
1. Tylko gdy status to nadal „Testing”: w konsoli Google Cloud wejdź w „Google Auth Platform”, „Audience” (Odbiorcy), kliknij **„Publish app”** i potwierdź. Status ma brzmieć „In production” (krok 3). Nie polegaj na starym tokenie: token wydany, gdy aplikacja była w Testing, może nadal wygasnąć po 7 dniach, więc po publikacji zawsze weź nowy.
2. Wykonaj **nowe `rclone authorize`** (krok 5) na komputerze z przeglądarką, żeby dostać nową linię z tokenem.
3. Na hoście edytuj `$BACKUP_HOST_DIR/secrets/rclone.conf` i **podmień tylko linię `token =`**. Zostaw `chmod 600`.
4. Usuń kopię roboczą `$BACKUP_HOST_DIR/private/rclone.conf` (kontener odtworzy ją z `secrets/rclone.conf`, co gwarantuje użycie nowego tokena).
5. Wykonaj test z kroku 7. Najbliższe godzinowe ponowienie albo nocna kopia ruszą same; możesz też uruchomić kopię ręczną (krok 8). Wpisz datę w sekcji 10.
6. Jeśli wdrożono kontener drilla (`glucohost-drill`): **`docker restart glucohost-drill`**. Montuje on `rclone.conf` jako pojedynczy plik, a Docker wiąże plik po inode: zmiana, która podmienia plik (`sed -i`, `mv`, wiele edytorów), jest niewidoczna w działającym kontenerze do jego restartu, więc bez restartu najbliższy drill ma nadal stary token i kończy się `inconclusive` z `auth_expired` (kontener kopii niczego nie wymaga: widzi cały katalog `secrets/`).

Inne powody, dla których token przestaje działać: cofnięcie dostępu aplikacji; 6 miesięcy bez użycia (przy kopii nocnej to nie grozi); więcej niż 100 tokenów wydanych jednemu klientowi (każde `rclone authorize` tworzy nowy, a najstarszy jest unieważniany, więc nie uruchamiaj go wielokrotnie); polityka administratora w Workspace. Sama zmiana hasła nie unieważnia tokenów Drive.

### 6. Kosz Drive: odzyskiwanie skasowanych plików

Pliki skasowane przez API trafiają do kosza Drive na 30 dni i nadal liczą się do limitu. To siatka bezpieczeństwa na pomyłkowe lub złośliwe skasowanie. Nigdy nie opróżniaj kosza ręcznie bez wyraźnej decyzji i nigdy nie uruchamiaj `rclone cleanup`.

Przywracanie: otwórz drive.google.com na koncie z kopiami, wejdź w „Kosz”, zaznacz folder albo pliki i wybierz „Przywróć”, albo użyj rclone. Najpierw zobacz, co zostanie przywrócone (`--dry-run`), potem zrób to. W kontenerze (ta sama konfiguracja tymczasowa co w kroku 7):

```sh
docker exec glucohost-backup sh -c 'cp /run/secrets/rclone.conf /tmp/rclone-test.conf && RCLONE_CONFIG=/tmp/rclone-test.conf rclone backend untrash gdrive:glucohost-restic --dry-run; rm -f /tmp/rclone-test.conf'
docker exec glucohost-backup sh -c 'cp /run/secrets/rclone.conf /tmp/rclone-test.conf && RCLONE_CONFIG=/tmp/rclone-test.conf rclone backend untrash gdrive:glucohost-restic; rm -f /tmp/rclone-test.conf'
```

Na nowej maszynie (bez kontenera) uruchom to samo `rclone backend untrash gdrive:glucohost-restic --dry-run` z własnym `rclone.conf` (runbook, sekcja 2). Potem zweryfikuj repozytorium (runbook, sekcja 13).

**Gdy zniknął cały folder `glucohost-restic`.** Panel pokazuje wtedy kopię poza urządzeniem jako nieudaną z kodem `repo_missing`, a kontener niczego nie zapisuje na Drive: nie zakłada nowego, pustego repozytorium pod tą samą nazwą, bo wysłałby tylko to, co ma dysk lokalny (7 dziennych, 4 tygodniowe, 6 miesięcznych), i po cichu zgubił historię z Drive (30 dziennych, 12 miesięcznych). Najpierw przywróć folder z kosza jak wyżej; najbliższe godzinowe ponowienie ruszy samo. Dopiero gdy folderu nie da się przywrócić (kosz opróżniono albo minęło więcej niż 30 dni), powiedz to świadomie: `docker exec glucohost-backup /app/offsite.sh allow-new-repo`. Najbliższy sync (w ciągu godziny albo `docker exec glucohost-backup /app/offsite.sh sync`) założy NOWE repozytorium w tym samym miejscu i wyśle to, co ma dysk; stara historia przepada. To samo polecenie jest potrzebne, gdy świadomie wskażesz `REPO_B` na nowy folder (runbook, sekcja 13).

### 7. Rozwiązywanie problemów

- `invalid_grant`, „Token has been expired or revoked”, „couldn't fetch token”, HTTP 401: token wygasł albo został unieważniony. Sekcja 5.
- `repo_missing` (kod, który pokazuje panel): folder na Drive z repozytorium zniknął i nic nie zostało zapisane. Sekcja 6, „Gdy zniknął cały folder `glucohost-restic`”.
- `storageQuotaExceeded`: konto jest pełne. Sprawdź `rclone about` (`free`, `trashed`). Zwalniaj miejsce świadomie; nigdy `rclone cleanup`. Skasowane pliki zostają w koszu 30 dni i nadal się liczą, więc szybkim lekarstwem jest większy plan Google, nie kasowanie.
- Panel ostrzega wcześniej: ostrzeżenie powyżej 80% zajętego limitu i alarm od 95% (mailem idzie tylko alarm). Limit liczy kosz i wszystko inne na koncie, nie tylko repozytorium. Reaguj już na ostrzeżenie: zobacz `rclone about`, zdecyduj o większym planie i wpisz wartość w sekcji 10.
- `rateLimitExceeded`, `userRateLimitExceeded`: Drive ogranicza tempo. To chwilowe; najbliższe godzinowe ponowienie kontynuuje.
- „didn't find section in config file”: rclone patrzy na zły plik konfiguracji. Użyj `RCLONE_CONFIG=<ścieżka>` jak w kroku 7.
- Wolne przebiegi: Drive obsługuje ok. 2 pliki na sekundę, więc pierwsze wysyłanie, `prune`, `check` i drill trwają dłużej niż w magazynie obiektowym.

### 8. Ograniczenia fazy 1

- Brak Object Lock. Kto ma token z `secrets/rclone.conf`, może skasować lub nadpisać repozytorium i opróżnić kosz. Siatką jest tylko 30-dniowy kosz, dlatego konto ma być dedykowane i z weryfikacją dwuetapową.
- Brak testu odtworzenia na obcej maszynie. Drill działa na tym samym hoście (w osobnym kontenerze, który czyta tylko z Drive i pracuje w pamięci). Nie wykryje problemów specyficznych dla nowej maszyny; wykrywa je próba ręczna (runbook, sekcja 15).
- Drill dowodzi, że hasło z menedżera otwiera kopię, tylko dopóki `restic.drill.pass` był wpisany ręcznie z menedżera (sekcja 4). Nic nie odróżni pliku wpisanego od skopiowanego.
- Token wymaga ręcznego odnawiania, dopóki aplikacja jest w Testing (sekcja 5).
- Pojemność zależy od planu Google, nie od tej konfiguracji (darmowe konto konsumenckie ma 15 GB, za mało dla rosnącego repozytorium). Sprawdź `rclone about` i pilnuj alertów 80% i 95% (sekcja 1).
- Brak umowy powierzenia i wyboru regionu danych na koncie konsumenckim (sekcja 9).
- Jedyny alarm, który działa, gdy sam host nie działa, to ten z healthchecks.io.

### 9. Uwaga o prywatności (RODO)

restic szyfruje na hoście, zanim cokolwiek zostanie wysłane, więc Google przechowuje tylko szyfrogram i metadane plików (liczba, rozmiar i czasy plików). Klucz zostaje u nas, więc dane nadal są danymi osobowymi (zdrowotnymi) administratora. Drive trzyma 30 dziennych i 12 miesięcznych snapshotów (sekcja 1), więc dane usunięte z produktu mogą zostać w starszym snapshocie nawet do ok. 13 miesięcy; prawnik powinien potwierdzić, że to pasuje do oświadczenia o retencji.

Konto konsumenckie Google nie ma z nami umowy powierzenia przetwarzania (art. 28 RODO) ani wyboru regionu danych; nie jest to potwierdzone w szczegółach. W Google Workspace Cloud Data Processing Addendum obowiązuje klientów z umową Workspace, a opcje regionu zależą od edycji (tu niepotwierdzone). Faza 1 jest więc tylko rozwiązaniem przejściowym; decyzja należy do prawnika. Faza 2 zastępuje ją magazynem obiektowym w UE z umową powierzenia.

### 10. Zapis konfiguracji (uzupełnij; bez identyfikatorów)

- Typ konta Google: konsumenckie / Workspace (zostaw jedno).
- Typ i status OAuth: External, Testing / External, In production / Internal (zostaw jedno).
- Data „Publish app” (tylko External; puste, dopóki aplikacja jest w Testing):
- Zakres w `rclone.conf`: `drive` / `drive.file` (zostaw jedno).
- Data ostatniej autoryzacji (wiersz `token =`):
- Wolne miejsce z `rclone about` (data i wartość):
- Checki healthchecks.io: copy / drill (zostaw te, które istnieją).
- Data wpisania `secrets/restic.drill.pass` ręcznie z menedżera (wymagane):
