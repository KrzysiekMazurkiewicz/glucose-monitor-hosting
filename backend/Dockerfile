# Jeden obraz, dwa entrypointy (api / orchestrator). Budowanie: docker build -t glucohost-backend .
FROM node:20-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY scripts ./scripts
RUN npx tsc -p tsconfig.build.json

FROM node:20-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
# openssl (szyfrowanie backupów); mongodb-database-tools dodaj tylko w obrazie orchestratora (patrz docs/ORCHESTRATOR.md)
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
# MIGRATIONS_DIR = dist/migrations (src/db.ts: ../migrations względem dist/src) – nie /app/migrations
COPY migrations ./dist/migrations
# Schemat manifestu backupów hosta (Ajv czyta openapi.yaml w runtime).
COPY openapi.yaml ./openapi.yaml
USER node
CMD ["node", "dist/src/api/main.js"]
