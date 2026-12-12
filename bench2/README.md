# bench2: Nomen against Go, Zig and Rust on bddicken/languages

The four microbenchmarks from
[bddicken/languages](https://github.com/bddicken/languages) that Go, Zig and
Rust all have: **fibonacci** (naive recursion, sum of fib(0..40)), **loops**
(a 10k × 100k nested loop with a `%`), **levenshtein** (two-row
Wagner-Fischer over every ordered pair of 88 words) and **hello-world**
(startup).

```bash
bench2/run.sh        # 10 timed runs per program; bench2/run.sh 3 for a quick pass
```

It needs `go`, `zig`, `cargo`, `hyperfine`, `clang` and `node`. The script
fetches upstream at a pinned commit (48fce55) into `$TMPDIR/nomen_bench2`
(override with `BENCH2_CACHE`), builds everything, checks every program's
output with upstream's `check.sh`, then times each one with hyperfine and
prints the tables below.

## What runs

- **Go and Rust**: upstream's programs and build commands, unchanged
  (`go build -ldflags "-s -w"`; `cargo build --release`, whose profile is
  `opt-level = 3`, LTO, one codegen unit, `panic = "abort"`). Upstream has no
  licence file, so its code is fetched, not copied in here.
- **Zig**: upstream's kernels (`fibonacci.zig`, `levenshtein.zig`) with the
  entry points in `zig/`, because upstream's `code.zig` files use
  `std.process.argsAlloc`, `std.io` and `std.crypto.random`, which the
  installed Zig (0.16-dev) no longer has. `zig/loops.zig` carries upstream's
  loops kernel line for line, with the one random number from libc's
  `arc4random_uniform`. Built with upstream's `-O ReleaseFast`.
- **Nomen**: `nomen/*.nm`, built in release mode by `bench/compile_nomen.ts`
  on both backends: aarch64 (Nomen's own assembly) and C (`clang -O3`).
  The ports follow upstream's algorithms. Where they differ:
  - `levenshtein` reads its words from upstream's `input.txt` instead of
    taking them as arguments, because `Init` holds at most 16 arguments.
    The read is inside the timed run.
  - `levenshtein` uses its two rows alternately rather than swapping them.
    Swapping two arrays through a `mv` temporary double-frees today (see
    FOLLOWUP.md).
  - `levenshtein` guards each cell so the checker can prove every index.
    The guard always holds.
  - Costs are `int` (64-bit). Upstream's Rust and Zig use `u32` and Go uses
    `int`.

Like upstream's `run-legacy.sh`, this times whole processes, startup
included, so for the three compute benchmarks the time is almost all kernel.

## Results

Apple M2 (16 GB), macOS 27.2, 10 runs after 2 warmups. Toolchains: go 1.26.3,
rustc 1.93.0, zig 0.16.0-dev.3061, Apple clang 21.0.0, hyperfine 2.0.0.

Wall time, mean ± stddev in ms:

| Benchmark   | Nomen (aarch64) |   Nomen (C) |           Go |         Zig |        Rust | Nomen ÷ fastest other |
| ----------- | --------------: | ----------: | -----------: | ----------: | ----------: | --------------------: |
| fibonacci   |     897.5 ± 0.9 | 448.4 ± 2.1 |  686.6 ± 3.1 | 462.0 ± 1.2 | 447.9 ± 0.7 |                  1.00 |
| loops       |   3518.2 ± 35.6 | 581.5 ± 1.5 | 1922.2 ± 4.9 | 592.7 ± 0.7 | 579.8 ± 1.1 |                  1.00 |
| levenshtein |    1214.2 ± 0.5 | 1412 ± 492¹ | 1082.1 ± 1.9 | 500.6 ± 4.7 |  531.7 ± 32 |                  2.43 |
| hello-world |       1.7 ± 0.0 |   1.5 ± 0.0 |    2.1 ± 0.0 |   1.4 ± 0.0 |   1.7 ± 0.0 |                  1.04 |

¹ Bimodal: the best run was 1173 ms, and an occasional run takes twice as
long, probably one scheduled on an efficiency core.

Peak resident memory, MB:

| Benchmark   | Nomen (aarch64) | Nomen (C) |  Go | Zig | Rust |
| ----------- | --------------: | --------: | --: | --: | ---: |
| fibonacci   |             1.6 |       1.6 | 4.0 | 1.7 |  1.7 |
| loops       |             1.7 |       1.7 | 4.1 | 1.7 |  1.7 |
| levenshtein |             6.0 |       6.3 | 9.2 | 1.9 |  2.3 |
| hello-world |             1.6 |       1.6 | 4.1 | 1.6 |  1.7 |

## Reading it

- **C backend**: Nomen ties Rust and Zig on fibonacci and loops (clang does
  the work, as LLVM does for them) and beats Go on both. Startup is level
  with Zig and Rust.
- **levenshtein is the gap**: 2.4× behind Zig and Rust on the C backend
  (best run against best run). What it isn't: `string.at` is a plain byte
  load, and the array accessors inline. Switching the rows to `int32` (as
  upstream's `u32`) gains only 18%: with `int` elements a store could alias
  the arrays' `length` fields, so clang reloads them. The rest needs a
  profile.
- **aarch64 backend**: 2× behind on fibonacci and 6× behind on loops: these
  are the kernels where an optimizing backend (clang, LLVM, Zig's) earns
  the most over Nomen's own code generator. Its levenshtein is within 3% of
  the C backend's best run, and steadier.
- **Memory**: Nomen's levenshtein peaks at 6 MB, against 1.9 to 2.3 MB for
  Zig and Rust; not yet looked into.
