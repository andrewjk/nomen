#!/bin/bash
# package.sh: what npm gets, as a folder (build/npm) and as the file it is sent in. Nothing is sent.
cd "$(dirname "$0")/.." || exit 1
dev/release.sh || exit 1
for system in macos-arm64 macos-x64 linux-arm64 linux-x64; do
	[ -x build/release/nomen-$system ] || { echo "there is no compiler for $system"; exit 1; }
done
# (Into a new folder each time: what the last one had isn't always in this one.)
to=build/npm/$(date +%Y%m%d-%H%M%S); mkdir -p $to/bin
cp npm/package.json $to/ && cp npm/bin/nomen build/release/nomen-{macos-arm64,macos-x64,linux-arm64,linux-x64} $to/bin/ &&
	cp -R build/target $to/target && cp ../../NOMEN_AGENTS.md ../../cli/{README,LICENSE,CHANGELOG}.md $to/ || exit 1
(cd $to && npm pack --silent --ignore-scripts) && ls -la $to/*.tgz | awk '{print int($5 / 1024) " KB: " $9}'
