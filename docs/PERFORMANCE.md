# PERFORMANCE.md — Nomen vs Go, Rust and Zig

> **About 0.19 and before.** This describes the compiler that was written in TypeScript. The reasoning may still be of use, but the
> files and tests that it names are gone. The compiler is in [`compiler/`](../compiler/README.md) now.

_Scoreboard (§1): re-measured 2026-11-30, compiler at `f2bd4413`, after the
fairness pass in §6 and the aarch64 loop work in §4. Apple M2 (4 performance +
4 efficiency cores, 16 GB), macOS 27.2._

_The analysis in §3–§5 and §7 was written against the first snapshot
(2026-11-29, `e8cef402`): its per-benchmark numbers and line references are
from that tree, and on the rows §6 changed (nsieve, knucleotide, json-serde,
pidigits, fannkuch-redux) the work compared is different now. §7 items 1
(the peephole on method bodies) and 2 (C at `-O3`) have landed and are in
the new scoreboard._

**Goal:** on every benchmark in `bench/`, Nomen beats at least two of Go, Rust
and Zig.

This document re-measures the whole suite on both native backends, explains
each remaining gap from the generated assembly/C and from profiles, and ranks
the improvements that would close the gaps. It doesn't repeat the history in
[bench/IMPROVEMENTS.md](../bench/IMPROVEMENTS.md) (53 landed items), the
landed record in [PERF.md](PERF.md), the open runtime/library list in
[PERF_TODO.md](PERF_TODO.md) or the open aarch64 list in
[ASM_TODO.md](ASM_TODO.md). Before reviving an idea, check PERF_TODO's
"Rejected" list and PERF.md's Rejected table.

## 1. Scoreboard

Wall time in milliseconds, lower is better: the minimum over 5 interleaved
rounds (method in §2). **A** = the aarch64 backend, **C** = the C backend
(clang `-O3`). A "beat" needs a margin of more than 2%; results within ±2%
are ties (≈), and ties don't count.

Every row without `-mt` runs the same algorithm in all four languages, on one
thread (§6). The four `-mt` rows run the same algorithm on all 8 cores, split
into the same chunks in every language (`bench/README.md`).

| Benchmark         | Size                  | Nomen/A | Nomen/C |    Go |   Zig |  Rust | A beats          | C beats           |
| ----------------- | --------------------- | ------: | ------: | ----: | ----: | ----: | ---------------- | ----------------- |
| pidigits          | small (1000)          |    21.5 |    15.8 |  13.3 |  31.1 |  18.1 | ✗ Zig            | **✓** Zig+Rust    |
| pidigits          | large (4000)          |     359 |     281 |   180 |   557 |   302 | ✗ Zig            | **✓** Zig+Rust    |
| helloworld        | —                     |    1.79 |    1.60 |  2.21 |  1.94 |  1.79 | **✓** Go+Zig     | **✓** Go+Zig+Rust |
| fannkuch-redux    | small (10)            |     161 |     102 |   106 |   109 |   109 | ✗ none           | **✓** Go+Zig+Rust |
| fannkuch-redux    | large (11)            |   1,971 |   1,223 | 1,271 | 1,310 | 1,303 | ✗ none           | **✓** Go+Zig+Rust |
| binarytrees       | small (15)            |     168 |     127 |   143 |   128 |   126 | ✗ none           | ✗ Go (≈Zig,Rust)  |
| binarytrees       | large (18)            |   1,768 |   1,334 | 1,765 | 1,337 | 1,294 | ✗ none (≈Go)     | ✗ Go (≈Zig)       |
| merkletrees       | small (15)            |     210 |     146 |   270 |   139 |   135 | ✗ Go             | ✗ Go              |
| merkletrees       | large (17)            |     979 |     681 | 1,354 |   645 |   626 | ✗ Go             | ✗ Go              |
| nsieve            | small (10)            |    57.4 |    48.1 |  41.4 |  39.1 |  40.5 | ✗ none           | ✗ none            |
| nsieve            | large (12)            |     326 |     306 |   275 |   266 |   276 | ✗ none           | ✗ none            |
| lru               | small (100 1000000)   |    62.9 |    34.3 |  73.1 |  22.7 |  55.0 | ✗ Go             | **✓** Go+Rust     |
| lru               | large (1000 20000000) |   1,420 |     847 | 1,758 |   456 | 1,083 | ✗ Go             | **✓** Go+Rust     |
| knucleotide       | —                     |    15.2 |    6.06 |  11.9 |  5.49 |  6.59 | ✗ none           | **✓** Go+Rust     |
| json-serde        | small (1000)          |    9.51 |    4.29 |  14.1 |  6.77 |  4.56 | ✗ Go             | **✓** Go+Zig+Rust |
| json-serde        | large (25000)         |     198 |    71.4 |   298 |   122 |  71.7 | ✗ Go             | **✓** Go+Zig      |
| json-serde-typed  | small (1000)          |    5.44 |    3.69 |  11.7 |  4.94 |  3.52 | ✗ Go             | **✓** Go+Zig      |
| json-serde-typed  | large (25000)         |    96.9 |    54.0 |   239 |  77.4 |  47.3 | ✗ Go             | **✓** Go+Zig      |
| regex-redux       | —                     |    10.8 |    5.61 |  14.1 |  17.0 |  2.80 | **✓** Go+Zig     | **✓** Go+Zig      |
| nbody             | small (500000)        |    22.4 |    19.5 |  34.6 |  19.2 |  13.8 | ✗ Go             | ✗ Go (≈Zig)       |
| nbody             | large (5000000)       |     211 |     183 |   328 |   177 |   124 | ✗ Go             | ✗ Go              |
| spectral-norm     | small (500)           |    10.0 |    9.71 |  10.6 |  10.2 |  7.93 | **✓** Go+Zig     | **✓** Go+Zig      |
| spectral-norm     | large (1500)          |    81.3 |    80.3 |  81.2 |  81.1 |  59.0 | ✗ none (≈Go,Zig) | ✗ none (≈Go,Zig)  |
| mandelbrot        | small (1000)          |    17.6 |    25.0 |  96.2 |  13.4 |  13.0 | ✗ Go             | ✗ Go              |
| mandelbrot        | large (2000)          |    64.3 |    93.9 |   370 |  45.9 |  45.7 | ✗ Go             | ✗ Go              |
| edigits           | small (20000)         |    9.39 |    6.53 |  4.10 |  17.2 |  3.99 | ✗ Zig            | ✗ Zig             |
| edigits           | large (50000)         |    35.3 |    24.2 |  9.30 |  87.5 |  10.7 | ✗ Zig            | ✗ Zig             |
| fannkuch-redux-mt | small (10)            |    29.0 |    18.6 |  22.2 |  19.3 |  19.1 | ✗ none           | **✓** Go+Zig+Rust |
| fannkuch-redux-mt | large (11)            |     343 |     208 |   219 |   213 |   212 | ✗ none           | **✓** Go+Zig+Rust |
| binarytrees-mt    | small (18)            |     491 |     439 |   433 |   341 |   452 | ✗ none           | ✗ Rust (≈Go)      |
| binarytrees-mt    | large (19)            |     901 |     812 |   868 |   683 |   813 | ✗ none           | ✗ Go (≈Rust)      |
| mandelbrot-mt     | small (4000)          |    51.3 |    87.1 |   236 |  36.3 |  39.3 | ✗ Go             | ✗ Go              |
| mandelbrot-mt     | large (16000)         |     853 |   1,578 | 3,745 |   541 |   583 | ✗ Go             | ✗ Go              |
| spectral-norm-mt  | small (4000)          |     109 |     101 |   107 |   105 |  88.1 | ✗ none (≈Go)     | **✓** Go+Zig      |
| spectral-norm-mt  | large (8000)          |     422 |     380 |   414 |   402 |   329 | ✗ none (≈Go)     | **✓** Go+Zig      |

Notes on the table:

- **Load:** measured with the load average between 2 and 12 and 71–93% of
  the CPU idle. The `-mt` rows use every core, so treat them as ±10%.
- **Since `13b4163b`** (the previous measurement): `Map.add` (one probe per
  count) and the aarch64 loop work in §4.2, §4.4, §4.6, §4.8 and §4.9. On
  aarch64, interleaved against the previous build: knucleotide 41 → 15 ms,
  pidigits −20%, nsieve −15% (large) to −22% (small), lru −13 to −15%,
  regex-redux −15%, fannkuch-redux-mt −13%, edigits −7%, fannkuch-redux −3%.
  The other rows moved less than 2%. C gained on knucleotide (7.8 → 6.1 ms)
  from `Map.add` and the inlined `int.hash`.
- **Rows whose work changed in §6:**
  - nsieve: Nomen's ~2× win was the algorithm; on the shared one it loses.
  - fannkuch-redux: Go runs on one core now (343 → 1,344 ms at size 11).
  - pidigits: Go uses the shared formulation (128 → 183 ms).
  - knucleotide: Nomen builds a hash map per k, as the others do.
  - json-serde and json-serde-typed: the references no longer keep n
    documents and md5 them, so they got faster.
- **spectral-norm, Zig:** the sequential Zig program's final loop read
  `u[i] * v[i]` with the stale outer `i` instead of `j`. It printed the
  right digits only because the vector had converged. It is fixed now, at no
  measurable cost.
- **spectral-norm-mt** is the one `-mt` row that joins often: 40 products,
  each split into 128-row bands. Nomen's 5× speed-up (C, 4000) matches the
  references', so the pool's start-and-join cost doesn't show at this size.
- **json lengths differ by language.** Each serializer formats floats and
  orders keys its own way, and Nomen's typed row writes fewer bytes (461 vs
  654), so those rows compare similar rather than identical work.

**Bottom line**

- **C backend:** meets the goal at both sizes on 8 of 15 single-threaded
  benchmarks: pidigits, helloworld, fannkuch-redux, lru, knucleotide,
  json-serde, json-serde-typed and regex-redux. spectral-norm passes small
  and ties Go and Zig at large. It fails binarytrees, merkletrees, nsieve,
  nbody, mandelbrot and edigits. Of the `-mt` rows it passes
  fannkuch-redux-mt and spectral-norm-mt, and fails binarytrees-mt and
  mandelbrot-mt.
- **aarch64 backend:** meets the goal on 2 of 15 (helloworld and
  regex-redux), plus spectral-norm at small, and on none of the `-mt` rows.
- **The aarch64 backend is still the biggest lever.** On the same Nomen
  program it is 1.3–2.8× slower than C on 10 of the 15 single-threaded
  benchmarks: json-serde 2.2–2.8×, knucleotide 2.5× (`Map.find_slot` is
  still a call, and its parameters stay in memory: §4.7, §4.9), regex-redux
  1.9×, lru 1.7–1.8×, json-serde-typed 1.5–1.8×, fannkuch-redux 1.6×,
  edigits 1.4–1.5×, merkletrees 1.4×, pidigits 1.3–1.4× and binarytrees
  1.3×. nsieve is now within 7% (large) and 19% (small). Bringing A to C's
  level would make pidigits, fannkuch-redux, lru, knucleotide, json-serde,
  json-serde-typed, fannkuch-redux-mt and spectral-norm-mt pass on aarch64
  as well.
- **nsieve fails on both backends:** C takes 306 ms at large, against
  266–276 ms for the others, even though clang proves the bounds guard
  redundant and unrolls the outer loop.
- **Still failing on both backends, for the reasons in §5 and §7:**
  binarytrees and merkletrees (object layout and per-node work), nbody and
  mandelbrot (rolled kernels with state kept in memory), and edigits (BigInt
  algorithms). The `-mt` rows add the same pattern: binarytrees-mt loses to
  Zig, and mandelbrot-mt to Zig and Rust.

## 2. How the numbers were taken

- **Builds.**
  - Nomen: `bench/compile_nomen.ts` in release mode, the same path as
    `bench/benchmark.sh`. aarch64 = the always-on codegen passes plus the
    release cleanup passes; the `.s` file is assembled as-is. C = one
    translation unit through `clang -O2`.
  - The binaries were rebuilt from a clean `git archive` of `e8cef402` and
    are byte-identical (`.s` and `.m`) to the ones measured.
  - Go 1.26.3: `go build`. Zig 0.16.0-dev.3061: `-O ReleaseFast`, native CPU.
    Rust 1.93.0: `cargo build --release` with `lto = true` and
    `codegen-units = 1` (opt-level 3). Apple clang 21.0.0.
  - Thread settings match `bench/benchmark.sh`: `GOMAXPROCS=1` and
    `RAYON_NUM_THREADS=1`.
- **Sizes** are `bench/benchmark.sh`'s small and large rows.
- **Harness.** A small script, so that runs could be interleaved and gated on
  machine load:
  - all five implementations run round-robin, after one untimed warm-up
    each;
  - 5 rounds, or 3 when a run takes more than 1.5 s;
  - wall time comes from `posix_spawn` plus `wait4`, which also gives user/sys
    CPU time and peak RSS;
  - the reported value is the minimum per implementation, and the
    median/minimum spread was below 2% on almost every row.
  - All outputs were checked against each other: the Nomen backends agree
    with each other and with the references, apart from formatting (Nomen
    prints checksums where the references print MD5 hashes or formatted
    tables).
- **Load.** This machine is shared with other agent sessions that run the
  full test suite.
  - The harness never takes the suite lock. It waits until no
    `nomen-full-test.lock` exists and the CPU is at least 70% idle before each
    row, and it retries a row if the lock appears mid-row.
  - Run 1 overlapped a full suite and was discarded.
  - Run 2 (18:35–18:41) started just after another session's full suite
    (18:27–18:35). Instant idle was 71–93% at every row start, but the
    1-minute load average was still decaying from 39, and a few small rows
    were noisy (json-serde small: median 1.3–1.5× the minimum).
  - Run 3 (18:50–18:54) started just after a second full suite
    (18:41–18:49). Instant idle was 84–93% at every row start, and the
    median was within 2% of the minimum on every row except helloworld.
  - The two runs agree on every verdict. Run 3 was 0–4% faster across all
    five implementations (the quieter machine), so the scoreboard's best-of
    values are mostly run 3's.
- **Caveat.** Absolute numbers taken in agent shells are context-dependent
  (PERF_TODO's "Measuring" note): allocation-heavy code can read
  slower here than in an interactive terminal. Compare ratios, not absolute
  times, against your own runs.

## 3. The benchmarks

Each entry gives what the benchmark stresses, how each backend stands at the
large size, why it is slower where it is, and what would fix it. Numbers in
§7 refer to the prioritised list.

### pidigits — BigInt spigot

- **What it measures:** Gibbons' unbounded spigot for π. BigInt
  multiplication by small and medium operands, big-by-big division with
  single-limb quotients, and add/sub.
- **Same work?** Nomen mirrors the Rust reference statement for statement
  (n1/n2/d, two divisions per step). Go uses the Benchmarks Game "#2"
  formulation (accum/numer/denom, which divides only after a term passes
  the `accum > numer` test) on math/big, whose inner loops are hand-written
  assembly. Go's 2.3× lead over Rust is algorithm plus assembly; don't chase
  it.
- **Result (large):** A 479, C 279, Go 128, Zig 556, Rust 300.
  - C passes (beats Rust by 7% and Zig by 2×).
  - A beats only Zig. To pass, A must get under Rust: 1.6× faster.
- **Why A is slower.** Nearly all the time is in BigInt limb loops (methods
  of `core/System/BigInt.nm`). The single-limb multiply loop
  (`BigInt.mul_to`) is about 40 instructions per limb on aarch64 and about
  15 under clang, and its carry chain is three dependent instructions per
  limb instead of one:

  ```
  .while_51:                        ; aarch64 (BigInt_mul_to, abridged)
  mov x2, x26                       ; dead staging moves
  mov x1, x23
  cmp x23, x26
  b.lt .Lcb_3
  mov x2, #0                        ; literal staged through a register
  mov x1, x24
  cmp x24, x2
  cset x0, ne                       ; unfused cset/cmp/beq (method body)
  cmp x0, #0
  beq .end_while_51
  .Lcb_3:
  ...
  ldr x1, [x29, #120]               ; loop-invariant pointer reloaded each limb
  ldr x0, [x1, x23, lsl #3]
  ...
  umulh x0, x25, x12
  adds x12, x13, x24
  mov x0, #0
  cset x0, hs                       ; carry: adds -> cset -> add (3-cycle chain)
  add x24, x15, x0
  str x0, [x29, #160]               ; dead spill of c1
  str x12, [x28, x23, lsl #3]
  mov x2, #0
  mov x1, x12
  cmp x12, x2                       ; `result != 0` again via cset/cmp/beq
  cset x0, ne
  cmp x0, #0
  beq end_136
  ...

  ; clang -O2 on the C backend's output for the same loop:
  ldr x12, [x10, x13, lsl #3]
  mul x14, x12, x20
  umulh x12, x12, x20
  adds x11, x14, x11
  str x11, [x8, x13, lsl #3]
  cinc x11, x12, hs                 ; carry: adds -> cinc (1-cycle chain)
  add x12, x13, #0x1
  csinc x9, x9, x13, eq             ; last_nonzero without a branch
  cmp x12, x21
  b.lt ...
  cbnz x11, ...
  ```

  Each line maps to a root cause in §4:
  - BigInt's methods skip the per-function peephole (§4.1).
  - The loop body contains an `if`, so none of the loop passes run (§4.2).
  - Literal operands go through registers (§4.3).
  - The invariant pointer has no register (§4.4).

- **Fixes:** §7 items 1, 4, 5, 11 and 12 for the code generator. Item 7 is
  a cheap library-side step: make the BigInt limb loops branch-free so the
  existing single-block passes fire.

### fannkuch-redux — permutation flipping

- **What it measures:** generates permutations and reverses prefixes. A
  tight integer loop over a small stack array.
- **Result (large):** A 2,041, C 1,229, Go 343 (4 threads), Zig 2,405,
  Rust 1,452.
  - C passes (beats Zig and Rust).
  - A beats only Zig. To beat Rust, A must cut its time by 30%.
- **Why A is slower.** The inner flip loop is 22 instructions; the same loop
  under clang is about 8.

  ```
  .while_17:
  ldr x2, [x29, #656]          ; `hi` lives in a frame slot
  cmp x27, x2
  b.ge .end_while_17
  add x9, x29, #328            ; stack-array base, recomputed per access (x4)
  ldr x0, [x9, x27, lsl #3]
  ldr x1, [x29, #656]          ; hi reloaded
  mov x16, x0
  add x9, x29, #328
  ldr x0, [x9, x1, lsl #3]
  mov x17, x0
  add x9, x29, #328
  str x17, [x9, x27, lsl #3]
  add x9, x29, #328
  ldr x1, [x29, #656]          ; hi reloaded
  str x16, [x9, x1, lsl #3]
  add x27, x27, #1
  add x1, x29, #656            ; dead address of `hi` (emit_var_address)
  ldr x1, [x29, #656]
  mov x0, #1                   ; `hi -= 1` without an immediate form
  sub x0, x1, x0
  add x1, x29, #656            ; dead again
  str x0, [x29, #656]          ; loop-carried store -> next iteration's load
  b .while_17
  ```

  This loop is a valid single-block cycle, but loop-slot promotion
  (`asm_loop_promote.ts`) still can't move `hi` into a register, for two
  reasons:
  - The dead `add x1, x29, #656` that compound assignment emits (through
    `emit_var_address`, `utils/stack_var.ts:68`) counts as an address
    escape, and any escape disqualifies the slot.
  - The pass only has `x16`/`x17` to work with, and both already hold `tmp`
    and the swap value.

  The result is four loads and a store per iteration on the loop-carried
  value, so every iteration waits on store-to-load forwarding.

- **Fixes:** §7 items 5 and 8 (immediate operands; no dead address
  materialization for scalar compound assignment, more promotion registers,
  invariant frame addresses hoisted). Expected: the flip loop goes from
  22 to about 9 instructions, which would put A near C and past Rust.

### binarytrees — allocate, walk and free binary trees

- **What it measures:** builds, checks and frees complete binary trees
  (depth 4 to n), plus one long-lived tree. malloc/free, pointer chasing and
  recursion.
- **Result (large):** A 1,773, C 1,379, Go 1,785, Zig 1,339, Rust 1,300.
  - A ties Go and beats nobody.
  - C beats only Go. It is 3% behind Zig and 6% behind Rust.
- **Per-node work is the gap.**
  - **Node size matters less than it looks.** Each node is a
    `Box<TreeNode>` of 32 bytes: the Box's own `_vt` word plus
    `TreeNode { _vt, left, right }`. Rust's node is 16 bytes (two
    niche-optimized `Option<Box<_>>`, 17.8 MB peak RSS against Nomen's
    33.9 MB). But Zig's node is also 32 bytes (it carries a 16-byte
    `Allocator` handle) and Zig is within 3% of Rust. So the C backend's
    3–6% deficit is per-node instructions, not bytes.
  - **Profile.** malloc/free costs the same on both backends: about
    770–800 samples (1 ms each), which is 75% of the C build's run. What
    differs is Nomen's own code: about 200 samples on C against about 580
    on A. On A, `check_node`, `create_tree`, `TreeNode_destroy`,
    `TreeNode_init` and `__nomen_weak_invalidate` are all out-of-line
    calls; the last returns at once and still takes 4.1% (now guarded
    inline: see §5, weak-handle invalidation).
  - **Out-of-line constructors (A)** (now inlined: §4.6). Each node calls
    `TreeNode_init` and `Box_TreeNode_init`. `TreeNode_init` is a 13-instruction leaf that saves
    an unused `x19`, stores the header word twice (`str xzr, [x0]`, then
    `mov x9, #1; str x9, [x0]`) and zeroes each field through `x1`.
  - **Dead drop paths.** `create_tree` has 18 `bl Box_TreeNode_destroy` and
    20 `bl _free` call sites: "destroy the previous value" and drop-flag
    paths for fields that a fresh `TreeNode()` has just set to null. (The
    "destroy the previous value" blocks are gone: §7 item 10.)
  - **Stack spills in the destructor.** `TreeNode_destroy` pushes each child
    pointer to the stack around its calls instead of keeping it in a
    callee-saved register.
  - The allocator itself was already tried and is not the problem (PERF_TODO's
    Rejected list: reverted, neutral on P-cores).
- **Fixes:** §7 item 10: inline leaf constructors, build boxes in place,
  elide known-null drop paths. Known-null elision removes per-node branches
  on both backends, so it is the item that can cover C's 3–6%.
  Building C at `-O3` (item 2) measured −3% to −4%, which brings C level
  with Zig: a tie, not yet a win. On A, item 6 removed the
  `__nomen_weak_invalidate` call per Box destroy (§5). Header elision (item 17)
  is secondary here.

### merkletrees — trees plus hashing

- **What it measures:** builds a tree like binarytrees, then hashes it
  recursively and checks it.
- **Result (large):** A 973, C 688, Go 1,361, Zig 647, Rust 627.
  - Both backends beat only Go. C is 6% behind Zig and 10% behind Rust.
- **Why:** the same per-node costs as binarytrees, on a bigger node.
  `MerkleNode` is 48 bytes (header word, hash, value, two flags padded to a
  word, two children) and its Box adds another header word: 56 bytes, which
  lands in malloc's 64-byte class. Rust's node is 48 bytes. Peak RSS is
  58 MB for Nomen against 34 MB for Zig and 26 MB for Rust.
- **Fixes:** §7 items 10 and 17. Item 17 is worth more here than in
  binarytrees, because it moves each node down a malloc size class.

### nsieve — sieve of Eratosthenes

- **What it measures:** sieve counts at three sizes.
- **Result (large):** A 326, C 306, Go 275, Zig 266, Rust 276. Both
  backends lose to all three.
- **Same work now (§6, item 18).** The earlier 2× win came from the Nomen
  source bit-packing its flags and sieving odd numbers only. Every language
  now uses one flag per number, all i from 2, crossing off from 2·i. What
  is left is codegen: C is 11% behind Zig even though clang proves the
  bounds guard redundant (§1).

### lru — LRU cache over a hash map

- **What it measures:** a fixed-size LRU cache (a hash map plus an
  index-linked list) driven by a pseudo-random get/put stream.
- **Changed 2026-12-16.** The Nomen program used to preallocate four
  `Buffer<int>` arrays and call `internal` Buffer methods, where Go, Rust and
  Zig add a node per entry. It now uses the System library's `LinkedList`
  through public calls, adding a node per new key until the cache is full,
  as the references do. Measured side by side, this changed Nomen's time by
  under 10%. The timings and profile below were taken before the change; they
  still describe where the time goes, but not to the millisecond.
- **Result (large):** A 1,420, C 847, Go 1,758, Zig 456, Rust 1,083 (the
  table above).
  - C passes (beats Go and Rust).
  - A beats only Go, by 19%. To beat Rust, A must cut its time by 25%.
- **Why A is slower than C.** Every hot instruction is in a method:
  `LRU.get`/`put`/`unlink`/`push_back`, the `LinkedList` link accessors
  (`next_at`/`previous_at`/`set_next`/`set_previous`) and
  `Map.get_or`/`set`/`remove`/`find_slot`. So:
  - every guard in them pays the unfused `cset/cmp/beq` (§4.1);
  - the probe loops contain branches, so no loop pass applies (§4.2);
  - inlined method calls bind their parameters through `x19`/`x20`
    push/pop pairs.

- **Profile** (A: 1,340 samples; C: 655).
  - `Map.find_slot` alone is 46.5% on A, as many samples as the C build's
    whole run. On C it is inlined into `LRU.get`/`put`.
  - `Map.remove` (backward-shift deletion) is 27%, and `int_hash` (2.8%) is
    another out-of-line call on A.
  - The probe loop is about 45 instructions per probed slot:
    - it reloads `key` and `cap` from the frame (§4.7);
    - it reloads each buffer's data pointer through `self` on every probe;
    - it contains a dead `bl _memcpy`, the unfolded arm of the inlined
      generic `Buffer.load` (§4.8). That dead call makes the loop
      non-call-free, which shuts off the loop passes and the caller-saved
      pool.
- **Why Zig is 2× faster than everyone** (not profiled). Its LRU is an
  intrusive doubly linked list keyed through `std.HashMap`. That map checks
  a one-byte fingerprint per slot before touching any key, and keeps
  metadata, keys and values in one allocation. A Nomen `Map` keeps three
  separately allocated parallel buffers (`keys`, `values` and `used`, the
  control words; four before item 14's first step), so a probe can touch
  three cache lines.
- **Fixes:** §7 items 1, 3, 5 and 6 for A have landed, and item 4 was tried
  and dropped. Item 14 (Map layout) helps both backends; its first step has
  landed (below).
- **Item 14, first step landed:** Map and Set now keep one control word
  per slot (0 = empty, else the hash tag with the top bit set) instead of
  separate `used` and `hashes` buffers, so a probe loads one word per slot
  and each table allocates one buffer fewer. A new asm pass
  (`asm_logical_imm.ts`) folds the tag's staged constant into `orr x0, x0,
  #0x80000000` (any encodable and/orr/eor mask). Measured: lru −5% on A
  (1,283 → 1,222 ms) and −4% on C (887 → 850 ms); knucleotide +2% on A
  (12.6 → 12.8 ms; the hot `Map.add` is shorter, but `int.hash()` is the
  identity, so keys differing only above bit 31 now share a tag). The full interleaved layout was
  not pursued: lru's table (≤1,000 entries, ~24 KB of control words and
  keys) sits in L1, so the cache-line argument doesn't apply here, and on
  A the remaining cost is codegen (`find_slot` is still an out-of-line
  call).

### knucleotide — k-mer counting

- **What it measures:** reads a FASTA sequence and reports nucleotide and
  k-mer frequencies.
- **Result:** A 15.2, C 6.06, Go 11.9, Zig 5.49, Rust 6.59. C passes
  (beats Go and Rust); A beats none.
- **Same work now (§6, item 18).** Nomen builds a `Map<int, int>` per k,
  like the references (it used to count each requested k-mer directly).
  The input is small, so process start-up is still a large share. A's gap
  to C is `Map` code generation: `find_slot` is a call on A (§4.7, §4.9).

### json-serde — parse and serialize a JSON document

- **What it measures:** parses `sample.json` into a DOM n times and
  serializes it.
- **Result (large):** A 198, C 71.4, Go 298, Zig 122, Rust 71.7.
  - C beats all three (ties Rust).
  - A beats only Go.
- **Same work now (§6, item 18).** Every language parses and serializes
  per iteration, drops the document and sums the lengths. (The references
  used to keep all n documents alive and hash one big array, at 155–281 MB
  peak RSS.)
- **Changed 2026-12-16: the figures above understate Nomen's work.** Until
  then `JsonTree` kept each number's source text and wrote it back unchanged,
  and the benchmark reused one tree for every pass, while the references
  parse every number to a double, format it again, and build a new document
  each pass. Nomen now does both, and its output matches Go's byte for byte
  (654 per document). Measured on the C build at 25000 passes this about
  doubled Nomen's time, which puts it level with Rust and still well ahead of
  Go. Re-measure before quoting the row.
- **Why A is slower than C on identical work (2.7×).** The profiles: A
  1,091 samples, C 392.
  - `json_skip_ws` is the top function on A (14.7%) and isn't visible on C,
    where clang inlines it. On A it is a call (from 9 sites), and its loop
    spends about 30 instructions and 12 memory operations per whitespace
    character:
    - its parameters stay in frame slots and are reloaded every iteration
      (§4.7);
    - each literal compare takes three instructions
      (`mov x2, #32; mov x1, x0; cmp x0, x2`; §4.3);
    - `pos = i + 1` stores through the reloaded `ref` pointer.
  - `json_parse_number` is 12% on A.
  - Two out-of-line slot accessors (`StableList_JsonNode_slot_ptr`,
    `Buffer_JsonNode_slot_ptr`) are about 10% on A. On C they are inlined.
    (Now spliced on A too: §4.9.)
  - malloc/free/memset are about 10% on A, and about the same absolute
    time on C.
- **Fixes:** §7 items 3–6.

### json-serde-typed — JSON into typed structs

- **What it measures:** like json-serde, but parses into typed structs.
- **Result (large):** A 101, C 54.5, Go 287, Zig 101, Rust 72.6.
  - C beats all three.
  - A beats Go and ties Zig (101.1 against 101.5), so it fails at the large
    size.
- **Not the same work:** the same retain-everything difference as json-serde
  (references peak at 41–71 MB, Nomen at 2.1 MB).
- **Why A is slower:** the same code-generation costs as json-serde. On A,
  `json_read_float` is 21%, `json_skip_ws` 17.6% and `json_append_float`
  13%. All three are per-character loops of the shape shown above.
- **Fixes:** as for json-serde.

### regex-redux — regex matching and substitution

- **What it measures:** reads a 25,000-line FASTA input, counts matches for
  nine regex variants and applies five substitutions, using Nomen's own
  regex engine.
- **Result:** A 13.3, C 5.7, Go 14.3, Zig 17.2, Rust 3.0. Both backends pass
  (they beat Go and Zig).
- Rust's `regex` crate (literal prefilters plus a lazy DFA) is in a
  different class.
- The 2.3× between A and C wasn't profiled in detail. The engine's hot code
  is methods with branchy loops (§4.2), and the method peephole alone
  (§4.1) measured flat here.

### nbody — 5-body simulation

- **What it measures:** double-precision n-body integration: 10 pair
  interactions per step, each with a `sqrt` and a divide.
- **Result (large):** A 213, C 215, Go 328, Zig 177, Rust 125. Both backends
  beat only Go.
- **Unrolling is the gap.**
  - Rust fully unrolls `advance` (inlined into `main`) and SLP-vectorizes
    the 10 pair interactions: 4 `fsqrt.2d` plus 2 scalar `fsqrt`, and the
    same split for `fdiv`.
  - Zig unrolls only the inner pair loop: 4 scalar `fsqrt`/`fdiv` in its
    inlined `advance`.
  - Nomen keeps both loops rolled on both backends: clang `-O2` leaves the C
    version's `for (j = i + 1; j < 5; j++)` as a loop (1 `fsqrt` in
    `advance`).
  - Rust's source also computes `bj.mass * mag` once per pair; Nomen and Zig
    compute `dx * bj_mass * mag` per component. That is 4 extra
    multiplications per pair, a smaller effect.
- **Fixes:**
  - §7 item 2 (C backend at `-O3`), measured in an A/B run: 214 → 184 ms
    (−14%). At
    `-O3` clang unrolls the inner pair loop the way Zig does (4 `fsqrt` in
    `advance`), which leaves C 4% behind Zig.
  - §7 item 16 for aarch64: fully unroll small constant-trip loop nests.
  - §7 item 9 (source): Rust's `bj_mass_mag` factoring was tried and
    measured flat to slower (it lengthens the critical path after `mag`).

### spectral-norm — eigenvalue by power iteration

- **What it measures:** repeated multiplication by an implicit matrix with
  entries `1/((i+j)(i+j+1)/2+i+1)`. Bound by floating-point divide latency.
- **Result (large):** A 81.1, C 80.2, Go 81.1, Zig 81.1, Rust 58.5. Nomen
  ties Go and Zig (within 1%) on both backends, so the goal isn't met.
- **Why Rust is faster:** `spectral-norm1.rs` blocks 4 rows at a time with
  `F64x4`, so four independent divides are in flight. Everyone else does one
  row at a time.
- **Fix (landed):** §7 item 9 (source): four column accumulators per row,
  like the Rust reference's lanes. Large is now A 63 ms and C 57 ms
  (Rust 60.5).

### mandelbrot — 8-lane escape-time kernel

- **What it measures:** a Mandelbrot bitmap, 8 pixels per group, 50
  iterations with an escape check every 5.
- **Result (large):** A 66.0, C 93.4, Go 372, Zig 47.1, Rust 46.0. Both
  backends beat only Go. (Those aarch64 numbers came from a lane allocator
  built for this kernel's exact shape; it is gone — see IMPROVEMENTS item
  52 — and the general path is about 25% slower here.)
- **Why C was slow.**
  - The lane state lived in four heap `Buffer<float>`s passed by `ref`.
    clang can't prove they don't alias, so it vectorized behind runtime
    alias checks (`tbnz` chains), two lanes at a time, and loaded and
    stored every lane array on every iteration (`ldr q`/`str q` around each
    `fmul.2d`).
  - Zig's and Rust's `[8]f64` locals stay in registers.
  - **Fixed (§7 item 15):** the C arm now keeps the lanes in local
    `float[8]` arrays (inline C arrays), which clang promotes to registers
    and SLP-vectorizes. Measured: C 95 → 60 ms (large), 26 → 17 ms
    (small), −36%; mandelbrot-mt C −50% at both sizes. The aarch64 arm is
    unchanged (byte-identical `mbrot8`). C still trails Zig and Rust by
    about 30%: the eight lanes plus temporaries exceed the register file,
    so a few spill.
- **What's left on A** is the scalar escape-check reduction and the
  per-block resync (IMPROVEMENTS, mandelbrot "Remaining gap").
- **Fixes:** §7 item 15 (landed, above), plus the escape-check `fmin`
  reduction already scoped in IMPROVEMENTS.

### edigits — digits of e

- **What it measures:** e to n digits by binary splitting, then radix
  conversion and printing. Large BigInt multiplies and divides.
- **Result (large):** A 39.5, C 24.1, Go 9.5, Zig 88.1, Rust 10.9. Both
  backends beat only Zig. Passing means getting under Rust: 2.25× faster
  for C, 3.7× for A.
- **Why: division.** `BigInt.div_to` is 80% of A's profile and 91% of C's.
  - Multiplication is already Karatsuba/Toom-3 (`mul_toom3`), but division
    is Knuth's Algorithm D throughout. That includes the divide-and-conquer
    radix conversion's "balanced Knuth-D divmods" (`append_digits` in
    `bench/nomen/edigits.nm`) and the final
    `answer.div_to(numerator, q)`, so the division work stays O(n²).
  - Go's math/big switches to recursive (Burnikel–Ziegler) division above
    about 100 limbs, and ibig also divides recursively. Both make division
    cost a small multiple of a multiplication.
  - On A, the Knuth-D inner loop also pays the limb-loop costs shown under
    pidigits.
- **Fixes:** §7 item 13 (subquadratic division, built on the existing
  Toom-3 multiply), plus items 7, 11 and 12 for the limb loops on A.
- **Item 13 landed:** `div_to` now divides recursively (Burnikel–Ziegler)
  once divisor and quotient both reach 120 limbs, bottoming out in Knuth D
  at 60. Measured on large: A −15% (30.4 → 25.9 ms), C −30% (25.0 → 17.4
  ms); small is flat. Division is now multiplication-bound: the top of A's
  profile is `mul_to`'s schoolbook limb loop (the operands below
  Karatsuba's 32-limb cut), so the remaining gap to Rust is the limb-loop
  codegen (items 7, 11) rather than the division algorithm. The 2–3×
  estimate was not reached.

### helloworld

Process start-up and one write. Everyone is between 1.4 and 2.1 ms, and
Nomen is the fastest. Nothing to do.

## 4. Root causes in the aarch64 backend

The aarch64 backend is a statement-at-a-time template emitter.

- Each expression lands in `x0`, and operands are staged through `x1` and
  `x2`.
- NIR (`src/nir/`) chooses which locals live in callee-saved registers.
- A stack of text-level passes then cleans up the result: copy coalescing,
  cset lowering, loop-slot promotion, cycle dead-move removal, ×2
  unrolling, pointer walks and NEON planning (`src/build.ts`, around
  lines 606–700).

That design has delivered most of the 53 landed items. The limits below
explain nearly every remaining gap between A and C.

### 4.1 Struct methods never got the per-function peephole (landed)

`peephole_optimize` (`src/build_aarch64/build_function_node.ts:65`) does two
things:

- it fuses `cset x0, cc` / `cmp x0, #0` / `b.eq|b.ne` into one `b.cc`;
- it deletes adjacent `str xN, [sp, #-16]!` / `ldr xN, [sp], #16` pairs.

It is called only at the end of `build_function_node`. Methods, trait
methods and destroy functions are emitted by `build_struct_node.ts` into the
shared code buffer and never go through it. Yet the hottest code in lru,
json-serde, regex-redux, pidigits and edigits is methods, of `Map`,
`JsonTree`, `Regex`, `BigInt` and `StringBuilder`. Running the same pass over
method bodies cuts the unfused `cset x0` sites from 182 to 24 in lru, from
319 to 36 in pidigits and from 169 to 26 in json-serde, and removes 2–4% of
each program's assembly.

**Measured.** An experiment build ran `peephole_optimize` over each method
body; it was interleaved A/B against the baseline at 7 rounds, and the
movers were re-run at 11.

- pidigits: −4.4% (small) and −4.8% (large).
- lru: −5.9% and −4.0%.
- edigits: −4.1% and −4.3%.
- Flat within ±1.5%: fannkuch-redux, binarytrees, merkletrees, nsieve,
  knucleotide, json-serde, json-serde-typed, regex-redux, nbody and
  mandelbrot.
- spectral-norm: +1.2% at large, in the one 7-round run. Its hot loop is a
  free function the change doesn't touch, so this is code-layout shift.

Program output was identical on all 15 benchmarks.

**Landed.** `peephole_function_body` (`build_function_node.ts`) now runs the
pass over every function that `build_struct_node.ts` emits: methods, trait
methods, constructors and destructors. Re-measured against its parent
commit (aarch64, interleaved, 7 rounds, minimum):

- pidigits: −4.0% (small) and −4.1% (large).
- lru: −4.5% and −4.1%.
- edigits: −4.5% and −4.6%.
- binarytrees, merkletrees, json-serde and regex-redux: flat within ±1%.

Compile time rose 2–3% (json-serde and pidigits on aarch64). Landing it also
fixed a miscompile that the pass already caused in free functions. Its
inverse-condition table had no `mi`, so a float `<` used as a `switch` case
(`cset x0, mi; cmp x0, #0; beq`) became `b.ne` and took the wrong arm
(`test/floats.test.ts`).

### 4.2 Loop passes only fire on single-block loops

Every loop pass validates the same shape: a `[label … b label]` cycle with
no inner label and no call. Those passes are loop-slot promotion
(`asm_loop_promote.ts`), the cycle dead-move pass
(`asm_cycle_dead_moves.ts`), ×2 unrolling (`asm_unroll2.ts`) and the
carry-increment `cset → cinc` collapse that rides on promotion.

Any loop whose body has an `if` gets none of them. That covers most loops in
real code: BigInt's `while i < len || carry != 0` with
`if i < len { ov = … }`, Map probe loops, bounds-guarded `Buffer` accesses
and JSON scanners.

The liveness that `asm_cycle_dead_moves` uses is already a function-level
CFG with a backward fixpoint, so it is exact across branches. The
restriction lives in cycle _validation_, not in the analysis.

The function-wide dead-move pass is off by default for a measured reason: a
1.3–1.5% regression on nbody from layout perturbation (the header of
`asm_cycle_dead_moves.ts`; PERF_TODO "Rejected"). The extension
proposed here is narrower: multi-block natural loops (one header,
back-edges from inside), priced per loop, keeping the existing kill-switch
discipline.

**Landed for dead moves.** `asm_cycle_dead_moves.ts` now accepts a cycle
whose inner labels are targeted only from inside it (an `if` join, an inner
loop), and it does more than delete reg-reg moves:

- dead pure defs also go: `mov xD, #imm` and `add xD, xS, #imm|xM`;
- `mov xT, #k` + `cmp xA, xT` becomes `cmp xA, #k`, and the same for
  `add`/`sub`;
- `add xT, x29, #a` + `ldr xD, [xT, #b]` becomes `ldr xD, [x29, #a+b]`, and
  a repeat of the same frame address while `xT` still holds it is dropped;
- `add xT, xA, xB` + a load or store through `[xT]` becomes `[xA, xB]`;
- `op x0, …` + `mov xC, x0` lands the result in `xC` directly.

Liveness also became exact for the two views of a register: a write to
`x2` now ends a `w2` read below it (it used to keep every earlier `mov x2`
alive), and partial writes (`movk`, `bfi`) read their destination. The
nsieve inner loop went from 24 instructions to 12 per iteration.
Unrolling and the `cinc` collapse still need single-block cycles.

**Promotion on multi-block loops: made sound.** `asm_loop_promote.ts` never
actually required a single block, but its checks assumed one:

- only conditional branches counted as exits, so an unconditional `b` out
  of the loop (a `break` to a label no conditional exit uses) left without
  the sync store;
- a jump from outside into an inner label would have skipped the entry
  load;
- a sync store after an exit label also ran on a fall-through path that
  never entered the loop.

Every jump out now counts as an exit, a jump into the body refuses the
loop, and a carry is promoted only when each exit is reached from inside
the loop alone (its jumps, and a fall-through predecessor that is the
back-edge or an unconditional transfer). A carry that nothing reads after
the loop gets no sync stores at all. None of the three shapes was found in
generated code (the loop's end label follows its back-edge, and `break`
targets it); the benchmarks lose dead sync stores and run unchanged (lru
−1%, the rest within noise).

### 4.3 Staging moves and literal operands

Comparisons stage both operands into `x1`/`x2`
(`mov x2, x26; mov x1, x23; cmp x23, x26`), even when the coalescer has
rewritten the `cmp` to read the sources directly. Comparisons against a
literal take the slow path in `emit_cond_branch`
(`build_operation_node.ts:575`): the direct-branch fast path requires both
operands to be non-literal. So `x != 0` becomes
`mov x2, #0; cmp x12, x2; cset x0, ne; cmp x0, #0; beq`, five instructions
where `cbz x12` is one. Arithmetic with a constant stages it as well
(`mov x0, #1; sub x0, x1, x0`). PERF_PLAN item 15 folded the common
64-bit cases; frame-slot operands (fannkuch's `hi -= 1`) still miss.

### 4.4 Too few registers for loop-carried values

- **Whole-function pools.** The NIR allocator (`utils/nir_regalloc.ts`)
  assigns from `CALLEE_SAVED_X = x23–x28` (6 registers), an extension pool
  `x12–x15` for call-free ranges, and at most 4 of `d8–d15`
  (`MAX_D_REGS = 4`). `x19`–`x22` carry `self` and incoming parameters under
  the method ABI, and `x9`–`x11` are emitter scratch.
- **Loop promotion.** `asm_loop_promote.ts` has exactly two registers,
  `PROMO_REGS = ["x16", "x17"]`.
- **Effect.** In functions with many locals (fannkuch's `run`, BigInt's
  `div_to`), innermost-loop values spill even when the loop calls nothing
  and has a dozen caller-saved registers free. Fannkuch's `hi` is the
  example (§3).

**Landed for loop promotion.** When x16/x17 are taken or there are more
candidates, `asm_loop_promote.ts` now borrows x15–x12 and x7–x3, each only
if the cycle never names it and exact liveness shows it dead at the header.
It also stopped treating a dead `add xK, x29, #N` (the compound-assignment
address that forwarding left unread) as an escape of slot `N`. Fannkuch's
flip loop now keeps `hi` in x15: 12 instructions, whose only memory
operations are the four array accesses, down from 21 instructions with
nine.

### 4.5 Carry chains go through `cset` (landed)

`r = a + b; if r < a { c = 1 }; carry = hi + c` lowered to
`adds; cset; add`: three dependent ALU operations per limb. The `cinc`
collapse existed only inside promoted single-block cycles (§4.2).

Landed: the asm pass `asm_cset_cinc.ts` folds `cset xT, cc` … `add xD, xA,
xT` into `cinc xD, xA, cc` anywhere the flags survive between the two (no
flag write, label, branch or call in between). The `cset` is deleted when
exact liveness proves xT dead after the add; when the bit is still stored
or reused it stays, but the add no longer waits on it. pidigits and
edigits each fold 7 carry adds, all in the multiply, `mag_add` and
`mag_sub` loops. Measured against main: pidigits −11% (small) / −13%
(large), edigits −7% / −11%. The borrow form `cset lo` … `sub` (→ `sbc
xD, xA, xzr`) is not emitted by any benchmark and is not folded yet.

### 4.6 Calls for tiny constructors and destructors

Struct `_init`, `Box_T_init` and `T_destroy` are always out-of-line `bl`s,
even when the body is five stores (`TreeNode_init`). The callee pays a full
frame: an unused callee-saved register saved with its own 16-byte push, and
`x29` set up. Destroy functions push child pointers to the stack around
their calls. On the C backend clang inlines all of this. On A it is a call
per node in binarytrees, merkletrees and every JSON node.

**Landed for unused saves.** `asm_unused_saves.ts` runs last and drops the
prologue save and every restore of an x23–x28 that nothing else in the
function names (loop-promotion claims that later passes emptied:
`Map.find_slot` saved x27 and x28 for nothing). It leaves alone any function
that addresses its caller's frame through x29.

**Landed for tiny constructors** (`asm_leaf_call_inline.ts`). Constructor
calls come from some fifteen emitters, so the splice happens in the asm: a
`bl F` becomes F's body when F is a straight-line leaf of at most 10
instructions that names no sp, x29, x30, x18 or callee-saved register
(v8–v15 included). The caller already treats the call as clobbering every
caller-saved register, the flags and x30, so the body is a sound
replacement. A method's parked self (`mov x19, x0` in the prologue) becomes
x0 when the body writes neither, and `mov xN, #0; str xN` pairs store `xzr`.
The definitions stay. `TreeNode_init`, `Box_TreeNode_init`,
`StringBuilder_init`, `Buffer_int_init` and their kind inline; every
benchmark loses 4–36 call sites. Measured against the previous build
(aarch64, interleaved, 15 rounds): binarytrees −5% (small) and −3 to −5%
(large), binarytrees-mt −4%, the rest within noise. Destructors (calls
inside, so not leaves) are still out of line.

### 4.7 Parameters stay in memory unless read 4 times in the source

The allocator admits a parameter only with at least `MIN_READS = 4`
_textual_ reads (`nir_regalloc.ts`, the parameter loop at about line
1056). That holds whether the function makes calls or not, and however deep
the loop. A call-free leaf such as `json_skip_ws` reads each parameter only
once or twice in the source, so all of them stay in frame slots. Every
iteration reloads `len`, `s.ptr` and the `pos` pointer (twice), and each use
of the `ref` parameter `pos` costs a load of the pointer plus a load or
store through it:

```
.while_29:                      ; json_skip_ws (abridged)
ldr x2, [x29, #24]              ; len
ldr x0, [x29, #16]              ; &pos
ldr x0, [x0]                    ; pos
cmp x0, x2
b.ge .end_while_29
ldr x0, [x29, #16]              ; &pos again
ldr x0, [x0]
str x0, [x29, #32]              ; i
ldr x0, [x29, #0]               ; s.ptr
ldrb w0, [x0, x1]
mov x2, #32                     ; each literal compare: mov + mov + cmp
mov x1, x0
cmp x0, x2
b.eq .Lcb_12
...                             ; three more compares like it
.Lcb_12:
mov x2, #1
ldr x1, [x29, #32]
add x0, x1, x2
ldr x2, [x29, #16]
str x0, [x2]                    ; pos = i + 1
b end_104
```

The comment on `MIN_READS` says caller-saved assignments "need only one
root-body read", but the parameter path applies the 4-read bar regardless.
`Map.find_slot` shows the same thing: it reloads `key` and `cap` from the
frame on every probe.

**Partly landed: leaf slots and loop counting.** Three changes take
`json_skip_ws`'s loop from 12 memory operations per whitespace character
to 3 (the byte, and `pos` read and written through its pointer):

- In a function that makes no call, a frame slot written once in the
  prologue and otherwise only read rides a spare caller-saved register for
  the whole body (`asm_leaf_param_regs.ts`): the string pointer and the
  `ref` pointer stop reloading. The same leaf's callee-saved loop registers
  (x23–x28) move to spares too, so `elide_unused_saves` drops their
  push/pop pairs.
- The loop planner's read counter (`collect_var_refs.ts`) looked for a
  node type that doesn't exist, so method-call arguments were never
  counted: `i` in `s.at(i)` read as unused and stayed in memory.
- The call-free scan (`tree_is_call_free`) counted `s.at(i)` on a named
  string as a call, though it lowers to one `ldrb`, so byte-scanning loops
  lost the caller-saved pool.

Fixing the counter also exposed a miscompile in the release: a loop
variable passed as `ref` to a function kept its promoted register across
the call and missed the callee's write. `ref` arguments (to functions and
methods) now count as address-taken.

Measured against the previous build (aarch64, interleaved, 9 rounds):
json-serde −3.7%, json-serde-typed −4.5%, regex-redux −2.5%; lru,
knucleotide and nsieve unchanged.

The four-read bar itself is unchanged: functions that call still spill
low-read parameters.

### 4.8 Generic width dispatch leaves dead calls inside loops (landed)

Library bodies such as `Buffer<T>.load` (`core/System/Buffer.nm:412`)
dispatch on `T_SIZE` at run time in their aarch64 `#raw` arm.
`fold_asm_constants.ts` folds the compares once `T_SIZE` is a literal, but
by its own comment it leaves the dead arms in place ("removing it would
require a full reachability pass"), and here it also leaves one dead
`cmp x3, #4; b.eq` behind. So every inlined generic load keeps several
labels and a `bl _memcpy` inside the loop that contains it.

To the loop passes, that loop now "contains a call" and has inner labels.
Promotion, cycle dead-move removal and unrolling refuse it, the
caller-saved pool is off for the range, and buffer data-pointer caches
don't survive. In lru, `Map.find_slot` reloads each buffer's data pointer
through `self` (`add x9, x19, #64; ldr x9, [x9, #8]`) on every probe. The C
backend is unaffected: clang deletes the dead arms.

**Landed.** The folder's "safe follower" test now scans forward for a flag
reader instead of requiring the next line to be a compare, branch or call,
so the last `cmp x3, #4; b.eq` folds too (its follower is the default
`str x2, [x0]` arm). In release builds, `remove_unreferenced_blocks`
(`optimize_asm.ts`) then drops each `.L` block that nothing in the whole
program names and that sits behind an unconditional branch. An inlined
`Buffer<int>.store` is now five straight-line instructions with no labels
and no `bl _memcpy`.

### 4.9 Small functions aren't inlined on A

On C, clang inlines every small function in the single translation unit.
On A, these all remain calls, and they appear by name in the profiles:

- `json_skip_ws`: 14.7% of json-serde, called from 9 sites (now spliced:
  see below);
- `StableList_JsonNode_slot_ptr` and `Buffer_JsonNode_slot_ptr`: about 10%
  of json-serde (now spliced: see below);
- `Map.find_slot`: 46.5% of lru (now spliced, with `get_or`: see below);
- `int_hash`: 2.8% of lru (now inlined: the numeric `hash` methods are
  `inline`, so `Map<int, _>` hashes with one `and`);
- `TreeNode_init`: 3.8% of binarytrees (now inlined: §4.6);
- `__nomen_weak_invalidate`: 4.1% of binarytrees (now guarded inline: §5).

The A backend does inline some leaves (IMPROVEMENTS item 11, `mbrot`), but
under limits these functions don't meet.

- **Landed: generic-container methods splice.** Mono method bodies are
  cloned from the unchecked generic body and never re-checked, so their
  calls carried no resolved-callee stamp. The call-bearing auto-inline rule
  therefore refused every `Map`/`List` method that calls. It now resolves an
  unstamped call by its receiver's type (`self`, a param, or a field chain
  off either), falling back to "every method of that name qualifies". The
  method limit is self plus 3 params. `Map.get_or` and its `find_slot`
  probe loop now splice into the caller.
- **Landed: splice registers re-homed** (`asm_splice_regs.ts`). A splice
  parks self and params in x19–x22 behind push/pop pairs; nested splices
  stacked seven pairs around lru's probe loop. A call-free, single-entry
  region whose register is written before it is read now moves to a free
  caller-saved register (x3–x7, x12–x15, never x16/x17, which loop slot
  promotion takes without a liveness check), and the pair goes.
- Measured against the previous build (aarch64, interleaved): lru −6%,
  knucleotide −13%, the rest within noise (binarytrees-mt varies ±10% run
  to run, and its hot code is unchanged).
- **Landed: slot accessors splice.** `Buffer.slot_ptr` and
  `StableList.slot_ptr_tail` are raw-asm-only methods, which the
  auto-inliner refused outright. It now admits a raw-only body with no
  call, branch or return, no frame access, and no callee-saved register
  besides x19 (the naked splice emulates only `x19 = self`); the method
  keeps its standalone symbol for the in-place store path, which calls it
  by name. A `ptr T` return was also taken for a struct sret (its type name
  is the pointee's), refusing `StableList.slot_ptr`; it is now an address
  in x0. Calls to `slot_ptr` methods across the 19 benchmarks fell from 90
  to 2.
- Measured against the previous build (aarch64, interleaved, 9 rounds,
  under heavy machine load): json-serde −15% (small) and −19% (large),
  json-serde-typed −3%, the others within noise (lru and binarytrees-mt
  lose one call each and read +1–3%, at load averages of 40–90).
- **Landed: `json_skip_ws` splices.** The free-function path now admits a
  borrowed `string` param, a `ref` integer param and a `void` return. The
  splice homes them in frame slots, as the standalone prologue does, and
  `s.at(i)` on the string stays the inline byte load. A call site that owes
  post-call cleanup (heap string-arg copies, ref syncs) keeps the `bl`.
  Spliced naively, the loop reloaded the string and `pos` address from the
  frame every iteration and took callee-saved registers the recursive
  parsers then saved per call: json-serde +8–10%, json-serde-typed
  +10–18%. Three changes made it a win:
  - `asm_splice_slots.ts` moves the frame-homed params of a call-free,
    single-entry splice into caller-saved registers named nowhere else in
    the function;
  - inside a free-function splice, a call-free loop's promotion takes the
    caller-saved extension pool (x12–x15) before callee-saved registers;
  - the splice releases its loops' extension-pool claims when it ends, so
    the host's later loops can use them again.
    A frame-homed body still splices with at most one loop: `json_read_float`
    (two loops, float accumulators) measured +6–8% on json-serde-typed
    spliced. Calls to `json_skip_ws` fell from 9 to 1 (json-serde) and 33 to
    1 (json-serde-typed).
- Measured against the previous build (aarch64, interleaved, 11 rounds,
  two runs at load averages of 7–40): json-serde-typed −4% (large) and
  −2–4% (small), json-serde −1%, knucleotide −2%, regex-redux and
  fannkuch-redux-mt within noise.
- `TreeNode_init` now inlines (§4.6), and
  `__nomen_weak_invalidate` is skipped inline while no handle exists (§5). Splicing
  alone doesn't close lru: its probe loop still re-derives the buffer
  pointers each iteration and stages through x0, where clang hoists them.

## 5. Object layout and ownership costs (both backends)

- **The `_vt` header word.** Every struct starts with an 8-byte `_vt` word
  (MEMORY.md, struct layout; `META.size_of` counts it, per SPEC). It
  doubles as the trait vtable and the "constructed" stamp. A `Box<T>` is
  heap `{ _vt, T }`, so a boxed struct carries two header words.
  - For tree nodes that is 16 of 32 bytes (binarytrees) and 16 of 56
    (merkletrees, pushing it into malloc's 64-byte class).
  - Rust's nodes carry no header. (Zig's binarytrees node spends the same
    16 bytes on an allocator handle, which is why the header costs little
    in that benchmark.)
  - Elision: structs that are never used as trait objects and never have
    their constructed stamp observed could drop the word; a Box could share
    its payload's word. This is a layout/ABI change: it touches SPEC
    (`META.size_of`), MEMORY.md, both backends' struct emitters (`VT_SIZE`
    users in `src/build_aarch64/` and `src/build_c/`) and the drop/weak
    machinery that reads the stamp.
  - Done for the Box wrapper itself: `Box<T>` is now headerless (heap
    `{ T }`, `__value` at offset 0; `layout_header_size` in
    `src/build_common/layout.ts`). Its word was never read — a Box is not a
    trait object and carries no stamp — so a boxed MerkleNode is 48 bytes
    and lands in malloc's 48-byte class. The payload keeps its own header.
- **Drop flags and "destroy previous value".** Assigning to a `mv` field
  emits a destroy of the old value guarded by a runtime flag. When the
  struct was just constructed with that field null, the path is dead, but
  it is still emitted and still branches on every node (18 destroy sites in
  `create_tree`). Tracking known-null fields from the constructor to the
  first assignment removes them statically.
- **Weak-handle invalidation.** Every `Box` destroy calls
  `__nomen_weak_invalidate`.
  - With no weak handles in the program it returns at once. On A the
    destroy prologue now makes that test itself (`adrp`/`add`/`ldr` of
    `__nomen_weak_slots`, then `cbz` over the call), so the call is gone
    until the first handle is made; clang already inlined the check on C.
    Measured against the previous build (aarch64, interleaved, 11 rounds,
    load averages 30–180): binarytrees −1% to −3%, merkletrees −2.5% to
    −3.6%, binarytrees-mt −4% to −5%.
  - Once any weak handle exists, it takes a mutex and scans every weak slot,
    O(handles) per free.
  - No benchmark uses weak handles, but a per-object slot index would make
    it O(1). This is outside the benchmark goal and listed for
    completeness.

## 6. Benchmark fairness

Like-for-like comparisons are the precondition for the goal meaning
anything. Since this report was first written, the suite has been aligned
so that every row without `-mt` runs the same algorithm, single-threaded, in
every language (`bench/README.md`, "Same work in every language"):

| Benchmark                    | Was                                                                                                   | Now                                                                                         |
| ---------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| nsieve                       | Nomen bit-packed odd-only flags from i·i; Go used the `bitset` module (not buildable offline)         | Nomen and Go use one flag per number, all i from 2, like Rust and Zig                       |
| knucleotide                  | Go counted across `runtime.NumCPU()` goroutines; Nomen scanned the sequence once per query k-mer      | Go counts on one goroutine; Nomen builds a hash map per k like the references               |
| json-serde, json-serde-typed | The references kept all n documents alive, serialized them as one array and md5'd it (155–281 MB RSS) | Every language parses and serializes per iteration, drops the document and sums the lengths |
| pidigits                     | Go used the cheaper "#2" formulation                                                                  | Go uses the n1/n2/d formulation of the other three                                          |
| fannkuch-redux               | Go hard-coded `GOMAXPROCS(4)`; Rust and Zig used other algorithms                                     | Mazurov's algorithm, single-threaded, everywhere                                            |

Nomen's knucleotide now builds a `Map<int, int>` per k like the
references, instead of scanning for each query. Its output is unchanged.
It counts with `Map.add(key, 1)`, a single-lookup increment added for this
(it was `set(key, get_or(key, 0) + 1)`, two lookups per window): aarch64 40 →
26 ms, C 8 → 7 ms. The scoreboard row was measured before `Map.add` landed.
aarch64 is still 3.7× slower than C here, so the remaining gap is in its
`Map` code generation, not the lookup count.

The old concurrent Go fannkuch now lives on as `fannkuch-redux-mt`, one of
four `-mt` rows that run the same algorithm on every core in all four
languages (fannkuch-redux-mt, binarytrees-mt, mandelbrot-mt,
spectral-norm-mt). The scoreboard in §1 was measured after all of these
changes.

**Public APIs only (2026-12-16).** `bench/compile_nomen.ts` used to parse
the benchmarks with `allow_internal`, so they could call System's
`internal` typed Buffer primitives (`load_float`, `store_int`,
`alloc_u32`, …), which a Nomen user can't. It now compiles them as user code:

- nsieve and spectral-norm(-mt) use `Array` (`Array.with`, `at`, `set`,
  `length`);
- mandelbrot(-mt) and knucleotide use Buffer's public `alloc`/`load`/`set`;
- json-serde, json-serde-typed, regex-redux and the string benches import
  what they use (`System::IO`, `System::Text`) and call public methods.

To keep the comparison about codegen rather than API choice, the aarch64
backend now gives the public calls the same code the internal ones got:

- public `load`/`set` on a scalar Buffer take the typed accessors' inline
  and NEON paths (`build_aarch64/typed_buffer_access.ts`; mandelbrot's
  `mbrot8` is byte-for-byte the same size, with the same 136 `.2d` ops);
- `Array.at` on a float loads straight into a d register;
- `i >= 0 && i < arr.length` folds to one unsigned compare, as `buf.cap`
  already did;
- 2- and 4-byte elements scale the index in the address.

A loop over a heap array now keeps its data pointer (and, when a register
is left, its length) in registers for the loop, as it already did for a
Buffer's data pointer (`region_pool.ts`, `@arr:`/`@len:` pins). nsieve's
inner loop is 7 instructions, the same as the old Buffer version.

Instruction counts against the old internal builds: spectral-norm's
`eval_a_times_u` 135 (was 139) and nsieve's `nsieve` 70 (was 100). The
nsieve, knucleotide, mandelbrot(-mt) and spectral-norm(-mt) rows were
measured before this change and are due for a re-measure.

Mirroring a reference's formulation is fair and recommended where Nomen
currently does _more_ work: Rust's nbody `bj_mass_mag` factoring and its
spectral-norm 4-row blocking.

## 7. Prioritised improvements

Ordered by expected improvement per unit of effort, counting how many
failing rows each one flips. "Flips" names rows expected to move from ✗ to ✓
on that backend. Gains are estimates from the evidence above unless marked
measured.

| #   | Change                                                                  | Backend | What it flips (with the items noted)                  | Effort |
| --- | ----------------------------------------------------------------------- | ------- | ----------------------------------------------------- | ------ |
| 1   | Peephole on method bodies (**landed**)                                  | A       | none alone (measured −4–6% on pidigits, lru, edigits) | S      |
| 2   | C backend at `-O3` (**landed**)                                         | C       | none alone (measured: nbody −14%)                     | XS     |
| 3   | Finish the width fold (**landed**)                                      | A       | none alone (measured neutral, ±2%)                    | S–M    |
| 4   | Promote params/locals by loop-weighted reads (**tried**)                | A       | none: remainder measured neutral, not landed          | S–M    |
| 5   | Literal operands in compares and branches (**landed**)                  | A       | none alone (measured −1–3% on pidigits, fannkuch)     | S      |
| 6   | Inline small leaf functions on A (**landed**)                           | A       | none alone (measured in §4.9)                         | M      |
| 7   | Branch-free BigInt limb loops (**landed**)                              | library | none alone (measured, with 8: pidigits −8%)           | S      |
| 8   | Loop-carried registers; no dead frame addrs (**landed**)                | A       | none alone (measured, with 7: fannkuch −4%)           | S–M    |
| 9   | Mirror spectral-norm's 4-lane blocking (**landed**)                     | source  | spectral-norm (C); measured −25% (A), −31% (C)        | S      |
| 10  | Cheaper construction and destruction (**landed**)                       | A, C    | binarytrees (C) with 2; merkletrees (C) with 17       | M      |
| 11  | Loop passes on multi-block loops (**tried**)                            | A       | none: unroll extension measured neutral, not landed   | L      |
| 12  | Carry chains as `adds` + `cinc` (**landed**)                            | A       | pidigits (A) with 7; measured −13% (A)                | M      |
| 13  | Subquadratic BigInt division (**landed**)                               | library | none alone (measured −15% (A), −30% (C) on edigits)   | M–L    |
| 14  | Map layout (**first step landed**)                                      | library | none alone (measured −5% (A), −4% (C) on lru)         | M–L    |
| 15  | mandelbrot: local lane arrays on C (**landed**)                         | source  | none alone (measured −36% (C); mandelbrot-mt −50%)    | S      |
| 16  | nbody: dead FP values and frame stores (**landed**); unrolling deferred | A       | nbody (A); measured −14% (A)                          | L      |
| 17  | Header (`_vt`) elision (**deferred**)                                   | A, C    | merkletrees (C) with 10                               | L      |
| 18  | Benchmark fairness corrections (**landed**)                             | bench   | (makes the scoreboard honest)                         | S–M    |
| 19  | `L`-prefixed local labels (**landed**)                                  | A       | (profiling only)                                      | S–M    |

S/M/L = small/medium/large. Details:

1. **Run `peephole_optimize` on method bodies** (§4.1).
   - Where: `build_function_node.ts:65` (export the function) and
     `build_struct_node.ts` (methods around lines 2050–2826; trait methods;
     destroy functions around lines 468 and 620).
   - Gain: measured, see §4.1.
   - Risk: low. It is the same pass every free function already gets.
   - **Landed**, covering methods, trait methods, constructors and
     destructors (§4.1).
2. **Build the C backend at `-O3`.** That is Rust's opt-level 3 and roughly
   Zig's ReleaseFast.
   - Where: `bench/compile_nomen.ts:99` and `:123`, the release flags in
     `cli/src/index.ts:486`, and `cli/src/test.ts:455`.
   - **Landed**: every `--release` build (`run`, `build`, `test`), the
     benchmark build and `bench/verify_matrix.ts` now use `-O3`.
   - Gain, measured (interleaved A/B, 7 rounds): nbody −14%;
     binarytrees −3% to −4% (confirmed in a second 9-round run); lru −2%,
     json-serde −3%; merkletrees −0.5%. The rest are flat within
     ±1% (mandelbrot +1%).
3. **Finish the width fold.**
   - Where: `src/build_common/fold_asm_constants.ts`. After folding, delete
     code between an unconditional branch and the next label that is still
     referenced, then drop labels nothing references, within the spliced
     body.
   - Why: §4.8.
   - Gain: not measured. Its value is as a prerequisite: it makes generic
     container loops call-free and label-free, so items 4, 5 and 11 can
     reach them (Map probes, JSON node walks, regex).
   - **Landed.** The fold and dead-arm removal landed earlier (§4.8). The
     last piece: `remove_unreferenced_blocks` now also drops an unnamed
     `.L` label reached by falling through, such as an inlined raw body's
     end label left inside a loop, so it no longer splits the block.
     Measured (aarch64, interleaved, 11 rounds): neutral, ±2% on lru,
     knucleotide, the JSON rows, nsieve, regex-redux, edigits, mandelbrot
     and fannkuch-redux. Container probe loops such as `Map.find_slot`
     still have real inner branches, so the loop passes still refuse them
     (item 11).
4. **Promote parameters and locals by loop-weighted reads.**
   - Where: `src/build_aarch64/utils/nir_regalloc.ts`, the parameter loop
     (about line 1056) and `MIN_READS`.
   - Change: admit a candidate with fewer textual reads when a read sits in
     a loop and a caller-saved register is free (no prologue cost). In
     call-free leaves, keep parameters in their incoming registers.
   - Why: §4.7.
   - Gain: estimated 10–20% on the JSON benchmarks (A). `json_skip_ws`'s
     loop would go from about 30 instructions to about 10.
   - **Mostly landed by other means; the remainder tried and dropped.** The
     leaf-slot pass and the splices (§4.7, §4.9) already took
     `json_skip_ws` and `Map.find_slot` out of the frame. What was left is
     the parameter loop itself: admitting a parameter below `MIN_READS`
     when it is loop-hot and never written (callee-saved, like
     never-written locals), or caller-saved over a call-free, loop-free
     range. That changed the asm of all 19 benchmarks, every output was
     unchanged, and every timing was within ±1% (aarch64, interleaved, 11
     rounds). Not worth an allocator change with no gain, so it was
     reverted.
5. **Literal operands in compares and branches** (§4.3).
   - Where: `emit_cond_branch` (`build_operation_node.ts:575`) and the
     literal staging in comparisons and arithmetic.
   - Emit:
     - `cmp xN, #imm` (or `cmn` for small negatives);
     - `cbz`/`cbnz` for `== 0` and `!= 0`;
     - `tbz`/`tbnz` on bit 63 for `< 0` and `>= 0`;
     - `add`/`sub` with an immediate.
   - Gain: 2–4 instructions per guard. Estimated 3–8% across lru,
     pidigits, fannkuch-redux and JSON (A).
   - **Landed** as `emit_literal_cond_branch`: `cmp`/`cmn #k` for
     |k| ≤ 4095 on either side of the operator, and `cbz`/`cbnz` for
     `== 0` / `!= 0`. The ×2 unroller (`asm_unroll2.ts`) now also accepts a
     single `cbz`/`cbnz` loop guard. `tbz`/`tbnz` is **not** emitted: several
     asm passes (store sinking, coalescing, liveness, load CSE, promotion)
     don't treat it as a branch, and the first attempt miscompiled BigInt.
     Teach those passes first.
   - Measured (interleaved, A): pidigits small −2%, fannkuch-redux small
     −3%, lru −1%; nsieve and the JSON pair are flat. knucleotide read
     +14% at first. The cause was in `Map.add`, not the compares:
     `values[i] += n` pushed the buffer's address to the stack and popped
     it back for the store, so the store's address resolved late and the
     next call's load of the same slot ran ahead of it (a memory-order
     replay). A one-instruction-shorter caller loop made the calls overlap
     more and exposed it; a hand-tightened loop was 40% slower still. The
     staging elision (`asm_staging_elide.ts`) now recomputes such an
     address (`add xS, xB, #K` with xB unchanged) at the pop instead.
     Measured against main with items 5, 7 and 8: knucleotide −7%
     (13.4 → 12.5 ms), pidigits −7%, fannkuch-redux −7%, lru −1%;
     binarytrees and the JSON pair flat within ±2%.
6. **Inline small leaf functions on A** (§4.9).
   - Where: the leaf inliner behind IMPROVEMENTS item 11, and
     `build_inline_method.ts`.
   - Change: raise its limits so the functions in §4.9 qualify. For
     `__nomen_weak_invalidate`, inline its "no weak handles" guard at each
     call site (a global load and a `cbz`) — landed (§5).
   - Gain, from the profiles: about 10% of json-serde, 4% of binarytrees,
     plus the call per lookup in lru.
   - **Landed:** every function listed in §4.9 is now spliced or inlined
     on A (`json_skip_ws`, the slot accessors, `Map.get_or`/`find_slot`,
     the numeric `hash` methods, `TreeNode_init`, and the
     `__nomen_weak_invalidate` guard).
7. **Branch-free BigInt limb loops** (library).
   - Where: `core/System/BigInt.nm`: `mul_to` and its schoolbook loop,
     `div_to`, `mag_add_to` and `mag_sub_to`.
   - Change: split `while i < len || carry != 0` into a main loop over
     `len` plus a carry tail. Find `last_nonzero` with a downward scan
     after the loop instead of a branch per limb.
   - Why: the bodies become single-block cycles, so promotion, the
     `cset → cinc` collapse, cycle dead-move removal and ×2 unrolling all
     fire with no compiler change (§4.2, §4.5).
   - Gain: estimated 15–30% on pidigits and edigits (A), small on C.
   - **Landed**: every limb loop is a min-length loop, then a carry/borrow-only
     loop over the longer operand, then a single tail limb. One shared
     `trim_len` scan replaces the per-limb `last_nonzero` tracking.
     Measured together with item 8 (A): pidigits −8% (small and large),
     edigits −3%.
8. **Registers for loop-carried values; no dead frame addresses** (§4.4,
   fannkuch-redux in §3).
   - Change:
     - let `PROMO_REGS` (`asm_loop_promote.ts:72`) use any caller-saved
       register the cycle doesn't reference, and raise `MAX_D_REGS`;
     - stop compound assignment emitting the unused `add xN, x29, #off`
       (`emit_var_address`, `utils/stack_var.ts:68`, called from
       `build_assignment_node.ts`), which disqualifies the slot from
       promotion;
     - hoist stack-array base addresses out of loops.
   - Gain: the flip loop goes from 22 to about 9 instructions. Estimated
     −20–30% on fannkuch-redux (A).
   - **Landed** in part, in `asm_cycle_dead_moves.ts`:
     - a register whose only in-cycle writes are the same
       `add xR, x29, #K` is hoisted to the loop header;
     - `ldr xT, [m]; mov xC, xT` loads straight into the carried register
       when the staging register is dead afterwards.
       `PROMO_REGS` and the compound-assignment address are unchanged.
       Measured together with item 7 (A): fannkuch-redux −4%,
       fannkuch-redux-mt −2%; binarytrees flat.
9. **Mirror the references' own formulations** (`bench/nomen/`).
   - nbody: compute `bj_mass * mag` and `mass_i * mag` once per pair, as
     Rust does.
   - spectral-norm: process 4 rows per step, so four independent divides
     are in flight, as Rust's `F64x4` blocking does.
   - Gain: spectral-norm up to Rust's 1.4× margin, a clear win on both
     backends. nbody a few percent, which with item 2 may bring C past Zig.
   - Fair: each is the reference's own algorithm (§6).
   - **Landed for spectral-norm** (both programs): each row sums four
     columns per step into four accumulators, divides `u[j]` by the entry
     as Rust does, and finishes odd widths with a scalar tail. Output is
     unchanged. Measured (interleaved, 9 rounds), main → new:
     - aarch64: small 10.6 → 8.7 ms, large 83.8 → 63.2 ms (−25%); -mt
       small −21%, large −18%.
     - C: small 10.1 → 7.6 ms, large 82.6 → 56.8 ms (−31%), now ahead of
       Rust (60.5 ms); -mt small −23–27%, large −24–27% (C 341–348 ms, Rust 388–394 ms).
   - **Not done for nbody:** Rust's `bj_mass * mag` factoring measured
     flat to slightly slower on both backends. Nomen's `dx * bj_mass`
     runs in parallel with the sqrt and divide and leaves one multiply
     after `mag`; the factored form leaves two, so fewer multiplications
     buy a longer critical path.
10. **Cheaper construction and destruction** (§3 binarytrees, §5).
    - Change:
      - inline leaf `_init` and `Box_T_init`, and build Box payloads in
        place;
      - store the header word once;
      - track `mv` fields known to be null from construction to first
        assignment, and skip the "destroy previous value" and drop-flag
        path for them;
      - keep child pointers in callee-saved registers in `T_destroy`.
    - Where: `build_struct_node.ts` (init and destroy emission),
      `utils/auto_destroy.ts`, the field-assignment destroy path in
      `build_assignment_node.ts`, and the matching C emitters in
      `src/build_c/` for the known-null part.
    - Gain: estimated −10–20% (A) and −3–6% (C) on binarytrees and
      merkletrees.
    - **Landed in part (A):**
      - Known-null field writes: `stamp_known_null_field_writes`
        (`check/utils/known_null_fields.ts`) stamps an `x.f = …` that
        follows `var x = T()` (zero arguments, no user `#init`, `f` nullable
        and defaulting to `null`) with no statement naming `x` in between.
        The aarch64 field store skips its "destroy the previous value"
        block for it. `create_tree` drops all four such blocks. C needs
        nothing: clang already folds `if (node.left)` after the inlined
        `TreeNode_init`.
      - Class-field destroys test the child once: a null child skips the
        push, the destroy call, the pop and the free together (it used to
        push, test, pop and test again).
      - Measured against the previous build (aarch64, interleaved, 11
        rounds): binarytrees −4% (small and large), merkletrees −2%
        (large) and −1.5% (small); binarytrees-mt within noise.
      - Frameless `Box<T>` destroys: a class whose auto destroy only
        invalidates weak handles and destroys one embedded value
        (`build_struct_node.ts`, `frameless_wrapper_destroy`) now tests the
        weak registry first, sets up a frame only around the rare
        `__nomen_weak_invalidate` call, and tail-calls `T_destroy`. One call
        and one prologue fewer per node in recursive teardowns. Measured
        (aarch64, interleaved, 11 rounds): binarytrees −0.7% (small) and
        −1.9% (large), merkletrees −2.3% and −2.2%, binarytrees-mt within
        noise. A general asm tail-call pass (any `bl` + pure epilogue in a
        frameless function) was tried first and measured as noise (±3%),
        so only this shape landed.
      - Callee-saved child registers in `T_destroy` were not done: the
        child pointer's push/pop pair sits only on the non-null path and
        costs about what a callee-saved save/restore would.
      - The `mv` drop-flag tests for moved locals were bounded and
        dropped. In `create_tree` every `mv` is unconditional, so each
        scope-exit `ldr` + `cbnz` on the moved flag always skips its
        destroy block (C needs nothing: clang folds the constant flag).
        Replacing all of them with plain branches in the emitted assembly,
        the best a build-time "definitely moved" analysis could do, measured
        −1.7% to +0.8% on binarytrees (aarch64, interleaved, 15 rounds):
        noise. Not worth the flag bookkeeping across every move site.
      - Box payloads built in place: `Box<T>(make_t(...))`, where the
        argument is a call returning `T` by value, no longer hoists the
        call into a stack temp that the box then copies in. The checker
        stamps `box_in_place_call` (same argument gates as an in-place
        push), and the aarch64 emitter mallocs the box first and calls with
        `x8` pointing at its payload (`emit_box_call_in_place`); C assigns
        the call straight into `_box->__value`. The three tree benchmarks
        now spell their children `Box<TreeNode>(create_tree(depth - 1))`
        instead of a `const` local moved into the box (same algorithm and
        order). A bound first: adding a second payload copy per box cost
        +1.5–1.8% on binarytrees. Measured (interleaved, 15 rounds,
        aarch64): binarytrees −3.8% (large) and −4.9% (small),
        merkletrees −11.6% and −10.9%, binarytrees-mt −4.8%. C (11 rounds):
        binarytrees −1.1%, merkletrees −2.0%, binarytrees-mt −6.0%.
11. **Loop passes on multi-block natural loops** (§4.2).
    - Where: cycle validation in `asm_loop_promote.ts`,
      `asm_cycle_dead_moves.ts` and `asm_unroll2.ts`, with the shared
      liveness in `asm_liveness.ts`.
    - Requirements per pass:
      - promotion needs a sync store on every exit edge and a register
        free across the whole loop;
      - dead-move removal already has exact CFG liveness;
      - unrolling must rename duplicated inner labels.
    - Gain: the largest single codegen lever for A, estimated 10–25% on
      pidigits, edigits, lru and the JSON benchmarks. Together with items
      1–8 it is what brings A to C's level. Keep each pass's kill-switch and
      the lift validation.
    - **Tried; measured neutral, not landed.** Promotion
      (`asm_loop_promote.ts`) and dead-move removal already accept
      multi-block cycles; only the ×2 unroller (`asm_unroll2.ts`) wanted
      straight-line bodies. Teaching it to copy inner join labels (renamed
      `name_u2` in the second copy, refused when an outside jump lands on
      one) is easy and validates, but it changed no benchmark binary.
      Two other limits come first:
      - The pass stops after 8 rewrites per program, and on every
        benchmark the runtime helpers at the top of the file (string
        builder, int-to-string) use all 8. Lifting the cap unrolls only
        more helpers and mandelbrot's NEON loops. Measured (aarch64,
        interleaved, 9 and 15 rounds): every row within run-to-run noise
        (±3%).
      - The hot user loops that remain have 33–55-instruction bodies,
        over `MAX_BODY = 30`. Raising it to 64 makes the pass blow up
        compile time (benchmarks still compiling after 45 minutes): the
        renamed copies of nested loops become fresh candidates.
    - What would help instead: an unroller that ranks loops by heat (nest
      depth, user code before helpers), skips its own copies, and caps
      growth per function rather than per program. The gain estimate
      above is not supported by these measurements.
12. **Carry chains as `adds` + `cinc`/`adcs` in every context** (§4.5).
    - **Landed** as the asm pass `asm_cset_cinc.ts` (`cset` + `add` →
      `cinc`, the `cset` dropped when dead).
    - Measured: pidigits −11–13%, edigits −7–11% (A).
    - Still open: the borrow form (`cset lo` + `sub` → `sbc`), which no
      benchmark emits today.
13. **Subquadratic division.**
    - **Landed**: `BigInt.div_to` uses Burnikel–Ziegler recursive division
      (`div_bz`, `div2n1n`, `div3n2n`) on `mul_to` above 120 limbs, with
      Knuth D (`div_school`) as the base case below 60.
    - Measured on edigits large: −15% (A), −30% (C). Not the estimated
      2–3×: what remains is multiplication, mostly the schoolbook limb loop
      on A. edigits still trails Rust on both backends.
14. **Map layout.**
    - Where: `core/System/Map.nm` (`set`, `get_or`, `remove`, `find_slot`,
      `rehash`) and Set.
    - **First step landed** (PERF_PLAN item 9r): the hash tag lives in the
      `used` word, one control word per slot, one load per probe.
      Measured on lru: −5% (A), −4% (C); knucleotide +2% (A).
    - **Second step landed** (2026-12-26): groups of 8 slots, compared with
      one SIMD `match_u32`. A sampled profile showed the time was in branch
      mispredictions (how many slots to walk, which entries `remove` moves),
      not in codegen. Cycles on lru: −60% (C), −55% (A), and with 50,000
      entries −69% (C), −64% (A); wordcount −16% on both.
      A table of 8 slots is still walked slot by slot: in groups, small int
      maps were 10–45% slower in realistic use and up to 3× slower under
      back-to-back changes. Cut-offs of 16 and 32 slots were no better. The
      `carts` benchmark covers small maps.
    - **Third step landed** (2026-12-26): keys, values and tags in one
      allocation (a set's values and tags likewise), and growing moves the
      slots as raw bytes instead of moving each entry out and storing a copy.
      Cycles on `carts`: −28% (C), −18% (A). Small maps built, read and
      dropped: up to −48% (C), −39% (A), most with string keys that grow.
15. **mandelbrot's C arm.**
    - Change: keep the four lane arrays in local fixed-size `float[8]`
      arrays, not `ref Buffer<float>`, so clang keeps them in registers.
      The compiler-side alternative is to emit `restrict` when distinct
      `ref Buffer` parameters provably don't alias.
    - Gain: estimated C from 93 to about 50–60 ms.
    - **Landed** (in both `mandelbrot.nm` and `mandelbrot-mt.nm`; `cr` is
      copied into a local once per call). Measured on C: mandelbrot 95 →
      60 ms large and 26 → 17 ms small (−36%), mandelbrot-mt −50% at both
      sizes. Neither row flips: C still trails Zig and Rust by about 30%.
16. **Full unrolling + SLP for small constant-trip loop nests (A).**
    - Where: a NIR pass before emission, feeding the NEON planner
      (`neon_emit.ts`).
    - Gain: nbody's 10 pair interactions become straight-line code and get
      paired into `.2d` operations (Rust's shape). Estimated −25–40% on
      nbody (A).
    - **Investigated; deferred (decided 2026-12-03).** The full unroller exists
      (`unroll.ts`, default off) and composes nbody's `j = i + 1` nest.
      Turning it on first exposed two miscompiles, now fixed. One was the
      SLP square-sum reading a lane the unrolled copy never filled; the
      other, a released bug, was duplicate-load CSE serving a reload of a
      just-stored frame slot from a stale register. With both fixed,
      unrolling is still a loss on nbody large: 220 → 254 ms with SLP off,
      348 ms with it on. The SLP planner keeps each pair's second member
      out of registers, but the pair fuse declines in unrolled copies.
    - **Corrected (2026-12-03): cross-copy SLP is not the lever.** A C
      probe of the same nest (clang `-O3`, `-ffp-contract=off`, 5M steps,
      M-series) separates the effects:
      - fully unrolled, scalar: 0.23 s (Nomen's rolled A build is about
        0.21 s);
      - fully unrolled, with all 10 `fsqrt`/`fdiv` hand-paired into 5
        `.2d` each and nothing else vectorized: 0.23 s, no gain;
      - rolled, clang SLP: 0.20 s;
      - fully unrolled, clang SLP: 0.15 s (Rust's shape). clang leaves
        all 10 `fsqrt` and `fdiv` scalar here. Its win is field-pair
        `.2d` work inside each unrolled pair (`x`/`y` and `vx`/`vy`
        lanes, `faddp` for `d_sq`): 334 instructions in `advance`
        against 538 scalar.
    - So the work is two pieces, neither a new vectorizer:
      - Unrolled copies must keep their locals in registers. Nomen's
        unrolled `advance` is 979 lines with 86 GPR spills of float
        locals (`fmov x0, d0; str x0, [x29, #…]`) against 4 in the rolled
        loop; the NIR decl-site allocator does not promote the per-copy
        declarations.
      - `slp_pair.ts` must fuse inside unrolled copies. It declines
        whenever `induction_const` is set (copies share AST keys, so its
        name-keyed hints and the `.at()` receiver pins would collide
        across copies); `access_staging.ts` declines the same way.
    - Estimated gain once both land: about 25% on nbody (A), going by
      0.20 → 0.15 s in the probe. Deferred as an L-sized follow-up.
    - **Landed (2026-12-03): the cleanup was the lever, not the vector
      shape.** Re-measured after the DUP fix, unrolling with the SLP and
      staging gates lifted was at parity with rolled (−1.4%). Its
      instruction mix against clang's: 315 FP ops vs 232, 55 `fmov`
      vs 1, 206 memory ops vs 85. A `.s` prototype that only deleted
      dead FP defs and dead frame stores, and folded the d0 staging
      copies, ran −16% on rolled code and −15% on unrolled. So
      `asm_fp_dce.ts` does that for real: a whole-function liveness over
      the FP registers (all spellings of one register) and the frame's
      8-byte slots, which are tracked only while the frame address
      never escapes. It deletes:
      - prologue loads of never-written home slots into pinned floats;
      - the exit block's write-back of every pinned float to its home
        slot (the frame dies at `ret`);
      - SLP lane-1 syncs into slots nothing reads;
      - `ldr d0, M; fmov dN, d0` → `ldr dN, M`, and the `fmov`/`fsqrt`
        shuttle through d0.
    - Measured (large, interleaved, against `NOMEN_FP_DCE=0`):

      | Benchmark        | Change                    |
      | ---------------- | ------------------------- |
      | nbody            | 208.9 → 180.0 ms (−13.8%) |
      | mandelbrot-mt    | −8.7%                     |
      | spectral-norm-mt | −4.4%                     |
      | binarytrees      | −3.8% (noise)             |
      | others           | within ±1.5%              |

      Outputs were identical on all ten benchmarks checked.

    - With the cleanup on, full unrolling adds only about 3% more
      (180 → 174 ms) for 4.5× the code in `advance`. Lifting the SLP and
      staging gates soundly under `induction_const` is still unsolved
      (fusing only `assign` pairs miscompiles). The unroller stays off.
      nbody (A) at 180 ms is still behind Zig (173), so the row does not
      flip yet.
17. **Header elision** (§5).
    - Where: SPEC (`META.size_of`), MEMORY.md, both struct emitters
      (`VT_SIZE` users), and the drop/weak code that reads the stamp.
    - Gain: estimated −5–10% on merkletrees, less on binarytrees, and less
      memory everywhere.
    - **Deferred (decided 2026-12-03).** Dropping the header changes every
      struct's layout and what `META.size_of` / `META.offset_of` report,
      which SPEC documents, and the weak-handle and drop code read the
      stamp. The layout stays as it is for now.
    - Open design questions before any emitter work: which types may go
      headerless (no weak handles, no traits, no dynamic dispatch?), and
      how SPEC states it.
    - Malloc rounding limits the win: binarytrees' `Box<TreeNode>` is 32
      bytes (the Box's word, TreeNode's word, two pointers). Dropping only
      one header gives 24 bytes, which macOS malloc's 16-byte quantum
      rounds back to 32, so memory falls only if both go (16 bytes).
18. **Fairness corrections** (§6).
    - No speed-up. Do these before declaring the goal met.
    - **Landed:** every row without `-mt` runs the same algorithm,
      single-threaded, in every language (§6, `bench/README.md`). The
      nsieve, knucleotide and json-serde sections now describe the aligned
      work and the scoreboard's numbers.
19. **`L`-prefixed local labels.**
    - Where: the label emitters (`.while_N`, `end_N`, `else_N`, `.Lcb_N`),
      or one rename pass at the end of `build.ts`.
    - Gain: none at run time. Profilers then attribute samples to functions
      rather than loop labels.
    - **Landed:** `asm_local_labels.ts`, behind build()'s `local_labels`
      (on in the CLI and `bench/compile_nomen.ts`, off in tests so asm
      assertions keep the readable names). Dot-prefixed labels and the bare
      numbered shapes (`end_N`, `else_N`, `sw_next_N_N`, …) take `L` on
      Mach-O, `.L` on ELF. json-serde's symbol table goes from 1,641 to
      478 entries; the instruction stream is unchanged.

### What flips each failing row

Targets are the reference to beat plus the 2% margin.

| Row              | Backend | Gap                          | Items expected to close it                                                                                      |
| ---------------- | ------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------- |
| pidigits         | A       | 479 → < 294 (Rust), −39%     | 1 (landed: −4%), 7, 12, 5, then 11                                                                              |
| fannkuch-redux   | A       | 2,041 → < 1,423 (Rust), −30% | 8, 5                                                                                                            |
| binarytrees      | C       | 1,379 → < 1,312 (Zig), −5%   | 2 (landed: −3–4%, a tie), then 10                                                                               |
| binarytrees      | A       | 1,773 → < 1,312 (Zig), −26%  | 6, 10, then 11                                                                                                  |
| merkletrees      | C       | 688 → < 634 (Zig), −8%       | 10, 17                                                                                                          |
| merkletrees      | A       | 973 → < 634 (Zig), −35%      | 6, 10, 17, 11                                                                                                   |
| lru              | A       | 1,708 → < 1,062 (Rust), −38% | 1 (landed: −4%), 3–6, 14                                                                                        |
| json-serde       | A       | 198 → < 120 (Zig), −40%      | 3–6, 11                                                                                                         |
| json-serde-typed | A       | 101 → < 99 (Zig), −2%        | 4 or 5 alone should do it                                                                                       |
| nsieve           | A, C    | 326/306 → < 270, −17%/−12%   | 4–5 (A); C needs a better sieve loop than clang gives it today                                                  |
| nbody            | C       | 215 → < 173 (Zig), −20%      | 2 (landed: −14%), 9                                                                                             |
| nbody            | A       | 213 → < 173 (Zig), −19%      | 16 (landed: −14%), 9                                                                                            |
| spectral-norm    | A, C    | tie → < 79                   | 9                                                                                                               |
| mandelbrot       | C       | 93 → < 46 (Zig), −51%        | 15 (landed: −36%); not enough alone                                                                             |
| mandelbrot       | A       | 66 → < 46 (Zig), −30%        | the escape-check `fmin` reduction and resync work recorded in IMPROVEMENTS; nothing here is expected to flip it |
| edigits          | C       | 24 → < 10.7 (Rust), −56%     | 13                                                                                                              |
| edigits          | A       | 39.5 → < 10.7 (Rust), −73%   | 13, 7, 12, 11                                                                                                   |

## 8. Reproducing

```bash
bench/benchmark.sh            # the full tables (bench/README.md)
```

The interleaved, load-gated runs behind §1 used small throwaway scripts
(round-robin over the five binaries; a wait for no `nomen-full-test.lock`
and ≥70% idle CPU). Re-create them from §2's description, or use
`bench/benchmark.sh` and compare ratios. To profile an aarch64 binary:

```bash
sample <pid> 30 1 -mayDie -file out.txt
```

The aarch64 backend's local labels (`.while_N`, `end_N`) are not
`L`-prefixed, so profilers attribute samples to them rather than to the
enclosing function: aggregate by the nearest preceding function label in
the `.s` file. Emitting `L`-prefixed local labels would fix attribution for
everyone (§7, last item).
