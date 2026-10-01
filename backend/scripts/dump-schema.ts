// Generuje docs/schema.sql: nagłówek + wszystkie migracje w kolejności (jeden czytelny plik).
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { MIGRATIONS_DIR } from '../src/db.js';
const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
const out = ['-- GlucoHost – pełny schemat (generowany: npm run schema:dump z migrations/*.sql). Nie edytuj ręcznie.', ''];
for (const f of files) out.push(`-- ===== ${f} =====`, readFileSync(`${MIGRATIONS_DIR}/${f}`, 'utf8'), '');
writeFileSync(new URL('../docs/schema.sql', import.meta.url), out.join('\n'));
console.log('docs/schema.sql written from', files.join(', '));
