#!/bin/bash
# package.sh: put the compiler for each system and its library into npm/, which is the package, and make the file that is sent.
# Nothing is sent: `npm run bump:publish` does that.
cd "$(dirname "$0")/.." || exit 1
dev/release.sh || exit 1
rm -rf npm/target npm/bin/nomen-*
for system in macos-arm64 macos-x64 linux-arm64 linux-x64; do
	cp build/release/nomen-$system npm/bin/ || { echo "there is no compiler for $system"; exit 1; }
done
cp -R build/target npm/target && cp ../NOMEN_AGENTS.md npm/ || exit 1
mkdir -p build/npm && rm -f build/npm/*.tgz
(cd npm && npm pack --silent --ignore-scripts --pack-destination ../build/npm) && ls -la build/npm/*.tgz | awk '{print int($5 / 1024) " KB: " $9}'
