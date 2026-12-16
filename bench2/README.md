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
fetches upstream at a pinned commit (48fce55) into `~/.cache/nomen_bench2`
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
  - Costs are `int` (64-bit). Upstream's Rust and Zig use `u32` and Go uses
    `int`.

Like upstream's `run-legacy.sh`, this times whole processes, startup
included, so for the three compute benchmarks the time is almost all kernel.

## Results

Apple M2 (16 GB), macOS 27.2, 10 runs after 2 warmups. Toolchains: go 1.26.3,
rustc 1.93.0, zig 0.16.0-dev.3061, Apple clang 21.0.0, hyperfine 2.0.0.

Wall time, mean ± stddev in ms:

| Benchmark   |      Nomen/A |     Nomen/C |           Go |         Zig |        Rust |     Compare |
| ----------- | -----------: | ----------: | -----------: | ----------: | ----------: | ----------: |
| fibonacci   |  725.8 ± 2.1 | 446.9 ± 0.6 |  685.0 ± 1.9 | 463.7 ± 2.9 | 448.2 ± 0.4 | 1.1 1.6 1.6 |
| loops       | 971.0 ± 16.8 | 581.7 ± 1.0 | 1923.5 ± 6.2 | 592.9 ± 1.3 | 580.1 ± 1.0 | 0.5 1.6 1.7 |
| levenshtein |  431.4 ± 0.7 | 394.0 ± 0.7 | 1082.8 ± 1.2 | 507.6 ± 0.6 | 510.8 ± 0.5 | 0.4 0.8 0.8 |
| hello-world |    1.5 ± 0.0 |   1.5 ± 0.0 |    2.1 ± 0.0 |   1.5 ± 0.0 |   1.7 ± 0.0 | 0.7 0.9 1.0 |

Peak resident memory, MB:

| Benchmark   | Nomen/A | Nomen/C |  Go | Zig | Rust |     Compare |
| ----------- | ------: | ------: | --: | --: | ---: | ----------: |
| fibonacci   |     1.6 |     1.6 | 4.0 | 1.7 |  1.7 | 0.4 0.9 0.9 |
| loops       |     1.6 |     1.6 | 4.1 | 1.7 |  1.7 | 0.4 0.9 0.9 |
| levenshtein |     2.2 |     2.5 | 9.3 | 1.9 |  2.3 | 0.3 1.1 1.3 |
| hello-world |     1.6 |     1.6 | 4.1 | 1.6 |  1.7 | 0.4 0.9 1.0 |

Compare is the slower Nomen backend's figure divided by each other
language's, slowest language first: above 1.0 Nomen is behind it, below 1.0
ahead of it.

## Reading it

- **C backend**: level with the fastest of Go, Zig and Rust on fibonacci
  and loops (clang does the work, as LLVM does for Rust and Zig), ahead of
  Go everywhere, and fastest of all on levenshtein (394 ms, 22% ahead of
  Zig). The generated C is compiled with `-fwrapv` (SPEC's integer overflow
  wraps), which cost this loop 20% until the backend started applying the
  cell's loop-carried minimum last (src/build_common/reorder_minmax_updates.ts),
  taking one compare-and-select off the cell-to-cell dependency.
- **levenshtein** was 2.4× behind in the first version of this port. That
  version proved its indexes with a guard on every cell and alternated its
  rows through a helper that took them as parameters, so clang reloaded
  both rows' lengths and data pointers on every cell. Three compiler fixes
  let it be written the way the other languages write it:
  - swapping two arrays through a `mv` temporary no longer double-frees;
  - an array's length contract proves indexes through a named length
    (`const len = m + 1`, `Array.with(0, len)`, `for i of 1..len`);
  - a `const` defined as `x + k` bounds a range loop by its definition, so
    `s1.at(i - 1)` proves with `i < len`.
- **aarch64 backend**: ahead of Go, Zig and Rust on levenshtein (431 ms,
  15% ahead of Zig) now that the hand edits in the profile below are compiler
  passes. fibonacci and loops are 1.6× and 1.7× behind: fibonacci gained 15% from
  accumulator tail-recursion elimination (`fib(n - 1) + fib(n - 2)` makes
  one call per level and loops on the other), loops 3.5× from carrying its
  values in registers, but clang still unrolls and vectorizes further.
- **Memory**: levenshtein peaks at 2.2 MB, within Zig and Rust's range. It
  was 6 MB while `import System` linked the whole namespace; imports now
  link only the types a program uses.

## Profile: the aarch64 levenshtein loop

The inner loop is about 30 instructions per cell against clang's 13. Each
change below was made by hand to the generated assembly, relinked and
timed (best of 10), each building on the one before:

| Change                                                                       |    Time |
| ---------------------------------------------------------------------------- | ------: |
| Nomen's aarch64 code as generated                                            | 1.117 s |
| loop test in registers (it went through a stack push and pop)                | 1.087 s |
| carry `curr[i - 1]` in a register instead of reloading what was just stored  | 0.916 s |
| also carry `prev[i]` as the next cell's `prev[i - 1]`                        | 0.904 s |
| also `csel`/`cset` for the minimum and the cost, instead of branches         | 0.633 s |
| clang -O3 (C backend, before `-fwrapv`)                                      | 0.512 s |
| Nomen's aarch64 code as generated now (the changes above as compiler passes) | 0.431 s |

The cell depends on its left neighbour, so the store and reload of
`curr[i - 1]` sat on the critical path every iteration. Branch-free
selects made it 16% _slower_ while that reload was still there (the
branches predict well on this input), and 30% faster once it was gone.
The rest of clang's lead is post-increment addressing and one fewer
compare per cell.

The compiler now makes three of these changes itself (all aarch64 release
passes):

- `asm_push_pop.ts`: a value pushed and popped on a straight line becomes a
  register move (the loop test);
- `asm_branch_cinc.ts`: a branch around one register move becomes `csel`
  (or `csinc` for `#1`);
- `asm_loop_carry.ts`: in a straight-line rotated loop, a load of the
  element the previous iteration stored reads a register instead.

Carrying `prev[i]` is left out: that needs the two rows proven distinct,
and it was worth only 1% by hand. With the three passes the generated loop
took 0.660 s against 1.130 s for the previous compiler, timed side by side
in one session (the C backend took 0.546 s in the same session; the
machine was busier than for the tables above, so compare within the
session). The full tables above predate these passes.
