import type { HostBackupComponentCode, HostBackupComponentStatus } from '@/api/types';

/**
 * Copy of the "Gotowość odtworzenia" card (System › Kopie zapasowe), PL / EN / DE. `en` and `de` are typed after the same interface as `pl`,
 * so a missing element or gap code is a compile error, not a blank line on the screen.
 *
 * The product name is never written here: `{brand}` is filled from config.brand by the component. The name of the off-device store is never
 * written here either: the component appends `offsite.label` from the manifest, so the copy holds when the store changes.
 * `GAP_CODES` is the closed list of openapi HostBackupDisasterGap.code (a test keeps it in step with the contract). A code a newer server adds
 * later is shown with the server's English `message` until it gets a translation here.
 */
export const GAP_CODES = [
  'postgres_failed', 'postgres_never_run', 'postgres_unknown', 'postgres_disabled',
  'mongo_failed', 'mongo_never_run', 'mongo_unknown', 'mongo_disabled',
  'config_failed', 'config_never_run', 'config_unknown', 'config_disabled',
  'offsite_not_configured', 'offsite_never_run', 'offsite_failed', 'offsite_unknown', 'offsite_stale', 'offsite_auth_expired', 'offsite_quota',
  'restore_test_never_run', 'restore_test_failed', 'restore_test_unknown', 'restore_test_disabled', 'restore_test_stale', 'restore_test_not_offsite',
] as const;
export type GapCode = (typeof GAP_CODES)[number];

/** Why the last off-device copy failed (`offsite.failure_class`): the classes the backup script writes. Any other closed word is shown with its code. */
export const OFFSITE_FAILURE_CLASSES = [
  'auth_expired', 'quota_exceeded', 'rate_limited', 'network', 'timeout', 'unsupported_kind', 'repo_password', 'repo_missing', 'unknown',
] as const;
export type OffsiteFailureClass = (typeof OFFSITE_FAILURE_CLASSES)[number];

/** Why a restore drill failed or could not check anything (`last_restore_test.failure_class`, `drills[].failure_class`). `unknown` stands for "no class given". */
export const DRILL_FAILURE_CLASSES = [
  'password_wrong', 'no_snapshot', 'restore_error', 'pg_restore_error', 'count_mismatch', 'config_incomplete', 'decrypt_failed', 'mongo_restore_error', 'mongo_read_failed',
  'auth_expired', 'drive_unreachable', 'tmpfs_required', 'too_large', 'resource', 'timeout', 'not_configured', 'no_running_instance', 'mongo_empty', 'tool_error', 'interrupted',
  'unknown',
] as const;
export type DrillFailureClass = (typeof DRILL_FAILURE_CLASSES)[number];

/**
 * an element whose own status is ok, but which the API calls too old for a restore (offsite_stale, restore_test_stale), or which does not count
 * for readiness because the restore test did not read from the off-device copy (restore_test_not_offsite)
 */
export type RowStatus = HostBackupComponentStatus | 'stale' | 'not_offsite';

export interface BackupReadinessText {
  title: string;
  sub: string;
  ready: string;
  notReady: string;
  lastBackup: string;
  never: string;
  missingH: string;
  allGood: string;
  noReason: string;
  elementsH: string;
  lastOk: string;
  noOk: string;
  /** the backup script reports a missing .env key as "w .env brakuje: KEY1 KEY2"; the card words it in its own language (any other detail is shown as the server sent it) */
  missingKeys: string;
  runbook: string;
  /** label of an element's status pill */
  status: Record<RowStatus, string>;
  /** the off-device copy is not set up: that reads better as "not connected" than as "off" */
  offsiteOff: string;
  /**
   * the gap `offsite_not_configured` with the store named by the manifest (`{label}`); `gaps.offsite_not_configured` is the same sentence for a
   * manifest that gives no label. Both point at the guide and never name a file of the backup container.
   */
  offsiteNotConnected: string;
  /** the quota line of the off-device row: used, total, percent */
  quota: string;
  /** the number of snapshots in the off-device store */
  snapshots: string;
  /** what to do about the last failure of the off-device copy, by `failure_class` (shown instead of the script's English detail) */
  failure: Record<OffsiteFailureClass, string>;
  /** a failure class the card has no words for yet */
  failureOther: string;
  /** a restore drill's failure class in a few words (the restore-test tile and the "needs attention" list) */
  drillClass: Record<DrillFailureClass, string>;
  /** a drill class the card has no words for yet */
  drillClassOther: string;
  components: Record<HostBackupComponentCode, { name: string; covers: string }>;
  gaps: Record<GapCode, string>;
}

const pl: BackupReadinessText = {
  title: 'Gotowość odtworzenia',
  sub: 'Czy ostatnia kopia wystarczy, żeby po utracie serwera postawić {brand} od zera na nowym sprzęcie: bazy, konfiguracja z kluczami, stos, vault, kopia poza urządzeniem i test odtworzenia.',
  ready: 'Gotowe do odtworzenia',
  notReady: 'Niegotowe do odtworzenia',
  lastBackup: 'Ostatnia kopia',
  never: 'jeszcze nie było',
  missingH: 'Czego brakuje',
  allGood: 'Niczego nie brakuje: wszystkie elementy są w kopii, kopia poza urządzeniem jest świeża, a test odtworzenia się udał.',
  noReason: 'Serwer nie podał powodu.',
  elementsH: 'Elementy kopii',
  lastOk: 'ostatnio OK: {when}',
  noOk: 'brak udanego przebiegu',
  missingKeys: 'W .env brakuje: {keys}',
  runbook: 'Odtworzenie od zera: backend/ops/backup/RUNBOOK-ODTWARZANIE.md. Hasło restic i dostęp do magazynu poza urządzeniem trzymaj poza serwerem.',
  status: { ok: 'OK', error: 'Błąd', disabled: 'Wyłączone', never_run: 'Jeszcze nie było', unknown: 'Brak danych', stale: 'Nieaktualne', not_offsite: 'Inne źródło' },
  offsiteOff: 'Niepołączona',
  offsiteNotConnected: '{label} nie jest jeszcze połączony. Instrukcja: backend/docs/OFFSITE-GOOGLE-DRIVE.md.',
  quota: 'Zajęte {used} z {total} ({pct}%)',
  snapshots: 'Migawek w magazynie: {n}',
  failure: {
    auth_expired: 'Token dostępu do magazynu wygasł albo został cofnięty. Jeśli projekt OAuth jest w trybie Testing, token wygasa co 7 dni: kliknij „Publish app”, potem wykonaj nowe rclone authorize i podmień wiersz token =. Instrukcja: backend/docs/OFFSITE-GOOGLE-DRIVE.md.',
    quota_exceeded: 'W magazynie nie ma już miejsca. Zwolnij miejsce albo zwiększ limit, potem zrób kopię teraz.',
    rate_limited: 'Magazyn chwilowo ogranicza liczbę żądań. Kopia ponowi próbę sama w ciągu godziny.',
    network: 'Brak połączenia z magazynem. Kopia ponowi próbę sama w ciągu godziny.',
    timeout: 'Wysyłanie trwało za długo i zostało przerwane. Kopia ponowi próbę sama w ciągu godziny.',
    unsupported_kind: 'Ustawiony rodzaj magazynu nie jest jeszcze obsługiwany.',
    repo_password: 'Hasło z pliku nie otwiera repozytorium w magazynie. Nie twórz nowego: sprawdź, czy plik hasła jest właściwy.',
    repo_missing: 'Folder z repozytorium zniknął z magazynu, a kontener niczego nie zapisał: nie zakłada pustego repozytorium po cichu. Przywróć folder z kosza Drive albo świadomie zezwól na nowe repozytorium (instrukcja: backend/docs/OFFSITE-GOOGLE-DRIVE.md, sekcja 6, i runbook, §13).',
    unknown: 'Kopia poza urządzeniem nie powiodła się z nieznanego powodu. Sprawdź log kontenera kopii.',
  },
  failureOther: 'Kopia poza urządzeniem nie powiodła się (kod: {code}). Sprawdź log kontenera kopii.',
  drillClass: {
    password_wrong: 'hasło nie otwiera repozytorium',
    no_snapshot: 'w magazynie nie ma żadnej migawki',
    restore_error: 'błąd odtworzenia plików',
    pg_restore_error: 'błąd odtworzenia bazy Postgres',
    count_mismatch: 'liczby wierszy po odtworzeniu się nie zgadzają',
    config_incomplete: 'w odtworzonej konfiguracji brakuje kluczy',
    decrypt_failed: 'klucz szyfrowania nie odszyfrowuje sekretów',
    mongo_restore_error: 'błąd odtworzenia bazy Mongo',
    mongo_read_failed: 'nie udało się odczytać wpisów z odtworzonej bazy',
    auth_expired: 'dostęp do magazynu wygasł',
    drive_unreachable: 'magazyn jest niedostępny',
    tmpfs_required: 'brak pamięci tymczasowej wymaganej przez test',
    too_large: 'dane są za duże na pamięć testu',
    resource: 'za mało zasobów na urządzeniu',
    timeout: 'przekroczono limit czasu',
    not_configured: 'test nie jest skonfigurowany',
    no_running_instance: 'brak działającej instancji do sprawdzenia',
    mongo_empty: 'wylosowana baza nie ma wpisów',
    tool_error: 'błąd narzędzia testu',
    interrupted: 'test został przerwany',
    unknown: 'nieznana przyczyna',
  },
  drillClassOther: 'kod: {code}',
  components: {
    postgres: { name: 'Baza danych (Postgres)', covers: 'Konta, subskrypcje, instancje i zaszyfrowane sekrety instancji.' },
    mongo: { name: 'Bazy Nightscoutów (Mongo)', covers: 'Dane każdej instancji Nightscout.' },
    config: { name: 'Konfiguracja, stos i vault', covers: 'Pliki .env z kluczem szyfrowania i hasłami baz, pliki compose, katalog stosu (Traefik, nginx) i vault APK. Jedna kontrola dla całości.' },
    local_disk: { name: 'Dysk zewnętrzny', covers: 'Lokalna kopia. Nie liczy się do gotowości, bo ginie razem z urządzeniem.' },
    offsite: { name: 'Kopia poza urządzeniem', covers: 'Musi być udana i nie starsza niż 26 h.' },
    restore_test: { name: 'Test odtworzenia', covers: 'Musi być udany, czytać z kopii poza urządzeniem i nie być starszy niż 8 dni.' },
  },
  gaps: {
    postgres_failed: 'Ostatnia kopia nie zawiera poprawnego zrzutu bazy Postgres.',
    postgres_never_run: 'Baza Postgres nie była jeszcze kopiowana.',
    postgres_unknown: 'Manifest nie mówi, czy baza Postgres została skopiowana.',
    postgres_disabled: 'Kopia bazy Postgres jest wyłączona.',
    mongo_failed: 'Ostatnia kopia nie zawiera baz Mongo.',
    mongo_never_run: 'Mongo nie było jeszcze kopiowane.',
    mongo_unknown: 'Manifest nie mówi, czy Mongo zostało skopiowane.',
    mongo_disabled: 'Kopia Mongo jest wyłączona.',
    config_failed: 'Konfiguracja w kopii jest niekompletna: brakuje pliku albo wymaganego klucza w .env (klucz szyfrowania, hasła baz). Szczegóły są w wierszu konfiguracji.',
    config_never_run: 'Konfiguracja nie była jeszcze kopiowana.',
    config_unknown: 'Manifest nie mówi, czy konfiguracja została skopiowana.',
    config_disabled: 'Kopia konfiguracji jest wyłączona.',
    offsite_not_configured: 'Kopia poza urządzeniem nie jest jeszcze połączona. Instrukcja: backend/docs/OFFSITE-GOOGLE-DRIVE.md.',
    offsite_never_run: 'Kopia poza urządzeniem jeszcze się nie odbyła.',
    offsite_failed: 'Ostatnia kopia poza urządzeniem nie powiodła się.',
    offsite_unknown: 'Manifest nie mówi, w jakim stanie jest kopia poza urządzeniem.',
    offsite_stale: 'Kopia poza urządzeniem jest starsza niż 26 h.',
    offsite_auth_expired: 'Token dostępu do magazynu poza urządzeniem wygasł albo został cofnięty. Jeśli projekt OAuth jest w trybie Testing, token wygasa co 7 dni: kliknij „Publish app”, potem wykonaj nowe rclone authorize i podmień wiersz token =. Instrukcja: backend/docs/OFFSITE-GOOGLE-DRIVE.md.',
    offsite_quota: 'W magazynie poza urządzeniem kończy się miejsce. Zwolnij miejsce albo zwiększ limit.',
    restore_test_never_run: 'Test odtworzenia jeszcze się nie odbył.',
    restore_test_failed: 'Ostatni test odtworzenia nie powiódł się.',
    restore_test_unknown: 'Manifest nie mówi, jaki jest wynik testu odtworzenia.',
    restore_test_disabled: 'Test odtworzenia jest wyłączony.',
    restore_test_stale: 'Test odtworzenia jest starszy niż 8 dni.',
    restore_test_not_offsite: 'Ostatni test odtworzenia nie czytał z kopii poza urządzeniem, więc nie liczy się do gotowości.',
  },
};

const en: BackupReadinessText = {
  title: 'Restore readiness',
  sub: 'Is the latest backup enough to rebuild {brand} from scratch on new hardware after losing the server: databases, configuration with keys, the stack, the vault, a copy off the device and a restore test.',
  ready: 'Ready to restore',
  notReady: 'Not ready to restore',
  lastBackup: 'Last backup',
  never: 'none yet',
  missingH: 'What is missing',
  allGood: 'Nothing is missing: every element is in the backup, the off-device copy is fresh and the restore test passed.',
  noReason: 'The server gave no reason.',
  elementsH: 'Backup elements',
  lastOk: 'last OK: {when}',
  noOk: 'no successful run yet',
  missingKeys: 'Missing in .env: {keys}',
  runbook: 'Restoring from scratch: backend/ops/backup/RUNBOOK-ODTWARZANIE.md. Keep the restic password and the access to the off-device store away from the server.',
  status: { ok: 'OK', error: 'Error', disabled: 'Off', never_run: 'Not run yet', unknown: 'No data', stale: 'Stale', not_offsite: 'Other source' },
  offsiteOff: 'Not connected',
  offsiteNotConnected: '{label} is not connected yet. Guide: backend/docs/OFFSITE-GOOGLE-DRIVE.md.',
  quota: 'Used {used} of {total} ({pct}%)',
  snapshots: 'Snapshots in the store: {n}',
  failure: {
    auth_expired: 'The access token for the store expired or was revoked. If the OAuth project is in Testing, the token expires every 7 days: click “Publish app”, then run rclone authorize again and replace the token = line. Guide: backend/docs/OFFSITE-GOOGLE-DRIVE.md.',
    quota_exceeded: 'The store has no room left. Free some space or raise the limit, then back up now.',
    rate_limited: 'The store is limiting requests for a moment. The copy retries by itself within the hour.',
    network: 'No connection to the store. The copy retries by itself within the hour.',
    timeout: 'The upload took too long and was stopped. The copy retries by itself within the hour.',
    unsupported_kind: 'The configured kind of store is not supported yet.',
    repo_password: 'The password from the file does not open the repository in the store. Do not create a new one: check that the password file is the right one.',
    repo_missing: 'The folder with the repository is gone from the store, and the backup container wrote nothing: it never creates an empty repository quietly. Restore the folder from the Drive trash, or allow a new repository on purpose (guide: backend/docs/OFFSITE-GOOGLE-DRIVE.md, section 6, and the runbook, section 13).',
    unknown: 'The off-device copy failed for an unknown reason. Check the log of the backup container.',
  },
  failureOther: 'The off-device copy failed (code: {code}). Check the log of the backup container.',
  drillClass: {
    password_wrong: 'the password does not open the repository',
    no_snapshot: 'the store has no snapshot',
    restore_error: 'error while restoring files',
    pg_restore_error: 'error while restoring the Postgres database',
    count_mismatch: 'row counts after the restore do not match',
    config_incomplete: 'keys are missing from the restored configuration',
    decrypt_failed: 'the encryption key does not decrypt the secrets',
    mongo_restore_error: 'error while restoring the Mongo database',
    mongo_read_failed: 'could not read entries from the restored database',
    auth_expired: 'access to the store expired',
    drive_unreachable: 'the store is unreachable',
    tmpfs_required: 'the temporary memory the test requires is missing',
    too_large: 'the data is too large for the test memory',
    resource: 'not enough resources on the device',
    timeout: 'the time limit was exceeded',
    not_configured: 'the test is not configured',
    no_running_instance: 'no running instance to check',
    mongo_empty: 'the picked database has no entries',
    tool_error: 'error in a tool of the test',
    interrupted: 'the test was interrupted',
    unknown: 'unknown reason',
  },
  drillClassOther: 'code: {code}',
  components: {
    postgres: { name: 'Database (Postgres)', covers: 'Accounts, subscriptions, instances and the encrypted instance secrets.' },
    mongo: { name: 'Nightscout databases (Mongo)', covers: 'The data of every Nightscout instance.' },
    config: { name: 'Configuration, stack and vault', covers: 'The .env files with the encryption key and database passwords, the compose files, the stack directory (Traefik, nginx) and the APK vault. One check for all of them.' },
    local_disk: { name: 'External disk', covers: 'The local copy. It does not count towards readiness because it is lost together with the device.' },
    offsite: { name: 'Off-device copy', covers: 'Must be successful and not older than 26 h.' },
    restore_test: { name: 'Restore test', covers: 'Must have passed, read from the off-device copy and be no older than 8 days.' },
  },
  gaps: {
    postgres_failed: 'The latest backup has no usable Postgres dump.',
    postgres_never_run: 'Postgres has not been backed up yet.',
    postgres_unknown: 'The manifest does not say whether Postgres was backed up.',
    postgres_disabled: 'The Postgres backup is turned off.',
    mongo_failed: 'The latest backup has no Mongo databases.',
    mongo_never_run: 'Mongo has not been backed up yet.',
    mongo_unknown: 'The manifest does not say whether Mongo was backed up.',
    mongo_disabled: 'The Mongo backup is turned off.',
    config_failed: 'The configuration in the backup is incomplete: a file or a required .env key (encryption key, database passwords) is missing. See the configuration row for details.',
    config_never_run: 'The configuration has not been backed up yet.',
    config_unknown: 'The manifest does not say whether the configuration was backed up.',
    config_disabled: 'The configuration backup is turned off.',
    offsite_not_configured: 'The off-device copy is not connected yet. Guide: backend/docs/OFFSITE-GOOGLE-DRIVE.md.',
    offsite_never_run: 'The off-device copy has not run yet.',
    offsite_failed: 'The latest off-device copy failed.',
    offsite_unknown: 'The manifest does not say what state the off-device copy is in.',
    offsite_stale: 'The off-device copy is older than 26 hours.',
    offsite_auth_expired: 'The access token for the off-device store expired or was revoked. If the OAuth project is in Testing, the token expires every 7 days: click “Publish app”, then run rclone authorize again and replace the token = line. Guide: backend/docs/OFFSITE-GOOGLE-DRIVE.md.',
    offsite_quota: 'The off-device store is running out of room. Free some space or raise the limit.',
    restore_test_never_run: 'The restore test has not run yet.',
    restore_test_failed: 'The latest restore test failed.',
    restore_test_unknown: 'The manifest does not say how the restore test went.',
    restore_test_disabled: 'The restore test is turned off.',
    restore_test_stale: 'The restore test is older than 8 days.',
    restore_test_not_offsite: 'The latest restore test did not read from the off-device copy, so it does not count towards readiness.',
  },
};

const de: BackupReadinessText = {
  title: 'Wiederherstellungsbereitschaft',
  sub: 'Reicht die letzte Sicherung, um {brand} nach dem Verlust des Servers auf neuer Hardware von Grund auf wiederherzustellen: Datenbanken, Konfiguration mit Schlüsseln, Stack, Vault, Kopie außerhalb des Geräts und Wiederherstellungstest.',
  ready: 'Bereit zur Wiederherstellung',
  notReady: 'Nicht bereit zur Wiederherstellung',
  lastBackup: 'Letzte Sicherung',
  never: 'noch keine',
  missingH: 'Was fehlt',
  allGood: 'Nichts fehlt: Alle Elemente sind gesichert, die Kopie außerhalb des Geräts ist aktuell und der Wiederherstellungstest war erfolgreich.',
  noReason: 'Der Server hat keinen Grund genannt.',
  elementsH: 'Elemente der Sicherung',
  lastOk: 'zuletzt OK: {when}',
  noOk: 'noch kein erfolgreicher Lauf',
  missingKeys: 'In der .env fehlt: {keys}',
  runbook: 'Wiederherstellung von Grund auf: backend/ops/backup/RUNBOOK-ODTWARZANIE.md. Das restic-Passwort und den Zugang zum Speicher außerhalb des Geräts getrennt vom Server aufbewahren.',
  status: { ok: 'OK', error: 'Fehler', disabled: 'Aus', never_run: 'Noch nie gelaufen', unknown: 'Keine Daten', stale: 'Veraltet', not_offsite: 'Andere Quelle' },
  offsiteOff: 'Nicht verbunden',
  offsiteNotConnected: '{label} ist noch nicht verbunden. Anleitung: backend/docs/OFFSITE-GOOGLE-DRIVE.md.',
  quota: 'Belegt {used} von {total} ({pct}%)',
  snapshots: 'Snapshots im Speicher: {n}',
  failure: {
    auth_expired: 'Das Zugriffstoken für den Speicher ist abgelaufen oder wurde widerrufen. Befindet sich das OAuth-Projekt im Status „Testing“, läuft das Token alle 7 Tage ab: „Publish app“ wählen, danach rclone authorize erneut ausführen und die Zeile token = ersetzen. Anleitung: backend/docs/OFFSITE-GOOGLE-DRIVE.md.',
    quota_exceeded: 'Im Speicher ist kein Platz mehr. Platz schaffen oder das Limit erhöhen, dann eine Sicherung jetzt auslösen.',
    rate_limited: 'Der Speicher begrenzt vorübergehend die Anfragen. Die Kopie versucht es innerhalb einer Stunde von selbst erneut.',
    network: 'Keine Verbindung zum Speicher. Die Kopie versucht es innerhalb einer Stunde von selbst erneut.',
    timeout: 'Das Hochladen dauerte zu lange und wurde abgebrochen. Die Kopie versucht es innerhalb einer Stunde von selbst erneut.',
    unsupported_kind: 'Die eingestellte Art des Speichers wird noch nicht unterstützt.',
    repo_password: 'Das Passwort aus der Datei öffnet das Repository im Speicher nicht. Kein neues erzeugen: prüfen, ob die Passwortdatei die richtige ist.',
    repo_missing: 'Der Ordner mit dem Repository ist aus dem Speicher verschwunden, und der Sicherungs-Container hat nichts geschrieben: Er legt nie stillschweigend ein leeres Repository an. Den Ordner aus dem Drive-Papierkorb wiederherstellen oder ein neues Repository bewusst erlauben (Anleitung: backend/docs/OFFSITE-GOOGLE-DRIVE.md, Abschnitt 6, und Runbook, Abschnitt 13).',
    unknown: 'Die Kopie außerhalb des Geräts ist aus unbekanntem Grund fehlgeschlagen. Das Log des Sicherungs-Containers prüfen.',
  },
  failureOther: 'Die Kopie außerhalb des Geräts ist fehlgeschlagen (Code: {code}). Das Log des Sicherungs-Containers prüfen.',
  drillClass: {
    password_wrong: 'das Passwort öffnet das Repository nicht',
    no_snapshot: 'der Speicher enthält keinen Snapshot',
    restore_error: 'Fehler beim Wiederherstellen der Dateien',
    pg_restore_error: 'Fehler beim Wiederherstellen der Postgres-Datenbank',
    count_mismatch: 'die Zeilenzahlen nach der Wiederherstellung stimmen nicht',
    config_incomplete: 'in der wiederhergestellten Konfiguration fehlen Schlüssel',
    decrypt_failed: 'der Schlüssel entschlüsselt die Geheimnisse nicht',
    mongo_restore_error: 'Fehler beim Wiederherstellen der Mongo-Datenbank',
    mongo_read_failed: 'Einträge der wiederhergestellten Datenbank konnten nicht gelesen werden',
    auth_expired: 'der Zugang zum Speicher ist abgelaufen',
    drive_unreachable: 'der Speicher ist nicht erreichbar',
    tmpfs_required: 'der vom Test benötigte temporäre Speicher fehlt',
    too_large: 'die Daten sind zu groß für den Testspeicher',
    resource: 'zu wenig Ressourcen auf dem Gerät',
    timeout: 'das Zeitlimit wurde überschritten',
    not_configured: 'der Test ist nicht eingerichtet',
    no_running_instance: 'keine laufende Instanz zum Prüfen',
    mongo_empty: 'die ausgewählte Datenbank hat keine Einträge',
    tool_error: 'Fehler in einem Werkzeug des Tests',
    interrupted: 'der Test wurde unterbrochen',
    unknown: 'unbekannter Grund',
  },
  drillClassOther: 'Code: {code}',
  components: {
    postgres: { name: 'Datenbank (Postgres)', covers: 'Konten, Abonnements, Instanzen und die verschlüsselten Instanz-Geheimnisse.' },
    mongo: { name: 'Nightscout-Datenbanken (Mongo)', covers: 'Die Daten jeder Nightscout-Instanz.' },
    config: { name: 'Konfiguration, Stack und Vault', covers: 'Die .env-Dateien mit Verschlüsselungsschlüssel und Datenbankpasswörtern, die Compose-Dateien, das Stack-Verzeichnis (Traefik, nginx) und der APK-Vault. Eine Prüfung für alles.' },
    local_disk: { name: 'Externe Festplatte', covers: 'Die lokale Kopie. Sie zählt nicht zur Bereitschaft, weil sie zusammen mit dem Gerät verloren geht.' },
    offsite: { name: 'Kopie außerhalb des Geräts', covers: 'Muss erfolgreich und darf nicht älter als 26 Std. sein.' },
    restore_test: { name: 'Wiederherstellungstest', covers: 'Muss bestanden sein, von der Kopie außerhalb des Geräts gelesen haben und darf nicht älter als 8 Tage sein.' },
  },
  gaps: {
    postgres_failed: 'Die letzte Sicherung enthält keinen brauchbaren Postgres-Dump.',
    postgres_never_run: 'Postgres wurde noch nicht gesichert.',
    postgres_unknown: 'Das Manifest sagt nicht, ob Postgres gesichert wurde.',
    postgres_disabled: 'Die Postgres-Sicherung ist ausgeschaltet.',
    mongo_failed: 'Die letzte Sicherung enthält keine Mongo-Datenbanken.',
    mongo_never_run: 'Mongo wurde noch nicht gesichert.',
    mongo_unknown: 'Das Manifest sagt nicht, ob Mongo gesichert wurde.',
    mongo_disabled: 'Die Mongo-Sicherung ist ausgeschaltet.',
    config_failed: 'Die Konfiguration in der Sicherung ist unvollständig: Es fehlt eine Datei oder ein erforderlicher Schlüssel in der .env (Verschlüsselungsschlüssel, Datenbankpasswörter). Details stehen in der Konfigurationszeile.',
    config_never_run: 'Die Konfiguration wurde noch nicht gesichert.',
    config_unknown: 'Das Manifest sagt nicht, ob die Konfiguration gesichert wurde.',
    config_disabled: 'Die Konfigurationssicherung ist ausgeschaltet.',
    offsite_not_configured: 'Die Kopie außerhalb des Geräts ist noch nicht verbunden. Anleitung: backend/docs/OFFSITE-GOOGLE-DRIVE.md.',
    offsite_never_run: 'Die Kopie außerhalb des Geräts ist noch nicht gelaufen.',
    offsite_failed: 'Die letzte Kopie außerhalb des Geräts ist fehlgeschlagen.',
    offsite_unknown: 'Das Manifest sagt nicht, in welchem Zustand die Kopie außerhalb des Geräts ist.',
    offsite_stale: 'Die Kopie außerhalb des Geräts ist älter als 26 Stunden.',
    offsite_auth_expired: 'Das Zugriffstoken für den Speicher außerhalb des Geräts ist abgelaufen oder wurde widerrufen. Befindet sich das OAuth-Projekt im Status „Testing“, läuft das Token alle 7 Tage ab: „Publish app“ wählen, danach rclone authorize erneut ausführen und die Zeile token = ersetzen. Anleitung: backend/docs/OFFSITE-GOOGLE-DRIVE.md.',
    offsite_quota: 'Im Speicher außerhalb des Geräts wird der Platz knapp. Platz schaffen oder das Limit erhöhen.',
    restore_test_never_run: 'Der Wiederherstellungstest ist noch nicht gelaufen.',
    restore_test_failed: 'Der letzte Wiederherstellungstest ist fehlgeschlagen.',
    restore_test_unknown: 'Das Manifest sagt nicht, wie der Wiederherstellungstest ausgegangen ist.',
    restore_test_disabled: 'Der Wiederherstellungstest ist ausgeschaltet.',
    restore_test_stale: 'Der Wiederherstellungstest ist älter als 8 Tage.',
    restore_test_not_offsite: 'Der letzte Wiederherstellungstest hat nicht von der Kopie außerhalb des Geräts gelesen und zählt deshalb nicht für die Bereitschaft.',
  },
};

export function backupReadinessText(lang: string): BackupReadinessText {
  return lang.startsWith('de') ? de : lang.startsWith('en') ? en : pl;
}
