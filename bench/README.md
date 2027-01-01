# Nomen Benchmark Suite

Nomen (Nomen/A makes the arm64 program itself, Nomen/C goes through C and
`clang -O3`) against Blood, Go, Zig and Rust: compile time, run time and peak memory.

```bash
bench/benchmark.sh                        # every benchmark, 5 timed runs each
bench/benchmark.sh lru                    # one of them
bench/benchmark.sh json                   # every name containing "json"
bench/benchmark.sh --runs 3 --no-compile  # a quick pass
bench/benchmark.sh --check                # build and compare outputs, no timing
bench/benchmark.sh --list                 # the names
```

It needs the compiler (`npm run build`), `go` 1.27, `zig` 0.17, `cargo`, `clang`, `hyperfine` and `node`, and
[Blood](https://github.com/anomalyco/blood) 0.0.27 at
`~/.cache/nomen_bench/blood-0.0.27/blood` or `$BLOOD`. To install Blood there on
an Apple silicon Mac (a 145 MB download, 248 MB unpacked) without changing
`PATH`:

```bash
cd "$(mktemp -d)"
curl -fLO https://github.com/anomalyco/blood/releases/download/v0.0.27/blood-0.0.27-macos-arm64.tar.gz
curl -fLO https://github.com/anomalyco/blood/releases/download/v0.0.27/SHA256SUMS.txt
shasum -a 256 --ignore-missing -c SHA256SUMS.txt &&
  mkdir -p ~/.cache/nomen_bench/blood-0.0.27 &&
  tar -xzf blood-0.0.27-macos-arm64.tar.gz -C ~/.cache/nomen_bench/blood-0.0.27
```

The tables go to stdout as Markdown, filled in as each program is built and timed; failures
go to stderr after the table they belong to.

A program that doesn't build, prints the wrong thing or fails while being
timed gets a `FAIL` cell and a reason on stderr; the rest still run, and the
exit status is 1.

The other scripts here: `ab.sh` times Nomen alone, for comparing compiler
changes, and `leakcheck.sh` looks for leaks. `compiler/dev/bench.sh` checks
that the programs print the same however they are compiled.

## The benchmarks

Each has a version in `nomen/`, `blood/`, `go/`, `zig/src/` and `rust/`; the sizes are in `benchmark.ts`.

| Benchmark        | What it does                                                             |
| ---------------- | ------------------------------------------------------------------------ |
| pidigits         | BigInt digit computation                                                 |
| helloworld       | Trivial startup test                                                     |
| fannkuch-redux   | Permutation/flip counting (Mazurov algorithm in every language)          |
| binarytrees      | Recursive tree allocation, one heap node each                            |
| merkletrees      | Merkle tree hash computation, one heap node each                         |
| nsieve           | Sieve of Eratosthenes, one flag byte per number (same in every language) |
| lru              | LRU cache: a Map from key to node plus the library LinkedList            |
| knucleotide      | DNA k-mer frequency counting: a hash map per k over 2-bit packed keys    |
| json-serde       | GeoJSON parse + serialize via generic JSON values (untyped/DOM row)      |
| json-serde-typed | GeoJSON decode into structs + encode (typed row)                         |
| regex-redux      | FASTA sequence regex counting and substitution                           |
| nbody            | Planet orbits: float arithmetic over five structs                        |
| spectral-norm    | Matrix-vector products over float arrays                                 |
| mandelbrot       | Escape-time image, eight pixels at a time                                |
| edigits          | BigInt digits of e by binary splitting                                   |
| components       | Connected components of a sparse graph: indirect int loads and stores    |
| circuit-checked  | Simulates a 16-bit multiplier made of NAND gates, 64 cases at a time     |
| particles        | Particle step over four parallel float lists (a struct of arrays)        |
| wordcount        | Splits a text into words, lower-cases and counts them in a hash map      |
| carts            | A small map and set per shopping cart: add, remove, look up and total    |
| orders           | CSV sales report: split lines, parse fields, group by customer, sort     |
| fibonacci        | Naive recursion: the sum of fib(0..40)                                   |
| loops            | A 10k × 100k nested loop with a `%`, adding into an int32 array          |
| levenshtein      | Two-row Wagner-Fischer over every ordered pair of 88 words               |

Most are adapted from
[Programming Language Benchmarks](https://github.com/hanabi1224/Programming-Language-Benchmarks).
Its **fasta**, **coro-prime-sieve**, **secp256k1** and **http-server** have no
Nomen version.

> **Note (public APIs):** the benchmarks are ordinary programs, so they can't
> call System's `internal` members (such as Buffer's typed
> `load_float`/`store_int`). They use `Array` or Buffer's public
> `alloc`/`load`/`set`.

> **Note (json-serde):** the benchmark runs in two rows over the same
> `bench/sample.json` — the **untyped/DOM** row (Nomen `Json.parse` into a
> `JsonTree` + `Json.stringify`; Go `map[string]interface{}`; Zig
> `std.json.Value`; Rust `serde_json::Value`) and the **typed** row (Nomen
> `json_decode_into`/`json_encode`; Go struct tags; Zig
> `parseFromSlice(GeoData)`; Rust serde derive). The Nomen versions print the
> serialized length as a verifiable checksum, and so do the Go/Zig/Rust
> versions: every language parses and serializes once, then parses and
> serializes n more times, dropping each document, and prints the summed
> lengths. Rust's lengths differ by a character or two, because `serde_json` parses two of the
> sample's numbers to a neighbouring float. In the DOM row every
> language reads each number's value and writes the document back from those
> values, and builds a new document on every pass: Nomen parses into a new
> `JsonTree` each time, as the references build a new map or `Value`. (Objects
> differ in shape: Nomen keeps an object's keys as a list, where Go, Rust and
> Zig build a hash map or B-tree.)

## Same work in every language

The rule is equivalent algorithms, in idiomatic code:

- **The same everywhere:** the algorithm, the arithmetic in the hot loop, and
  what is computed and printed.
- **A result, not a rule:** how often each version allocates. If the same loop
  allocates twice as much in one language, that is a gap to look into.
- **Free to differ:** what the language and its standard library bring, such as
  the hash map, big integers, JSON parser, memory management and bounds checks,
  and whatever the compiler vectorizes or fuses by itself.
- **Not allowed:** explicit SIMD, hand-unrolled loops or any other trick in one
  language only. A change that speeds up one version goes into all of them, or
  none.

Every row without `-mt` is single-threaded in every language: no program
spawns threads, Go runs under `GOMAXPROCS=1`, Rust under
`RAYON_NUM_THREADS=1` and Blood under `BLOOD_THREADS=1`. What each row runs:

- **fannkuch-redux**: Oleg Mazurov's chunked algorithm, run as a single chunk
  over all n! permutations.
- **nsieve**: one flag per number, every i from 2, crossing off from 2·i.
- **pidigits**: the n1/n2/d spigot (Go's "#2" formulation is gone).
- **knucleotide**: a hash map of every k-mer for each k (Nomen `Map<int, int>` with
  `Map.add`);
  Go counts on one goroutine.
- **lru**: a hash map from key to list node and a doubly linked list. Zig's
  `std.HashMap` deletes by leaving a marker in the slot, and this benchmark
  evicts on almost every step, so at a normal load the markers fill the
  table: at 25% or more it runs for minutes. It is set to a 5% maximum load
  (a table of about 32,768 slots for 1,000 entries). It used to be `1.0`,
  meant as 100% but read as 1%, which ran faster but held a 131,072-slot
  table (3.4 MB peak, against 2.2 MB now). Nomen's `Map`, Go's map and Rust's
  `hashbrown` run at their default loads.
- **json-serde / json-serde-typed**: see the note above. Every version parses
  floats exactly. That is the default in Go, Zig and Nomen; Rust's `serde_json`
  is approximate unless its `float_roundtrip` feature is on, so it is.
- **spectral-norm**: one running total per row, `u[j]` divided by the matrix
  term, which is worked out in full for every element.
- **nbody**: `mass * mag` once per body in a pair, bodies stored inline.
- **circuit-checked**: 2,816 gates, each naming its three wires by number, sorted by
  level and run 100,000 times. The last 64 products are checked against ordinary
  multiplication. Every language keeps its bounds checks here, so this is the one
  row that builds Zig with `ReleaseSafe`. See [How it measures](#how-it-measures).
- **mandelbrot**: eight pixels at a time in plain arrays, ten blocks of five
  iterations, with an escape check between blocks.

The Blood versions were written for this suite; its own repository
([blood-benchmarks](https://github.com/anomalyco/blood-benchmarks)) has only
five of these programs, with other algorithms and sizes, which
`nomen-blood` runs. Blood traps on integer overflow in release builds. Go, Zig's
`ReleaseFast`, Rust's `--release` and Nomen don't.

These rows still differ in ways that affect how they read:

- **pidigits**, **edigits**, **regex-redux**, **json-serde** and
  **json-serde-typed** mostly compare libraries. Nomen's `BigInt` has
  hand-written aarch64 kernels, Rust uses `num-bigint` for one row and `ibig`
  for the other, and Zig's regex engine is a vendored one. In json-serde-typed
  Nomen reads each point into a growable list, the others into two floats
  stored inline. Rust and Zig keep the names as slices of the input. Blood
  derives its JSON code, which has no support for fixed arrays, so its points
  are lists too. In json-serde its `Value` keeps a number as text, so the
  program parses and prints each number itself.
- **lru** and **merkletrees**: node layouts differ. Nomen, Rust and
  Blood link lru's entries by index; Zig uses pointers, and Go boxes its values.

## Concurrent (-mt) benchmarks

Where fanning out across cores gives a large speed-up, a second row with an
`-mt` suffix runs the same algorithm on every core (`$NCPU` from
`sysctl hw.ncpu`):

- Go runs with `GOMAXPROCS=$NCPU`.
- Rust runs with `RAYON_NUM_THREADS=$NCPU`.
- Blood runs with `BLOOD_THREADS=$NCPU`, on its library's task pool.
- Zig spawns one `std.Thread` per core or per task.
- Nomen uses `Thread(...).start()` tasks on a `Task.set_pool_size($NCPU)`
  pool; the worker count is the program's second argument.

Each language splits the work into the same chunks:

| Benchmark         | Chunks                                                            | Output                 |
| ----------------- | ----------------------------------------------------------------- | ---------------------- |
| fannkuch-redux-mt | 720 even-sized permutation ranges                                 | same as fannkuch-redux |
| binarytrees-mt    | one task per depth                                                | same as binarytrees    |
| mandelbrot-mt     | 64 row bands                                                      | same as mandelbrot     |
| spectral-norm-mt  | 128-row bands, joined after each of the 40 matrix-vector products | same as spectral-norm  |

spectral-norm-mt is the one row that joins often (40 times per run), so it
also measures the cost of starting and joining tasks. Each Nomen task returns
its band as its result, which the main thread copies back. Zig starts its
threads again for each product instead of keeping a pool.

mandelbrot prints the MD5 of its image. System and Blood's library have no MD5,
so those versions carry their own, where the others call a library. In
mandelbrot-mt each Nomen task returns its rows as a string, which the main thread joins into
one image, so it uses more memory than the others, which fill one shared buffer.
Every version hashes the image once all of it is done. The Go versions round
three products explicitly, because Go's arm64 compiler otherwise fuses them into
the next addition or subtraction and a few pixels change.

There is no `-mt` row for knucleotide or regex-redux (runs of 3–17 ms) or for
nbody (5 bodies, inherently sequential).

## fibonacci, loops and levenshtein

These come from [bddicken/languages](https://github.com/bddicken/languages).
It has no licence file, so its code is fetched at a pinned commit (48fce55),
not copied in here. The fetch happens the first time one of these rows runs,
into `~/.cache/nomen_bench` (override with `BENCH_CACHE`).

- **Go and Rust**: upstream's programs and build commands, unchanged
  (`go build -ldflags "-s -w"`; `cargo build --release`, whose profile is
  `opt-level = 3`, LTO, one codegen unit, `panic = "abort"`).
- **Zig**: upstream's kernels (`fibonacci.zig`, `levenshtein.zig`) with the
  entry points in `zig/src/`, because upstream's `code.zig` files use
  `std.process.argsAlloc`, `std.io` and `std.crypto.random`, which
  Zig 0.17 no longer has. `loops1.zig` carries upstream's
  loops kernel line for line, with the one random number from libc's
  `arc4random_uniform`.
- **Blood**: ports of upstream's algorithms, on `u32` like its Rust and Zig.
- **Nomen**: ports of upstream's algorithms, except that costs are `int`
  (64-bit). Upstream's Rust and Zig use `u32` and Go uses `int`.

## How it measures

**Output.** Before anything is timed, every program runs once and its output is
checked. The languages must agree after differences in formatting are dropped,
with these exceptions (`groups` in `benchmark.ts`):

- json-serde and json-serde-typed leave Rust out (see the note above).
- fibonacci, loops and levenshtein use upstream's `check.sh`. loops prints a
  random number, so that one is a range check.

**Run time.** hyperfine times whole processes, startup included, without a
shell: 5 runs after 2 warmups (`--runs`, `--warmup`), shown as the mean
(`--stddev` adds ± standard deviation).

**Peak memory.** The mean peak resident memory of the same runs, from
hyperfine 2. With an older hyperfine, which doesn't report it, each program
runs once more under `/usr/bin/time`.

**Compile time.** One build of each benchmark, from source to linked binary.
What the benchmarks share is prepared first, untimed: every compiler is
already built, Rust's dependencies are compiled, and Go's standard library is cached. Zig
uses a build cache private to the run, and Blood a new store with its object
cache off.

**Compare** is the slower Nomen figure divided by each other
language's, slowest language first: above 1.0 Nomen is behind it, below 1.0
ahead of it.

**Zig's particles row is unstable.** Builds of the same source, with identical
machine code, run at either about 0.2 s or about 0.6 s, and each binary keeps
its speed. The cause isn't known, so don't read that cell as a real
difference.

**wordcount and orders are written the way each language would.** Every version
reads its lines, fields and words in place, through iterators where the language
has them, and sorts with its own library. Rust, Go and Zig also use those views
as their maps' keys. Nomen's and Blood's maps own their keys, so those two copy
each name the first time they see it.

**Blood's binarytrees lead depends on empty nodes.** Blood's compiler recognizes
a 16-byte node that owns exactly two child pointers, which is this benchmark's
node. It keeps freed ones on a list of its own and frees whole trees with a
special destructor. With one integer added to each node, at depth 16, Blood's CPU
time goes from 0.25 s to 0.70 s, and Rust's from 0.64 s to 0.66 s. Read that row
as a result for bare two-pointer nodes, not for trees that hold data.

**circuit-checked shows what bounds checks cost.** It was chosen for that: the wire
numbers are data, so no optimizer can tell that they are in range. In Nomen they
have a type that says so (`type Wire = int32: self >= 0 && self < max_wires`). Each is
checked once, when the circuit is built, and with a plain `int32` the program doesn't
compile. The others check every access, or trust it. The results below have them all
checking, which for Zig means `ReleaseSafe`; every other row uses `ReleaseFast`.
Rust, Zig and Go can match Nomen/C by giving the checks up. Median ms of 10
interleaved runs:

|                                     | Checked | Unchecked |
| ----------------------------------- | ------: | --------: |
| Rust (`get_unchecked`)              |     214 |       131 |
| Zig (`ReleaseSafe` / `ReleaseFast`) |     214 |       130 |
| Go (`-gcflags=-B`)                  |     196 |       137 |
| Blood                               |     214 |         - |
| Nomen/C, proved                     |       - |       135 |
| Nomen/A, proved                     |       - |       186 |

`ReleaseSafe` also checks for overflow, as Blood does, but the inner loop has no
arithmetic that can overflow. Nomen/A has no checks either; the rest of its loop is
longer than it needs to be. The gap is unusually large because a gate does little
else: in Rust, checks cost under about 10% in trial versions of a mesh, a bytecode
interpreter and pair forces. A Nomen gate takes 24 bytes against 12, so a circuit
too big for the L1 cache (24 bits) loses part of the lead.

**Rust's pidigits row measures a slow `num-bigint` release.** With 0.4.6 the same
program takes about 316 ms; with 0.4.8 or 0.5.1, which divide differently, it
takes about 1100 ms. The table uses the latest, 0.5.1.

## Results

These are for 0.19, and have to be measured again for 0.20, whose compiler is another one.

Apple M2 (16 GB), macOS 27.2, 2026-12-31, 5 runs after 2 warmups. Toolchains:
Blood 0.0.27, go 1.27.5, rustc 1.101.0, zig 0.17.1, Apple clang 21.0.0,
hyperfine 2.0.0. Each row was timed on its own, with the machine otherwise quiet.
The circuit-checked row was added on 2027-01-01, with a newer Nomen.

### Compile times (ms)

| Benchmark         | Nomen/A | Nomen/C | Blood |  Go |  Zig | Rust |          Compare |
| ----------------- | ------: | ------: | ----: | --: | ---: | ---: | ---------------: |
| pidigits          |    3024 |    1269 |   897 | 128 | 5466 | 2783 | 0.6 1.1 3.4 23.6 |
| helloworld        |     731 |     533 |   357 | 115 | 4859 | 1721 |  0.2 0.4 2.0 6.4 |
| fannkuch-redux    |    1190 |     708 |   679 | 139 | 5772 | 2574 |  0.2 0.5 1.8 8.6 |
| binarytrees       |    1017 |     640 |   508 | 126 | 5402 | 1890 |  0.2 0.5 2.0 8.1 |
| merkletrees       |    1116 |     647 |   624 | 128 | 5643 | 2555 |  0.2 0.4 1.8 8.7 |
| nsieve            |     964 |     638 |   630 | 129 | 5561 | 2415 |  0.2 0.4 1.5 7.5 |
| lru               |    2281 |    1132 |   697 | 132 | 5748 | 2755 | 0.4 0.8 3.3 17.2 |
| knucleotide       |    2615 |    1447 |   851 | 133 | 6067 | 2787 | 0.4 0.9 3.1 19.7 |
| json-serde        |    3427 |    1582 |  1145 | 148 | 7525 | 3165 | 0.5 1.1 3.0 23.2 |
| json-serde-typed  |    5030 |    2382 |  1028 | 150 | 6682 | 3694 | 0.8 1.4 4.9 33.6 |
| regex-redux       |    5419 |    2599 |  2835 | 136 | 6306 | 7071 | 0.8 0.9 1.9 39.7 |
| nbody             |    1683 |     882 |   643 | 130 | 5604 | 2613 | 0.3 0.6 2.6 13.0 |
| spectral-norm     |    1363 |     792 |   404 | 126 | 5384 | 1963 | 0.3 0.7 3.4 10.8 |
| mandelbrot        |    1776 |     961 |   435 | 139 | 5292 | 1984 | 0.3 0.9 4.1 12.8 |
| edigits           |    3582 |    1523 |   589 | 135 | 5698 | 2339 | 0.6 1.5 6.1 26.6 |
| components        |    1127 |     691 |   410 | 123 | 5298 | 1879 |  0.2 0.6 2.8 9.2 |
| circuit-checked   |    1677 |     955 |   678 | 123 | 6500 | 2519 | 0.3 0.7 2.5 13.7 |
| particles         |    1351 |     804 |   406 | 125 | 5308 | 1882 | 0.3 0.7 3.3 10.8 |
| wordcount         |    2285 |    1205 |   529 | 140 | 5959 | 2158 | 0.4 1.1 4.3 16.3 |
| carts             |    2179 |    1174 |   435 | 126 | 5395 | 2033 | 0.4 1.1 5.0 17.3 |
| orders            |    2960 |    1353 |   711 | 136 | 6063 | 2620 | 0.5 1.1 4.2 21.7 |
| fibonacci         |     885 |     586 |   601 | 105 | 5426 | 2436 |  0.2 0.4 1.5 8.4 |
| loops             |    1114 |     652 |   634 | 109 | 5428 | 2824 | 0.2 0.4 1.8 10.2 |
| levenshtein       |    1026 |     637 |   600 | 114 | 5528 | 2474 |  0.2 0.4 1.7 9.0 |
| fannkuch-redux-mt |    1835 |     969 |   877 | 137 | 5540 | 2883 | 0.3 0.6 2.1 13.4 |
| binarytrees-mt    |    1683 |     905 |   787 | 133 | 5430 | 2320 | 0.3 0.7 2.1 12.6 |
| mandelbrot-mt     |    2438 |    1294 |   949 | 139 | 5671 | 2926 | 0.4 0.8 2.6 17.5 |
| spectral-norm-mt  |    2251 |    1050 |   800 | 131 | 5661 | 2936 | 0.4 0.8 2.8 17.2 |

### Run times (ms, mean ± stddev)

| Benchmark         |       Nomen/A |      Nomen/C |        Blood |            Go |           Zig |          Rust |         Compare |
| ----------------- | ------------: | -----------: | -----------: | ------------: | ------------: | ------------: | --------------: |
| pidigits          |    86.8 ± 0.9 |   97.7 ± 0.3 |  160.9 ± 0.3 |   177.1 ± 1.7 |   350.2 ± 1.3 | 1093.8 ± 22.6 | 0.1 0.3 0.6 0.6 |
| helloworld        |     1.4 ± 0.1 |    1.3 ± 0.0 |    1.5 ± 0.0 |     2.0 ± 0.0 |     1.8 ± 0.1 |     1.6 ± 0.0 | 0.7 0.8 0.9 0.9 |
| fannkuch-redux    |  1270.6 ± 1.3 | 1263.1 ± 5.2 | 1300.3 ± 0.4 |  1317.0 ± 3.3 | 1353.3 ± 17.1 |  1284.3 ± 3.1 | 0.9 1.0 1.0 1.0 |
| binarytrees       | 1399.5 ± 12.3 | 1336.1 ± 2.9 |  668.1 ± 1.3 | 1549.4 ± 11.8 |  1353.0 ± 2.4 | 1371.7 ± 24.3 | 0.9 1.0 1.0 2.1 |
| merkletrees       |   653.0 ± 3.9 |  666.0 ± 3.4 |  732.5 ± 3.8 |  1262.8 ± 4.6 |   658.9 ± 3.1 |  665.9 ± 11.9 | 0.5 0.9 1.0 1.0 |
| nsieve            |   309.0 ± 7.4 |  309.4 ± 7.2 |  318.5 ± 8.0 |   331.4 ± 5.5 |   332.7 ± 5.1 |   334.3 ± 9.7 | 0.9 0.9 0.9 1.0 |
| lru               |  541.4 ± 60.3 |  405.2 ± 8.3 |  625.0 ± 6.2 | 1779.0 ± 12.2 |   686.4 ± 1.0 |  793.3 ± 25.6 | 0.3 0.7 0.8 0.9 |
| knucleotide       |     6.4 ± 0.1 |    5.6 ± 0.1 |    8.7 ± 0.0 |    11.6 ± 0.1 |     5.4 ± 0.0 |     5.1 ± 0.1 | 0.6 0.7 1.2 1.3 |
| json-serde        |    64.1 ± 0.1 |   57.4 ± 0.2 |   72.1 ± 0.9 |   300.2 ± 2.5 |   115.8 ± 0.4 |    82.2 ± 0.2 | 0.2 0.6 0.8 0.9 |
| json-serde-typed  |    73.9 ± 1.1 |   64.2 ± 0.6 |   56.9 ± 0.3 |   165.1 ± 1.0 |    81.5 ± 1.0 |    56.6 ± 0.4 | 0.4 0.9 1.3 1.3 |
| regex-redux       |     2.2 ± 0.1 |    2.0 ± 0.0 |    2.5 ± 0.0 |    15.0 ± 0.1 |    18.1 ± 0.3 |     3.1 ± 0.0 | 0.1 0.1 0.7 0.9 |
| nbody             |   150.8 ± 1.2 |  131.6 ± 1.5 |  198.7 ± 1.6 |   189.4 ± 0.9 |   187.4 ± 0.6 |   150.6 ± 0.8 | 0.8 0.8 0.8 1.0 |
| spectral-norm     |    82.1 ± 1.3 |   84.8 ± 0.9 |   85.1 ± 0.5 |    84.8 ± 0.8 |    84.2 ± 0.3 |    83.8 ± 0.5 | 1.0 1.0 1.0 1.0 |
| mandelbrot        |    51.6 ± 0.2 |   47.4 ± 0.2 |   48.2 ± 0.8 |   117.1 ± 2.0 |    57.0 ± 0.6 |    50.8 ± 0.1 | 0.4 0.9 1.0 1.1 |
| edigits           |    11.1 ± 0.2 |   10.7 ± 0.1 |   32.7 ± 0.5 |     9.6 ± 0.1 |    82.6 ± 0.7 |    11.4 ± 0.2 | 0.1 0.3 1.0 1.2 |
| components        |   163.3 ± 1.1 |  158.3 ± 0.7 |  166.5 ± 3.1 |   224.5 ± 6.1 |   140.0 ± 1.2 |   166.6 ± 1.7 | 0.7 1.0 1.0 1.2 |
| circuit-checked   |   184.5 ± 0.4 |  136.1 ± 3.1 |  213.0 ± 0.2 |   194.6 ± 0.3 |   213.2 ± 0.8 |   212.6 ± 0.1 | 0.9 0.9 0.9 0.9 |
| particles         |    78.6 ± 1.1 |  168.7 ± 1.7 |  158.6 ± 1.4 |   388.0 ± 3.6 |   633.1 ± 5.4 |   201.7 ± 1.0 | 0.3 0.4 0.8 1.1 |
| wordcount         |    66.3 ± 0.4 |   60.0 ± 0.4 |   52.0 ± 0.3 |   147.2 ± 2.1 |    78.8 ± 1.1 |    65.1 ± 0.1 | 0.5 0.8 1.0 1.3 |
| carts             |   300.9 ± 2.0 |  215.4 ± 1.6 |  439.0 ± 2.2 |   307.3 ± 1.1 |   277.4 ± 1.5 |   273.9 ± 3.2 | 0.7 1.0 1.1 1.1 |
| orders            |   113.9 ± 1.2 |  130.9 ± 1.0 |  110.2 ± 1.2 |   159.6 ± 1.3 |   113.2 ± 0.2 |   103.3 ± 0.4 | 0.8 1.2 1.2 1.3 |
| fibonacci         |   460.5 ± 1.3 |  462.6 ± 2.9 |  474.2 ± 1.0 |   682.4 ± 2.7 |   476.4 ± 1.5 |   461.9 ± 2.4 | 0.7 1.0 1.0 1.0 |
| loops             |   635.2 ± 3.5 |  613.4 ± 1.4 |  712.2 ± 5.9 |  2013.1 ± 6.7 |   627.6 ± 1.7 |   614.4 ± 2.5 | 0.3 0.9 1.0 1.0 |
| levenshtein       |   408.5 ± 1.8 |  405.0 ± 1.7 |  747.2 ± 2.3 |  1125.8 ± 2.5 |   523.2 ± 2.5 |  553.6 ± 36.9 | 0.4 0.5 0.7 0.8 |
| fannkuch-redux-mt |   222.3 ± 9.1 |  217.5 ± 6.4 | 219.9 ± 10.7 |   281.8 ± 6.9 |   225.4 ± 5.8 |   227.9 ± 7.7 | 0.8 1.0 1.0 1.0 |
| binarytrees-mt    |  940.2 ± 59.5 | 918.3 ± 47.9 | 695.7 ± 17.0 |  927.5 ± 18.4 |  814.6 ± 53.9 |  980.0 ± 28.0 | 1.0 1.0 1.2 1.4 |
| mandelbrot-mt     |  665.3 ± 14.0 | 622.5 ± 10.6 | 672.5 ± 26.0 | 1816.3 ± 30.4 |  801.2 ± 19.8 |   634.2 ± 9.8 | 0.4 0.8 1.0 1.0 |
| spectral-norm-mt  |  472.9 ± 22.7 | 516.5 ± 11.5 | 551.4 ± 12.0 |  517.2 ± 14.7 |  458.2 ± 14.3 |  440.2 ± 15.1 | 0.9 1.0 1.1 1.2 |

### Peak memory (MB)

| Benchmark         | Nomen/A | Nomen/C | Blood |   Go |  Zig | Rust |         Compare |
| ----------------- | ------: | ------: | ----: | ---: | ---: | ---: | --------------: |
| pidigits          |     2.3 |     2.3 |   3.5 | 10.8 |  4.0 |  6.1 | 0.2 0.4 0.6 0.7 |
| helloworld        |     1.6 |     1.6 |   1.7 |  3.7 |  1.7 |  1.7 | 0.4 1.0 1.0 1.0 |
| fannkuch-redux    |     1.6 |     1.6 |   1.7 |  3.8 |  1.7 |  1.7 | 0.4 1.0 1.0 1.0 |
| binarytrees       |    33.8 |    33.8 |  18.4 | 62.4 | 17.8 | 17.8 | 0.5 1.8 1.9 1.9 |
| merkletrees       |    25.8 |    25.8 |  35.0 | 53.2 | 25.9 | 25.9 | 0.5 0.7 1.0 1.0 |
| nsieve            |    50.5 |    50.5 |  50.6 | 72.7 | 70.1 | 70.1 | 0.7 0.7 0.7 1.0 |
| lru               |     1.8 |     1.8 |   1.8 |  3.9 |  2.2 |  1.9 | 0.5 0.8 1.0 1.0 |
| knucleotide       |     4.3 |     4.2 |   2.5 |  5.3 |  2.5 |  2.1 | 0.8 1.7 1.7 2.1 |
| json-serde        |     1.7 |     1.7 |   1.9 |  9.7 |  2.1 |  2.0 | 0.2 0.8 0.9 0.9 |
| json-serde-typed  |     1.9 |     1.9 |   1.9 |  9.7 |  2.0 |  1.9 | 0.2 0.9 1.0 1.0 |
| regex-redux       |     2.1 |     2.1 |   2.7 |  4.9 |  2.3 |  3.9 | 0.4 0.5 0.8 0.9 |
| nbody             |     1.6 |     1.6 |   1.7 |  3.8 |  1.8 |  1.7 | 0.4 0.9 0.9 1.0 |
| spectral-norm     |     1.7 |     1.6 |   1.7 |  4.1 |  1.8 |  1.8 | 0.4 0.9 1.0 1.0 |
| mandelbrot        |     2.2 |     2.2 |   2.2 |  4.4 |  2.2 |  2.2 | 0.5 1.0 1.0 1.0 |
| edigits           |     3.5 |     3.3 |   2.5 |  8.3 |  2.8 |  3.0 | 0.4 1.2 1.3 1.4 |
| components        |    37.9 |    37.9 |  57.8 | 68.6 | 31.3 | 29.8 | 0.6 0.7 1.2 1.3 |
| circuit-checked   |     2.1 |     2.1 |   2.1 |  4.2 |  2.2 |  2.0 | 0.5 1.0 1.0 1.1 |
| particles         |     7.3 |     7.3 |   6.5 | 11.7 |  6.6 |  6.7 | 0.6 1.1 1.1 1.1 |
| wordcount         |     5.7 |     5.7 |   5.4 | 12.4 |  5.5 |  5.4 | 0.5 1.1 1.1 1.1 |
| carts             |     1.7 |     1.7 |   1.8 |  8.8 |  1.8 |  1.8 | 0.2 1.0 1.0 1.0 |
| orders            |     7.2 |     7.1 |   8.1 | 18.2 |  6.8 |  6.2 | 0.4 0.9 1.0 1.1 |
| fibonacci         |     1.6 |     1.6 |   1.7 |  3.7 |  1.7 |  1.7 | 0.4 1.0 1.0 1.0 |
| loops             |     1.7 |     1.6 |   1.8 |  3.8 |  1.8 |  1.7 | 0.4 1.0 1.0 1.0 |
| levenshtein       |     1.9 |     2.0 |   1.8 |  8.8 |  2.0 |  2.2 | 0.2 0.9 1.0 1.1 |
| fannkuch-redux-mt |     2.3 |     2.3 |   2.2 |  4.8 |  1.9 |  2.2 | 0.5 1.1 1.1 1.2 |
| binarytrees-mt    |    66.2 |    66.2 |  51.8 | 87.5 | 34.0 | 34.3 | 0.8 1.3 1.9 1.9 |
| mandelbrot-mt     |    43.9 |    44.6 |  32.8 | 36.0 | 32.5 | 32.8 | 1.2 1.4 1.4 1.4 |
| spectral-norm-mt  |     2.4 |     2.4 |   2.4 |  7.4 |  2.1 |  2.3 | 0.3 1.0 1.0 1.1 |
