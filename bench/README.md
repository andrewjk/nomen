# Nomen Benchmark Suite

## Converted Benchmarks

These benchmarks have been converted to Nomen and are included in `benchmark.sh`.

| Benchmark        | Nomen | Go  | Zig | Notes                                                                    |
| ---------------- | ----- | --- | --- | ------------------------------------------------------------------------ |
| pidigits         | ✅    | ✅  | ✅  | BigInt digit computation                                                 |
| helloworld       | ✅    | ✅  | -   | Trivial startup test                                                     |
| fannkuch-redux   | ✅    | ✅  | -   | Permutation/flip counting (Mazurov algorithm in every language)          |
| binarytrees      | ✅    | ✅  | -   | Recursive tree allocation using classes                                  |
| merkletrees      | ✅    | ✅  | -   | Merkle tree hash computation using classes                               |
| nsieve           | ✅    | ✅  | -   | Sieve of Eratosthenes, one flag byte per number (same in every language) |
| lru              | ✅    | ✅  | -   | LRU cache: a Map from key to node plus the library LinkedList            |
| knucleotide      | ✅    | ✅  | -   | DNA k-mer frequency counting: a hash map per k over 2-bit packed keys    |
| json-serde       | ✅    | ✅  | ✅  | GeoJSON parse + serialize via generic JSON values (untyped/DOM row)      |
| json-serde-typed | ✅    | ✅  | ✅  | GeoJSON decode into structs + encode (typed row)                         |
| regex-redux      | ✅    | ✅  | -   | FASTA sequence regex counting and substitution                           |
| components       | ✅    | ✅  | ✅  | Connected components of a sparse graph: indirect int loads and stores    |
| particles        | ✅    | ✅  | ✅  | Particle step over four parallel float lists (a struct of arrays)        |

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
> lengths. The lengths differ slightly between languages (float formatting,
> key order), so compare each language against itself. In the DOM row every
> language reads each number's value and writes the document back from those
> values, and builds a new document on every pass: Nomen parses into a new
> `JsonTree` each time, as the references build a new map or `Value`. (Objects
> differ in shape: Nomen keeps an object's keys as a list, where Go, Rust and
> Zig build a hash map or B-tree.)

## Same work in every language

Every row without `-mt` is single-threaded in every language: no program
spawns threads, Go runs under `GOMAXPROCS=1` and Rust under
`RAYON_NUM_THREADS=1`. Each row also runs the same algorithm everywhere:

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
- **json-serde / json-serde-typed**: see the note above.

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
also measures the cost of starting and joining tasks. Its Nomen version sends
each band back over a `Channel` as a struct holding a fixed `float[128]`:
a task can't return a `Buffer<float>` yet (FOLLOWUP.md). Zig spawns one
thread per core for each product instead of keeping a pool.

There is no `-mt` row for knucleotide or regex-redux (runs of 3–17 ms) or for
nbody (5 bodies, inherently sequential).

## Not Converted

The remaining Go benchmarks require language features or standard library support that Nomen does not currently have.

### Needs floating-point arrays and/or math functions

| Benchmark         | What's needed                                                                                                                                                          |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **mandelbrot**    | Float64 arrays for pixel data, MD5 hash for output verification. Core computation is just float arithmetic in a loop.                                                  |
| **nbody**         | Float struct fields work, but needs `sqrt()` (could use inline C). No float arrays needed — uses structs. Feasible with a small inline C sqrt helper.                  |
| **spectral-norm** | Float64 arrays for vector math, `sqrt()` for final result. Would need a Buffer-based float array abstraction or inline C helpers.                                      |
| **edigits**       | BigInt operations work, but the stopping criterion uses `math.Log`, `math.Pi`, and `math.Ln10`. Would need inline C for these floating-point math constants/functions. |

### Needs random number generation

| Benchmark | What's needed                                                                                                                                                                                                              |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **fasta** | A simple LCG random number generator (the Go version implements its own). Also needs buffered string output. The concurrent Go version would need to be simplified to single-threaded. Feasible with inline C for the RNG. |

### Needs concurrency primitives

| Benchmark            | What's needed                                                                                                                                   |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **coro-prime-sieve** | Goroutines and channels for the daisy-chain prime sieve. Would require a completely different single-threaded algorithm (e.g., trial division). |

### Needs hash maps (partially done)

| Benchmark | What's needed                                                                                                         | Status  |
| --------- | --------------------------------------------------------------------------------------------------------------------- | ------- |
| **lru**   | Hash map (`map[K]V`) and doubly-linked list (`container/list`). Would need a custom hash map implementation in Nomen. | ✅ Done |

### Needs file I/O

_No remaining benchmarks need only file I/O._

### Needs regex engine

_No remaining benchmarks need only a regex engine._

### Needs external libraries

| Benchmark       | What's needed                                                   |
| --------------- | --------------------------------------------------------------- |
| **secp256k1**   | CGO bindings to `libsecp256k1` for elliptic curve cryptography. |
| **http-server** | HTTP server (`fasthttp`) and client (`net/http`) libraries.     |

## Easiest to Convert Next

In order of feasibility:

1. **nbody** — Only needs `sqrt()` via a small inline C helper. Struct-based float math works already.
2. **fasta** — Needs a simple LCG RNG (inline C). Single-threaded version is straightforward.
3. **edigits** — Needs `log()` and math constants (inline C). BigInt already works.
4. **mandelbrot** — Needs float64 array access pattern (could reuse Buffer with reinterpret casts).
5. **spectral-norm** — Same float array need as mandelbrot, plus sqrt.

## Compile times (methodology)

The "Compile times" table measures `compile_nomen.ts` end to end (join + parse

- check + codegen + clang assemble/link), like `go build` / `zig build-exe` /
  `cargo build` for the competitors. Since those tools are themselves prebuilt
  native binaries, the Nomen compiler is **bundled once, untimed** (esbuild → a
  self-contained ESM file in the run's temp dir, mirroring the Rust
  dependency-tree and Go build-cache warm-ups) and each timed compile runs that
  artifact with `node` — a from-source `tsx` invocation would re-transpile the
  compiler's ~140k lines of TypeScript inside every timed run, which is harness
  overhead, not compilation.

## Peak memory (methodology)

Each run-time table is followed by a "Peak resident memory, MB" table for the
same rows. After its three timed runs, every binary runs once more, untimed,
under `/usr/bin/time -l` (macOS, which reports bytes) or `/usr/bin/time -v`
(GNU, kilobytes), with the same `GOMAXPROCS` / `RAYON_NUM_THREADS` settings,
and the table shows that run's maximum resident set size. A failed run shows
`-`. This is the measure bench2 reports through hyperfine.
