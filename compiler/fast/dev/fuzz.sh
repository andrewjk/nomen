#!/bin/bash
# fuzz.sh [--minutes N] [--seed N] [--units N]: random functions that guard an index and read; those that nomenf accepts are run on arguments chosen to break them
cd "$(dirname "$0")/../../.." && npx tsx compiler/fast/dev/fuzz.ts "$@"
