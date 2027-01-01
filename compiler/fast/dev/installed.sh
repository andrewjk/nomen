#!/bin/bash
# installed.sh FILE: install the package that package.sh made into an empty folder, and use it there as a new user would. There is
# no C compiler to be found. (On Linux: dev/installed.sh FILE linux, in the virtual machine.)
file=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
if [ "$2" = linux ]; then
	limactl shell --workdir / nomen-linux sh -c 'd=$(mktemp -d); cd $d; cat > nomen.tgz; echo $d' < "$file" > /tmp/nomen_installed.$$ || exit 1
	d=$(cat /tmp/nomen_installed.$$); rm -f /tmp/nomen_installed.$$
	limactl shell --workdir / nomen-linux sh -c "cd $d && cat > installed.sh && bash installed.sh $d/nomen.tgz" < "$0"
	exit
fi
d=$(mktemp -d); cd $d || exit 1
mkdir -p home tools && export HOME=$d/home
if command -v npm > /dev/null; then
	npm install --silent --no-audit --no-fund --offline --prefix $d/app "$file" || exit 1
	nomen=$d/app/node_modules/.bin/nomen
else
	# (What npm does.)
	mkdir -p app/node_modules/.bin && tar xzf "$file" -C app/node_modules && mv app/node_modules/package app/node_modules/nomen-lang
	ln -s ../nomen-lang/bin/nomen app/node_modules/.bin/nomen; nomen=$d/app/node_modules/.bin/nomen
fi
# (Everything that is in the usual folders, but for what compiles C.)
for tool in /usr/bin/* /bin/* /usr/sbin/sysctl; do
	case ${tool##*/} in *clang* | cc | gcc* | c99 | c89 | ld | as | zig) ;; *) ln -sf $tool tools/ ;; esac
done
node=$(command -v node) && ln -sf "$node" tools/node
export PATH=$d/tools
bad=0
step() {
	local wanted=$1; shift
	if said=$("$@" 2>&1) && [[ $said == *"$wanted"* ]]; then echo "ok   ${*#"$nomen"}"; else echo "BAD  $*: $said"; bad=1; fi
}
step "$d/app" $nomen lib-path
step "" $nomen init hello; cd hello || exit 1
step "AGENTS.md" ls
step "2 + 2 is 4" $nomen run
step "1 passed" $nomen test
step "Checked" $nomen check
step "Built" $nomen build --release
step "Hello world, 2 + 2 is 4" build/main
step "" $nomen format
step "" $nomen docs --in src/main.nm
printf '#if META.arch == "js" {\n\tpub func there = () {}\n} else {\n\t/** Here. **/\n\tpub func here = () {}\n}\n' > picked.nm
step "" $nomen docs --in picked.nm --out made
step "here" cat made/picked.md
rm -r picked.nm made
step "function" $nomen run --trace
step "Hello" $nomen run --audit
[ -z "$node" ] || step "Hello" $nomen run --arch js
step "clang" sh -c "$nomen run --arch c; true"
cd ..; [ $bad = 0 ] && echo "all good in $d"
