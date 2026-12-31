#!/bin/bash
# dev.sh: rebuild the compiler and the library it compiles against, for a quick try.
cd "$(dirname "$0")" && ./build.sh && node library.mjs ../../core build/target
