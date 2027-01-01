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
Rust, Zig and Go are faster than Nomen when they give the checks up. Median ms of 10
interleaved runs (Nomen's on 2027-01-02, the others' the day before):

|                                     | Checked | Unchecked |
| ----------------------------------- | ------: | --------: |
| Rust (`get_unchecked`)              |     214 |       131 |
| Zig (`ReleaseSafe` / `ReleaseFast`) |     214 |       130 |
| Go (`-gcflags=-B`)                  |     196 |       137 |
| Blood                               |     214 |         - |
| Nomen/C, proved                     |       - |       180 |
| Nomen/A, proved                     |       - |       169 |

`ReleaseSafe` also checks for overflow, as Blood does, but the inner loop has no
arithmetic that can overflow. Nomen has no checks; the rest of its loop is
longer than it needs to be. The gap is unusually large because a gate does little
else: in Rust, checks cost under about 10% in trial versions of a mesh, a bytecode
interpreter and pair forces.

**Rust's pidigits row measures a slow `num-bigint` release.** With 0.4.6 the same
program takes about 316 ms; with 0.4.8 or 0.5.1, which divide differently, it
takes about 1100 ms. The table uses the latest, 0.5.1.

## Results

These are for the compiler of 0.20, which is a new one. Against 0.19 (2026-12-31, on the same machine), its programs take 1.09
times as long with Nomen/A and 1.15 times with Nomen/C, on average. The ones that lost most are levenshtein (about 4 and 3.5 times),
particles (2), nbody, fibonacci, components and, through C, pidigits and knucleotide. 0.19 had passes that this compiler
doesn't, which explains levenshtein (no branch for the smaller of two numbers, and a value just stored is used again without a load)
and particles (pairs of `float`s in one vector instruction). The others haven't been looked into.

Apple M2 (16 GB), macOS 27.2, 2027-01-02, 10 runs after 2 warmups. Toolchains:
Blood 0.0.27, go 1.27.5, rustc 1.101.0, zig 0.17.1, Apple clang 21.0.0,
hyperfine 2.0.0. lru, carts, levenshtein and the -mt rows but mandelbrot-mt are from a second
run (not their compile times), as the first had runs that were far apart. levenshtein's were again: each run of
Nomen takes either about 1.1 s or about 2.1 s (through C, 1.3 s or 2.5 s).

### Compile times (ms)

| Benchmark         | Nomen/A | Nomen/C | Blood |  Go |  Zig | Rust |         Compare |
| ----------------- | ------: | ------: | ----: | --: | ---: | ---: | --------------: |
| pidigits          |      49 |     292 |   772 | 129 | 5478 | 2767 | 0.1 0.1 0.4 2.3 |
| helloworld        |      11 |      74 |   351 | 120 | 4872 | 1729 | 0.0 0.0 0.2 0.6 |
| fannkuch-redux    |      13 |     109 |   394 | 121 | 4938 | 1778 | 0.0 0.1 0.3 0.9 |
| binarytrees       |      12 |      99 |   378 | 115 | 4968 | 1744 | 0.0 0.1 0.3 0.9 |
| merkletrees       |      12 |     101 |   397 | 131 | 4975 | 1748 | 0.0 0.1 0.3 0.8 |
| nsieve            |      12 |      95 |   377 | 116 | 4861 | 1760 | 0.0 0.1 0.3 0.8 |
| lru               |      14 |     154 |   423 | 120 | 5013 | 1888 | 0.0 0.1 0.4 1.3 |
| knucleotide       |      16 |     163 |   472 | 122 | 5619 | 2134 | 0.0 0.1 0.3 1.3 |
| json-serde        |      20 |     749 |   785 | 138 | 5911 | 2652 | 0.1 0.3 1.0 5.4 |
| json-serde-typed  |      20 |     976 |   690 | 142 | 6163 | 3145 | 0.2 0.3 1.4 6.9 |
| regex-redux       |      23 |     507 |  2373 | 128 | 5694 | 6163 | 0.1 0.1 0.2 3.9 |
| nbody             |      44 |     153 |   428 | 119 | 5045 | 1889 | 0.0 0.1 0.4 1.3 |
| spectral-norm     |      13 |     158 |   382 | 117 | 5091 | 1870 | 0.0 0.1 0.4 1.3 |
| mandelbrot        |      18 |     187 |   395 | 127 | 4984 | 1876 | 0.0 0.1 0.5 1.5 |
| edigits           |      18 |     305 |   532 | 128 | 5363 | 2212 | 0.1 0.1 0.6 2.4 |
| components        |      17 |     124 |   379 | 116 | 5023 | 1776 | 0.0 0.1 0.3 1.1 |
| circuit-checked   |      17 |     158 |   387 | 125 | 6217 | 1918 | 0.0 0.1 0.4 1.3 |
| particles         |      13 |     114 |   369 | 115 | 4930 | 1762 | 0.0 0.1 0.3 1.0 |
| wordcount         |      15 |     219 |   444 | 126 | 5533 | 1979 | 0.0 0.1 0.5 1.7 |
| carts             |      15 |     199 |   398 | 115 | 5056 | 1929 | 0.0 0.1 0.5 1.7 |
| orders            |      16 |     298 |   480 | 126 | 5518 | 2143 | 0.1 0.1 0.6 2.4 |
| fibonacci         |      12 |      92 |   368 |  97 | 4883 | 1832 | 0.0 0.0 0.2 0.9 |
| loops             |      12 |      95 |   376 |  97 | 4880 | 2116 | 0.0 0.0 0.3 1.0 |
| levenshtein       |      13 |     101 |   372 |  98 | 4939 | 1858 | 0.0 0.1 0.3 1.0 |
| fannkuch-redux-mt |      14 |     162 |   609 | 124 | 4957 | 2194 | 0.0 0.1 0.3 1.3 |
| binarytrees-mt    |      13 |     142 |   562 | 120 | 4970 | 2140 | 0.0 0.1 0.3 1.2 |
| mandelbrot-mt     |      19 |     233 |   570 | 132 | 4985 | 2259 | 0.0 0.1 0.4 1.8 |
| spectral-norm-mt  |      14 |     442 |   548 | 120 | 5097 | 2267 | 0.1 0.2 0.8 3.7 |

### Run times (ms, mean ± stddev)

| Benchmark         |        Nomen/A |        Nomen/C |        Blood |            Go |          Zig |          Rust |         Compare |
| ----------------- | -------------: | -------------: | -----------: | ------------: | -----------: | ------------: | --------------: |
| pidigits          |     83.8 ± 0.5 |    157.5 ± 1.1 |  160.8 ± 0.6 |   177.5 ± 1.2 |  348.4 ± 0.9 | 1076.3 ± 14.2 | 0.1 0.5 0.9 1.0 |
| helloworld        |      1.4 ± 0.0 |      1.3 ± 0.0 |    1.5 ± 0.0 |     2.0 ± 0.0 |    1.8 ± 0.0 |     1.6 ± 0.0 | 0.7 0.8 0.9 0.9 |
| fannkuch-redux    |   1256.8 ± 1.1 |  1240.9 ± 11.1 | 1245.1 ± 1.6 |  1257.6 ± 1.8 | 1306.0 ± 0.9 |  1252.1 ± 7.6 | 1.0 1.0 1.0 1.0 |
| binarytrees       |   1554.9 ± 5.4 |   1308.0 ± 6.8 |  637.9 ± 0.5 |  1412.0 ± 6.3 | 1294.3 ± 1.7 |  1313.5 ± 5.7 | 1.1 1.2 1.2 2.4 |
| merkletrees       |    733.7 ± 6.0 |    636.8 ± 2.7 |  693.0 ± 0.7 |  1135.4 ± 3.6 |  629.0 ± 1.4 |   626.9 ± 2.3 | 0.6 1.1 1.2 1.2 |
| nsieve            |    290.4 ± 5.7 |    283.3 ± 6.2 |  274.6 ± 5.9 |   276.0 ± 5.3 | 279.3 ± 11.6 |   284.7 ± 7.5 | 1.0 1.0 1.1 1.1 |
| lru               |    437.2 ± 1.3 |    512.3 ± 1.0 |  594.6 ± 0.5 | 1735.3 ± 10.6 |  667.7 ± 0.5 |  759.6 ± 14.8 | 0.3 0.7 0.8 0.9 |
| knucleotide       |      5.3 ± 0.0 |      8.3 ± 0.0 |    8.4 ± 0.1 |    11.4 ± 0.2 |    5.2 ± 0.0 |     4.9 ± 0.0 | 0.7 1.0 1.6 1.7 |
| json-serde        |     67.4 ± 0.5 |     55.9 ± 0.2 |   69.5 ± 0.2 |   289.1 ± 1.2 |  112.5 ± 0.8 |    80.1 ± 0.3 | 0.2 0.6 0.8 1.0 |
| json-serde-typed  |     81.1 ± 0.3 |     60.9 ± 0.2 |   54.4 ± 0.2 |   157.7 ± 0.4 |   78.0 ± 0.7 |    54.7 ± 1.0 | 0.5 1.0 1.5 1.5 |
| regex-redux       |      2.0 ± 0.0 |      2.0 ± 0.0 |    2.4 ± 0.0 |    14.1 ± 0.2 |   17.0 ± 0.0 |     2.8 ± 0.0 | 0.1 0.1 0.7 0.8 |
| nbody             |    183.3 ± 0.3 |    194.4 ± 0.1 |  190.2 ± 1.0 |   182.6 ± 0.3 |  181.5 ± 0.6 |   145.6 ± 0.1 | 1.0 1.1 1.1 1.3 |
| spectral-norm     |     79.8 ± 0.1 |     80.3 ± 0.1 |   80.1 ± 0.4 |    80.4 ± 0.1 |   79.7 ± 0.1 |    79.5 ± 0.2 | 1.0 1.0 1.0 1.0 |
| mandelbrot        |     57.4 ± 0.1 |     48.3 ± 0.2 |   45.6 ± 0.6 |   111.9 ± 0.1 |   54.6 ± 0.1 |    48.8 ± 0.0 | 0.5 1.1 1.2 1.3 |
| edigits           |      9.5 ± 0.0 |     13.1 ± 0.1 |   31.0 ± 0.1 |     8.9 ± 0.1 |   76.6 ± 0.4 |    10.6 ± 0.0 | 0.2 0.4 1.2 1.5 |
| components        |    193.2 ± 0.4 |    206.4 ± 0.7 |  159.3 ± 0.1 |   216.8 ± 0.6 |  133.0 ± 0.2 |   159.1 ± 0.6 | 1.0 1.3 1.3 1.6 |
| circuit-checked   |    167.6 ± 0.3 |    179.2 ± 0.2 |  212.9 ± 0.4 |   194.3 ± 0.2 |  212.7 ± 0.3 |   212.3 ± 0.1 | 0.8 0.8 0.8 0.9 |
| particles         |    167.6 ± 0.5 |    322.5 ± 0.4 |  151.8 ± 0.8 |   368.4 ± 1.6 |  188.2 ± 0.4 |   188.5 ± 0.1 | 0.9 1.7 1.7 2.1 |
| wordcount         |     70.8 ± 0.1 |     66.5 ± 0.2 |   49.0 ± 0.2 |   139.9 ± 2.5 |   74.6 ± 0.0 |    62.4 ± 0.3 | 0.5 0.9 1.1 1.4 |
| carts             |    278.1 ± 0.3 |    223.2 ± 0.5 |  418.0 ± 0.7 |   293.9 ± 0.5 |  264.3 ± 0.6 |   259.3 ± 1.1 | 0.7 0.9 1.1 1.1 |
| orders            |    126.4 ± 0.8 |    105.4 ± 0.4 |  105.4 ± 0.3 |   152.9 ± 0.5 |  109.2 ± 0.1 |    99.2 ± 0.4 | 0.8 1.2 1.2 1.3 |
| fibonacci         |    570.6 ± 0.9 |    649.6 ± 5.4 |  459.6 ± 0.4 |   659.3 ± 1.3 |  460.8 ± 0.6 |   446.5 ± 0.5 | 1.0 1.4 1.4 1.5 |
| loops             |    590.8 ± 0.9 |    598.2 ± 1.9 |  671.2 ± 3.9 | 1909.4 ± 14.9 |  593.7 ± 1.2 |   579.3 ± 1.0 | 0.3 0.9 1.0 1.0 |
| levenshtein       | 1637.4 ± 536.7 | 1414.2 ± 381.0 |  720.0 ± 2.3 |  1090.4 ± 0.8 |  505.6 ± 0.7 |  551.5 ± 29.6 | 1.5 2.3 3.0 3.2 |
| fannkuch-redux-mt |    212.0 ± 1.4 |    234.4 ± 6.9 |  204.6 ± 1.0 |   223.0 ± 1.9 |  208.4 ± 0.9 |   213.8 ± 4.9 | 1.1 1.1 1.1 1.1 |
| binarytrees-mt    |   987.9 ± 21.4 |   748.1 ± 80.3 | 619.1 ± 10.0 |   732.6 ± 6.9 | 708.4 ± 42.4 |  911.4 ± 38.9 | 1.1 1.3 1.4 1.6 |
| mandelbrot-mt     |    727.2 ± 4.9 |    656.6 ± 4.9 |  608.8 ± 4.1 | 1514.3 ± 19.8 |  692.3 ± 4.9 |   575.2 ± 4.8 | 0.5 1.1 1.2 1.3 |
| spectral-norm-mt  |    429.0 ± 4.2 |    471.5 ± 2.8 |  441.3 ± 2.9 |  416.4 ± 12.0 |  377.8 ± 4.3 |   392.7 ± 7.8 | 1.1 1.1 1.2 1.2 |

### Peak memory (MB)

| Benchmark         | Nomen/A | Nomen/C | Blood |   Go |  Zig | Rust |         Compare |
| ----------------- | ------: | ------: | ----: | ---: | ---: | ---: | --------------: |
| pidigits          |     2.3 |     2.3 |   3.5 | 10.8 |  4.1 |  6.0 | 0.2 0.4 0.6 0.7 |
| helloworld        |     1.6 |     1.6 |   1.7 |  3.8 |  1.7 |  1.7 | 0.4 0.9 1.0 1.0 |
| fannkuch-redux    |     1.6 |     1.6 |   1.7 |  3.9 |  1.7 |  1.7 | 0.4 0.9 0.9 1.0 |
| binarytrees       |    17.7 |    17.7 |  18.4 | 73.4 | 17.8 | 17.8 | 0.2 1.0 1.0 1.0 |
| merkletrees       |    25.8 |    25.8 |  35.0 | 48.0 | 25.9 | 25.9 | 0.5 0.7 1.0 1.0 |
| nsieve            |    70.0 |    70.0 |  50.6 | 72.7 | 70.1 | 70.1 | 1.0 1.0 1.0 1.4 |
| lru               |     1.8 |     1.8 |   1.8 |  3.9 |  2.2 |  1.9 | 0.5 0.8 1.0 1.0 |
| knucleotide       |     4.2 |     4.2 |   2.5 |  5.4 |  2.5 |  2.1 | 0.8 1.7 1.7 2.0 |
| json-serde        |     1.7 |     1.7 |   1.9 |  9.8 |  2.1 |  2.0 | 0.2 0.8 0.9 0.9 |
| json-serde-typed  |     1.9 |     1.9 |   1.9 |  9.7 |  2.0 |  1.9 | 0.2 0.9 1.0 1.0 |
| regex-redux       |     2.1 |     2.0 |   2.7 |  4.9 |  2.3 |  3.9 | 0.4 0.5 0.8 0.9 |
| nbody             |     1.6 |     1.6 |   1.7 |  3.8 |  1.8 |  1.7 | 0.4 0.9 0.9 0.9 |
| spectral-norm     |     1.6 |     1.6 |   1.8 |  4.1 |  1.8 |  1.7 | 0.4 0.9 0.9 0.9 |
| mandelbrot        |     2.2 |     2.2 |   2.2 |  4.4 |  2.2 |  2.2 | 0.5 1.0 1.0 1.0 |
| edigits           |     3.6 |     3.6 |   2.5 |  8.3 |  2.9 |  2.9 | 0.4 1.2 1.2 1.4 |
| components        |    37.9 |    37.8 |  57.8 | 68.4 | 31.2 | 29.8 | 0.6 0.7 1.2 1.3 |
| circuit-checked   |     1.9 |     1.9 |   2.1 |  4.2 |  2.2 |  2.0 | 0.5 0.9 0.9 1.0 |
| particles         |     7.3 |     7.3 |   6.5 | 11.7 |  6.6 |  6.7 | 0.6 1.1 1.1 1.1 |
| wordcount         |     5.6 |     5.6 |   5.4 | 13.1 |  5.5 |  5.4 | 0.4 1.0 1.0 1.0 |
| carts             |     1.7 |     1.7 |   1.8 |  8.8 |  1.8 |  1.8 | 0.2 0.9 0.9 1.0 |
| orders            |     7.2 |     7.1 |   8.1 | 18.5 |  6.8 |  6.2 | 0.4 0.9 1.1 1.1 |
| fibonacci         |     1.6 |     1.6 |   1.7 |  3.7 |  1.7 |  1.7 | 0.4 0.9 1.0 1.0 |
| loops             |     1.6 |     1.7 |   1.8 |  3.9 |  1.7 |  1.7 | 0.4 0.9 1.0 1.0 |
| levenshtein       |     2.2 |     2.2 |   1.8 |  8.7 |  1.9 |  2.3 | 0.3 1.0 1.2 1.2 |
| fannkuch-redux-mt |     2.4 |     6.0 |   2.2 |  4.9 |  1.9 |  2.2 | 1.2 2.8 2.8 3.2 |
| binarytrees-mt    |    34.1 |    37.8 |  57.5 | 86.1 | 34.2 | 34.3 | 0.4 0.7 1.1 1.1 |
| mandelbrot-mt     |    42.3 |    47.2 |  32.8 | 36.1 | 32.5 | 32.8 | 1.3 1.4 1.4 1.5 |
| spectral-norm-mt  |     2.4 |     6.1 |   2.3 |  7.4 |  2.1 |  2.3 | 0.8 2.6 2.7 2.9 |
