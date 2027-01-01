#!/bin/bash
# Writes the programs in the current compiler's tests in build/recorded: see record/vitest.config.ts.
cd "$(dirname "$0")/../../.." || exit 1
lock=$(git rev-parse --git-common-dir)/nomen-full-test.lock
until mkdir "$lock" 2>/dev/null; do sleep 5; done
trap 'rmdir "$lock"' EXIT
mkdir -p compiler/fast/build/recorded
find compiler/fast/build/recorded -name '*.jsonl' -delete
npx vp test run --config compiler/fast/dev/record/vitest.config.ts "$@" > compiler/fast/build/record.log 2>&1
grep -E "Test Files|Tests |Duration" compiler/fast/build/record.log
