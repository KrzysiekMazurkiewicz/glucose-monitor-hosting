#!/bin/zsh
# Simulates backend/Dockerfile (build stage + runtime stage) with one-off `docker run --rm` containers (no docker build, no image tags).
# Same steps as the Dockerfile: build stage = npm ci + tsc -p tsconfig.build.json; runtime stage = npm ci --omit=dev + COPY dist.
SP="$1"; WT="$SP/wt-spike-i18n/backend"; D="$SP/spike-i18n/dockersim"; L="$SP/spike-i18n/logs"
rm -rf "$D"; mkdir -p "$D/build" "$D/run"
cp "$WT/package.json" "$WT/package-lock.json" "$WT/tsconfig.json" "$WT/tsconfig.build.json" "$D/build/"
cp -R "$WT/src" "$WT/scripts" "$D/build/"
echo "== build stage (npm ci + tsc)" > $L/B3-dockersim.log
docker run --rm --name ghspike-build -v "$D/build:/app" -w /app node:24-bookworm-slim sh -c 'npm ci --no-audit --no-fund 2>&1 | tail -3 && npx tsc -p tsconfig.build.json && echo TSC_OK && ls dist/src/i18n dist/src/i18n/catalog' >> $L/B3-dockersim.log 2>&1
echo "build exit=$?" >> $L/B3-dockersim.log
cp "$WT/package.json" "$WT/package-lock.json" "$D/run/"
echo "== runtime stage (npm ci --omit=dev, COPY dist)" >> $L/B3-dockersim.log
docker run --rm --name ghspike-runtime -v "$D/run:/app" -w /app node:24-bookworm-slim sh -c 'npm ci --omit=dev --no-audit --no-fund 2>&1 | tail -3; ls node_modules | wc -l; ls node_modules/intl-messageformat >/dev/null && echo "intl-messageformat present in prod deps"' >> $L/B3-dockersim.log 2>&1
echo "runtime npm exit=$?" >> $L/B3-dockersim.log
cp -R "$D/build/dist" "$D/run/dist"
docker run --rm --name ghspike-run -u node -v "$D/run:/app:ro" -w /app node:24-bookworm-slim node -e "
import('./dist/src/i18n/messages.js').then((m) => {
  console.log('node', process.version, 'as', process.getuid(), '- production-style tree: dist + npm ci --omit=dev, NODE_ENV unset');
  console.log(m.msg({ tag: 'pl-PL', lang: 'pl', region: 'PL' }, 'common.days', { count: 22 }), '|', m.msg({ tag: 'uk-UA', lang: 'uk' }, 'common.days', { count: 21 }));
  console.log('missing-arg fallback:', m.msg({ tag: 'pl-PL', lang: 'pl' }, 'alert.escalated.body', { minutes: 7, next: 'Basia' }, { onError: () => {} }));
}).catch((e) => { console.error('FAILED', e); process.exit(1); });
" >> $L/B3-dockersim.log 2>&1
echo "run exit=$?" >> $L/B3-dockersim.log
echo done >> $L/B3-dockersim.log
