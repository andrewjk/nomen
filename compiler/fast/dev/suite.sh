#!/bin/bash
# suite.sh [filter]: see suite.py
ulimit -s 65520; exec python3 "$(dirname "$0")/suite.py" "$@"
