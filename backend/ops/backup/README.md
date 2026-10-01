# Backup – skrót operacyjny (szczegóły: docs/ORCHESTRATOR.md, sekcja „Backup”)
- Nocne zadanie: orchestrator (godzina UTC: `BACKUP_HOUR_UTC`, domyślnie 02). Ręcznie: `npm run backup:run`.
- Format: `mongodump --archive --gzip` → `openssl enc -aes-256-cbc -pbkdf2 -iter 600000` → S3 (`backups/<instanceId>/<czas>.archive.enc`).
- Ręczne odszyfrowanie: `openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:BACKUP_PASSPHRASE -in X.archive.enc | mongorestore --archive --gzip --uri=... --drop`
- Test restore: `./ops/backup/restore-test.sh latest:<instanceId>` (jednorazowy kontener Mongo).
- Retencja: 14 dni, ale zawsze zostaje najnowsza kopia instancji; zawieszeni klienci zachowują kopie do `delete_after`.
