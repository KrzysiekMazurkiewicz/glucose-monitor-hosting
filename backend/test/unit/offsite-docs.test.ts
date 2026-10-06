import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const BACKEND = fileURLToPath(new URL('../..', import.meta.url));
const DOC = join(BACKEND, 'docs/OFFSITE-GOOGLE-DRIVE.md');
const RUNBOOK = join(BACKEND, 'ops/backup/RUNBOOK-ODTWARZANIE.md');
const CONTAINER = join(BACKEND, 'ops/backup/container');
const TEMPLATE = join(CONTAINER, 'secrets.example/rclone.conf.example');

const read = (p: string) => readFileSync(p, 'utf8');

/** Wzorce, których w dokumentacji i szablonie nie może być: prawdziwe tokeny, sekrety klienta OAuth, identyfikatory klienta i adresy e-mail. */
const SECRET_PATTERNS: Array<[string, RegExp]> = [
  ['access token Google', /ya29\./],
  ['sekret klienta Google', /GOCSPX-/],
  ['refresh token Google', /\b1\/\/[0-9A-Za-z_-]{20,}/],
  ['refresh_token z wartością', /"refresh_token"\s*:\s*"[^"<]/],
  ['access_token z wartością', /"access_token"\s*:\s*"[^"<]/],
  ['identyfikator klienta OAuth', /\d{6,}-[a-z0-9]{10,}\.apps\.googleusercontent\.com/],
  ['adres e-mail', /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/],
];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** Bez linii, które są wyłącznie komentarzem (ostrzeżenie „nigdy nie uruchamiaj rclone cleanup” w skrypcie nie jest jego wywołaniem). */
const withoutCommentLines = (text: string) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

function sections(doc: string): { en: string; pl: string } {
  const at = doc.search(/^## Polski$/m);
  expect(at, 'brak sekcji „## Polski”').toBeGreaterThan(0);
  return { en: doc.slice(0, at), pl: doc.slice(at) };
}

describe('instrukcja Google Drive (faza 1)', () => {
  it('ma sekcje EN (baza) i PL i ostrzega przed rclone cleanup w obu językach', () => {
    const doc = read(DOC);
    expect(doc).toMatch(/^## English$/m);
    const { en, pl } = sections(doc);
    expect(en).toContain('Never run `rclone cleanup`');
    expect(pl).toContain('Nigdy nie uruchamiaj `rclone cleanup`');
    expect(doc.search(/^## English$/m)).toBeLessThan(doc.search(/^## Polski$/m));
  });

  it('wymaga publikacji do Production, opisuje limit 7 dni w Testing i odnawianie tokena (także Internal)', () => {
    const { en, pl } = sections(read(DOC));
    expect(en).toMatch(/published \("In production"\), not left in "Testing"/);
    expect(en).toMatch(/expires 7 days after authorization/);
    expect(en).toContain('Renewing the token');
    expect(en).toMatch(/\*\*Internal\*\*/);
    expect(en).toContain('every 6 days');
    expect(pl).toMatch(/opublikowana \(„In production”\), a nie w trybie „Testing”/);
    expect(pl).toMatch(/wygasa 7 dni po autoryzacji/);
    expect(pl).toContain('Odnawianie tokena');
    expect(pl).toMatch(/\*\*Internal\*\*/);
    expect(pl).toContain('co 6 dni');
  });

  it('naprawa wygasłego tokena to trzy ruchy w tej kolejności: Publish app, nowe rclone authorize, podmiana linii token =', () => {
    const { en, pl } = sections(read(DOC));
    const steps: Array<[string, string, string[]]> = [
      ['EN', en.slice(en.indexOf('**Renewing the token**'), en.indexOf('Other reasons a token stops working')), ['**"Publish app"**', '**new `rclone authorize`**', '**replace only the `token =` line**']],
      ['PL', pl.slice(pl.indexOf('**Odnawianie tokena**'), pl.indexOf('Inne powody, dla których token')), ['**„Publish app”**', '**nowe `rclone authorize`**', '**podmień tylko linię `token =`**']],
    ];
    for (const [lang, text, parts] of steps) {
      expect(text.length, `${lang}: brak sekcji odnawiania`).toBeGreaterThan(200);
      const at = parts.map((p) => text.indexOf(p));
      expect(at.every((i) => i >= 0), `${lang}: ${at.join(',')}`).toBe(true);
      expect([...at].sort((a, b) => a - b), `${lang}: kolejność`).toEqual(at);
    }
    expect(en).toMatch(/Assume the worst case/);
    expect(pl).toMatch(/Przyjmij najgorszy przypadek/);
    for (const part of [en, pl]) expect(part).toContain('offsite_auth_expired');
    expect(en).toContain('"Audience"');
    expect(pl).toContain('„Audience”');
  });

  it('opisuje kroki konta, projektu, Drive API, klienta Desktop, rclone authorize, pliku 0600 i testu rclone about', () => {
    const { en, pl } = sections(read(DOC));
    for (const part of [en, pl]) {
      expect(part).toContain('Google Drive API');
      expect(part).toContain('**Desktop app**');
      expect(part).toContain('rclone authorize "drive" "<client_id>" "<client_secret>"');
      expect(part).toContain('chmod 600');
      expect(part).toContain('rclone about gdrive: --json');
      expect(part).toMatch(/Publish app/);
    }
    expect(en).toMatch(/2-step verification/);
    expect(pl).toMatch(/weryfikacj[ąęa] dwuetapow/);
  });

  it('wybiera zakres drive i opisuje drive.file z zastrzeżeniem o zmianie klienta', () => {
    const { en, pl } = sections(read(DOC));
    expect(en).toContain('### Scope: `drive` (recommended) or `drive.file`');
    expect(en).toMatch(/can no longer see the existing repository/);
    expect(pl).toContain('### Zakres: `drive` (zalecany) albo `drive.file`');
    expect(pl).toMatch(/przestaje widzieć istniejące repozytorium/);
  });

  it('opisuje kosz Drive: przywracanie z UI i rclone backend untrash z --dry-run, w obu językach', () => {
    const { en, pl } = sections(read(DOC));
    for (const part of [en, pl]) {
      expect(part).toContain('rclone backend untrash gdrive:glucohost-restic --dry-run');
      expect(part).toMatch(/30/);
    }
    expect(en).toMatch(/Trash/);
    expect(pl).toMatch(/Kosz/);
  });

  it('opisuje healthchecks.io: dwa checki (26 h i 8 dni), pliki hc.copy.url i hc.drill.url z 0600 i ping bez treści', () => {
    const { en, pl } = sections(read(DOC));
    for (const part of [en, pl]) {
      expect(part).toContain('secrets/hc.copy.url');
      expect(part).toContain('secrets/hc.drill.url');
      expect(part).toContain('chmod 600');
    }
    expect(en).toMatch(/grace time 2 hours \(alert after 26 hours/);
    expect(en).toMatch(/grace time 1 day \(alert after 8 days\)/);
    expect(en).toMatch(/\*\*no body\*\*/);
    expect(pl).toMatch(/czas tolerancji 2 godziny \(alarm po 26 godzinach/);
    expect(pl).toMatch(/czas tolerancji 1 dzień \(alarm po 8 dniach\)/);
    expect(pl).toMatch(/\*\*bez treści\*\*/);
  });

  it('opisuje restic.drill.pass jako wymagany: kontener drilla nie montuje restic.pass, 10-drill.sh bez pliku się zatrzymuje, hasło wpisane ręcznie, password_wrong', () => {
    const { en, pl } = sections(read(DOC));
    for (const part of [en, pl]) {
      expect(part).toContain('restic.drill.pass');
      expect(part).toContain('restic.pass');
      expect(part).toContain('10-drill.sh');
      expect(part).toContain('password_wrong');
      expect(part).toContain('`password_source`');
      expect(part).not.toContain('password_source: shared');
    }
    expect(en).toMatch(/### 4\. `restic\.drill\.pass` \(required for the restore drill\)/);
    expect(en).toMatch(/never mounts `restic\.pass`/);
    expect(en).toMatch(/\*\*Type the password by hand from the password manager\.\*\*/);
    expect(en).not.toMatch(/Optional: `restic\.drill\.pass`/);
    expect(en).not.toMatch(/falls back to `restic\.pass`/);
    expect(en).toMatch(/Date `secrets\/restic\.drill\.pass` was typed by hand from the manager \(required\)/);
    expect(pl).toMatch(/### 4\. `restic\.drill\.pass` \(wymagany do drilla\)/);
    expect(pl).toMatch(/nigdy nie montuje `restic\.pass`/);
    expect(pl).toMatch(/\*\*Wpisz hasło ręcznie z menedżera haseł\.\*\*/);
    expect(pl).not.toMatch(/Opcjonalnie: `restic\.drill\.pass`/);
    expect(pl).not.toMatch(/wraca do `restic\.pass`/);
    expect(pl).toMatch(/Data wpisania `secrets\/restic\.drill\.pass` ręcznie z menedżera \(wymagane\)/);
  });

  it('opisuje retencję na Drive (30 dziennych i 12 miesięcznych, zwykły restic copy) oraz alarmy miejsca: ostrzeżenie od 80%, alarm od 95% (mail)', () => {
    const { en, pl } = sections(read(DOC));
    for (const part of [en, pl]) {
      expect(part).toContain('restic copy');
      expect(part).toContain('KEEP_B_DAILY');
      expect(part).toContain('KEEP_B_MONTHLY');
      expect(part).toContain('prune');
    }
    expect(en).toMatch(/\*\*30 daily and 12 monthly\*\* snapshots/);
    expect(en).toMatch(/\*\*warning above 80%\*\* used and an \*\*alarm from 95%\*\*/);
    expect(en).toMatch(/Only the alarm is also e-mailed/);
    expect(en).toMatch(/about 13 months/);
    expect(pl).toMatch(/\*\*30 dziennych i 12 miesięcznych\*\* snapshotów/);
    expect(pl).toMatch(/\*\*ostrzeżenie powyżej 80%\*\* zajętości i \*\*alarm od 95%\*\*/);
    expect(pl).toMatch(/Tylko alarm idzie też mailem/);
    expect(pl).toMatch(/ok\. 13 miesięcy/);
  });

  it('nie zmyśla pojemności Drive: pojemność zależy od planu Google, a 15 GB to tylko darmowe konto', () => {
    const doc = read(DOC);
    expect(doc).not.toMatch(/15\s*TB/i);
    expect(doc).toMatch(/depends on the Google plan/);
    expect(doc).toMatch(/Pojemność zależy od planu Google/);
    expect(doc).toMatch(/free consumer account has 15 GB/);
    expect(doc).toMatch(/darmowe konto konsumenckie ma 15 GB/);
  });

  it('opisuje zniknięty folder repozytorium: kod repo_missing, brak cichego zakładania nowego repozytorium, przywrócenie z kosza albo świadome allow-new-repo', () => {
    const { en, pl } = sections(read(DOC));
    for (const part of [en, pl]) {
      expect(part).toContain('`repo_missing`');
      expect(part).toContain('docker exec glucohost-backup /app/offsite.sh allow-new-repo');
      expect(part).toContain('/app/offsite.sh sync');
    }
    expect(en).toContain('If the whole folder `glucohost-restic` is gone');
    expect(en).toMatch(/does not create a new, empty repository under the same name/);
    expect(pl).toContain('Gdy zniknął cały folder `glucohost-restic`');
    expect(pl).toMatch(/nie zakłada nowego, pustego repozytorium pod tą samą nazwą/);
  });

  it('po odnowieniu tokena i zmianie adresu pingu drill trzeba zrestartować (pojedyncze pliki wiążą inode), a nowy hc.drill.url wymaga ponownego 10-drill.sh', () => {
    const { en, pl } = sections(read(DOC));
    for (const part of [en, pl]) {
      expect(part).toContain('docker restart glucohost-drill');
      expect(part).toContain('inconclusive');
      expect(part).toContain('auth_expired');
      expect(part).toContain('10-drill.sh');
      expect(part).toContain('hc.drill.url');
    }
    // the restart is a step of the token renewal, after the test of step 5 and before section 10
    const renewal = en.slice(en.indexOf('**Renewing the token**'), en.indexOf('Other reasons a token stops working'));
    expect(renewal).toContain('6. If the restore drill container');
    expect(renewal.indexOf('5. Run the test from step 7')).toBeLessThan(renewal.indexOf('docker restart glucohost-drill'));
    const odnowienie = pl.slice(pl.indexOf('**Odnawianie tokena**'), pl.indexOf('Inne powody, dla których token'));
    expect(odnowienie).toContain('6. Jeśli wdrożono kontener drilla');
    expect(odnowienie.indexOf('5. Wykonaj test z kroku 7')).toBeLessThan(odnowienie.indexOf('docker restart glucohost-drill'));
    const drill = readFileSync(join(CONTAINER, 'DRILL.md'), 'utf8');
    const section = drill.slice(drill.search(/^## Zmiana plików z secrets\//m), drill.search(/^## Harmonogram$/m));
    expect(section.length).toBeGreaterThan(300);
    expect(section).toContain('docker restart glucohost-drill');
    expect(section).toMatch(/inode/);
    expect(section).toMatch(/pusty plik zastępczy/);
    expect(section).toContain('`10-drill.sh`');
  });

  it('adresy healthchecks: starsze nazwy healthchecks.daily.url i healthchecks.restore.url są opisane jako zapas, bez przemianowywania w secrets/', () => {
    const { en, pl } = sections(read(DOC));
    for (const part of [en, pl]) {
      expect(part).toContain('healthchecks.daily.url');
      expect(part).toContain('healthchecks.restore.url');
    }
    expect(en).toMatch(/nothing has to be renamed/);
    expect(pl).toMatch(/nic nie trzeba przemianowywać/);
    const readme = read(join(CONTAINER, 'README.md'));
    expect(readme).toMatch(/`healthchecks\.daily\.url` \(kopia\) i `healthchecks\.restore\.url` \(drill\)/);
    for (const [name, old] of [['hc.copy.url.example', 'healthchecks.daily.url'], ['hc.drill.url.example', 'healthchecks.restore.url']]) {
      const body = read(join(CONTAINER, 'secrets.example', name));
      expect(body, name).toContain(old);
      expect(body.split('\n').filter((l) => l.trim() && !l.startsWith('#')), `${name}: only comments`).toEqual([]);
    }
    expect(read(join(CONTAINER, 'DRILL.md'))).toContain('healthchecks.restore.url');
    expect(read(join(BACKEND, 'deploy/release/README.md'))).toContain('starsza nazwa `healthchecks.restore.url`');
  });

  it('README i szablon kontenera opisują limity czasu odczytów B (OFFSITE_CALL_TIMEOUT_S), pakiety tymczasowe na dysku i dwa połączenia rclone', () => {
    const readme = read(join(CONTAINER, 'README.md'));
    expect(readme).toContain('`OFFSITE_CALL_TIMEOUT_S` (domyślnie 300 s');
    expect(readme).toMatch(/klasa `timeout` \(bez zapisu na Drive/);
    expect(readme).toContain('`private/tmp`');
    expect(readme).toContain('`OFFSITE_CONNECTIONS`');
    const env = read(join(CONTAINER, 'secrets.example/offsite.env.example'));
    expect(env).toMatch(/^# OFFSITE_CALL_TIMEOUT_S=300$/m);
    expect(env).toMatch(/^# OFFSITE_CONNECTIONS=2$/m);
  });

  it('opisuje ograniczenia fazy 1 (brak Object Lock, brak testu na obcej maszynie) i uwagę RODO o koncie konsumenckim i Workspace', () => {
    const { en, pl } = sections(read(DOC));
    expect(en).toMatch(/No Object Lock/);
    expect(en).toMatch(/No restore test on a foreign machine/);
    expect(en).toMatch(/consumer Google account/);
    expect(en).toMatch(/Workspace/);
    expect(pl).toMatch(/Brak Object Lock/);
    expect(pl).toMatch(/Brak testu odtworzenia na obcej maszynie/);
    expect(pl).toMatch(/Konto konsumenckie Google/);
    expect(pl).toMatch(/Workspace/);
  });

  it('nie zawiera tokenów, sekretów klienta, identyfikatorów klienta OAuth ani adresów e-mail', () => {
    const doc = read(DOC);
    for (const [name, re] of SECRET_PATTERNS) expect(doc, name).not.toMatch(re);
  });

  it('linki między instrukcją a runbookiem prowadzą do istniejących plików', () => {
    const fromDoc = /\]\((\.\.\/ops\/backup\/RUNBOOK-ODTWARZANIE\.md)\)/.exec(read(DOC));
    expect(fromDoc?.[1]).toBeTruthy();
    expect(existsSync(resolve(dirname(DOC), fromDoc?.[1] ?? 'brak'))).toBe(true);
    const fromRunbook = /\]\((\.\.\/\.\.\/docs\/OFFSITE-GOOGLE-DRIVE\.md)\)/.exec(read(RUNBOOK));
    expect(fromRunbook?.[1]).toBeTruthy();
    expect(existsSync(resolve(dirname(RUNBOOK), fromRunbook?.[1] ?? 'brak'))).toBe(true);
  });
});

describe('szablon rclone.conf.example', () => {
  const cfg = () => {
    const out: Record<string, string> = {};
    for (const line of read(TEMPLATE).split('\n')) {
      const m = /^([a-z_]+) =(.*)$/.exec(line);
      if (m && m[1] !== undefined) out[m[1]] = (m[2] ?? '').trim();
    }
    return out;
  };

  it('ma remote gdrive typu drive, scope drive, use_trash true oraz puste client_id, client_secret i token', () => {
    const text = read(TEMPLATE);
    expect(text).toMatch(/^\[gdrive\]$/m);
    const c = cfg();
    expect(c.type).toBe('drive');
    expect(c.scope).toBe('drive');
    expect(c.use_trash).toBe('true');
    expect(c.client_id).toBe('');
    expect(c.client_secret).toBe('');
    expect(c.token).toBe('');
  });

  it('trzyma komentarze w osobnych liniach (komentarz po „=” stałby się wartością) i ostrzega przed rclone cleanup', () => {
    const text = read(TEMPLATE);
    for (const line of text.split('\n')) {
      if (/^\s*#/.test(line) || line.trim() === '' || /^\[.*\]$/.test(line)) continue;
      expect(line, 'komentarz po wartości').not.toMatch(/=.*\s[#;]/);
    }
    expect(text).toContain('Never run "rclone cleanup"');
    expect(text).toContain('backend/docs/OFFSITE-GOOGLE-DRIVE.md');
  });

  it('nie zawiera tokenów, sekretów klienta ani identyfikatorów klienta OAuth', () => {
    const text = read(TEMPLATE);
    for (const [name, re] of SECRET_PATTERNS) expect(text, name).not.toMatch(re);
  });
});

describe('kontener kopii nie niszczy kosza Drive', () => {
  const FORBIDDEN: Array<[string, RegExp]> = [
    ['rclone cleanup', /\brclone\s+cleanup\b/],
    ['use-trash=false', /use[-_]trash(\s*=\s*|\s+)false/i],
    ['RCLONE_DRIVE_USE_TRASH=false', /RCLONE_DRIVE_USE_TRASH\s*=\s*(false|0)/i],
  ];

  it('żaden plik w scripts/ ani plik compose, Dockerfile i szablon env nie wywołuje rclone cleanup ani nie wyłącza kosza', () => {
    const files = [
      ...walk(join(CONTAINER, 'scripts')),
      ...['docker-compose.yml', 'docker-compose.extra.yml', 'Dockerfile', 'backup.env.example'].map((n) => join(CONTAINER, n)).filter(existsSync),
    ];
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const text = withoutCommentLines(read(file));
      for (const [name, re] of FORBIDDEN) expect(text, `${file}: ${name}`).not.toMatch(re);
    }
  });

  it('starszy skrypt hosta (glucohost-backup.sh) też nie woła rclone cleanup', () => {
    const text = withoutCommentLines(read(join(BACKEND, 'ops/backup/glucohost-backup.sh')));
    expect(text).not.toMatch(/\brclone\s+cleanup\b/);
  });
});

describe('runbook odtwarzania (Google Drive, faza 1)', () => {
  it('ma kartę awaryjną na jedną stronę oraz sekcje: kosz Drive, ograniczenia fazy 1, próba kwartalna, faza 2', () => {
    const text = read(RUNBOOK);
    expect(text).toMatch(/^## Karta awaryjna \(jedna strona\)$/m);
    expect(text).toMatch(/^## 13\. Skasowanie w magazynie poza urządzeniem \(kosz Drive\)$/m);
    expect(text).toMatch(/^## 14\. Ograniczenia fazy 1 \(Google Drive\)$/m);
    expect(text).toMatch(/^## 15\. Kwartalna próba generalna \(ręcznie, z pomiarem czasu\)$/m);
    expect(text).toMatch(/^## 16\. Faza 2: przejście na S3 i VPS$/m);
    const start = text.search(/^## Karta awaryjna/m);
    const end = text.search(/^## 0\. /m);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const lines = text.slice(start, end).trimEnd().split('\n').length;
    expect(lines, 'karta awaryjna ma się mieścić na jednej stronie').toBeLessThanOrEqual(45);
  });

  it('opisuje skasowanie w magazynie: kosz (30 dni), przywracanie przez UI i rclone backend untrash z --dry-run, zakaz rclone cleanup', () => {
    const text = read(RUNBOOK);
    const s13 = text.slice(text.search(/^## 13\. /m), text.search(/^## 14\. /m));
    expect(s13).toMatch(/30 dni/);
    expect(s13).toMatch(/„Przywróć”/);
    expect(s13).toContain('backend untrash gdrive:glucohost-restic --dry-run');
    expect(s13).toContain('Nigdy: `rclone cleanup`');
    expect(text).toMatch(/nigdy nie uruchamiaj `rclone cleanup`/);
  });

  it('mówi wprost o ograniczeniach fazy 1: brak Object Lock, obca maszyna, hasło z menedżera, token w Testing, RODO', () => {
    const text = read(RUNBOOK);
    const s14 = text.slice(text.search(/^## 14\. /m), text.search(/^## 15\. /m));
    expect(s14).toMatch(/Brak Object Lock/);
    expect(s14).toMatch(/Brak testu odtworzenia na obcej maszynie/);
    expect(s14).toMatch(/restic\.drill\.pass/);
    expect(s14).toMatch(/password_wrong/);
    expect(s14).not.toMatch(/password_source: shared/);
    expect(s14).toMatch(/Testing/);
    expect(s14).toMatch(/umowy powierzenia/);
    expect(s14).toMatch(/healthchecks\.io/);
  });

  it('runbook: retencja Drive 30+12, alarmy miejsca 80% i 95%, restic.drill.pass wymagany (bez powrotu do restic.pass)', () => {
    const text = read(RUNBOOK);
    const s14 = text.slice(text.search(/^## 14\. /m), text.search(/^## 15\. /m));
    expect(s14).toMatch(/30 dziennych i 12 miesięcznych/);
    expect(s14).toMatch(/ok\. 13 miesięcy/);
    expect(s14).toMatch(/80%/);
    expect(s14).toMatch(/95%/);
    expect(text).toMatch(/wymagany do drilla `secrets\/restic\.drill\.pass`/);
    expect(text).not.toMatch(/opcjonalne `secrets\/restic\.drill\.pass`/);
    expect(text).not.toContain('password_source: shared');
    expect(text).not.toMatch(/drill używa `restic\.pass`/);
    expect(text).not.toMatch(/Darmowe konto ma 15 GB; wolne miejsce/);
  });

  it('runbook §13: zniknięty folder to kod repo_missing, a nowe repozytorium powstaje dopiero po świadomym allow-new-repo', () => {
    const text = read(RUNBOOK);
    const s13 = text.slice(text.search(/^## 13\. /m), text.search(/^## 14\. /m));
    expect(s13).toMatch(/`repo_missing`/);
    expect(s13).toContain('docker exec glucohost-backup /app/offsite.sh allow-new-repo');
    expect(s13).toMatch(/historia z Drive \(30 dziennych i 12 miesięcznych\) przepada/);
  });

  it('README wdrożenia: po cofnięciu kontenera kopii zerowanie nowych kluczy manifestu, uwaga o healthchecku starego kontenera i cofnięciu drilla', () => {
    const readme = read(join(BACKEND, 'deploy/release/README.md'));
    const at = readme.indexOf('**Po cofnięciu kontenera kopii');
    expect(at).toBeGreaterThan(0);
    const part = readme.slice(at, readme.indexOf('## Pułapki z wdrożenia'));
    expect(part).toContain('manifest_set "del(.components.offsite) | del(.offsite) | del(.last_restore_test)"');
    expect(part).toContain('docker exec glucohost-backup bash -c');
    expect(part).toMatch(/`wait_healthy` kodem 2/);
    expect(part).toMatch(/last_restore_test` ze statusem `error`/);
    expect(part).toMatch(/cofnij też drill/);
    expect(part).toMatch(/09-rollback\.sh/);
  });

  it('runbook §13: kontener zatrzymany w kroku 1 jest uruchamiany (docker start) PRZED docker exec ... allow-new-repo, a krok 6 nie zakłada, że jeszcze stoi', () => {
    const text = read(RUNBOOK);
    const s13 = text.slice(text.search(/^## 13\. /m), text.search(/^## 14\. /m));
    expect(s13).toContain('`docker stop glucohost-backup`');
    const step4 = s13.slice(s13.indexOf('4. Jeśli kosz opróżniono'), s13.indexOf('5. Ustal, jak do tego doszło'));
    expect(step4.length).toBeGreaterThan(300);
    const start = step4.indexOf('`docker start glucohost-backup`');
    const exec = step4.indexOf('`docker exec glucohost-backup /app/offsite.sh allow-new-repo`');
    expect(start, 'docker start w kroku 4').toBeGreaterThan(0);
    expect(exec, 'docker exec w kroku 4').toBeGreaterThan(0);
    expect(start).toBeLessThan(exec);
    expect(step4).toContain('container is not running');
    expect(step4).toMatch(/najwyżej sync znów zgłosi `repo_missing`/);
    const step6 = s13.slice(s13.indexOf('6. Kontener kopii'));
    expect(step6).toMatch(/musi działać/);
    expect(step6).toContain('`docker start glucohost-backup`');
  });

  it('próba kwartalna wymaga hasła z menedżera, nowej autoryzacji i pomiaru czasu, a Faza 2 streszcza odłożone plany', () => {
    const text = read(RUNBOOK);
    const s15 = text.slice(text.search(/^## 15\. /m), text.search(/^## 16\. /m));
    expect(s15).toMatch(/z menedżera haseł/);
    expect(s15).toMatch(/autoryzację Drive/);
    expect(s15).toMatch(/czas całkowity/);
    expect(s15).toContain('pg_row_counts.tsv');
    const s16 = text.slice(text.search(/^## 16\. /m));
    for (const word of ['S3', 'Object Lock', 'COMPLIANCE', 'OVHcloud', 'Backblaze B2', 'Hetzner', 'restic-rw', 'reports-w', 'OFFSITE_KIND=s3', 'VPS', 'art. 28 RODO']) {
      expect(s16, word).toContain(word);
    }
  });

  it('odczyty z Drive w krokach odtwarzania idą z --no-lock, a autoryzacja Drive na nowej maszynie jest opisana', () => {
    const text = read(RUNBOOK);
    expect(text.match(/\$RX -r \$REPO --no-lock restore /g)?.length ?? 0).toBeGreaterThanOrEqual(4);
    expect(text).toContain('rclone authorize "drive" "<client_id>" "<client_secret>"');
    expect(text).toContain('secrets.example/rclone.conf.example');
  });

  it('nie zawiera tokenów, sekretów klienta ani adresów e-mail', () => {
    const text = read(RUNBOOK);
    for (const [name, re] of SECRET_PATTERNS) expect(text, name).not.toMatch(re);
  });
});

describe('README: przejście z ręcznego backup-ctl', () => {
  const sectionOf = () => {
    const readme = read(join(CONTAINER, 'README.md'));
    const start = readme.indexOf('## Przejście z ręcznego eksportu backup-ctl');
    const end = readme.indexOf('## Odtworzenie');
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    return readme.slice(start, end);
  };

  it('komendy nie wypisują sekretów i są zgodne z compose', () => {
    const section = sectionOf();
    const compose = read(join(CONTAINER, 'docker-compose.yml'));
    expect(compose).toMatch(/^    image: glucohost-backup:restic-0\.19\.1$/m);
    expect(section).toContain('glucohost-backup:restic-0.19.1');
    expect(section).toContain('docker compose build');
    expect(section).toContain('docker compose up -d');
    expect(section).toContain('env_file: [.env.staging, .env.testmode]');
    expect(section).toContain("grep -c '^MAIL_FROM='");
    expect(section).toContain('test -s "$BACKUP_HOST_DIR/secrets/alert.to"');
    expect(section).not.toMatch(/\bcat\b/);
    expect(section).not.toMatch(/echo\s+\$MAIL_FROM|printenv\s+MAIL_FROM/);
    expect(section).toContain('nigdy z adresem ani kluczem');
    for (const [name, re] of SECRET_PATTERNS) expect(section, name).not.toMatch(re);
  });

  it('compose montuje stos tylko do odczytu, a bez alert.to mail nie wyjdzie', () => {
    const section = sectionOf();
    const compose = read(join(CONTAINER, 'docker-compose.yml'));
    expect(compose).toMatch(/source: \$\{STAGING_DIR:-\.\/staging\}\n\s+target: \/src\/gh\n\s+read_only: true/);
    expect(section).toContain('nie montował `.env.staging`');
    expect(section).toContain('montuje `$STAGING_DIR` tylko do odczytu jako `/src/gh`');
    expect(section).toContain('Bez pliku `secrets/alert.to` maile nie wyjdą');
    expect(section).toContain('Adres odbiorcy poda Krzysiek');
    for (const [name, re] of SECRET_PATTERNS) expect(section, name).not.toMatch(re);
  });
});
