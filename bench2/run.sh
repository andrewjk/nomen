#!/usr/bin/env bash
set -euo pipefail

# Nomen against Go, Zig and Rust on the microbenchmarks from
# https://github.com/bddicken/languages (fibonacci, loops, levenshtein,
# hello-world), timed whole-process with hyperfine the way upstream's
# run-legacy.sh does.
#
# Upstream's Go and Rust programs are used as they are, fetched at a pinned
# commit (the repo has no licence file, so they are not copied in here).
# Upstream's Zig entry points use APIs the installed Zig (0.16-dev) no longer
# has, so bench2/zig/ holds replacements that import upstream's kernels;
# see README.md.
#
# Usage: bench2/run.sh [runs]    (default 10 timed runs after 2 warmups)
#
# Needs: go, zig, cargo, hyperfine, clang (Nomen's C and aarch64 links), node.

RUNS="${1:-10}"
WARMUP=2
UPSTREAM_URL="https://github.com/bddicken/languages.git"
UPSTREAM_COMMIT="48fce55eef1aab3d88cbc969ae0824d6fca31fcc"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HERE="$ROOT/bench2"
# Not $TMPDIR: macOS's daily cleanup deletes old files there and leaves the
# folders, which breaks the clone in a way a `-d .git` test doesn't see.
CACHE="${BENCH2_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/nomen_bench2}"
UP="$CACHE/languages"
BUILD="$CACHE/build"
mkdir -p "$BUILD"

for tool in go zig cargo hyperfine node clang; do
	command -v "$tool" > /dev/null || {
		echo "missing: $tool" >&2
		exit 1
	}
done

# Upstream sources, at the pinned commit.
if ! git --git-dir="$UP/.git" rev-parse -q --verify HEAD > /dev/null 2>&1; then
	rm -rf "$UP"
	git clone -q "$UPSTREAM_URL" "$UP"
fi
if [ "$(git -C "$UP" rev-parse HEAD)" != "$UPSTREAM_COMMIT" ]; then
	git -C "$UP" fetch -q origin "$UPSTREAM_COMMIT" 2> /dev/null || true
	git -C "$UP" checkout -q "$UPSTREAM_COMMIT"
fi

BENCHES=(fibonacci loops levenshtein hello-world)

# The arguments each program gets: upstream's input.txt, word-split by the
# shell. Nomen's `Init` holds at most 16 arguments, so its levenshtein reads
# the same words from the file instead (the read is inside the timed run).
args_for() {
	local b="$1"
	if [ -f "$UP/$b/input.txt" ]; then
		cat "$UP/$b/input.txt"
	fi
}
nomen_args_for() {
	local b="$1"
	if [ "$b" = levenshtein ]; then
		echo "$UP/levenshtein/input.txt"
	else
		args_for "$b"
	fi
}

echo "Building..."
"$ROOT/node_modules/.bin/esbuild" "$ROOT/bench/compile_nomen.ts" \
	--bundle --platform=node --format=esm \
	--outfile="$BUILD/compile_nomen.mjs" --log-level=error

for b in "${BENCHES[@]}"; do
	node "$BUILD/compile_nomen.mjs" "$HERE/nomen/$b.nm" "$BUILD/nomen-$b" "$ROOT/core" aarch64
	node "$BUILD/compile_nomen.mjs" "$HERE/nomen/$b.nm" "$BUILD/nomen_c-$b" "$ROOT/core" c

	# Go and Rust: upstream's compile-legacy.sh commands.
	(cd "$UP/$b" && go build -ldflags "-s -w" -o "$BUILD/go-$b" go/code.go)
	cargo build -q --manifest-path "$UP/$b/rust/Cargo.toml" --release
	cp "$UP/$b/rust/target/release/code" "$BUILD/rust-$b"

	# Zig: upstream's flags (-O ReleaseFast), our entry point beside
	# upstream's kernel (loops.zig and hello-world.zig stand alone).
	zsrc="$BUILD/zsrc-$b"
	rm -rf "$zsrc"
	mkdir -p "$zsrc"
	cp "$HERE/zig/$b.zig" "$zsrc/main.zig"
	if [ -f "$UP/$b/zig/$b.zig" ] && grep -q 'kernel.zig' "$zsrc/main.zig"; then
		cp "$UP/$b/zig/$b.zig" "$zsrc/kernel.zig"
	fi
	zig build-exe -O ReleaseFast -lc -femit-bin="$BUILD/zig-$b" "$zsrc/main.zig"
done

LANGS=(nomen nomen_c go zig rust)
label() {
	case "$1" in
		nomen) echo "Nomen/A" ;;
		nomen_c) echo "Nomen/C" ;;
		go) echo "Go" ;;
		zig) echo "Zig" ;;
		rust) echo "Rust" ;;
	esac
}

echo "Checking outputs..."
for b in "${BENCHES[@]}"; do
	for l in "${LANGS[@]}"; do
		if [ "$l" = nomen ] || [ "$l" = nomen_c ]; then
			# shellcheck disable=SC2046
			out=$("$BUILD/$l-$b" $(nomen_args_for "$b"))
		else
			# shellcheck disable=SC2046
			out=$("$BUILD/$l-$b" $(args_for "$b"))
		fi
		if ! (cd "$UP/$b" && ./check.sh "$out" > /dev/null); then
			echo "$(label "$l") $b: wrong output: $out" >&2
			exit 1
		fi
	done
done

echo "Timing ($RUNS runs, $WARMUP warmups each)..."
RESULTS="$BUILD/results.tsv"
: > "$RESULTS"
for b in "${BENCHES[@]}"; do
	for l in "${LANGS[@]}"; do
		if [ "$l" = nomen ] || [ "$l" = nomen_c ]; then
			a=$(nomen_args_for "$b")
		else
			a=$(args_for "$b")
		fi
		json="$BUILD/$l-$b.json"
		hyperfine -N --style none --output=pipe --runs "$RUNS" --warmup "$WARMUP" \
			--export-json "$json" "$BUILD/$l-$b $a" > /dev/null
		# hyperfine 1.x puts mean/stddev/min on the result; 2.x nests them
		# under summary.time_wall_clock and adds peak memory.
		python3 -I -c '
import json, sys
r = json.load(open(sys.argv[1]))["results"][0]
if "summary" in r:
    t = r["summary"]["time_wall_clock"]
    mem = r["summary"].get("memory_peak_resident", {}).get("mean", 0)
else:
    t = r
    mem = 0
print("%s\t%s\t%.2f\t%.2f\t%.2f\t%.1f" % (sys.argv[2], sys.argv[3], t["mean"] * 1000, t["stddev"] * 1000, t["min"] * 1000, mem / 1048576))
' "$json" "$b" "$l" >> "$RESULTS"
		echo "  $b / $(label "$l"): $(tail -1 "$RESULTS" | cut -f3) ms"
	done
done

# Markdown tables: mean ± stddev in ms and peak memory, each with a Compare
# column (the slower Nomen backend against each other language).
echo
python3 -I - "$RESULTS" << 'EOF'
import sys

# Markdown tables padded to aligned columns, so they read in a terminal and
# paste into a README unchanged (the first column left-aligned, the numbers
# right-aligned, as the formatter lays them out).
def table(header, rows):
    widths = [max(len(r[i]) for r in [header] + rows) for i in range(len(header))]
    def line(cells):
        out = [cells[0].ljust(widths[0])] + [c.rjust(w) for c, w in zip(cells[1:], widths[1:])]
        return "| " + " | ".join(out) + " |"
    print(line(header))
    print("| " + " | ".join(["-" * widths[0]] + ["-" * (w - 1) + ":" for w in widths[1:]]) + " |")
    for r in rows:
        print(line(r))

rows = {}
for line in open(sys.argv[1]):
    b, l, mean, sd, mn, mem = line.rstrip("\n").split("\t")
    rows.setdefault(b, {})[l] = (float(mean), float(sd), float(mem))
langs = ["nomen", "nomen_c", "go", "zig", "rust"]
names = ["Nomen/A", "Nomen/C", "Go", "Zig", "Rust"]

# Compare column, as in bench/benchmark.sh: the SLOWER Nomen backend's figure
# as a ratio of each competitor's, competitors slowest first ("vs-slowest
# vs-middle vs-fastest"). Above 1.0 Nomen is behind that competitor, below
# 1.0 ahead.
def compare(nomen, others):
    others = sorted((v for v in others if v > 0), reverse=True)
    if nomen <= 0 or not others:
        return "-"
    return " ".join("%.1f" % (nomen / v) for v in others)

print("Wall time, mean ± stddev in ms:")
print()
body = []
for b, r in rows.items():
    cells = ["%.1f ± %.1f" % r[l][:2] for l in langs]
    nomen = max(r["nomen"][0], r["nomen_c"][0])
    body.append([b] + cells + [compare(nomen, [r[l][0] for l in ("go", "zig", "rust")])])
table(["Benchmark"] + names + ["Compare"], body)
if any(v[2] for r in rows.values() for v in r.values()):
    print()
    print("Peak resident memory, MB:")
    print()
    body = []
    for b, r in rows.items():
        nomen = max(r["nomen"][2], r["nomen_c"][2])
        others = [r[l][2] for l in ("go", "zig", "rust")]
        body.append([b] + ["%.1f" % r[l][2] for l in langs] + [compare(nomen, others)])
    table(["Benchmark"] + names + ["Compare"], body)
EOF
