import type { HostBackupComponentCode, HostBackupComponentStatus } from '@/api/types';

/**
 * Copy of the "Gotowość odtworzenia" card (System › Kopie zapasowe), PL / EN / DE. `en` and `de` are typed after the same interface as `pl`,
 * so a missing element or gap code is a compile error, not a blank line on the screen.
 *
 * The product name is never written here: `{brand}` is filled from config.brand by the component.
 * `GAP_CODES` is the closed list of openapi HostBackupDisasterGap.code (a test keeps it in step with the contract). A code a newer server adds
 * later is shown with the server's English `message` until it gets a translation here.
 */
export const GAP_CODES = [
  'postgres_failed', 'postgres_never_run', 'postgres_unknown', 'postgres_disabled',
  'mongo_failed', 'mongo_never_run', 'mongo_unknown', 'mongo_disabled',
  'config_failed', 'config_never_run', 'config_unknown', 'config_disabled',
  'offsite_not_configured', 'offsite_never_run', 'offsite_failed', 'offsite_unknown', 'offsite_stale',
  'restore_test_never_run', 'restore_test_failed', 'restore_test_unknown', 'restore_test_disabled', 'restore_test_stale',
] as const;
export type GapCode = (typeof GAP_CODES)[number];

/** an element whose own status is ok, but which the API calls too old for a restore (offsite_stale, restore_test_stale) */
export type RowStatus = HostBackupComponentStatus | 'stale';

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
  /** the off-device copy has no rclone.conf: that reads better as "not configured" than as "off" */
  driveOff: string;
  components: Record<HostBackupComponentCode, { name: string; covers: string }>;
  gaps: Record<GapCode, string>;
}

const pl: BackupReadinessText = {
  title: 'Gotowość odtworzenia',
  sub: 'Czy ostatnia kopia wystarczy, żeby po utracie NAS-a postawić {brand} od zera na nowym sprzęcie: bazy, konfiguracja z kluczami, stos, vault, kopia poza urządzeniem i test odtworzenia.',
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
  runbook: 'Odtworzenie od zera: backend/ops/backup/RUNBOOK-ODTWARZANIE.md. Hasło restic i dostęp do Google Drive trzymaj poza NAS-em.',
  status: { ok: 'OK', error: 'Błąd', disabled: 'Wyłączone', never_run: 'Jeszcze nie było', unknown: 'Brak danych', stale: 'Nieaktualne' },
  driveOff: 'Nieskonfigurowana',
  components: {
    postgres: { name: 'Baza danych (Postgres)', covers: 'Konta, subskrypcje, instancje i zaszyfrowane sekrety instancji.' },
    mongo: { name: 'Bazy Nightscoutów (Mongo)', covers: 'Dane każdej instancji Nightscout.' },
    config: { name: 'Konfiguracja, stos i vault', covers: 'Pliki .env z kluczem szyfrowania i hasłami baz, pliki compose, katalog stosu (Traefik, nginx) i vault APK. Jedna kontrola dla całości.' },
    local_disk: { name: 'Dysk zewnętrzny', covers: 'Lokalna kopia. Nie liczy się do gotowości, bo ginie razem z urządzeniem.' },
    google_drive: { name: 'Kopia poza urządzeniem (Google Drive)', covers: 'Musi być udana i nie starsza niż 26 h.' },
    restore_test: { name: 'Test odtworzenia', covers: 'Musi być udany i nie starszy niż 8 dni.' },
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
    offsite_not_configured: 'Kopia poza urządzeniem nie jest skonfigurowana (brak rclone.conf). Po awarii NAS-a dysk lokalny przepada razem z nim.',
    offsite_never_run: 'Kopia poza urządzeniem jeszcze się nie odbyła.',
    offsite_failed: 'Ostatnia kopia poza urządzeniem nie powiodła się.',
    offsite_unknown: 'Manifest nie mówi, w jakim stanie jest kopia poza urządzeniem.',
    offsite_stale: 'Kopia poza urządzeniem jest starsza niż 26 h.',
    restore_test_never_run: 'Test odtworzenia jeszcze się nie odbył.',
    restore_test_failed: 'Ostatni test odtworzenia nie powiódł się.',
    restore_test_unknown: 'Manifest nie mówi, jaki jest wynik testu odtworzenia.',
    restore_test_disabled: 'Test odtworzenia jest wyłączony.',
    restore_test_stale: 'Test odtworzenia jest starszy niż 8 dni.',
  },
};

const en: BackupReadinessText = {
  title: 'Restore readiness',
  sub: 'Is the latest backup enough to rebuild {brand} from scratch on new hardware after losing the NAS: databases, configuration with keys, the stack, the vault, a copy off the device and a restore test.',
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
  runbook: 'Restoring from scratch: backend/ops/backup/RUNBOOK-ODTWARZANIE.md. Keep the restic password and the Google Drive access outside the NAS.',
  status: { ok: 'OK', error: 'Error', disabled: 'Off', never_run: 'Not run yet', unknown: 'No data', stale: 'Stale' },
  driveOff: 'Not configured',
  components: {
    postgres: { name: 'Database (Postgres)', covers: 'Accounts, subscriptions, instances and the encrypted instance secrets.' },
    mongo: { name: 'Nightscout databases (Mongo)', covers: 'The data of every Nightscout instance.' },
    config: { name: 'Configuration, stack and vault', covers: 'The .env files with the encryption key and database passwords, the compose files, the stack directory (Traefik, nginx) and the APK vault. One check for all of them.' },
    local_disk: { name: 'External disk', covers: 'The local copy. It does not count towards readiness because it is lost together with the device.' },
    google_drive: { name: 'Off-device copy (Google Drive)', covers: 'Must be successful and not older than 26 h.' },
    restore_test: { name: 'Restore test', covers: 'Must have passed and be no older than 8 days.' },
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
    offsite_not_configured: 'The off-device copy is not set up (no rclone.conf). After losing the NAS the local disk is lost with it.',
    offsite_never_run: 'The off-device copy has not run yet.',
    offsite_failed: 'The latest off-device copy failed.',
    offsite_unknown: 'The manifest does not say what state the off-device copy is in.',
    offsite_stale: 'The off-device copy is older than 26 hours.',
    restore_test_never_run: 'The restore test has not run yet.',
    restore_test_failed: 'The latest restore test failed.',
    restore_test_unknown: 'The manifest does not say how the restore test went.',
    restore_test_disabled: 'The restore test is turned off.',
    restore_test_stale: 'The restore test is older than 8 days.',
  },
};

const de: BackupReadinessText = {
  title: 'Wiederherstellungsbereitschaft',
  sub: 'Reicht die letzte Sicherung, um {brand} nach dem Verlust des NAS auf neuer Hardware von Grund auf wiederherzustellen: Datenbanken, Konfiguration mit Schlüsseln, Stack, Vault, Kopie außerhalb des Geräts und Wiederherstellungstest.',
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
  runbook: 'Wiederherstellung von Grund auf: backend/ops/backup/RUNBOOK-ODTWARZANIE.md. Das restic-Passwort und den Google-Drive-Zugang außerhalb des NAS aufbewahren.',
  status: { ok: 'OK', error: 'Fehler', disabled: 'Aus', never_run: 'Noch nie gelaufen', unknown: 'Keine Daten', stale: 'Veraltet' },
  driveOff: 'Nicht eingerichtet',
  components: {
    postgres: { name: 'Datenbank (Postgres)', covers: 'Konten, Abonnements, Instanzen und die verschlüsselten Instanz-Geheimnisse.' },
    mongo: { name: 'Nightscout-Datenbanken (Mongo)', covers: 'Die Daten jeder Nightscout-Instanz.' },
    config: { name: 'Konfiguration, Stack und Vault', covers: 'Die .env-Dateien mit Verschlüsselungsschlüssel und Datenbankpasswörtern, die Compose-Dateien, das Stack-Verzeichnis (Traefik, nginx) und der APK-Vault. Eine Prüfung für alles.' },
    local_disk: { name: 'Externe Festplatte', covers: 'Die lokale Kopie. Sie zählt nicht zur Bereitschaft, weil sie zusammen mit dem Gerät verloren geht.' },
    google_drive: { name: 'Kopie außerhalb des Geräts (Google Drive)', covers: 'Muss erfolgreich und darf nicht älter als 26 Std. sein.' },
    restore_test: { name: 'Wiederherstellungstest', covers: 'Muss bestanden und darf nicht älter als 8 Tage sein.' },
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
    offsite_not_configured: 'Die Kopie außerhalb des Geräts ist nicht eingerichtet (keine rclone.conf). Nach einem NAS-Ausfall geht die lokale Festplatte mit verloren.',
    offsite_never_run: 'Die Kopie außerhalb des Geräts ist noch nicht gelaufen.',
    offsite_failed: 'Die letzte Kopie außerhalb des Geräts ist fehlgeschlagen.',
    offsite_unknown: 'Das Manifest sagt nicht, in welchem Zustand die Kopie außerhalb des Geräts ist.',
    offsite_stale: 'Die Kopie außerhalb des Geräts ist älter als 26 Stunden.',
    restore_test_never_run: 'Der Wiederherstellungstest ist noch nicht gelaufen.',
    restore_test_failed: 'Der letzte Wiederherstellungstest ist fehlgeschlagen.',
    restore_test_unknown: 'Das Manifest sagt nicht, wie der Wiederherstellungstest ausgegangen ist.',
    restore_test_disabled: 'Der Wiederherstellungstest ist ausgeschaltet.',
    restore_test_stale: 'Der Wiederherstellungstest ist älter als 8 Tage.',
  },
};

export function backupReadinessText(lang: string): BackupReadinessText {
  return lang.startsWith('de') ? de : lang.startsWith('en') ? en : pl;
}
