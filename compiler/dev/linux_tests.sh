#!/bin/bash
# linux_tests.sh [x64] [-f NAME]: the tests (test/), by the compiler for Linux in the Lima machine `nomen-linux`, which has to be running
# (limactl start nomen-linux --tty=false; stop it after). What they say goes in build/linux_tests.txt. With x64 the machine needs Rosetta,
# and a C compiler for it in NOMEN_CC.
cd "$(dirname "$0")/.." || exit 1
system=linux-arm64; [ "$1" = x64 ] && { system=linux-x64; shift; }
dev/release.sh $system > /dev/null || exit 1
S=$(mktemp -d "${TMPDIR:-/tmp}/ltests.XXXX"); trap 'rm -rf "$S"' EXIT
mkdir -p "$S/compiler/build"; cp build/release/nomen-$system "$S/compiler/build/nomen"; cp -R build/target "$S/compiler/build/target"; cp ../NOMEN_AGENTS.md "$S/compiler/build/"
tar --exclude build --no-xattrs --no-mac-metadata -cf - test src library docs ../core ../demos ../bench 2> /dev/null > "$S/tests.tar"
tar --no-xattrs --no-mac-metadata -C "$S" -cf - . | limactl shell --workdir / nomen-linux sh -c "D=\$(mktemp -d); cd \$D; tar xf -; cd compiler; tar xf ../tests.tar
${NOMEN_CC:+export NOMEN_CC='$NOMEN_CC';} build/nomen test --in test $* < /dev/null; cd /; rm -rf \$D" > build/linux_tests.txt 2>&1
python3 dev/linux_said.py $*
