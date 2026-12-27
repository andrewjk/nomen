# Nomen Benchmark Suite

Nomen's two native backends (aarch64, and C through `clang -O3`) against Go,
Zig and Rust: compile time, run time and peak memory.

```bash
bench/benchmark.sh                        # every benchmark, 5 timed runs each
bench/benchmark.sh lru                    # one of them
bench/benchmark.sh json                   # every name containing "json"
bench/benchmark.sh --runs 3 --no-compile  # a quick pass
bench/benchmark.sh --list                 # the names
```

It needs `go`, `zig`, `cargo`, `clang`, `hyperfine` and `node`. The tables go to stdout as Markdown, filled in as each program is built and timed; failures
go to stderr after the table they belong to.

A program that doesn't build, prints the wrong thing or fails while being
timed gets a `FAIL` cell and a reason on stderr; the rest still run, and the
exit status is 1.

The other scripts here: `ab.sh` times Nomen alone, for comparing compiler
changes; `leakcheck.sh` looks for leaks; `verify_matrix.ts`
(`npm run bench:matrix`) checks that both backends print the same bytes.

## The benchmarks

Each has a version in `nomen/`, `go/`, `zig/src/` and `rust/`; the sizes are in `benchmark.ts`.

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

> **Note (public APIs):** `compile_nomen.ts` compiles the benchmarks as user
> code, so they can't call System's `internal` members (such as Buffer's
> typed `load_float`/`store_int`). They use `Array` or Buffer's public
> `alloc`/`load`/`set`, which compile to the same inline code on aarch64.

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
spawns threads, Go runs under `GOMAXPROCS=1` and Rust under
`RAYON_NUM_THREADS=1`. What each row runs:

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
- **mandelbrot**: eight pixels at a time in plain arrays, ten blocks of five
  iterations, with an escape check between blocks.

These rows still differ in ways that affect how they read:

- **pidigits**, **edigits**, **regex-redux**, **json-serde** and
  **json-serde-typed** mostly compare libraries. Nomen's `BigInt` has
  hand-written aarch64 kernels, Rust uses `num-bigint` for one row and `ibig`
  for the other, and Zig's regex engine is a vendored one. In json-serde-typed
  Nomen reads each point into a growable list, the others into two floats
  stored inline. Rust and Zig keep the names as slices of the input.
- **lru** and **merkletrees**: node layouts differ. Nomen and Rust
  link lru's entries by index, Zig uses pointers, and Go boxes its values.

## Concurrent (-mt) benchmarks

Where fanning out across cores gives a large speed-up, a second row with an
`-mt` suffix runs the same algorithm on every core (`$NCPU` from
`sysctl hw.ncpu`):

- Go runs with `GOMAXPROCS=$NCPU`.
- Rust runs with `RAYON_NUM_THREADS=$NCPU`.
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

mandelbrot prints the MD5 of its image. System has no MD5, so the Nomen
versions carry their own, where the others call a library. In mandelbrot-mt
each Nomen task returns its rows as a string, which the main thread joins into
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
  `std.process.argsAlloc`, `std.io` and `std.crypto.random`, which the
  installed Zig (0.16-dev) no longer has. `loops1.zig` carries upstream's
  loops kernel line for line, with the one random number from libc's
  `arc4random_uniform`.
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
What the benchmarks share is prepared first, untimed: the Nomen compiler is
bundled into one file run with `node` (the other compilers are prebuilt too),
Rust's dependencies are compiled, and Go's standard library is cached. Zig
uses a build cache private to the run.

**Compare** is the slower Nomen backend's figure divided by each other
language's, slowest language first: above 1.0 Nomen is behind it, below 1.0
ahead of it.

**Zig's particles row is unstable.** Builds of the same source, with identical
machine code, run at either about 0.2 s or about 0.6 s, and each binary keeps
its speed. The cause isn't known, so don't read that cell as a real
difference.

**wordcount and orders are written the way each language would.** Every version
reads its lines, fields and words in place, through iterators where the language
has them, and sorts with its own library. Rust, Go and Zig also use those views
as their maps' keys. A Nomen map owns its keys, so Nomen copies each name the
first time it sees it. The rows below are from before this, when the Nomen, Rust
and Zig versions copied every string.

## Results

Apple M2 (16 GB), macOS 27.2, 10 runs after 2 warmups. Toolchains: go 1.26.3,
rustc 1.93.0, zig 0.16.0-dev.3061, Apple clang 21.0.0, hyperfine 2.0.0.
The wordcount and orders rows were measured later than the rest, with a newer
Nomen. The nbody, spectral-norm, mandelbrot and json-serde-typed rows, and the
`-mt` rows of the middle two, are newer again: they were measured on 2026-12-23,
after those programs were rewritten to do the same work in every language.

### Compile times (ms)

| Benchmark         | Nomen/A | Nomen/C |  Go |  Zig | Rust |      Compare |
| ----------------- | ------: | ------: | --: | ---: | ---: | -----------: |
| pidigits          |    1995 |     984 | 124 | 5263 | 2389 | 0.4 0.8 16.1 |
| helloworld        |     551 |     473 | 111 | 4602 | 1903 |  0.1 0.3 5.0 |
| fannkuch-redux    |     709 |     641 | 129 | 5036 | 1947 |  0.1 0.4 5.5 |
| binarytrees       |     687 |     543 | 114 | 4780 | 1920 |  0.1 0.4 6.1 |
| merkletrees       |     681 |     622 | 160 | 5782 | 2259 |  0.1 0.3 4.3 |
| nsieve            |     819 |     487 | 114 | 4725 | 1955 |  0.2 0.4 7.2 |
| lru               |    1105 |     725 | 116 | 4959 | 2089 |  0.2 0.5 9.5 |
| knucleotide       |    1325 |     907 | 131 | 5357 | 2424 | 0.2 0.5 10.1 |
| json-serde        |    2323 |    1159 | 283 | 5742 | 2563 |  0.4 0.9 8.2 |
| json-serde-typed  |    3796 |    1907 | 130 | 6277 | 3595 | 0.6 1.1 29.3 |
| regex-redux       |    3205 |    1679 | 384 | 5449 | 7162 |  0.4 0.6 8.3 |
| nbody             |    1073 |     662 | 123 | 4884 | 2101 |  0.2 0.5 8.8 |
| spectral-norm     |     933 |     675 | 125 | 4927 | 2106 |  0.2 0.4 7.4 |
| mandelbrot        |    1386 |     769 | 126 | 4897 | 2207 | 0.3 0.6 11.0 |
| edigits           |    2183 |    1116 | 260 | 5138 | 2447 |  0.4 0.9 8.4 |
| components        |     787 |     550 | 116 | 4691 | 1964 |  0.2 0.4 6.8 |
| particles         |     810 |     577 | 114 | 4668 | 1943 |  0.2 0.4 7.1 |
| wordcount         |    1431 |     773 | 115 | 4806 | 2064 | 0.3 0.7 12.4 |
| orders            |    3282 |    1515 | 117 | 5187 | 2278 | 0.6 1.4 28.0 |
| fibonacci         |     595 |     476 |  92 | 4654 | 2022 |  0.1 0.3 6.5 |
| loops             |     807 |     574 | 217 | 4874 | 2342 |  0.2 0.3 3.7 |
| levenshtein       |    1160 |     764 |  94 | 4739 | 2036 | 0.2 0.6 12.4 |
| fannkuch-redux-mt |    1138 |     808 | 128 | 4681 | 3376 |  0.2 0.3 8.9 |
| binarytrees-mt    |    1263 |     825 | 225 | 4761 | 2452 |  0.3 0.5 5.6 |
| mandelbrot-mt     |    1977 |    1225 | 127 | 4977 | 2425 | 0.4 0.8 15.5 |
| spectral-norm-mt  |    1810 |     896 | 118 | 5026 | 2532 | 0.4 0.7 15.3 |

### Run times (ms, mean ± stddev)

| Benchmark         |       Nomen/A |      Nomen/C |            Go |           Zig |          Rust |     Compare |
| ----------------- | ------------: | -----------: | ------------: | ------------: | ------------: | ----------: |
| pidigits          |    87.6 ± 0.6 |   98.2 ± 0.5 |   176.1 ± 0.4 |   558.8 ± 4.9 |  310.8 ± 10.4 | 0.2 0.3 0.6 |
| helloworld        |     1.4 ± 0.0 |    1.3 ± 0.0 |     2.0 ± 0.0 |     1.7 ± 0.0 |     1.5 ± 0.0 | 0.7 0.8 0.9 |
| fannkuch-redux    | 1275.0 ± 89.9 | 1229.1 ± 5.3 | 1268.2 ± 12.1 |  1305.4 ± 2.9 |  1295.8 ± 1.7 | 1.0 1.0 1.0 |
| binarytrees       | 1353.7 ± 10.0 | 1311.6 ± 6.8 | 1779.5 ± 20.1 | 1338.2 ± 11.2 | 1328.6 ± 22.0 | 0.8 1.0 1.0 |
| merkletrees       |  652.2 ± 10.6 |  646.2 ± 3.2 |  1349.6 ± 4.9 |   653.3 ± 9.8 |   633.0 ± 6.9 | 0.5 1.0 1.0 |
| nsieve            |   293.7 ± 8.3 |  284.8 ± 6.7 |   281.5 ± 6.4 |   279.7 ± 6.4 |   285.6 ± 6.7 | 1.0 1.0 1.1 |
| lru               |  1220.4 ± 5.6 |  900.1 ± 1.4 | 1770.8 ± 11.0 |   836.9 ± 3.0 |  1074.4 ± 2.2 | 0.7 1.1 1.5 |
| knucleotide       |     6.5 ± 0.1 |    6.0 ± 0.1 |    11.6 ± 0.1 |     5.6 ± 0.1 |     6.5 ± 0.0 | 0.6 1.0 1.2 |
| json-serde        |    87.4 ± 0.8 |   70.8 ± 1.6 |   298.1 ± 1.0 |   123.6 ± 7.5 |    71.4 ± 0.5 | 0.3 0.7 1.2 |
| json-serde-typed  |   146.9 ± 2.5 |  125.1 ± 1.2 |  262.2 ± 37.1 |    77.3 ± 0.8 |    47.6 ± 0.7 | 0.6 1.9 3.1 |
| regex-redux       |     2.2 ± 0.0 |    2.0 ± 0.0 |    14.0 ± 0.1 |    16.9 ± 0.1 |     2.8 ± 0.0 | 0.1 0.2 0.8 |
| nbody             |   145.7 ± 0.2 |  126.4 ± 0.2 |   184.5 ± 1.3 |   182.4 ± 0.6 |   123.9 ± 0.3 | 0.8 0.8 1.2 |
| spectral-norm     |    81.2 ± 1.5 |   79.8 ± 0.1 |    80.6 ± 0.2 |    79.9 ± 0.2 |    79.5 ± 0.1 | 1.0 1.0 1.0 |
| mandelbrot        |    50.6 ± 0.1 |   45.6 ± 0.1 |   112.1 ± 0.2 |    54.7 ± 0.2 |    45.0 ± 0.2 | 0.5 0.9 1.1 |
| edigits           |    10.7 ± 0.0 |   10.0 ± 0.0 |     9.3 ± 0.2 |    85.1 ± 0.3 |    10.7 ± 0.1 | 0.1 1.0 1.1 |
| components        |   283.1 ± 0.5 |  179.8 ± 0.8 |   217.2 ± 1.5 |   136.8 ± 0.2 |   162.0 ± 0.6 | 1.3 1.7 2.1 |
| particles         |   423.3 ± 1.7 |  150.1 ± 0.3 |   373.4 ± 1.6 |   620.2 ± 0.8 |   207.0 ± 1.2 | 0.7 1.1 2.0 |
| wordcount         |   206.4 ± 5.3 |  178.1 ± 2.5 |   168.0 ± 2.6 |   178.6 ± 0.4 |   167.4 ± 0.8 | 1.2 1.2 1.2 |
| orders            |   636.6 ± 3.5 |  576.2 ± 1.6 |   314.1 ± 2.0 |   375.6 ± 1.8 |   545.1 ± 1.8 | 1.2 1.7 2.0 |
| fibonacci         |   448.1 ± 2.4 |  446.5 ± 0.7 |   684.4 ± 1.3 |   462.9 ± 0.6 |   447.9 ± 0.4 | 0.7 1.0 1.0 |
| loops             |  602.9 ± 28.1 |  583.6 ± 2.4 |  1929.6 ± 4.7 |  599.0 ± 16.1 |  585.9 ± 14.1 | 0.3 1.0 1.0 |
| levenshtein       |   447.1 ± 0.8 |  393.9 ± 1.3 |  1083.9 ± 3.7 |   507.8 ± 1.1 |  516.0 ± 10.7 | 0.4 0.9 0.9 |
| fannkuch-redux-mt |   213.2 ± 6.2 |  211.3 ± 2.2 |   221.7 ± 3.5 |   214.3 ± 3.0 |   217.4 ± 6.2 | 1.0 1.0 1.0 |
| binarytrees-mt    |  909.2 ± 56.3 | 848.9 ± 37.5 |  885.7 ± 16.1 | 707.1 ± 118.3 |  909.4 ± 41.1 | 1.0 1.0 1.3 |
| mandelbrot-mt     |  632.8 ± 30.3 |  569.9 ± 2.3 | 1529.2 ± 14.0 |  708.7 ± 61.3 |   565.3 ± 7.1 | 0.4 0.9 1.1 |
| spectral-norm-mt  |   436.1 ± 1.9 |  406.9 ± 3.2 |   419.6 ± 8.6 |  381.8 ± 24.3 |  418.0 ± 24.1 | 1.0 1.0 1.1 |

### Peak memory (MB)

| Benchmark         | Nomen/A | Nomen/C |   Go |  Zig | Rust |     Compare |
| ----------------- | ------: | ------: | ---: | ---: | ---: | ----------: |
| pidigits          |     2.3 |     2.3 | 10.9 |  4.2 |  5.9 | 0.2 0.4 0.6 |
| helloworld        |     1.6 |     1.6 |  3.8 |  1.7 |  1.7 | 0.4 1.0 1.0 |
| fannkuch-redux    |     1.6 |     1.6 |  3.8 |  1.7 |  1.7 | 0.4 0.9 1.0 |
| binarytrees       |    33.8 |    33.8 | 60.0 | 33.8 | 17.8 | 0.6 1.0 1.9 |
| merkletrees       |    25.8 |    25.8 | 43.5 | 33.9 | 25.9 | 0.6 0.8 1.0 |
| nsieve            |    50.5 |    50.5 | 72.7 | 70.1 | 70.1 | 0.7 0.7 0.7 |
| lru               |     1.8 |     1.8 |  3.9 |  2.2 |  1.9 | 0.5 0.8 0.9 |
| knucleotide       |     4.3 |     4.3 |  5.4 |  2.5 |  2.1 | 0.8 1.7 2.1 |
| json-serde        |     1.8 |     1.8 |  9.4 |  2.0 |  1.9 | 0.2 0.9 0.9 |
| json-serde-typed  |     2.0 |     2.0 |  9.4 |  1.9 |  1.9 | 0.2 1.0 1.0 |
| regex-redux       |     2.1 |     2.1 |  4.9 |  2.2 |  3.9 | 0.4 0.5 0.9 |
| nbody             |     1.5 |     1.5 |  3.8 |  1.7 |  1.7 | 0.4 0.9 0.9 |
| spectral-norm     |     1.6 |     1.6 |  4.1 |  1.7 |  1.7 | 0.4 0.9 0.9 |
| mandelbrot        |     2.1 |     2.1 |  4.4 |  2.1 |  2.2 | 0.5 1.0 1.0 |
| edigits           |     3.5 |     3.2 |  8.2 |  2.8 |  3.0 | 0.4 1.2 1.2 |
| components        |    37.8 |    37.9 | 71.3 | 31.2 | 29.8 | 0.5 1.2 1.3 |
| particles         |     7.3 |     7.3 | 11.8 |  6.6 |  6.7 | 0.6 1.1 1.1 |
| wordcount         |     5.6 |     5.8 | 13.7 |  5.8 |  6.0 | 0.4 1.0 1.0 |
| orders            |    14.3 |    14.4 | 28.8 | 11.8 | 12.3 | 0.5 1.2 1.2 |
| fibonacci         |     1.6 |     1.6 |  3.7 |  1.7 |  1.7 | 0.4 0.9 1.0 |
| loops             |     1.6 |     1.6 |  3.8 |  1.7 |  1.7 | 0.4 0.9 1.0 |
| levenshtein       |     2.2 |     2.7 |  8.7 |  1.9 |  2.3 | 0.3 1.2 1.4 |
| fannkuch-redux-mt |     2.3 |     2.3 |  4.8 |  1.9 |  2.1 | 0.5 1.1 1.2 |
| binarytrees-mt    |    66.2 |    66.2 | 86.4 | 66.2 | 34.2 | 0.8 1.0 1.9 |
| mandelbrot-mt     |    44.9 |    44.5 | 36.0 | 32.4 | 32.7 | 1.2 1.4 1.4 |
| spectral-norm-mt  |     2.3 |     2.3 |  7.3 |  2.0 |  2.3 | 0.3 1.0 1.2 |
