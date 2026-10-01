# glucose-monitor-hosting

Paid Nightscout hosting service (working name: GlucoHost).

- `app/` – React 19 + TypeScript + Tailwind frontend (PL/EN/DE), see `app/README.md` and `app/DEPLOY.md`
- `backend/` – Fastify + Postgres + Stripe API and orchestrator, see `backend/README.md` and `backend/openapi.yaml`
- `UX-PLAN.md`, `HOSTING-RESEARCH.md`, `research/`, `prototype/` – planning documents

Secrets are never committed: copy `.env.example` to `.env` in each package.
