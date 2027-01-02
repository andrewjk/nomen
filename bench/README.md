# Nomen Benchmark Suite

Nomen (Nomen/A makes the arm64 program itself, Nomen/C goes through C and
`clang -O2`) against Blood, Go, Zig and Rust: compile time, run time and peak memory.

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
When they give the checks up, Rust and Zig are as fast as Nomen/C, and all three are faster than
Nomen/A. Median ms of 10 interleaved runs (the others', on 2027-01-01) and of 7 (Nomen's, a day later):

|                                     | Checked | Unchecked |
| ----------------------------------- | ------: | --------: |
| Rust (`get_unchecked`)              |     214 |       131 |
| Zig (`ReleaseSafe` / `ReleaseFast`) |     214 |       130 |
| Go (`-gcflags=-B`)                  |     196 |       137 |
| Blood                               |     214 |         - |
| Nomen/C, proved                     |       - |       131 |
| Nomen/A, proved                     |       - |       168 |

`ReleaseSafe` also checks for overflow, as Blood does, but the inner loop has no
arithmetic that can overflow. Nomen has no checks; the rest of
Nomen/A's loop is longer than it needs to be. The gap is unusually large because a gate does little
else: in Rust, checks cost under about 10% in trial versions of a mesh, a bytecode
interpreter and pair forces.

**Rust's pidigits row measures a slow `num-bigint` release.** With 0.4.6 the same
program takes about 316 ms; with 0.4.8 or 0.5.1, which divide differently, it
takes about 1100 ms. The table uses the latest, 0.5.1.

## Results

These are for the compiler of 0.20, which is a new one. Against 0.19 (2026-12-31, on the same machine), its programs take 0.98
times as long with Nomen/A and 0.92 times with Nomen/C, on average. The other languages' programs, which didn't change, took about
0.94 times as long as that day too, so the two compilers are about even. The rows that are still more than 10% behind 0.19 are
merkletrees, orders, json-serde-typed and binarytrees, all with Nomen/A. Those that gained most are fibonacci and lru with Nomen/A,
and particles and orders with Nomen/C.

Apple M2 (16 GB), macOS 27.2, 2027-01-02, 10 runs after 2 warmups, all in one go. Toolchains:
Blood 0.0.27, go 1.27.5, rustc 1.101.0, zig 0.17.1, Apple clang 21.0.0, hyperfine 2.0.0.

### Compile times (ms)

| Benchmark         | Nomen/A | Nomen/C | Blood |  Go |  Zig | Rust |         Compare |
| ----------------- | ------: | ------: | ----: | --: | ---: | ---: | --------------: |
| pidigits          |      33 |     811 |   922 | 129 | 5614 | 3013 | 0.1 0.3 0.9 6.3 |
| helloworld        |      27 |      85 |   350 | 114 | 4886 | 1740 | 0.0 0.0 0.2 0.7 |
| fannkuch-redux    |      13 |     110 |   390 | 122 | 4948 | 1774 | 0.0 0.1 0.3 0.9 |
| binarytrees       |      12 |     101 |   372 | 115 | 4971 | 1746 | 0.0 0.1 0.3 0.9 |
| merkletrees       |      12 |     106 |   381 | 117 | 4961 | 1743 | 0.0 0.1 0.3 0.9 |
| nsieve            |      12 |      96 |   365 | 115 | 4842 | 1743 | 0.0 0.1 0.3 0.8 |
| lru               |      14 |     171 |   394 | 117 | 5001 | 1888 | 0.0 0.1 0.4 1.5 |
| knucleotide       |      16 |     165 |   465 | 123 | 5609 | 2131 | 0.0 0.1 0.4 1.3 |
| json-serde        |      19 |     779 |   761 | 138 | 5840 | 2614 | 0.1 0.3 1.0 5.6 |
| json-serde-typed  |      21 |    1050 |   654 | 139 | 6075 | 3085 | 0.2 0.3 1.6 7.6 |
| regex-redux       |      25 |     631 |  2309 | 127 | 5699 | 6423 | 0.1 0.1 0.3 4.9 |
| nbody             |      14 |     200 |   395 | 124 | 5059 | 1902 | 0.0 0.1 0.5 1.6 |
| spectral-norm     |      13 |     163 |   381 | 119 | 5077 | 1885 | 0.0 0.1 0.4 1.4 |
| mandelbrot        |      17 |     188 |   391 | 127 | 4987 | 1870 | 0.0 0.1 0.5 1.5 |
| edigits           |      19 |     653 |   531 | 128 | 5367 | 2220 | 0.1 0.3 1.2 5.1 |
| components        |      17 |     135 |   372 | 117 | 4958 | 1769 | 0.0 0.1 0.4 1.2 |
| circuit-checked   |      17 |     167 |   382 | 126 | 6234 | 1928 | 0.0 0.1 0.4 1.3 |
| particles         |      13 |     129 |   374 | 116 | 4928 | 1757 | 0.0 0.1 0.3 1.1 |
| wordcount         |      15 |     212 |   440 | 125 | 5553 | 1990 | 0.0 0.1 0.5 1.7 |
| carts             |      15 |     191 |   382 | 117 | 5060 | 1936 | 0.0 0.1 0.5 1.6 |
| orders            |      17 |     363 |   495 | 125 | 5517 | 2153 | 0.1 0.2 0.7 2.9 |
| fibonacci         |      12 |      96 |   371 |  99 | 4911 | 1833 | 0.0 0.1 0.3 1.0 |
| loops             |      12 |      97 |   369 | 101 | 4888 | 2119 | 0.0 0.0 0.3 1.0 |
| levenshtein       |      12 |     100 |   362 | 101 | 4950 | 1865 | 0.0 0.1 0.3 1.0 |
| fannkuch-redux-mt |      14 |     164 |   605 | 121 | 4975 | 2232 | 0.0 0.1 0.3 1.4 |
| binarytrees-mt    |      13 |     150 |   568 | 119 | 4993 | 2163 | 0.0 0.1 0.3 1.3 |
| mandelbrot-mt     |      18 |     236 |   564 | 128 | 5000 | 2275 | 0.0 0.1 0.4 1.8 |
| spectral-norm-mt  |      14 |     447 |   563 | 119 | 5103 | 2279 | 0.1 0.2 0.8 3.8 |

### Run times (ms, mean ± stddev)

| Benchmark         |      Nomen/A |      Nomen/C |        Blood |            Go |          Zig |          Rust |         Compare |
| ----------------- | -----------: | -----------: | -----------: | ------------: | -----------: | ------------: | --------------: |
| pidigits          |   85.4 ± 1.4 |   98.2 ± 0.4 |  160.9 ± 0.1 |   176.3 ± 0.6 |  349.5 ± 0.8 | 1064.9 ± 12.6 | 0.1 0.3 0.6 0.6 |
| helloworld        |    1.3 ± 0.0 |    1.3 ± 0.0 |    1.5 ± 0.1 |     2.0 ± 0.0 |    1.8 ± 0.0 |     1.6 ± 0.0 | 0.7 0.7 0.8 0.9 |
| fannkuch-redux    | 1247.6 ± 0.6 | 1253.8 ± 6.6 | 1245.4 ± 1.4 |  1257.1 ± 0.7 | 1308.2 ± 1.1 |  1252.7 ± 3.0 | 1.0 1.0 1.0 1.0 |
| binarytrees       | 1558.1 ± 6.4 | 1311.6 ± 4.6 |  638.4 ± 0.7 |  1423.3 ± 7.2 | 1296.6 ± 0.8 |  1313.9 ± 5.8 | 1.1 1.2 1.2 2.4 |
| merkletrees       | 743.1 ± 17.0 |  648.4 ± 6.0 |  692.1 ± 0.8 |  1140.3 ± 4.5 |  629.3 ± 0.6 |   626.4 ± 2.7 | 0.7 1.1 1.2 1.2 |
| nsieve            |  295.5 ± 4.7 |  293.4 ± 6.1 |  278.2 ± 6.1 |   281.2 ± 7.2 |  279.7 ± 6.7 |   283.9 ± 5.9 | 1.0 1.1 1.1 1.1 |
| lru               |  435.4 ± 0.9 |  369.1 ± 0.9 |  594.8 ± 0.6 |  1737.7 ± 6.8 |  668.6 ± 1.0 |  784.7 ± 54.7 | 0.3 0.6 0.7 0.7 |
| knucleotide       |    5.3 ± 0.0 |    5.0 ± 0.0 |    8.4 ± 0.1 |    11.4 ± 0.1 |    5.2 ± 0.1 |     5.0 ± 0.1 | 0.5 0.6 1.0 1.1 |
| json-serde        |   67.4 ± 0.2 |   56.7 ± 0.3 |   69.5 ± 0.2 |   289.2 ± 1.0 |  112.9 ± 0.5 |    80.2 ± 0.7 | 0.2 0.6 0.8 1.0 |
| json-serde-typed  |   82.4 ± 0.3 |   62.5 ± 0.4 |   54.3 ± 0.2 |   158.3 ± 0.6 |   77.7 ± 0.4 |    53.1 ± 0.5 | 0.5 1.1 1.5 1.6 |
| regex-redux       |    2.0 ± 0.0 |    2.0 ± 0.0 |    2.4 ± 0.0 |    14.1 ± 0.2 |   17.0 ± 0.1 |     2.8 ± 0.0 | 0.1 0.1 0.7 0.8 |
| nbody             |  159.7 ± 0.3 |  124.6 ± 0.2 |  190.1 ± 1.2 |   182.7 ± 0.3 |  181.5 ± 0.5 |   145.7 ± 0.4 | 0.8 0.9 0.9 1.1 |
| spectral-norm     |   79.9 ± 0.0 |   80.2 ± 0.2 |   80.4 ± 0.5 |    80.6 ± 0.1 |   79.8 ± 0.1 |    80.1 ± 1.2 | 1.0 1.0 1.0 1.0 |
| mandelbrot        |   57.0 ± 0.1 |   46.3 ± 0.1 |   45.8 ± 0.3 |   112.2 ± 0.2 |   54.9 ± 0.1 |    49.1 ± 0.1 | 0.5 1.0 1.2 1.2 |
| edigits           |    9.7 ± 0.1 |    9.9 ± 0.0 |   31.1 ± 0.1 |     9.0 ± 0.2 |   76.6 ± 0.1 |    10.8 ± 0.0 | 0.1 0.3 0.9 1.1 |
| components        |  148.1 ± 1.4 |  139.7 ± 0.4 |  160.6 ± 2.5 |   217.8 ± 1.7 |  132.9 ± 0.1 |   159.9 ± 1.6 | 0.7 0.9 0.9 1.1 |
| circuit-checked   |  167.6 ± 0.2 |  130.2 ± 0.3 |  212.9 ± 0.1 |   194.7 ± 0.3 |  212.9 ± 0.1 |   212.7 ± 0.3 | 0.8 0.8 0.8 0.9 |
| particles         |   85.0 ± 0.2 |   70.1 ± 0.4 |  151.4 ± 0.4 |   369.3 ± 1.5 |  620.5 ± 0.6 |   188.6 ± 0.3 | 0.1 0.2 0.5 0.6 |
| wordcount         |   71.2 ± 0.3 |   59.6 ± 0.3 |   49.1 ± 0.0 |   139.8 ± 1.5 |   74.8 ± 0.2 |    62.4 ± 0.1 | 0.5 1.0 1.1 1.5 |
| carts             |  278.2 ± 0.7 |  204.9 ± 0.5 |  418.1 ± 0.9 |   295.6 ± 0.4 |  265.9 ± 0.7 |  268.3 ± 12.9 | 0.7 0.9 1.0 1.0 |
| orders            |  129.5 ± 0.3 |  100.5 ± 0.2 |  105.5 ± 0.2 |   153.0 ± 0.5 |  109.5 ± 0.1 |    99.3 ± 0.2 | 0.8 1.2 1.2 1.3 |
| fibonacci         |  360.2 ± 0.3 |  461.2 ± 0.3 |  460.0 ± 0.4 |   658.8 ± 1.7 |  461.6 ± 1.1 |   446.7 ± 0.6 | 0.7 1.0 1.0 1.0 |
| loops             |  589.8 ± 2.2 |  637.8 ± 2.0 |  674.3 ± 4.3 | 1897.2 ± 12.7 |  593.5 ± 1.4 |   579.8 ± 0.9 | 0.3 0.9 1.1 1.1 |
| levenshtein       |  412.8 ± 1.3 |  398.5 ± 1.0 |  721.5 ± 2.7 |  1092.7 ± 1.1 |  506.4 ± 0.4 |  555.2 ± 26.7 | 0.4 0.6 0.7 0.8 |
| fannkuch-redux-mt |  208.1 ± 1.0 |  209.2 ± 2.2 |  205.7 ± 7.1 |   218.9 ± 1.5 |  208.0 ± 1.8 |   205.7 ± 2.8 | 1.0 1.0 1.0 1.0 |
| binarytrees-mt    | 981.0 ± 13.0 | 865.0 ± 32.4 |  605.7 ± 3.2 |   724.1 ± 6.3 | 729.4 ± 14.9 |  893.3 ± 39.0 | 1.1 1.3 1.4 1.6 |
| mandelbrot-mt     |  723.1 ± 3.1 |  559.6 ± 5.0 |  604.8 ± 1.9 | 1510.2 ± 22.4 |  688.0 ± 6.1 |   575.8 ± 5.1 | 0.5 1.1 1.2 1.3 |
| spectral-norm-mt  |  425.8 ± 0.4 |  468.9 ± 1.1 |  447.8 ± 8.7 |   412.0 ± 6.5 |  372.7 ± 0.7 |   374.8 ± 2.2 | 1.0 1.1 1.3 1.3 |

### Peak memory (MB)

| Benchmark         | Nomen/A | Nomen/C | Blood |   Go |  Zig | Rust |         Compare |
| ----------------- | ------: | ------: | ----: | ---: | ---: | ---: | --------------: |
| pidigits          |     2.3 |     2.3 |   3.5 | 10.8 |  3.9 |  5.8 | 0.2 0.4 0.6 0.7 |
| helloworld        |     1.6 |     1.6 |   1.7 |  3.8 |  1.7 |  1.7 | 0.4 0.9 1.0 1.0 |
| fannkuch-redux    |     1.6 |     1.6 |   1.7 |  3.9 |  1.7 |  1.7 | 0.4 0.9 0.9 1.0 |
| binarytrees       |    17.7 |    17.7 |  18.4 | 72.6 | 17.8 | 17.8 | 0.2 1.0 1.0 1.0 |
| merkletrees       |    25.8 |    25.8 |  35.0 | 50.1 | 25.9 | 25.9 | 0.5 0.7 1.0 1.0 |
| nsieve            |    70.0 |    70.0 |  50.6 | 72.7 | 70.1 | 70.1 | 1.0 1.0 1.0 1.4 |
| lru               |     1.8 |     1.8 |   1.8 |  3.9 |  2.2 |  1.9 | 0.5 0.8 1.0 1.0 |
| knucleotide       |     4.2 |     4.2 |   2.5 |  5.3 |  2.5 |  2.1 | 0.8 1.7 1.7 2.0 |
| json-serde        |     1.8 |     1.7 |   1.9 |  9.8 |  2.1 |  2.0 | 0.2 0.8 0.9 0.9 |
| json-serde-typed  |     1.9 |     1.9 |   1.9 |  9.9 |  2.0 |  1.9 | 0.2 0.9 1.0 1.0 |
| regex-redux       |     2.1 |     2.1 |   2.7 |  4.9 |  2.2 |  3.9 | 0.4 0.5 0.8 0.9 |
| nbody             |     1.6 |     1.6 |   1.7 |  3.8 |  1.7 |  1.7 | 0.4 0.9 0.9 0.9 |
| spectral-norm     |     1.6 |     1.6 |   1.8 |  4.1 |  1.8 |  1.7 | 0.4 0.9 0.9 0.9 |
| mandelbrot        |     2.2 |     2.2 |   2.3 |  4.4 |  2.2 |  2.2 | 0.5 1.0 1.0 1.0 |
| edigits           |     3.6 |     3.5 |   2.5 |  8.3 |  2.8 |  2.9 | 0.4 1.2 1.3 1.4 |
| components        |    37.9 |    37.9 |  57.8 | 86.4 | 31.2 | 29.8 | 0.4 0.7 1.2 1.3 |
| circuit-checked   |     1.9 |     1.9 |   2.1 |  4.2 |  2.1 |  2.0 | 0.5 0.9 0.9 1.0 |
| particles         |     7.3 |     7.3 |   6.5 | 11.8 |  6.6 |  6.7 | 0.6 1.1 1.1 1.1 |
| wordcount         |     5.6 |     5.6 |   5.4 | 12.7 |  5.5 |  5.4 | 0.4 1.0 1.0 1.0 |
| carts             |     1.7 |     1.7 |   1.8 |  8.8 |  1.8 |  1.7 | 0.2 0.9 0.9 1.0 |
| orders            |     7.1 |     7.1 |   8.1 | 18.9 |  6.8 |  6.2 | 0.4 0.9 1.0 1.1 |
| fibonacci         |     1.6 |     1.6 |   1.7 |  3.8 |  1.7 |  1.7 | 0.4 0.9 1.0 1.0 |
| loops             |     1.6 |     1.7 |   1.8 |  3.9 |  1.8 |  1.7 | 0.4 0.9 0.9 1.0 |
| levenshtein       |     2.2 |     2.0 |   1.8 |  8.8 |  2.0 |  2.2 | 0.3 1.0 1.1 1.2 |
| fannkuch-redux-mt |     2.4 |     6.0 |   2.2 |  4.9 |  1.9 |  2.2 | 1.2 2.8 2.8 3.2 |
| binarytrees-mt    |    34.0 |    37.8 |  64.5 | 85.8 | 34.0 | 34.3 | 0.4 0.6 1.1 1.1 |
| mandelbrot-mt     |    42.2 |    46.3 |  32.8 | 36.1 | 32.5 | 32.8 | 1.3 1.4 1.4 1.4 |
| spectral-norm-mt  |     2.4 |     6.1 |   2.3 |  7.4 |  2.1 |  2.3 | 0.8 2.6 2.7 2.9 |
