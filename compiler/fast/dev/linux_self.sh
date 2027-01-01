#!/bin/bash
# linux_self.sh: the compiler made for Linux, run there (see linux.py): it has to make itself for both systems as this one does
cd "$(dirname "$0")/../build" || exit 1; ulimit -s 65520
S=$(mktemp -d "${TMPDIR:-/tmp}/lself.XXXX"); mkdir -p "$S/b" "$S/demo"
for to in linux macos; do ./nomenf own ../src/main.nm --$to --release --names -o "$S/$to" > /dev/null 2>&1 || exit 1; done
cp -R target "$S/b/target"; cp -RL own "$S/b/own"; cp "$S/linux" "$S/b/nomenf"; cp -R ../src "$S/src"
printf 'import System\n\npub func main = () {\n\tConsole.write_line("it runs programs")\n}\n' > "$S/demo/main.nm"
tar --no-xattrs --no-mac-metadata -C "$S" -cf - b src demo | limactl shell --workdir / nomen-linux sh -c 'D=$(mktemp -d); cd $D; tar xf -; cd b
for to in linux macos; do ./nomenf own ../src/main.nm --$to --release --names -o $to --times | sed -n "s/^read/$to: read/p"; done; sha256sum linux macos; cd ..; b/nomenf run --in demo/main.nm'
(cd "$S" && shasum -a 256 linux macos)
