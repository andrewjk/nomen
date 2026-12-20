#!/usr/bin/env bash
# Nomen against Go, Zig and Rust. See benchmark.ts, or --help.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
exec "$ROOT/node_modules/.bin/tsx" "$ROOT/bench/benchmark.ts" "$@"
