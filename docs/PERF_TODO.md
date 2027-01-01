# PERF_TODO — open runtime, library and compiler performance work

> **About 0.19 and before.** This describes the compiler that was written in TypeScript. The reasoning may still be of use, but the
> files and tests that it names are gone. The compiler is in [`compiler/`](../compiler/README.md) now.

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

### Branch rewrites and peepholes (PERF_PLAN_2 item 6, mostly landed)

- Membership in a small constant set → one bit test against a mask: tried
  and removed. It fires nowhere in bench/ (char-literal
  sets like `c == ' ' || c == '\t'` don't qualify), only in UI code, and it
  miscompiled 63 (`cmp #63; b.hs`). Revisit only with a kernel it speeds up.
- `&&`/`||` comparison chains → `cmp` + `ccmp`: tried and removed.
  It fired in json-serde, regex-redux, edigits, pidigits and levenshtein, but
  moved none of them past noise (hyperfine ×40, all within ±0.7%) for about
  160 lines plus an operand walk. The passes still accept `ccmp` from raw asm.
- Frame-allocated temps (borrow-only closure locals, small array temps for
  operators and `set`/`with` rows): tried and removed. About 300
  lines across the checker and both backends; the generated code was
  identical on every bench/ program, the micro benches included.
- `match` over constant strings → switch on length, then first byte, then one
  comparison.

### Stack allocation of non-escaping temporaries (PERF_PLAN_2 item 7, mostly landed)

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
- Where a debug aarch64 build's time goes (regex-redux, 2026-12-18): parsing
  the linked library ~0.1 s, checking ~0.6 s, codegen ~0.35 s, asm passes
  ~1.5 s, clang ~0.4 s. The asm passes already run only on functions
  reachable from `main` (the prune is their first step), and most of them run
  in debug builds too, on purpose, so every test binary exercises them.
  Gating the non-required ones on `--release` is the remaining big lever for
  debug builds.
- Rejected: demand-driven checking of library bodies (a body checked only
  once a resolved call reaches it, on top of dead_library.ts's name skip).
  Built and measured: no gain (helloworld check 118 → 110 ms, regex-redux and
  pidigits unchanged), because the name skip already drops most unused
  bodies and what stays (protocol methods, raw `Buffer` primitives) is cheap
  to check. Linking the library per declaration instead of per file has the
  same ceiling: parsing is ~0.1 s.
- Generic instances (scoped 2026-12-18). Every method of every instance is
  cloned from the template and run through the whole checker
  (`monomorphize` → `check_pending_mono_methods`). Measured per program:
  regex-redux checks 399 instance methods in 67 ms, and 11 of them reach the
  output; helloworld checks 89 in 13 ms, and none reach it. Two wastes, in
  order of payoff:
  Both done (RootNode.mono_structs; FunctionNode.checked_on_demand):
  regex-redux's instance checks fell from ~72 to ~19 ms a compile, and
  `monomorphize` from ~30 to ~17 ms.
  1. Repeated instances: `monomorphize` registers the instance in the
     current scope's `structs` (a `clone_status` copy), so when the scope
     ends it is forgotten, and the next function naming `Buffer<string>`
     builds it and queues all its methods again. regex-redux builds
     `Buffer_string` 5 times: 236 of its 399 method checks (41 of 67 ms)
     are repeats. Fix: register instances program-wide (the root's
     tables), except instances over a body-local type.
  2. Methods nothing calls: check an instance method only once a call
     resolves to it, the deferral `demand_bodies` tried for library bodies
     (rejected above) applied to instances alone, where nearly every
     method is unused.
     A substitution-based monomorphizer (specialise the checked template
     instead of re-checking a clone) would make each remaining instance
     check cheaper, but after 1 and 2 only the few methods a program calls
     remain, so it isn't worth its risk (ownership, `T_SIZE`/`T_FAT` folds,
     calls on `T` all differ per instance).
     Also measured: checking the library's generic templates themselves costs
     14 ms (helloworld) to 22 ms (regex-redux).
- Rejected: linking debug builds against a precompiled System object (as
  `nomen test` does). Halves large programs' debug builds, but makes small
  ones ~10% slower and every aarch64 debug binary ~1.5 MB (the System `.s`
  is one atom the linker can't strip).

### Loops over several Lists on aarch64

`List.set` now inlines there, float elements load straight into d registers
(`asm_float_staging.ts`) and unreferenced `.inline_ret_N` labels no longer
stop the straight-line passes: `bench/nomen/particles.nm` went 810 → 420 ms
(C 148, Go 370, Rust 205, Zig 618). `components.nm` didn't move (280 ms,
C 176).

List lengths, data pointers and float literals now load once before a
call-free loop (`asm_field_licm.ts`), the length tests merge into one compare
(`asm_loop_bounds.ts`) and an element indexed again in the same iteration
stays in a register (`asm_element_forward.ts`). In Mcycles:

| bench           | before | now | C   | Rust |
| --------------- | ------ | --- | --- | ---- |
| `particles.nm`  | 410    | 163 | 115 | 172  |
| `components.nm` | 1057   | 692 | 611 | 567  |

C's remaining lead on particles is vectorization: clang runs its loop two
elements at a time. A hand-forwarded scalar loop measured 138.

### Where aarch64 stands against C and Rust (2026-12-21)

Mcycles, lowest of 4 runs. At or ahead of Rust: particles (166 / 178),
spectral-norm (64 / 92), fannkuch-redux (352 / 372), knucleotide, edigits
and pidigits. Level with C on levenshtein. The gaps of 10% and more:

| bench            | aarch64 | C   | Rust |
| ---------------- | ------- | --- | ---- |
| components       | 661     | 555 | 575  |
| json-serde       | 54      | 46  | 53   |
| json-serde-typed | 39      | 35  | 36   |
| nbody            | 102     | 91  | 89   |
| mandelbrot       | 52      | 44  | 44   |
| lru              | 562     | 467 | 552  |

The C backend is level with or ahead of Rust on all of these but nbody,
binarytrees and merkletrees, which trail by 2–4%. On components a loop's
several bounds now join into one test (`join_loop_bounds` in
`build_condition.ts`), and on aarch64 the rare update of a running minimum
moved out of the loop (`asm_cold_blocks.ts`). What's left there is partly
`List.push`, a call per element with 17 instructions on its fast path.

The json gap is
spread over `StringBuilder.append_binary`, `json_ser_value` and `float.parse_at`. Float
to text costs 93 cycles a value on aarch64 against 63 on C (2026-12-21). It is
limited by how long one value takes end to end, not by instruction count:
removing a stack frame from the chain saves about 5 cycles, while folding
constants and shifts (444 → 403 instructions) saves 1.

## Rejected — don't re-suggest

- Keeping a container's length and data pointer in registers through a loop
  **on C** (2026-12-20): no win on any of the 14 single-threaded benches with
  the header fields retyped so int stores can't alias them, all within noise.
  aarch64 measured the same then, but does it now (`asm_field_licm.ts`): it
  pays on loops over several lists, which only `particles` and `components`
  have.
- Late copy propagation and constant-to-immediate folding over straight lines
  on aarch64 (2026-12-21): 1–5% fewer instructions (json-serde 334 → 327M,
  levenshtein 8371 → 7912M) and no change in cycles on any bench. Register
  moves are free on M-series cores.
- Selecting between the two candidates in `StringBuilder.append_binary` instead of
  branching to two `append_digits` calls (2026-12-21): no change on either
  backend, though the profile shows the branch's target as a hot spot.
- A faster allocator (slab/bump): built, measured neutral on performance cores
  on every bench, reverted ([scratch/ALLOCATOR_PLAN.md](scratch/ALLOCATOR_PLAN.md)).
- Map/Set `remove` bulk `move_range` (−52% on its shape, but lru pays +2–6%)
  and tombstone deletion for Map/Set (trades the removal scan for
  permanently dirtier tables). Both are moot since groups of 8 slots
  (2026-12-26): `remove` scans only when the entry's group was full.
- Donors for enums with data, and a `String.replace_first` donor: by-design
  copies, nothing to win.
- Adjacent `str`/`ldr` elimination and write-only-slot elimination (unsound at
  text level), dead-move elimination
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
  hash mixing (`59c8395a7`) stays. Comparing 8 tags at once (2026-12-26) got
  the same gain at 3/4: what cost the time was mispredicting how far to walk.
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
- Laying out a float's digits in registers instead of through scratch memory
  (`StringBuilder.write_digits`, 2026-12-21): the word copies re-read digits across
  two earlier stores, but the shifts that replace them are slower, 63 → 91
  cycles a value on C and 102 → 120 on aarch64.
- One append at the end of `StringBuilder.append_binary` instead of five early returns
  (2026-12-21): 93 → 87 cycles a value on aarch64, but 63 → 70 on C.
- Dropping `advance`'s prologue and epilogue on aarch64 nbody (2026-12-21): it
  saves seven FP registers, two x registers and an unused frame, but a hand
  edit removing most of them ran 102 → 101 cycles a call. C's lead (90) is
  its cross-pair vectorising, 237 instructions a call against 319.
- mandelbrot on aarch64 (2026-12-21): `mbrot8`'s block loop stores `zr`,
  `zi` and `d` (twelve q slots) at the bottom and reloads them at the top.
  asm_vector_slot_promote.ts now carries nine of them in registers (the
  six v16–v31 the loop leaves free, then callee-saved v10–v12 the
  function saves for it): 737 → 693 Mcycles. The last three now ride in
  registers the lane loop uses only between their load and store, the
  zeroed slots start as `movi`, and the per-step `ci` splat is hoisted:
  1.12× → 1.08× C at 4000. Sinking the twelve slot stores to the loop's
  exit measured under 1% by hand. The remaining gap is unexplained; clang
  inlining `mbrot8` is a guess, not measured.
- mandelbrot's remaining gap, by hand (2026-12-22, size 4000: 669 → 656 with
  the float slot stores and late load reuse; C 617, Rust 594): sinking the
  block loop's 12 vector stores to its exit gives another 6; reusing the last
  iteration's eight squares in the escape check 11 (it needs four spare
  vector registers, held across the reuse of the first products' temporaries);
  constant shifts folded about 2, and the bit count as a select 6. Together
  they reach about 632. None done: each is a pass of its own for about 1–2%
  of one program.
- Rust's mandelbrot stops its escape check at the first lane still inside;
  ours reduces over all eight. Written the same way (2026-12-22, at 4000), C
  gains 13 with a scan that recomputes the squares (618 → 605) and loses 29
  keeping `absz` in an array; aarch64 loses on both (657 → 662 and 688).
  Rust is at 594. The benchmark keeps the reduction.
- json-serde on aarch64: a hand-written `JsonTree.alloc_number` that keeps
  its arguments in registers past the grow check gains 1.2%, and
  `json_float_at` without its temporary is flat on both backends. The 80
  Mcycles behind C (497 against 416) are spread over a dozen helpers.
- Tail recursion through a `ref` parameter on aarch64 (2026-12-22): turning
  binarytrees' `check_node(ref node.right)` into a jump with an accumulator
  register (an asm pass over `bl F; add xS, xS, x0` before the return)
  measured 4635 → 4556 by hand but flat from the pass, and fired in no other
  bench. Removed.
- Skipping aarch64's inline weak-registry test when nothing registers
  (2026-12-22, the C backend's rule): instructions −1.4%, cycles flat; the
  test always predicts.
- components on aarch64 (2026-12-22): `propagate`'s inner loop already
  matches clang's (same nine instructions; its layout and code alignment
  measured flat). Of the 83-Mcycle gap, 35 was `build_graph`: power-of-two
  divides and range counters (now fixed) took it 56 → 43. Clang's 23 comes
  from range analysis: it proves the LCG seed non-negative and drops the
  `% 2147483648`, so its loop-carried chain is one `madd` against our five
  instructions.
- `List.push` with its slow path in a separate tail-called function
  (2026-12-22): the fast path loses its frame (12 instructions), and
  components' graph building went 37 → 36 Mcycles, but the whole run was flat
  (587 → 589, twice). An early 4% reading was load from a test run. The same
  split of `StableList.push` changed nothing on json-serde-typed.
- Forwarding integer `stp`/`ldp` frame round trips in registers (2026-12-22):
  14 sites in json-serde-typed, by hand, flat (46 → 46).
- Moving components' running-minimum update back inside `propagate`'s loop on
  aarch64 (2026-12-22): it takes about 20% of samples, so it looked wrongly
  placed as a cold block, but inline by hand ran 589 → 668 Mcycles. Keep
  `asm_cold_blocks.ts` as it is.
- Folding `add xN, xN, sym@PAGEOFF; ldr xN, [xN]` into one load
  (2026-12-22): one site in binarytrees, the weak-registry test on every
  destroy, by hand 439 → 447.
- nbody with magnitudes computed two pairs at a time (2026-12-22): a
  hand-written NEON version ran 97 Mcycles against 98 one pair at a time (ours
  101, C 90, Rust 88), so pairing the square roots and divides alone does not
  close the gap.
- lru on aarch64 (2026-12-22), by hand, all flat or slower: reading an entry's
  field in place instead of copying it through `LinkedList.at` (553 → 553),
  keeping the hash tag out of its stack slot (553 → 556), `csel` for the
  removal loop's wraps (555 → 563) and testing probe loops at the head like
  clang (555 → 565). Samples land just after the probe loops' exit branches,
  so mispredicts are the likely cost; why C pays less is not known. Masked
  probing in `Map` and `Set` took C 464 → 441 and left aarch64 unchanged.
- components on aarch64 (2026-12-22): 597 → 584 Mcycles from leaving out a
  needless raise-to-zero and hoisting the other out of the node loop
  (`asm_loop_bounds.ts`). By hand, flat or near noise: the label loop's counter
  in a register (590 → 588), `List.push` inlined at every site (590 → 587),
  and the inner loop aligned to 32 bytes on top of the hoist (578 → 574).
- json-serde and json-serde-typed on aarch64 (2026-12-22): by function, the
  gap to C is small amounts in many places, largest in number parsing and
  small helpers C inlines (`json_float_at`, `float_eight_digits`,
  `JsonTree.alloc_number`). Flat or under 1%: `json_float_at` reading its
  local instead of `ref end`, and `float_eight_digits` inlined by hand
  (typed 43 → 42, tree 57 → 57).
- binarytrees on aarch64 (2026-12-22): 440 → 432 Mcycles from dropping the
  weak-handle check (`asm_weak_guard.ts`). Left: `check_node` (+10 against C,
  which turns its second recursive call into a loop; by hand 433 → 426 and
  433 → 431, not enough for a pass of its own), and reloading the field
  instead of pushing it around each destroy, with the last `free` as a tail
  call (by hand, another 2–5).
- components on aarch64 (2026-12-22): 572 → 540 Mcycles (C 517, Rust 547) from
  keeping a pushed-to list's words in registers across the loop
  (`asm_list_push.ts`). Inlining the push alone was flat: the cost was each
  push waiting to read the length the last one stored. Left: a list passed by
  `ref` beside another is refused (the pass can't tell they differ), and so
  are string and struct pushes. Leaving out the length store as well would
  save about 9 more by hand, but needs a write-back on every way out.
- spectral-norm on aarch64 (2026-12-22): 64 → 47 Mcycles (C 53, Rust 91) from
  regrouping the denominators' sums (`asm_linear_sums.ts`): the inner loop's
  integer additions halve. It takes one-block loops only; a body with an `if`
  in it is left alone.
- particles on aarch64 (2026-12-22): 156 → 79 Mcycles (C 110, Rust 172) from
  running list loops two elements at a time, `if`s as masks
  (`asm_vectorize.ts`). It takes loops whose bounds are one compare; array
  lengths move out of the loop for it as list lengths do. Sums, 4-byte elements and calls to `sqrt` under an `if` are refused
  too. nbody's gap to C (101 against 90) is C pairing up separate bodies.
- nsieve on aarch64 (2026-12-22): 141 → 132 Mcycles, past C (133) and Rust
  (136), from a copy of the loop's step above its header for the iterations
  that skip the body (`asm_loop_step_copy.ts`). Flat by hand: the inner loop's
  store address, block order and alignment, and the array's fill (`bzero`,
  `calloc`, a 16-byte aligned payload).
