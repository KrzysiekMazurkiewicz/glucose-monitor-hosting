# glucose-monitor-hosting

Paid Nightscout hosting service: GlucareHub (https://glucarehub.com/), formerly "GlucoHost". Technical identifiers (package and container names such as `glucohost-backend`, the `glucohost_id` field of Nightscout entries) keep the old spelling on purpose.

- `app/` – React 19 + TypeScript + Tailwind frontend (PL/EN/DE), see `app/README.md` and `app/DEPLOY.md`
- `backend/` – Fastify + Postgres + Stripe API and orchestrator, see `backend/README.md` and `backend/openapi.yaml`
- `UX-PLAN.md`, `HOSTING-RESEARCH.md`, `research/`, `prototype/` – planning documents

Secrets are never committed: copy `.env.example` to `.env` in each package.

## Układ katalogów

```
app/          frontend (React + Vite), testy: vitest, e2e: Playwright
backend/      API Fastify + orchestrator, testy: vitest (embedded-postgres)
qa/contract/  testy kontraktowe front ↔ backend (run.sh)
smoke/        launcher (fake'i + embedded-postgres) i smoke przeglądarkowy (poza CI)
research/, prototype/, *.md  dokumenty planistyczne
.github/workflows/ci.yml  CI
```

## CI lokalnie

Wymagania: Linux x64, Node 24+, bash, uruchamianie jako zwykły użytkownik (nie root), wolne porty 3000/3001/54777.

```bash
# app
(cd app && npm ci && npx tsc -b --noEmit && npm run lint && npx vitest run)
# backend
(cd backend && npm ci && npm run typecheck && npm run build && npm test)
# kontrakt (potrzebuje npm ci w backend/, smoke/ i qa/contract/)
(cd smoke && npm ci) && (cd qa/contract && npm ci)
qa/contract/run.sh        # oczekiwane: "== 288/288 przypadków"
```

Zrzuty ekranu (`app/screens/`, `app/przeglad-app.png`) są generowane lokalnie (`npm run shots` w `app/`) i nie są śledzone w git.
