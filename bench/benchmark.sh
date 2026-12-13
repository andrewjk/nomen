#!/usr/bin/env bash
set -euo pipefail

# Each benchmark has hardcoded per-benchmark sizes: "small" and "large"
# (defined below in the BENCHES array). Sizes are tuned so the slowest language
# (Nomen) lands in a measurable range (~50ms-5s); they roughly follow the
# Programming-Language-Benchmarks conventions where the workload allows.
# Benchmarks whose small/large args are identical run once (single-size table);
# the rest are measured at both sizes.

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BENCH_DIR="$ROOT/bench"
ESBUILD="$ROOT/node_modules/.bin/esbuild"
GO_BUILD="$BENCH_DIR/go/build"
RUST_DIR="$BENCH_DIR/rust"
CARGO="cargo"
TMPDIR="${TMPDIR:-/tmp}/nomen_bench_$$"
GO_CACHE="$TMPDIR/go-build"
mkdir -p "$TMPDIR" "$GO_BUILD"
export GOCACHE="$GO_CACHE"

trap 'rm -rf "$TMPDIR"' EXIT

# Warm up the Nomen compiler the same way the Rust dependency tree and Go's
# build cache are warmed above (untimed): the compiler is bundled ONCE into a
# self-contained ESM file, so each timed compile runs a prebuilt artifact
# instead of re-transpiling the compiler's ~140k lines of TypeScript per
# benchmark. This mirrors what the competitors measure — `go build` and
# `cargo` are themselves prebuilt native toolchains; Nomen's equivalent is
# its packed/bundled compiler, not a from-source transpile on every run.
NOMEN_RUNNER="$TMPDIR/compile_nomen.mjs"
"$ESBUILD" "$BENCH_DIR/compile_nomen.ts" \
	--bundle --platform=node --format=esm \
	--outfile="$NOMEN_RUNNER" --log-level=error

to_ms() {
	local t="$1"
	local min=$(echo "$t" | sed 's/m.*//')
	local sec=$(echo "$t" | sed 's/.*m//' | sed 's/s$//')
	echo "$min * 60000 + $sec * 1000" | bc | cut -d. -f1
}

# "Nomen compare" column: Nomen's time as a ratio of each competitor's time,
# competitors sorted slowest-first, space-separated: "vs-slowest vs-middle
# vs-fastest". A value >1.0 means Nomen is slower than that competitor, <1.0
# means faster. "-" when there are no competitor times or it would divide by
# zero.
nomen_compare() {
	local nomen_num="$1"; shift
	local times=("$@")
	if [ -z "$nomen_num" ] || [ "${#times[@]}" -eq 0 ]; then
		echo "-"
		return 0
	fi
	local sorted
	sorted=($(printf '%s\n' "${times[@]}" | sort -rn))
	local out="" sep="" v
	for v in "${sorted[@]}"; do
		[ "$v" -le 0 ] && continue
		out="$out$sep$(awk -v e="$nomen_num" -v t="$v" 'BEGIN { printf "%.1f", e/t }')"
		sep=" "
	done
	if [ -z "$out" ]; then echo "-"; else echo "$out"; fi
}

# Peak resident memory of one run of a command, in MB with one decimal ("-"
# when it can't be read). macOS `/usr/bin/time -l` reports bytes; GNU
# `/usr/bin/time -v` reports kilobytes. The report goes to a file (-o) so the
# program's own stderr can't mix into it. Leading VAR=value words are passed
# through `env` so per-language settings (GOMAXPROCS, RAYON_NUM_THREADS)
# apply to the measured run as they do to the timed ones.
MEM_REPORT="$TMPDIR/mem_report.txt"
if /usr/bin/time -l -o /dev/null true > /dev/null 2>&1; then
	TIME_MEM_FLAG="-l"
else
	TIME_MEM_FLAG="-v"
fi
peak_mb() {
	rm -f "$MEM_REPORT"
	# A failed run (or a missing `time`) reads as unknown, not as the memory
	# of whatever failed.
	if ! /usr/bin/time "$TIME_MEM_FLAG" -o "$MEM_REPORT" env "$@" > /dev/null 2>&1 \
		|| [ ! -s "$MEM_REPORT" ]; then
		echo "-"
		return 0
	fi
	awk '
		/maximum resident set size/ { printf "%.1f", $1 / 1048576; found = 1; exit }
		/Maximum resident set size \(kbytes\)/ { printf "%.1f", $NF / 1024; found = 1; exit }
		END { if (!found) printf "-" }
	' "$MEM_REPORT"
}

# Peak-memory rows collected while a run table prints, shown as their own
# table right after it (see print_mem_table).
MEM_ROWS=()

print_mem_table() {
	[ "${#MEM_ROWS[@]}" -eq 0 ] && return 0
	echo "Peak resident memory, MB:"
	echo ""
	printf "| %-22s | %7s | %7s | %7s | %7s | %7s |\n" "Benchmark" "Nomen/A" "Nomen/C" "Go" "Zig" "Rust"
	printf "| %-22s | %7s | %7s | %7s | %7s | %7s |\n" "----------------------" "------:" "------:" "------:" "------:" "------:"
	local row
	for row in "${MEM_ROWS[@]}"; do
		echo "$row"
	done
	echo ""
	MEM_ROWS=()
}

# ── Benchmark definitions ────────────────────────────────────────────────────
# Format: name|small_args|large_args|zig_src|rust_src
# `$BENCH_DIR` in args expands now (at array-definition time).
# NOTE: knucleotide/regex-redux only have one input file each, so small==large.
# json-serde runs in two variants: the DOM row (generic tree parse + serialize:
# Nomen JsonTree, Go/Zig map/Value, Rust serde_json::Value) and the typed row
# (decode into structs: Nomen json_decode_into/json_encode, Go struct tags,
# Zig parseFromSlice(T), Rust serde derive).
#
# Sizing rule: every tier's WORKLOAD should dominate process startup (~2ms for
# every language here) and land Nomen/aarch64 inside ~20ms-5s. Tiers sized
# below that mostly measure startup and per-op noise, not the data structure
# or algorithm under test (lru's old 200k tier was 4-14ms of compute over a
# 2ms startup — useless for comparing maps). Fixed-input benches
# (knucleotide/regex-redux) are exempt — their inputs can't scale.

# Concurrent (-mt) rows: every other row is single-threaded in every language
# (Go under GOMAXPROCS=1, Rust under RAYON_NUM_THREADS=1, and no program spawns
# threads of its own). A -mt row instead runs on all $NCPU cores: Go with
# GOMAXPROCS=$NCPU, Rust with RAYON_NUM_THREADS=$NCPU, Zig with one
# std.Thread per core (or per task), and Nomen with a worker pool of $NCPU
# (Task.set_pool_size). Each language splits the work into the same chunks: 720
# permutation ranges (fannkuch-redux), one task per depth (binarytrees), 64 row
# bands (mandelbrot), 128-row bands per matrix-vector product with a join after
# each (spectral-norm). Only benchmarks where fanning out pays off get a -mt row.
NCPU=$(sysctl -n hw.ncpu 2>/dev/null || nproc 2>/dev/null || echo 4)

BENCHES=(
	"pidigits|1000|4000|pidigits1.zig|pidigits1.rs"
	"helloworld|0|0|helloworld1.zig|helloworld1.rs"
	"fannkuch-redux|10|11|fannkuch-redux1.zig|fannkuch-redux1.rs"
	"binarytrees|15|18|binarytrees1.zig|binarytrees5.rs"
	"merkletrees|15|17|merkletrees1.zig|merkletrees1.rs"
	"nsieve|10|12|nsieve1.zig|nsieve1.rs"
	"lru|100 1000000|1000 20000000|lru1.zig|lru1.rs"
	"knucleotide|$BENCH_DIR/knucleotide_input.txt|$BENCH_DIR/knucleotide_input.txt|knucleotide1.zig|knucleotide8.rs"
	"json-serde|$BENCH_DIR/sample.json 1000|$BENCH_DIR/sample.json 25000|json-serde1.zig|json-serde1.rs"
	"json-serde-typed|$BENCH_DIR/sample.json 1000|$BENCH_DIR/sample.json 25000|json-serde-typed1.zig|json-serde-typed1.rs"
	"regex-redux|$BENCH_DIR/25000_in|$BENCH_DIR/25000_in|regex-redux1.zig|regex-redux6.rs"
	"nbody|500000|5000000|nbody1.zig|nbody1.rs"
	"spectral-norm|500|1500|spectral-norm1.zig|spectral-norm1.rs"
	"mandelbrot|1000|2000|mandelbrot1.zig|mandelbrot8.rs"
	"edigits|20000|50000|edigits1.zig|edigits1.rs"
	# Concurrent variants: the same algorithm as the row without -mt, fanned
	# out over every core (see "Concurrent (-mt) rows" below). The trailing
	# $NCPU is Nomen's worker-pool size; the other languages ignore it.
	"fannkuch-redux-mt|10 $NCPU|11 $NCPU|fannkuch-redux-mt.zig|fannkuch-redux-mt.rs"
	"binarytrees-mt|18 $NCPU|19 $NCPU|binarytrees-mt.zig|binarytrees-mt.rs"
	"mandelbrot-mt|4000 $NCPU|16000 $NCPU|mandelbrot-mt.zig|mandelbrot-mt.rs"
	"spectral-norm-mt|4000 $NCPU|8000 $NCPU|spectral-norm-mt.zig|spectral-norm-mt.rs"
)

# Split benchmarks by whether the small and large args differ. Benches with
# identical args (single input) are measured once and shown in their own table
# first; the rest are measured at both sizes.
SINGLE_BENCHES=()
DUAL_BENCHES=()
for _entry in "${BENCHES[@]}"; do
	IFS='|' read -r _b _small _large _z _r <<< "$_entry"
	if [ "$_small" = "$_large" ]; then
		SINGLE_BENCHES+=("$_entry")
	else
		DUAL_BENCHES+=("$_entry")
	fi
done
unset _entry _b _small _large _z _r

# ── Compile all ──────────────────────────────────────────────────────────────

# Warm up the Rust dependency tree (untimed) so per-benchmark Rust compile
# times reflect compiling each benchmark's own code, not its dependencies.
( cd "$RUST_DIR" && $CARGO build --release --quiet 2>/dev/null ) || true

# Warm up Go's build cache (untimed) so per-benchmark Go compile times reflect
# compiling each benchmark's own code, not the standard library — mirroring the
# Rust warm-up above. Uses the per-run GOCACHE exported above, so results don't
# depend on whatever happens to be in the user's persistent cache.
for _entry in "${BENCHES[@]}"; do
	IFS='|' read -r _bench _small _large _z _r <<< "$_entry"
	if [ -f "$BENCH_DIR/go/$_bench.go" ]; then
		go build -o /dev/null "$BENCH_DIR/go/$_bench.go" 2>/dev/null || true
	fi
done
unset _entry _bench _small _large _z _r

echo "### Compile times"
echo ""

printf "| %-22s | %7s | %7s | %7s | %7s | %7s | %11s |\n" "Benchmark" "Nomen/A" "Nomen/C" "Go" "Zig" "Rust" "Compare"
printf "| %-22s | %7s | %7s | %7s | %7s | %7s | %11s |\n" "----------------------" "------:" "------:" "------:" "------:" "------:" "----------:"

for entry in "${BENCHES[@]}"; do
	IFS='|' read -r bench small_args large_args zig_src rust_src <<< "$entry"
	nomen_ms="-" nomen_c_ms="-" go_ms="-" zig_ms="-" rust_ms="-"
	nomen_num="" nomen_c_num="" go_num="" zig_num="" rust_num=""

	# Nomen compile (aarch64 backend) — the prebundled compiler (see the
	# warm-up note at the top of this script).
	if [ -f "$BENCH_DIR/nomen/$bench.nm" ]; then
		cp "$BENCH_DIR/nomen/package.jsonc" "$TMPDIR/package.jsonc" 2>/dev/null || true
		if raw=$( { time node "$NOMEN_RUNNER" "$BENCH_DIR/nomen/$bench.nm" "$TMPDIR/nomen_${bench}" "$ROOT/core" aarch64 2>/dev/null; } 2>&1 | grep real | sed 's/real[[:space:]]*//' | sed 's/[[:space:]]*$//'); then
			nomen_num=$(to_ms "$raw"); nomen_ms="${nomen_num}ms"
		else
			nomen_ms="FAIL"
		fi
	else
		nomen_ms="SKIP"
	fi

	# Nomen compile (C backend)
	if [ -f "$BENCH_DIR/nomen/$bench.nm" ]; then
		if raw=$( { time node "$NOMEN_RUNNER" "$BENCH_DIR/nomen/$bench.nm" "$TMPDIR/nomen_c_${bench}" "$ROOT/core" c 2>/dev/null; } 2>&1 | grep real | sed 's/real[[:space:]]*//' | sed 's/[[:space:]]*$//'); then
			nomen_c_num=$(to_ms "$raw"); nomen_c_ms="${nomen_c_num}ms"
		else
			nomen_c_ms="FAIL"
		fi
	else
		nomen_c_ms="SKIP"
	fi

	# Go compile
	# GOCACHE was warmed untimed above. Appending a unique comment to a copy
	# of the source forces the benchmark's own package to recompile (Go's
	# cache is content-addressed, so the mtime-based `touch` used for Rust
	# won't invalidate it). The measured time is thus the benchmark's own
	# code compiled against cached std-lib dependencies, matching the Rust
	# treatment.
	if [ -f "$BENCH_DIR/go/$bench.go" ]; then
		cp "$BENCH_DIR/go/$bench.go" "$TMPDIR/go_src_$bench.go"
		echo "// bench-build $TMPDIR" >> "$TMPDIR/go_src_$bench.go"
		if raw=$( { time go build -o "$GO_BUILD/$bench" "$TMPDIR/go_src_$bench.go" 2>/dev/null; } 2>&1 | grep real | sed 's/real[[:space:]]*//' | sed 's/[[:space:]]*$//'); then
			go_num=$(to_ms "$raw"); go_ms="${go_num}ms"
		else
			go_ms="FAIL"
		fi
	else
		go_ms="SKIP"
	fi

	# Zig compile
	zig_file="$BENCH_DIR/zig/src/$zig_src"
	if [ -n "$zig_src" ] && [ -f "$zig_file" ]; then
		if raw=$( { time zig build-exe -O ReleaseFast -femit-bin="$TMPDIR/zig_${bench}" "$zig_file" -lc 2>/dev/null; } 2>&1 | grep real | sed 's/real[[:space:]]*//' | sed 's/[[:space:]]*$//'); then
			zig_num=$(to_ms "$raw"); zig_ms="${zig_num}ms"
		else
			zig_ms="FAIL"
		fi
	else
		zig_ms="SKIP"
	fi

	# Rust compile (force a rebuild of this benchmark so the time is meaningful;
	# shared dependencies stay cached from the warm-up above)
	if [ -n "$rust_src" ] && [ -f "$RUST_DIR/$rust_src" ]; then
		touch "$RUST_DIR/$rust_src"
		if raw=$( { time ( cd "$RUST_DIR" && $CARGO build --release --bin "$bench" --quiet 2>/dev/null ); } 2>&1 | grep real | sed 's/real[[:space:]]*//' | sed 's/[[:space:]]*$//'); then
			rust_num=$(to_ms "$raw"); rust_ms="${rust_num}ms"
		else
			rust_ms="FAIL"
		fi
	else
		rust_ms="SKIP"
	fi

	nums=()
	[ -n "$go_num" ] && nums+=("$go_num")
	[ -n "$zig_num" ] && nums+=("$zig_num")
	[ -n "$rust_num" ] && nums+=("$rust_num")
	compare=$(nomen_compare "$nomen_num" "${nums[@]}")
	printf "| %-22s | %7s | %7s | %7s | %7s | %7s | %11s |\n" "$bench" "$nomen_ms" "$nomen_c_ms" "$go_ms" "$zig_ms" "$rust_ms" "$compare"
done

echo ""

# ── Run all ──────────────────────────────────────────────────────────────────

print_run_header() {
	printf "| %-22s | %7s | %7s | %7s | %7s | %7s | %11s |\n" "Benchmark" "Nomen/A" "Nomen/C" "Go" "Zig" "Rust" "Compare"
	printf "| %-22s | %7s | %7s | %7s | %7s | %7s | %11s |\n" "----------------------" "------:" "------:" "------:" "------:" "------:" "----------:"
}

# Run one benchmark row: best-of-3 per language, then the "Nomen compare"
# spread column. `$bn` is intentionally unquoted when invoking binaries so
# multi-token arg strings (e.g. "100 50000") word-split as expected.
print_run_row() {
	local bench="$1"
	local bn="$2"
	local nomen_ms="-" nomen_c_ms="-" go_ms="-" zig_ms="-" rust_ms="-"
	local nomen_num="" nomen_c_num="" go_num="" zig_num="" rust_num=""
	local bin_nomen="$TMPDIR/nomen_${bench}"
	local bin_nomen_c="$TMPDIR/nomen_c_${bench}"
	local bin_go="$GO_BUILD/$bench"
	local bin_zig="$TMPDIR/zig_${bench}"
	local bin_rust="$RUST_DIR/target/release/$bench"
	local t1 t2 t3 r1 r2 r3
	local threads=1
	case "$bench" in *-mt) threads=$NCPU ;; esac

	# Nomen run (aarch64 backend)
	if [ -x "$bin_nomen" ]; then
		{ "$bin_nomen" $bn > /dev/null 2>&1; } 2>/dev/null || true
		t1=$( { time "$bin_nomen" $bn > /dev/null 2>&1; } 2>&1 | grep real | sed 's/real[[:space:]]*//' | sed 's/[[:space:]]*$//' ) 2>/dev/null || true
		t2=$( { time "$bin_nomen" $bn > /dev/null 2>&1; } 2>&1 | grep real | sed 's/real[[:space:]]*//' | sed 's/[[:space:]]*$//' ) 2>/dev/null || true
		t3=$( { time "$bin_nomen" $bn > /dev/null 2>&1; } 2>&1 | grep real | sed 's/real[[:space:]]*//' | sed 's/[[:space:]]*$//' ) 2>/dev/null || true
		if [ -n "$t1" ] && [ -n "$t2" ] && [ -n "$t3" ]; then
			r1=$(to_ms "$t1") r2=$(to_ms "$t2") r3=$(to_ms "$t3")
			nomen_num=$r1
			[ "$r2" -lt "$nomen_num" ] && nomen_num=$r2
			[ "$r3" -lt "$nomen_num" ] && nomen_num=$r3
			nomen_ms="${nomen_num}ms"
		else
			nomen_ms="FAIL"
		fi
	else
		nomen_ms="FAIL"
	fi

	# Nomen run (C backend)
	if [ -x "$bin_nomen_c" ]; then
		{ "$bin_nomen_c" $bn > /dev/null 2>&1; } 2>/dev/null || true
		t1=$( { time "$bin_nomen_c" $bn > /dev/null 2>&1; } 2>&1 | grep real | sed 's/real[[:space:]]*//' | sed 's/[[:space:]]*$//' ) 2>/dev/null || true
		t2=$( { time "$bin_nomen_c" $bn > /dev/null 2>&1; } 2>&1 | grep real | sed 's/real[[:space:]]*//' | sed 's/[[:space:]]*$//' ) 2>/dev/null || true
		t3=$( { time "$bin_nomen_c" $bn > /dev/null 2>&1; } 2>&1 | grep real | sed 's/real[[:space:]]*//' | sed 's/[[:space:]]*$//' ) 2>/dev/null || true
		if [ -n "$t1" ] && [ -n "$t2" ] && [ -n "$t3" ]; then
			r1=$(to_ms "$t1") r2=$(to_ms "$t2") r3=$(to_ms "$t3")
			nomen_c_num=$r1
			[ "$r2" -lt "$nomen_c_num" ] && nomen_c_num=$r2
			[ "$r3" -lt "$nomen_c_num" ] && nomen_c_num=$r3
			nomen_c_ms="${nomen_c_num}ms"
		else
			nomen_c_ms="FAIL"
		fi
	else
		nomen_c_ms="FAIL"
	fi

	# Go run
	# Single-threaded rows run under GOMAXPROCS=1 (the programs spawn no
	# goroutines of their own, so this only pins the runtime); -mt rows
	# get every core.
	if [ -x "$bin_go" ]; then
		GOMAXPROCS=$threads "$bin_go" $bn > /dev/null 2>&1 || true
		t1=$( { time GOMAXPROCS=$threads "$bin_go" $bn > /dev/null 2>&1; } 2>&1 | grep real | sed 's/real[[:space:]]*//' | sed 's/[[:space:]]*$//' ) || true
		t2=$( { time GOMAXPROCS=$threads "$bin_go" $bn > /dev/null 2>&1; } 2>&1 | grep real | sed 's/real[[:space:]]*//' | sed 's/[[:space:]]*$//' ) || true
		t3=$( { time GOMAXPROCS=$threads "$bin_go" $bn > /dev/null 2>&1; } 2>&1 | grep real | sed 's/real[[:space:]]*//' | sed 's/[[:space:]]*$//' ) || true
		if [ -n "$t1" ] && [ -n "$t2" ] && [ -n "$t3" ]; then
			r1=$(to_ms "$t1") r2=$(to_ms "$t2") r3=$(to_ms "$t3")
			go_num=$r1
			[ "$r2" -lt "$go_num" ] && go_num=$r2
			[ "$r3" -lt "$go_num" ] && go_num=$r3
			go_ms="${go_num}ms"
		else
			go_ms="FAIL"
		fi
	else
		go_ms="FAIL"
	fi

	# Zig run
	if [ -x "$bin_zig" ]; then
		"$bin_zig" $bn > /dev/null 2>&1 || true
		t1=$( { time "$bin_zig" $bn > /dev/null 2>&1; } 2>&1 | grep real | sed 's/real[[:space:]]*//' | sed 's/[[:space:]]*$//' ) || true
		t2=$( { time "$bin_zig" $bn > /dev/null 2>&1; } 2>&1 | grep real | sed 's/real[[:space:]]*//' | sed 's/[[:space:]]*$//' ) || true
		t3=$( { time "$bin_zig" $bn > /dev/null 2>&1; } 2>&1 | grep real | sed 's/real[[:space:]]*//' | sed 's/[[:space:]]*$//' ) || true
		if [ -n "$t1" ] && [ -n "$t2" ] && [ -n "$t3" ]; then
			r1=$(to_ms "$t1") r2=$(to_ms "$t2") r3=$(to_ms "$t3")
			zig_num=$r1
			[ "$r2" -lt "$zig_num" ] && zig_num=$r2
			[ "$r3" -lt "$zig_num" ] && zig_num=$r3
			zig_ms="${zig_num}ms"
		else
			zig_ms="FAIL"
		fi
	else
		zig_ms="FAIL"
	fi

	# Rust run
	# RAYON_NUM_THREADS=1 keeps rayon-based benchmarks (regex-redux
	# uses rayon::join) single-threaded, matching the GOMAXPROCS=1
	# treatment for Go; -mt rows get every core.
	if [ -x "$bin_rust" ]; then
		RAYON_NUM_THREADS=$threads "$bin_rust" $bn > /dev/null 2>&1 || true
		t1=$( { time RAYON_NUM_THREADS=$threads "$bin_rust" $bn > /dev/null 2>&1; } 2>&1 | grep real | sed 's/real[[:space:]]*//' | sed 's/[[:space:]]*$//' ) || true
		t2=$( { time RAYON_NUM_THREADS=$threads "$bin_rust" $bn > /dev/null 2>&1; } 2>&1 | grep real | sed 's/real[[:space:]]*//' | sed 's/[[:space:]]*$//' ) || true
		t3=$( { time RAYON_NUM_THREADS=$threads "$bin_rust" $bn > /dev/null 2>&1; } 2>&1 | grep real | sed 's/real[[:space:]]*//' | sed 's/[[:space:]]*$//' ) || true
		if [ -n "$t1" ] && [ -n "$t2" ] && [ -n "$t3" ]; then
			r1=$(to_ms "$t1") r2=$(to_ms "$t2") r3=$(to_ms "$t3")
			rust_num=$r1
			[ "$r2" -lt "$rust_num" ] && rust_num=$r2
			[ "$r3" -lt "$rust_num" ] && rust_num=$r3
			rust_ms="${rust_num}ms"
		else
			rust_ms="FAIL"
		fi
	else
		rust_ms="FAIL"
	fi

	local nums=()
	[ -n "$go_num" ] && nums+=("$go_num")
	[ -n "$zig_num" ] && nums+=("$zig_num")
	[ -n "$rust_num" ] && nums+=("$rust_num")
	local compare
	compare=$(nomen_compare "$nomen_num" "${nums[@]}")
	printf "| %-22s | %7s | %7s | %7s | %7s | %7s | %11s |\n" "$bench" "$nomen_ms" "$nomen_c_ms" "$go_ms" "$zig_ms" "$rust_ms" "$compare"

	# One more run per language, measured for peak resident memory (untimed).
	local m_nomen="-" m_nomen_c="-" m_go="-" m_zig="-" m_rust="-"
	[ -x "$bin_nomen" ] && m_nomen=$(peak_mb "$bin_nomen" $bn)
	[ -x "$bin_nomen_c" ] && m_nomen_c=$(peak_mb "$bin_nomen_c" $bn)
	[ -x "$bin_go" ] && m_go=$(peak_mb GOMAXPROCS=$threads "$bin_go" $bn)
	[ -x "$bin_zig" ] && m_zig=$(peak_mb "$bin_zig" $bn)
	[ -x "$bin_rust" ] && m_rust=$(peak_mb RAYON_NUM_THREADS=$threads "$bin_rust" $bn)
	MEM_ROWS+=("$(printf "| %-22s | %7s | %7s | %7s | %7s | %7s |" "$bench" "$m_nomen" "$m_nomen_c" "$m_go" "$m_zig" "$m_rust")")
}

# Single-size benchmarks (small == large) get their own table, shown first.
if [ "${#SINGLE_BENCHES[@]}" -gt 0 ]; then
	echo "### Run times (single-size)"
	echo ""
	print_run_header
	for entry in "${SINGLE_BENCHES[@]}"; do
		IFS='|' read -r bench small_args large_args zig_src rust_src <<< "$entry"
		print_run_row "$bench" "$small_args"
	done
	echo ""
	print_mem_table
fi

# Remaining benchmarks measured at both sizes.
for which in small large; do
	echo "### Run times ($which)"
	echo ""
	print_run_header
	for entry in "${DUAL_BENCHES[@]}"; do
		IFS='|' read -r bench small_args large_args zig_src rust_src <<< "$entry"
		if [ "$which" = small ]; then bn="$small_args"; else bn="$large_args"; fi
		print_run_row "$bench" "$bn"
	done
	echo ""
	print_mem_table
done
