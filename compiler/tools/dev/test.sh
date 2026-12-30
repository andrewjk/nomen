#!/bin/bash
# test.sh <test files…>: run them inside the lock that every worktree shares (AGENTS.md); log in test.log.
. "$(dirname "$0")/env.sh"
L=$(git rev-parse --git-common-dir)/nomen-full-test.lock
until mkdir "$L" 2>/dev/null; do sleep 5; done; trap 'rmdir "$L"' EXIT; trap 'exit 143' TERM INT
nice npm test -- "$@" > "$W/test.log" 2>&1; grep -E "FAIL|Test Files|Tests |rror:" "$W/test.log" | sort -u | head -40
