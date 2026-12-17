# PERF_TODO — open runtime, library and compiler performance work

What's left from the two performance plans (`PERF_PLAN.md`, Oct–Nov 2026, and
`PERF_PLAN_2.md`, ideas from the .NET performance series, Dec 2026). Their
landed items are recorded in [PERF.md](PERF.md) and
[bench/IMPROVEMENTS.md](../bench/IMPROVEMENTS.md). Code comments still cite
them by item number ("PERF_PLAN item 15"); read them from git history with
`git show 6e17a461:docs/PERF_PLAN.md`. Open aarch64 codegen work is in
[ASM_TODO.md](ASM_TODO.md), and the benchmark comparison with Go, Rust and
Zig is in [PERFORMANCE.md](PERFORMANCE.md).

## Measuring

Record before/after as ratios measured in the same session, built and run
interleaved. Absolute times from agent shells are not comparable with an
interactive terminal: allocation-heavy code has read 35–60% slower there,
while pure compute measured the same (FOLLOWUP.md, "Context measurement
hazard"). A ratio is also misleading when the change moves code between
clock-bound and latency-bound work: the allocator attempt's −22%/−31% was
exactly that, and vanished on performance cores
([scratch/ALLOCATOR_PLAN.md](scratch/ALLOCATOR_PLAN.md)).

## Open items

Ordered by expected win per unit of effort.

| Item (old number)                                                                   | Effort | Expected win           | Note                                                                                  |
| ----------------------------------------------------------------------------------- | ------ | ---------------------- | ------------------------------------------------------------------------------------- |
| StableList 24/32-byte pair stores + bulk `copy` (14r/17br)                          | S      | Small, aarch64 only    | Waiting for a hot chunked-storage workload; clang already handles the C side.         |
| In-place push through index/call receivers: `rows.at(0).items.push(Ctor(...))` (2r) | S–M    | About −50% per site    | No booked workload; scope it to slot-borrowing receivers.                             |
| Enum payloads built in place for method-call arguments: `Res.ok(seed.copy())` (7r)  | S–M    | Small                  | Needs a per-argument heap classifier in the C backend.                                |
| Enum case conversions at argument, return and container sites (13(3) remainder)     | S–M    | Feature completion     | Also: drop the `as Res.ok` runtime check where flow already proves the case.          |
| Trait-field packing gap + `_has` flag grouping (12r)                                | S–M    | Tiny                   | No System struct is affected today.                                                   |
| Struct `view`: field access through a view value (4r)                               | L      | Possibly large         | Borrowed reads measured −30%; this is a language-design question first.               |
| True variable-stride enum arrays + whole-enum runtime-variable mode (13(1,4))       | L      | Large where it applies | Case types already cut RSS by 49% on the shape; variable stride needs packed storage. |
| Async paths audit (16)                                                              | ?      | Unknown                | Coroutine/Task/Channel/Nursery spawning allocates and copies; no bench exercises it.  |
| Trait devirtualization extensions (11r)                                             | —      | —                      | Blocked on trait fields, or needs a different analysis.                               |

### Branch rewrites and peepholes (PERF_PLAN_2 item 6, partly landed)

- `&&`/`||` chains → `ccmp`. The asm validator doesn't support `ccmp` yet.
- Membership in a small constant set → one bit test against a mask. The
  whitespace-test kernel is the case both of these would help.
- `match` over constant strings → switch on length, then first byte, then one
  comparison.
- Default-then-overwrite selects (`var x = false; if c { x = true }`)
  canonicalized to one conditional select.
- Adjacent stores → `stp`.

### Stack allocation of non-escaping temporaries (PERF_PLAN_2 item 7, partly landed)

- The other `_param_N` hoists: an operator operand (`a + [1, 2]`), a receiver
  or row argument, and nested arrays.
- A capturing lambda bound to a local and only ever passed as a borrow
  (`const f = () => ...; pick(f)`) is still a heap closure: it needs an
  escape check on the local.
- Larger arrays, or a length known only at run time (alloca with a cap).

### Compiler compile time vs 0.17.4

`bench/compile_nomen.ts` on HEAD is still slower than `nomen-lang@0.17.4`.
(Paired CPU runs measured 1.44× check / 1.20× build on pidigits and 1.73×
check / 1.58× build on regex-redux. The original table predates the
2026-12-16 public-API benchmark conversion; refresh it when re-measuring.)

Left:

- Checking is still slower: the dead-body skip is by name, so shared method
  names keep dead `float` and its formatter alive; receiver-type skipping
  needs the checker's types and would have to run during checking.
- The aarch64 build is still slower: the multi-pass asm pipeline dominates;
  live output also grew (~14.9k → 19.3k `.s` lines on regex-redux). Costs are
  spread across ~15-added passes at ~0.1 s each; a shared parsed IR is the
  remaining big lever.
- The C prune (`build_c/prune_c_functions.ts`) itself still costs ~30 ms per
  build.

### Cache the checked library across `nomen test` files

Each test file still re-parses/checks/builds its whole library; worker
threads only parallelize files. A current-HEAD debug compile of
distilled-nomen's largest smoke test (`test/smoke_s_z.test.nm`) alone took
over 2.5 min CPU before link/run. Caching the checked library between files
(or compiling all test files into one binary) would cut the rest and would
also cut Nomen's own `nomen test` suite time.

## Rejected — don't re-suggest

- A faster allocator (slab/bump): built, measured neutral on performance cores
  on every bench, reverted ([scratch/ALLOCATOR_PLAN.md](scratch/ALLOCATOR_PLAN.md)).
- Map/Set `remove` bulk `move_range` (−52% on its shape, but lru pays +2–6%)
  and tombstone deletion for Map/Set (trades the removal scan for
  permanently dirtier tables).
- Donors for enums with data, and a `String.replace_first` donor: by-design
  copies, nothing to win.
- Adjacent `str`/`ldr` elimination and write-only-slot elimination (unsound at
  text level), `Buffer.data` pointer LICM (no win), dead-move elimination
  (measured regression, ships off), x15 reservation, d0–d7 float params,
  `append_string` naked-inline (−8% regex-redux), and node pooling in bench
  sources (excluded for fairness). Receipts in PERF.md's Rejected table and
  bench/IMPROVEMENTS.md.
- GC tuning, JIT tiering, write barriers (no counterpart), and profile-guided
  devirtualization or layout (needs a profiling build).
- Lowering Map/Set's load factor below 3/4 (e.g. 7/16) on lru evidence:
  7/16 makes lru 35% (A) / 46% (C) faster (cycles −34%/−50%) and leaves
  knucleotide neutral (±1–2%), but the doubled table capacity costs
  `element_borrow_reads` 12–14% time (+12–22% cycles, +37–41% RSS) and
  `map_remove` +77% RSS / +8% cycles. 3/4 is the memory/cache trade-off;
  hash mixing (`59c8395a7`) stays.
- Rewriting `String`'s `==`, `<`, `to_string`, `+`, `*` and
  `StringBuilder`'s `append_char`, `append_int`, `take_since` in Nomen over
  `memcmp`/`memcpy` foreign funcs: same output and audit-clean, but lost on
  the release benchmarks (C −5% to +71%, aarch64 +7% to +48%). They stay
  raw. (The narrow-result foreign adapter lead was resolved: pass-through
  narrow-result externs are now called directly with `sxtw` folded at the
  call site.)
- A shared per-line `label/directive/alias/code` memo across the aarch64 asm
  passes: tried 2026-12-17, byte-identical output, measured neutral (pidigits
  full 60-step pipeline CPU 1.002× vs baseline, 3 paired interleaved rounds).
  The pipeline still dominates aarch64 builds, but the saved `trim()`/regex
  work is offset by the memo lookup; a shared parsed IR would be the remaining
  lever, not a line-classification cache.
- `Map.add` hit-path inline on aarch64 (knucleotide): made it ~25% slower
  with the current inline-splice codegen.
- nbody inlining/scalar replacement of `Body[5]`: no small sound piece gave
  a real gain (experimentally admitting explicit inline + array/`ref T[N]`
  params compiled but ran `advance` ~1.9× slower).
- Regex broad shift-and prefilter: the rare-set prefilter stays; scanning
  common bytes (`a[NSt]|BY`, DNA counts) lost 3–10% instructions/cycles, and
  scanning on every pattern lost 20% instructions / 50% cycles (scan/step
  mispredicts).
- Regex `rx_sa_take`/`rx_sa_alive` helpers: cut C regex-redux counts 13% but
  cost aarch64 8% (loop invariants spill around the call).
- nbody/mandelbrot knobs tried without gain: hoisting the `100000` loop
  bound, hand-pairing sqrt/div into `.2d` (536→535), a single-writeback
  prologue for fibonacci, `-mcpu=native`.
