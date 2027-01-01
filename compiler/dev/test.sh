#!/bin/bash
# test.sh [options of `nomen test`]: every test: the language's (compiler/test), and those of the tree-sitter grammar and the site.
# With options, only the language's: -f NAME for the files and tests with that in their names.
cd "$(dirname "$0")/.." || exit 1
[ -x build/nomen ] || ./build.sh || exit 1
if [ $# = 0 ]; then (cd .. && node_modules/.bin/vp test run) > build/vitest.txt 2>&1 & fi
build/nomen test --in test "$@"; bad=$?
if [ $# = 0 ]; then
	wait $!; others=$?
	if [ $others = 0 ]; then grep "Tests " build/vitest.txt; else cat build/vitest.txt; bad=1; fi
fi
# (Two tests write files that are in the repository.)
git checkout -q -- test/logger_json.log test/logger_lines.log 2> /dev/null
exit $bad
