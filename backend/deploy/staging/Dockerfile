# Backend GlucoHost – obraz STAGINGOWY (multi-stage, bez dev deps, użytkownik nie-root).
# Kontekst budowania = katalog backend/ (docker compose robi to sam: context: ../..).
#   docker build -f deploy/staging/Dockerfile -t glucohost-backend:staging .
# Obraz bazowy przypięty tagiem i digestem indeksu multi-arch (zweryfikowany w rejestrze Docker Hub 2026-10-01).
ARG NODE_IMAGE=node:20.19.6-bookworm-slim@sha256:b342de02eb4a57cd6986290a69833d20818508db8078dba0197a024193410aee

# ---- 1) deps: tylko zależności produkcyjne -------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# ---- 2) build: pełne zależności + kompilacja TypeScript -------------------------------------------------------------
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY scripts ./scripts
RUN npm run build

# ---- 3) runtime -----------------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps  --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
# MIGRATIONS_DIR = dist/migrations (src/db.ts: ../migrations względem dist/src) – NIE /app/migrations
COPY --chown=node:node migrations ./dist/migrations
# Schemat manifestu backupów hosta (Ajv czyta openapi.yaml w runtime).
COPY --chown=node:node openapi.yaml ./openapi.yaml
COPY --chown=node:node package.json ./
USER node
EXPOSE 3000
# Healthcheck definiuje docker-compose.yml (GET /healthz); tu tylko domyślne polecenie.
CMD ["node", "dist/src/api/main.js"]
