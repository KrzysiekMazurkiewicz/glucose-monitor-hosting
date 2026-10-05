#!/bin/zsh
# Runs the whole front vitest suite twice with identical flags: (1) ICU + adapter, (2) original i18n/index.ts. TZ=UTC because alerts.test.tsx assumes UTC.
cd "$1/app" || exit 2
LOGS="$1/../spike-i18n/logs"
export TZ=UTC
echo "ICU+adapter run" > $LOGS/A3-suite-icu.log
npx vitest run --maxWorkers=4 --testTimeout=60000 >> $LOGS/A3-suite-icu.log 2>&1; echo "exit=$?" >> $LOGS/A3-suite-icu.log
cp src/i18n/index.ts spike/index.ts.static-icu
cp spike/index.ts.orig src/i18n/index.ts
echo "baseline run" > $LOGS/A3-suite-base.log
npx vitest run --maxWorkers=4 --testTimeout=60000 >> $LOGS/A3-suite-base.log 2>&1; echo "exit=$?" >> $LOGS/A3-suite-base.log
cp spike/index.ts.static-icu src/i18n/index.ts
echo done > $LOGS/A3-suite-done.flag
