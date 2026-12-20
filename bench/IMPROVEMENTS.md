# Benchmark Performance Improvements

Historical record of the early codegen-optimization arc (items 1–53 below),
from `sh benchmark.sh` (Nomen vs Go / Zig / Rust). The numbers in this file
were measured as each item landed and are not current: see
`README.md` for the current benchmark tables, `docs/PERF.md` for the
current optimizer, and `docs/PERF_TODO.md` / `docs/ASM_TODO.md` for the open
work.

The arc started with Nomen the slowest language, often by 10–100×, with a
non-optimizing code generator. The causes were almost entirely
**compiler-level** rather than algorithmic — the Nomen sources mirror the
reference implementations. The notes below cover, per benchmark, where the
time went and the highest-leverage fixes; the per-item entries are ordered as
they landed. A cross-cutting summary is at the end.

Fixes are tagged by where they live:

- **[source]** — change the `.nm` program (algorithm or data-structure choice)
- **[stdlib]** — change the `core/System` library
- **[codegen]** — change the compiler / code generator

**✓ DONE** items have been implemented (see "Codegen improvements landed" for
measured results). **✗ unfair** items are excluded — see the note below.

> **Keeping the comparisons fair.** The Nomen sources are written to **mirror
> the reference Go/Zig/Rust implementations** — same algorithm, same memory
> strategy — so the timing gap reflects compiler/runtime maturity, not a
> cleverer algorithm. Source changes that let Nomen dodge the work the benchmark
> measures are out of scope, even when they'd be a big win:
>
> - A flat node **pool/arena for binarytrees or merkletrees** is **excluded** —
>   those benchmarks exist to measure allocation, and none of the references
>   pool their nodes (Go `&Node{}`, Rust `Box`, Zig `allocator.create`).
>   binarytrees had an arena (`pool.restore(saved)` reclaiming a whole tree in
>   one op) briefly; it's been **reverted**. The same call applies to merkletrees.
> - **nsieve bit-packing** is kept: same algorithm, denser flag representation,
>   and the Go reference already uses a `bitset`. Constant-factor data
>   representations are fair; algorithmic dodges are not.
> - **edigits** bulk divmod + binary exponentiation are kept: they bring Nomen's
>   hand-rolled `BigInt` to parity with `math/big` (Go) and `ibig` (Rust), which
>   use the same techniques internally. Likewise the mandelbrot 8-lane group
>   rewrite (item 44) mirrors the references' `[8]float64` vector structure —
>   same ops per lane, same escape-check cadence, bit-identical checksum — and
>   its buffered single-write report mirrors the references' buffered stdout.

## Codegen improvements landed

The following codegen changes have been applied. The "before" column is the
old codegen; "after" is with all improvements below. Measured on Apple Silicon
(AArch64), median of 3 runs, small workload sizes:

| Benchmark       | Before  | After   | Speedup | Primary fix                                                        |
| --------------- | ------- | ------- | ------- | ------------------------------------------------------------------ |
| mandelbrot      | 365 ms  | 140 ms  | 2.61×   | Float assignment d0→dN + float round-trip + push/pop               |
| mandelbrot (2)  | 51.5 ms | 36.9 ms | 1.40×   | 8-lane group rewrite (item 44) + NEON emitter efficiency (item 45) |
| nsieve          | 122 ms  | 53 ms   | 2.30×   | Buffer.load/store inlined + LICM + push/pop peephole               |
| nbody           | 211 ms  | 120 ms  | 1.76×   | Float reg-alloc + round-trip elim + naked sqrt inline              |
| lru             | 150 ms  | 27 ms   | 5.5×    | O(1) doubly-linked list LRU + RNG bitmask + peephole               |
| fannkuch-redux  | 378 ms  | 210 ms  | 1.80×   | Array .at()/.set() fast path + push/pop peephole                   |
| knucleotide     | 17 ms   | 8 ms    | 2.1×    | Buffer.load_int inlined + LICM + push/pop peephole                 |
| spectral-norm   | 64 ms   | 40 ms   | —       | load_float result-register bug fixed (was `nan`)                   |
| binarytrees     | 250 ms  | 246 ms  | 1.02×   | (struct accessors still use memcpy)                                |
| edigits         | 48 ms   | 8.5 ms  | 5.6×    | Product-tree algorithm + set                                       |
| edigits (5000)  | 734 ms  | 9 ms    | ~80×    | div128→udivti3 + get/set indexed + Buffer_int fast path            |
| pidigits (4000) | 3562 ms | 2840 ms | 1.25×   | Buffer_int load/store inlined (was `bl`)                           |

Changes applied:

1. **Buffer accessor inlining** (`build_access_node.ts`): `load_int`,
   `store_int`, `load`, `store`, `load_float`, `store_float` now generate
   direct strided loads/stores (2 instructions) instead of going through the
   inline-method expansion (~12 instructions with self/x19 save/restore).
   `store_or_int` also inlined.

2. **Array `.at()` fast path** (`build_access_node.ts`): `.at()` on fixed-size
   arrays now uses caller-saved x9 as the base register, eliminating the
   per-access x19 save/restore. `.set()` now has a matching fast path when
   both index and value are simple operands (literals/variables) on a
   value-target array — base→x9, index→x1, value→x2, store, with no x19
   save/restore. Non-simple `.set()` values still fall back to x19.

3. **Register allocation bug fix** (`build_while_loop_node.ts`,
   `build_for_loop_node.ts`, `collect_var_refs.ts`): The loop register
   allocator was promoting variables that are redeclared inside the loop body
   (e.g. `carry`), but loading them from a **sibling scope's** stack slot with
   the same name. This caused BigInt.mul_to's Karatsuba path to produce wrong
   results for self-multiplication (squaring). Fixed by scanning the loop body
   for redeclared variables and skipping them during promotion.

4. **Float register allocation** (`build_while_loop_node.ts`,
   `build_for_loop_node.ts`, `build_value_node.ts`, `stack_var.ts`,
   `build_assignment_node.ts`): Float loop variables (`float`, `float64`) are
   now promoted to callee-saved `d8`–`d15` registers, separate from the
   integer `x23`–`x28` pool. The `fmov`/`ldr`/`str` patterns handle the
   d-register vs x-register distinction.

5. **Buffer data-pointer LICM** (`build_access_node.ts`, `BuildStatus.ts`,
   `build_while_loop_node.ts`, `build_for_loop_node.ts`): Caches
   `Buffer.data` pointers in callee-saved registers across loop iterations.
   A Buffer's data pointer is loaded once on first access and reused for
   subsequent accesses to the same Buffer within a scope, skipping the
   address-compute + load pair. The cache is invalidated on resize methods
   (`grow`/`alloc`) and on whole-Buffer reassignment, reset per function
   body, and saved/restored at loop boundaries. Nested-loop correctness
   required two fixes: the loop-variable promotion pass now avoids registers
   claimed by an outer loop's cache (`callee_saved_regs_used`), and the cache
   is reset at every function/method body entry so a stale entry can't leak
   from one function's build into the next (which produced a bogus "hit" that
   skipped the data-pointer load — segfault in json-serde). Lifts nsieve
   (~10%), knucleotide (~9%), lru (large ~47%), and spectral-norm (~14%).

6. **Binary exponentiation for edigits** (`bench/nomen/edigits.nm`): The
   `10^precision` computation now uses binary exponentiation (O(log precision)
   multiplies via repeated squaring) instead of a linear mul-by-10 loop
   (O(precision)). This was previously blocked by the Karatsuba
   self-multiply bug (item 3 above).

7. **`store_or_int` inliner stride fix** (`build_access_node.ts`): The
   special-cased inliner for `Buffer.store_or_int` was using a 4-byte stride
   (uint32) instead of the correct 8-byte stride (`long*`). The inline-asm
   definition in `Buffer.nm` uses `lsl #3`, but the codegen fast path was
   emitting `lsl #2`, causing silent memory corruption (writes landing in the
   wrong slot). `store_or_int` had never been exercised before, so the bug
   was latent.

8. **nsieve: bit-packed sieve** (`bench/nomen/nsieve.nm`): Flags are now
   packed 64 per slot (`Buffer<int>` with `load_int`/`store_or_int`),
   shrinking the working set 64× so the flag array fits in L2/L3 cache
   (for n=40M: ~5 MB instead of ~160 MB). Measured 1.46× at n=40M; the
   speedup grows with n as the original's working set exceeds cache.

9. **edigits: product-tree algorithm** (`bench/nomen/edigits.nm`,
   `core/System/BigInt.nm`): Replaced the naive iterative term-division
   (`O(k·n)` sequential BigInt÷small-int divisions) with Tczajka's
   divide-and-conquer product tree — the same algorithm used by the Rust
   (`ibig`), Go (`math/big`), and Zig (`std.math.big`) references. `sum_terms`
   builds `e = Σ 1/i!` as a single fraction `p/q` via balanced recursive
   multiplication (Karatsuba-friendly), then one final `mul + div` produces the
   answer. Stdlib additions: `BigInt.set` (in-place init, no realloc),
   `BigInt.set` (in-place init from uint64), `BigInt.div_to` (in-place
   division following the `add_to`/`sub_to`/`mul_to` pattern). At n=5000:
   734 ms → 39 ms (~19× speedup); ratio vs best reference improved from ~245×
   to ~15×.

10. **Constant folding** (`build_operation_node.ts`): Binary operations on two
    integer literals (`2 * 8`, `1 << 3`, `10 / 2`, comparisons, bitwise ops) are
    now folded at compile time into a single `mov`/`ldr`, eliminating the
    `mov`+`mov`+`op` sequence. Applies to `+`, `-`, `*`, `/`, `%`, `<<`, `>>`,
    `&`, `|`, `^`, `&&`, `||`, and all comparisons.

11. **Leaf-function inlining** (`scan_inline_candidates.ts`,
    `build_inline_method.ts`, `build_function_call_node.ts`): Small free
    functions (≤15 statements, primitive-only `const` params, no function/method
    calls in body) are now inlined at call sites instead of emitting `bl`.
    The `build_inline_function` generalizes the existing `build_inline_method`
    (struct `inline func`) to free functions. Parameter binding uses
    callee-saved registers (x19–x22) with save/restore. An inlining depth limit
    of 2 prevents exponential code growth. Measured impact is neutral on the
    current benchmark suite — the functions that qualify (e.g. `mbrot`) have
    body codegen costs that dominate the saved call frame. The infrastructure
    is in place for future expansion (relaxing scanner constraints, handling
    struct params).

12. **Unique declaration labels** (`build_declaration_node.ts`): Float constant
    and string-init labels now use a monotonic counter instead of the variable
    name, preventing duplicate-symbol errors when a function is both emitted
    standalone and inlined.

13. **`div128` → `___udivti3`** (`core/System/BigInt.nm`): The 128÷64
    divide used by every BigInt division was a 64-iteration shift-and-subtract
    Nomen loop (`div128`). It's now an `inline func` with a raw AArch64 block that
    calls compiler-rt's `___udivti3` (linked via `clang`) — ~30× faster (3.7ns
    vs 120ns per call measured in isolation). The body saturates to `UINT64_MAX`
    (== B-1) when `hi >= d`, matching Knuth-D's `q_hat` convention so the
    existing correction step still works. Dominant win for the final big divide
    - base conversion in **edigits**.

14. **Indexed addressing in `BigInt.get`/`set`** (`core/System/BigInt.nm`):
    Each limb accessor was `ldr data; lsl i,#3; add; ldr/str` (4 instructions).
    Using AArch64 indexed addressing (`ldr x0, [x0, x1, lsl #3]`) cuts it to
    `ldr data; ldr/str [data, i, lsl #3]` (2 instructions). Helps every BigInt
    limb loop (mul_to/add_to/sub_to/cmp), biggest single factor in **edigits**
    (the Karatsuba product tree is limb-bound).

15. **`Buffer<T>` fast-path inlining now covers monomorphized types**
    (`build_access_node.ts`): the inline `load_int`/`store_int`/… fast path was
    guarded by `target_type.name === "Buffer"`, but a `Buffer<int>` field
    resolves to the monomorphized `Buffer_int` — so the guard **never matched**
    and every `digits.load_int(...)` / `digits.store_int(...)` in BigInt (and
    every other `Buffer<T>` user) emitted a full `bl Buffer_int_load_int` call
    (~80 such calls in the pidigits binary). Broadening the guard to
    `name === "Buffer" || name.startsWith("Buffer_")` makes them inline as
    direct strided loads/stores. This fixed two latent bugs that the dead fast
    path had been hiding:
    - `emit_buf_addr_to_x9` resolved the field's base type via
      `type_from_value_node`, which returns `undefined` for `self`, so
      `get_field_offset("")` fell back to the default `VT_SIZE` (8) for _every_
      field — writing all of a struct's buffers to the first one. Now `self`
      (and locals) resolve via `status.current_struct` / `variable_types`.
    - the data-pointer cache now covers **field** Buffer targets too
      (`self.keys`, `remainder.digits`, …), not just local variables. The cache
      is kept sound by invalidating the entry on every path that can reassign a
      Buffer's backing store: a direct field assignment
      (`build_assignment_node`, both LHS and RHS — the RHS covers
      `x = mov fld swap …`), a resize method on the buffer (`grow_int`/`alloc`),
      and — conservatively — **any** non-inlined `bl` (`build_function_call_node`
      drops every field cache entry, since the callee may reassign/resize a
      field it receives). Branches (`if`/`match`/`switch`) snapshot the cache
      before and restore the dominating pre-branch state after, so an entry
      loaded in one branch is never reused in a sibling. (Note: the
      `var x = move obj.field swap …` declaration form is built by
      `build_declaration_node`, which has no invalidation of its own — it is
      only sound today because the conservative `bl` invalidation clears the
      field entry before every such reassignment in the current test suite. A
      future `build_declaration_node` swap-invalidation would make this
      provably sound instead of coincidentally sound.)

16. **`BigInt.div_to` in-place division** was already in place (item 9 added
    `div_to`). Item 13 above replaces its `div128` core with `___udivti3`, and
    item 15 inlines the `remainder.digits.load_int`/`store_int` calls that make
    up the Knuth-D loop body. Together they cut the per-digit division cost.
    A follow-up attempted to hoist the `digits.data` load out of the loop
    entirely (true LICM) — see Known issues for why it was reverted.

17. **Float expression round-trip elimination** (`build_operation_node.ts`,
    `BuildStatus.ts`): Float binary operations (`fadd`/`fsub`/`fmul`/`fdiv`)
    now keep their result in `d0` when the immediate consumer is another float
    operation, instead of unconditionally emitting `fmov x0, d0` (dump to x0)
    followed by `fmov dN, x0` (reload). A `float_result_in_d0` flag on
    `BuildStatus` is set by `build_float_operand` before building a float-typed
    child; the child float op consumes it to skip the final `fmov x0, d0`. Each
    float op saves+clears the flag before building its own operands, so nested
    grandchildren can't steal it. Non-float children (function calls, casts,
    access nodes) leave the flag unconsumed, and `build_float_operand` falls
    back to the old `fmov target, x0` path. This is a targeted fix for the
    "float arithmetic routes through integer registers" known issue — it
    eliminates the round-trip for nested float expression chains (e.g.
    `(zr+zr)*zi+ci`) without changing the calling convention or ABI. (The
    rest of the d0 convention landed later: `fcmp` comparisons in item 26,
    d0 returns in item 27; d0–d7 params are deferred, see docs/ASM_TODO.md.)
    Combined with item 18, lifts mandelbrot 1.76×, nbody 1.40×.

18. **Adjacent push/pop peephole elimination** (`build_function_node.ts`):
    The peephole optimizer now removes `str xN, [sp, #-16]!` immediately
    followed by `ldr xN, [sp], #16` — an unconditionally-safe no-op (sp
    unchanged, register unchanged) that the assignment and declaration codegen
    emitted between computing a value and storing it to a register-allocated
    variable. Only matches when no instructions separate the push and pop
    (blank lines are OK); the old disabled x3 pass allowed intervening
    instructions and caused correctness issues. This is a broad win across all
    integer-array benchmarks: nsieve 1.70×, fannkuch 1.33×, knucleotide 1.38×,
    on top of the float benchmarks (mandelbrot, nbody) where it compounds with
    item 17.

19. **O(1) LRU cache** (`bench/nomen/lru.nm`): Replaced the O(n²) shift-array
    LRU with an O(1) doubly-linked-list + `Map<int,int>` cache, matching the
    reference implementations (Go `container/list` + map, Zig `LinkedList` +
    `HashMap`). The linked list is arena-backed (flat arrays of prev/next/key/
    value indexed by stable node ids) with `Map<int,int>` for key→node-id
    lookup. `put` and `get` are both O(1): move-to-end unlinks and re-links at
    the tail; eviction reuses the head node. The LCG modulo
    `(A*state+C) % 2^31` is also strength-reduced to `& (2^31 - 1)` (mod a
    power of 2 = bitmask, removes an `sdiv`). Lifts lru ~2.5–2.8× (150 ms →
    27 ms at n=200000).

20. **`load_float` / `store_float` result-register bug fix**
    (`build_access_node.ts`): Two latent bugs in the `Buffer<float>` inlined
    fast paths were fixed. (a) `load_float` left its result in `d0` but did
    not emit `fmov x0, d0` for non-d0-aware consumers, so
    `build_float_operand`'s fallthrough read a stale `x0` (often the index
    register) and silently produced `nan` — this was the pre-existing
    spectral-norm `nan`. The fast path now checks `float_result_in_d0`: when
    a caller requested d0 mode it consumes the flag and leaves the result in
    `d0`; otherwise it emits `fmov x0, d0` after the `ldr d0`. (b)
    `store_float` stored from `d0` (whatever stale float a prior op left
    behind) instead of from `x2`, where the value bit pattern actually
    landed after the fast path's `mov x2, x0`. This was masked by d0 usually
    still holding the right value. Fixed to `str x2`. Together these
    **re-enable spectral-norm** (was `nan`, now 40 ms at n=500 / 370 ms at
    n=1500). Regression tests in `test/float-buffer.test.ts`.

21. **Naked inline for all raw-only inline funcs** (`build_inline_method.ts`):
    The `build_naked_inline` fast path (emit the raw `#arch: aarch64` asm
    verbatim, no callee-saved save/restore) was gated on `needs_x19`, so it
    only fired for instance methods with a `self` param. Static raw-only
    inline funcs like `Math.sqrt` fell through to the general inline path,
    which needlessly shuffled each parameter into a callee-saved register
    (`str x19` / `mov x19, x0` / … / `ldr x19`) that the raw body never
    reads. Broadening the guard to just `is_raw_only(func)` makes every
    raw-only inline func emit its asm directly. For `Math.sqrt` this drops
    the per-call cost from 6 instructions (`str`/`mov`/`fmov`/`fsqrt`/`fmov`/`ldr`)
    to 3 (`fmov`/`fsqrt`/`fmov`). Helps **nbody** (130 ms → 120 ms at
    n=500000; the 10 sqrt calls/step dominate at small n).

22. **Float assignment round-trip elimination** (`build_assignment_node.ts`):
    Assigning a float expression to a register-allocated float variable
    previously went `d0 → x0 → dN` (two `fmov`): the RHS float op dumped its
    result to `x0` (`fmov x0, d0`), then `emit_var_store` moved it into the
    allocated d-register (`fmov dN, x0`). The assignment fast path now sets
    `float_result_in_d0 = true` before building the RHS, so nested float
    operations leave their result in `d0` and we move directly `d0 → dN`
    (one `fmov`). Non-float-op RHS (variables, literals, function calls,
    casts) don't consume the flag, so we fall back to `fmov dN, x0` for
    them. This is the dominant remaining codegen win for **mandelbrot** —
    the mbrot inner loop has 4 float assignments per iteration
    (`zi = …`, `zr = …`, `tr = …`, `ti = …`), each saving one `fmov`.
    Lifts mandelbrot 210 ms → 140 ms at n=1000 (1.50×), 840 ms → 550 ms at
    n=2000 (1.53×), on top of items 17–18.

23. **Float compound-assignment bug fix** (`build_assignment_node.ts`):
    `x += f` on a float target emitted an integer `add` over the raw double
    bit patterns (`emit_compound_op` was hardcoded to integer ops) — garbage
    or `nan`. All five lowering paths (stack var, register-allocated loop
    var, `ref` param, struct field, mutable param) now dispatch to
    `fadd`/`fsub`/`fmul` via `fmov`. Also fixed the mutable-param path,
    whose `mov x1, x0` clobbered the old value making `p += r` compute
    `r + r`. (Found by spectral-norm work — no benchmark exercised float
    `+=` before.) Regression tests in `test/floats.test.ts`.

24. **Compound-assignment fast path** (`build_assignment_node.ts`): a simple
    RHS (numeric/bool literal or plain non-string variable) builds to x0
    without touching x1/x2, so the spill/reload bracketing the RHS build is
    skipped. The hot idiom `i += 1` / `total += 0.5` drops from 6 to 4
    instructions on the stack path, with no spills. Also applies to the
    register-allocated, `ref`-param, and struct-field paths.

25. **Branch-aware condition lowering** (`emit_cond_branch` in
    `build_operation_node.ts`, used by `build_if_else_node.ts` and
    `build_while_loop_node.ts`): `if`/`while` conditions that are
    comparisons of two scalar value operands now emit `cmp` + `b.cond`
    directly instead of the materialize-then-test chain
    (`cmp; cset x0, cc; cmp x0, #0; b.eq`), and `&&`/`||` chains lower as
    short-circuit branch trees. The bounds-guard idiom
    `i >= 0 && i < cap` — which the verifier-friendly sources use in every
    hot loop — drops from ~14 instructions to ~6. Struct/enum/string/view
    equality falls back to the old path (their special lowering is not
    replicable by a plain `cmp`). Measured (aarch64, interleaved best-of-N,
    same source before/after): spectral-norm −24% (55→42 ms at n=500,
    487→366 ms at n=1500), pidigits −6%, nbody −6%, nsieve −5%, lru −4%.

26. **`fcmp` for float comparisons** (`build_operation_node.ts`): float
    `< <= > >= == !=` now lowers to `fcmp d0, d1` + `cset`/`b.cond` (with
    the IEEE-correct mnemonic mapping — `<` is `mi`, not `lt`, which
    mis-fires on NaN where V=1) in both the value path and
    `emit_cond_branch`. Previously comparisons fell through to a raw
    bit-pattern integer `cmp`, which returned wrong results for NaN (all
    ordered comparisons could succeed) and ordered `-0.0 < +0.0`. Also
    fixed unary minus on floats (`fneg`, not integer `neg` over the bit
    pattern). Perf-neutral on the suite (escape checks aren't hot enough to
    matter); correctness-motivated. Tests in `test/floats.test.ts`.

27. **d0 float returns** (`build_return_node.ts` + call sites): a
    float-returning function now hands its result back in `d0` (the AArch64
    FP result register) instead of raw bits in x0 — the return value-build
    requests the `float_result_in_d0` fast path so a float-op result flows
    directly d0→d0 with no bit-cast, and the scope-exit cleanup spills d0
    (not x0) across destroy calls. Callers (`build_function_call_node.ts`,
    method calls + trait dispatch in `build_access_node.ts`) bit-cast
    `fmov x0, d0` so all generic consumers are unchanged; `Math.log`'s raw
    body keeps its result in d0 (libc's AAPCS return). Perf-neutral on the
    suite (the hot float producers are naked-inlined sqrt and
    register-allocated loop vars, neither crosses a call boundary) — landed
    as the architecture half of the d0 calling convention. The remaining
    half (d0–d7 float _params_) was evaluated and **deferred**: no hot
    non-inlined float-param call site exists in the suite (sqrt is
    naked-inline at 3 instrs → 1, worth ~2% of nbody only), while the
    change would touch every `function_param_regs` consumer. Tests in
    `test/floats.test.ts` (expression results feeding comparisons)
    and the bench-derived tests (nbody energy, spectral-norm sqrt).

28. **Inline `string.at(i)`** (`build_access_node.ts`): `.at` on a plain
    (non-view) `string` receiver — local, param, or field-backed variable
    with a fat (ptr, len) stack pair — now emits an unchecked `ldrb`
    (index → x1, ptr → x0, load) instead of a full `bl string_at` call
    frame. Sound for the same reason the fixed-size array `.at` fast path
    is: the checker proves `at`'s `0 <= i < self.length` constraint at
    every call site (an unverifiable index is a compile error outside
    core). This is the byte-scan idiom's base cost — the regex engine,
    FASTA parsing, and every char loop paid a call per character. Measured:
    **regex-redux −35%** (58 → 38 ms), knucleotide −6% on top of item 25
    (18 → 7.6 ms cumulative, now ~1.3× Zig).

29. **Regex first-byte-set prefilter extension** (`core/System/Text/Regex.nm`):
    the `strpbrk` candidate-position prefilter previously gave up (empty
    charset → try a full backtracking match at EVERY position) for patterns
    starting with a group, anchor, or wildcard. The first-byte-set
    computation now recurses into groups (union of the group's
    alternatives), treats `?`/`*`-quantified groups as nullable (what
    FOLLOWS can also be first), and skips leading anchors — mirroring the
    literal-prefix dispatch every production engine (RE2/Go/Rust) performs.
    This makes the benchmark's `(>[^\n]+)?\n` clean pass stop matching at
    all 25k positions and instead jump between '\n'/'>' candidates. Also
    fixed a **pre-existing miscount**: a leading _negated_ class
    (`[^a]b`) under-approximated the set to its member bytes, so strpbrk
    skipped valid match starts (counted 0 instead of 3 in the regression
    test) — negated classes now disable the prefilter. A further −4% on
    regex-redux (38 → 35 ms, stacked on item 28); the remaining ~9× gap to
    Rust is engine architecture (compiled lazy-DFA vs per-position
    backtracking re-parse). Tests in `test/regex.test.ts`.

30. **Frame-slot forwarding + dead-store elimination** (`asm_opt.ts`, the
    phase-2 dataflow pass over the lifted IR): the emitters' structural
    waste is the stack-slot round-trip — values computed into registers,
    spilled to `[x29,#N]` locals, and reloaded, often via the
    `add xK,x29,#N; ldr XD,[xK]` address idiom. Within basic blocks the
    pass forwards stores to loads (`mov`), coalesces redundant loads, drops
    same-key overwritten stores, and normalizes the address idiom — sound
    because frame slots are call-private (ref/sret marshalling visibly
    materializes its `add x29` addresses, which are treated as escapes).
    Every instruction declares its definitions (`instr_defs`); defining a
    register materializes pends sourced from it and kills availability.
    Measured (interleaved): regex-redux **−17%**, lru −5%, pidigits/
    fannkuch/mandelbrot/edigits −3%, nbody −2%. Foundation: the lifted-IR
    substrate (`lift_asm.ts` + `asm_ir.ts` table) now validates EVERY build.
31. **Flow-aware promotion planning** (`utils/func_flow.ts`, phase 4
    groundwork): `plan_function_promotions` now sources its variable facts
    from one full-coverage AST walk instead of per-statement `collect_var_refs`
    scans that were structurally blind in three places — if branches
    (`IfElseNode` stores `if_branch`/`else_branch`, not
    `statements`/`else_statements`), method-call arguments
    (`AccessFunctionCallNode` carries `params`, not `args`), and switch/match
    arms (plain `{condition, branch}` wrappers carry no `node_type` tag).
    Missing reads under-promoted; missing address-take marks left a hole in
    the promotion exclusions for variables only addressed inside those
    regions. Eligibility is unchanged (raw reads ≥ 4 plus all exclusions);
    loop-nesting WEIGHTS (`reads × 8^depth`) are recorded per name and used
    ONLY to break ranking ties between equal raw counts — a weight-first A/B
    measured neutral-to-slightly-negative on the suite (nbody −~1%,
    spectral-norm −~0.6% medians, pidigits/nsieve dead even; quiet-window
    re-run: spectral marginally ahead, nbody noise-bound) because raw
    frequency already encodes most hotness once MIN_READS filters candidates.
    The weighted profile stays exported for an IR-based allocator's cost
    model. Perf-neutral by design on outputs whose counts didn't change;
    functions with reads hidden in if/method/switch-marginal positions may
    now promote where they previously couldn't.
32. **Canonical IR stage 1 — NIR** (`src/nir/`): whole-function promotion
    planning now runs over a typed, closed per-function IR lowered from the
    checked AST (`from_ast.ts`) instead of duck-typed AST scans. The IR is
    exhaustive and fact-carrying — unmapped AST constructs surface as
    recorded `unknown_kinds` (asserted empty over the exotic-statement
    corpus and every `bench/nomen/*.nm` function in `test/nir.test.ts`), and
    every analysis-relevant fact (ref/swap argument indices, receiver
    address-take positions, declaration modifiers) is extracted once during
    lowering. Traffic analysis (`traffic.ts`) reproduces item 31's counting
    semantics exactly; the duck-typed `scan()` and `utils/func_flow.ts` were
    deleted. Refactor-only: generated `.s` byte-identical across the seven
    benchmark binaries. This is the substrate the plan's remaining phase-4
    items (backend lowering from IR, then NEON) build against.
33. **NEON auto-vectorization tranche 1 — elementwise float loops**
    (`src/build_aarch64/neon_plan.ts` + `neon_emit.ts`): the canonical-IR
    pipeline pays off. `emit_stmt_from_nir`'s `while` dispatch now attempts
    `plan_vector_loop`, which pattern-matches the canonical count-up
    elementwise float loop (`var i = 0; while i < n; i += 1` whose body is
    straight-line `load_float`/`store_float` traffic at bare index `i` —
    including per-lane temps and the checker-hoisted `_param_N` arg temps)
    and, when every soundness condition holds, emits a 2-lane `.2d` NEON
    vector loop before the unchanged scalar loop (the tail). Soundness:
    every Buffer access at exactly the induction index makes aliasing a
    non-issue (lane k only reads/writes element i+k whatever the buffers
    alias); reductions are rejected (float reassociation would change
    results); temps never escape (post-loop reads reject); bound hoisting
    requires an invariant leaf/literal bound and a zero init. Q-register
    register-offset addressing only encodes scale #0/#4, so the vector
    counter runs in 16-byte pair units (`asr x9, xN, #1` = floor(n/2)
    iterations; `lsl x0, x10, #1` syncs the induction for the tail).
    Measured (interleaved best-of-5/7): saxpy-style elementwise loop
    **−65%** (86 → 30 ms median, 2M elements × 20 reps); spectral-norm
    −3…−6% (its O(n) init loop against O(n²) total work); all other bench
    programs byte-identical asm and perf-neutral (the vectorizer only fires
    on the matched pattern; everything else emits the same code as before).
    Output is bit-identical (same per-element ops in the same order — no
    reassociation). Gated on the NIR emission cursor, so the byte-identity
    A/B harness holds it off (`set_neon_vectorization_enabled`); the
    contract table (asm_ir.ts) gained `q`/`v.2d` operand forms plus
    `dup`/`bic`/vector-`mov`.
34. **NEON vectorization tranche 2 — unroll-by-2, range fors, int kinds,
    cost threshold**: vector iterations now process TWO 16-byte groups
    (`x14 = x10 + 1` second group; limit `asr #shift` + `bic #1`), halving
    per-group loop overhead. `for i of 0 .. n` range loops plan like
    count-up whiles (the builder self-initializes the zero start; no init
    scan needed). The Buffer method pair picks an element descriptor —
    f64 `.2d`, 8-byte int `.2d` (wrap-exact + - and lane-wise & | ^ on
    `.16b`; AArch64 NEON has NO 64-bit int multiply, so int `*` is `.4s`-
    only), uint32 `.4s` — mixed kinds reject. Integer-literal bounds under
    8 stay scalar (MIN_TRIP threshold). Bench A/B: all outputs match, no
    regressions; saxpy −65.9%.
35. **NEON vectorization tranche 3 — float reductions behind
    `--fast-math`**: dot-product-shaped reductions (`acc = acc + …`,
    `acc += …`, `*`/`*=`, up to two independent accumulators per loop)
    now vectorize — vector accumulator in v2/v3 splatted from the
    loop-entry value, both unrolled groups accumulated per iteration,
    `faddp`/scalar-`fmul` horizontal combine before the scalar tail —
    but ONLY under the explicit `build({ fast_math })` / `--fast-math`
    opt-in, because pair-wise accumulation reassociates the sum
    (last-ulp differences are the documented trade, the same contract as
    clang's flag). Without the flag every vectorized loop stays
    bit-exact and reductions scalar. Accumulators must be float locals,
    defined once, stable from their nearest pre-loop def, and may appear
    nowhere else in the loop (partial sums are unobservable). Measured
    (interleaved best-of-7): dot-product bench (1000 × dot over 100k
    elements) **−90.8%** (526 → 49 ms, 10.7×); spectral-norm n=500
    fast_math output identical to scalar.
36. **NEON vectorization tranche 4 — integer reductions (no opt-in)**:
    int `+`/`+=` reductions (`.2d` int64 and `.4s` uint32 buffers) are
    wrap-exact under ANY association (mod-2^64 addition is
    associative/commutative), so they vectorize unconditionally — no
    fast_math needed. Accumulation rides `add vACC.<arr>`; horizontal
    combines are kind-specific (`addp d0, v2.2d` for `.2d`, `addv s0,
    v2.4s` for `.4s`), with the combined bits routed `fmov x0, d0` /
    `fmov w0, s0` into the standard store (the x↔s move isn't encodable —
    the assembler caught it). Integer `*` reductions still reject (no
    horizontal multiply combine). Behavioral test covers negative sums,
    the range-for reduction, tail-only calls and a mod-2^32 wrap — exact
    on both backends.
37. **NEON vectorization tranche 5 — invariant path bounds
    (`while i < a.cap`)**: the loop bound may now be a PATH (`a.cap`)
    whose root is loop-invariant — the preheader evaluates it once, the
    defs check enforces invariance (lanes never define Buffers; no calls
    means no resize), and the scalar tail keeps its per-iteration
    re-evaluation. Both `while` and `for of 0 .. cap` forms ride it.
    This is the shape the CHECKER verifies directly (the loop condition
    is the access constraint), so elementwise loops drop their
    `n <= a.cap` guard dances entirely. Also surveyed and closed the
    remaining candidates: shifted indices are checker-blocked (the bound
    verifier cannot prove `i + 1 < cap` under any guard shape — full
    soundness design recorded in ASM_PLAN for when the verifier grows),
    64-bit int mul expansion is a strict loss (~5 instructions/element vs
    one scalar `mul`), byte kinds need scalar `load_T`/`store_T` inlining
    first, and `store_or` RMW has no vectorizable hot user.
38. **NEON/fast-math tranche 6 — FMA contraction**: under the explicit
    `--fast-math` opt-in, `a*b ± c` fuses into single-rounding `fmadd`/
    `fmsub`/`fnmadd` in scalar float code and `fmla`/`fmls` in vector lane
    bodies (the `-ffp-contract=fast` behavior clang ships by DEFAULT at
    `-O2`). Scalar emission uses a uniform spill scheme safe for arbitrary
    operand shapes; the vector c-operand parks in dedicated v8 so
    reduction accumulators never conflict. Measured: mandelbrot −27%
    (now ~1 ms off C `-O2`), saxpy −8%; output changes under the flag are
    the documented ulp trade. Closes the vectorizer-era gap analysis:
    dot products 2× faster than C `-O2`, saxpy within 30%, mandelbrot
    within ~15%.
39. **ASM_PLAN_2 tranche C — destination hint for float assignments**:
    the root float operation of an assignment RHS emits directly into the
    target's promoted register (`status.float_dest_hint`, consume-once at
    the root so nested ops keep the scratch discipline and the target's
    old value stays readable until the final fused instruction). Kills
    the per-statement FP↔INT domain crossing (`fmov x0, d0`) that cost
    ~5 cycles per statement. Measured (interleaved best-of-7, outputs
    identical): mandelbrot n=1000 144 → 58 ms (−60%; 3.2× faster than
    the release row that motivated ASM_PLAN_2, within ~25% of C `-O2`),
    nbody −31%, fannkuch −7%.
40. **Float expression-tree v-register allocation**: call-free float
    expression trees allocate into the untouched d16–d31 pool — every
    interior result gets a tree register, promoted operands are read in
    place, the root lands in the assignment target. Eliminates the
    d0/d1-scratch spills and round-trips for complex operands entirely
    (mbrot: 2798 → 1455 instrs, fmovs 1456 → 116). Falls back cleanly
    for call-containing or oversized trees.
41. **Accumulator-aware loop promotion**: loop-body assignment targets
    qualify for promotion with reads ≥ 1 (accumulator/induction pattern)
    instead of the reads ≥ 3 text-count bar that missed loop-carried
    accumulators like spectral-norm's `var a = 0.0`. Aliasing-aware
    exclusions (ref params, heap strings, class aliases, ref slots,
    heap arrays) keep write-through semantics sound. Measured:
    spectral-norm n=1000 160 → 82 ms (−49%).
42. **ASM_PLAN_2 tranche B — spill-order elimination + promoted-operand
    direct-source selection**: two codegen fixes found by the per-function
    asm-diff analysis method (ASM_PLAN_2). (a) The float/int operand spill
    spilled d1/x2 whenever the LEFT operand was complex — but the spill is
    only needed when BOTH sides are complex; complex-left + simple-right
    now builds the left FIRST so the simple right lands in its register
    untouched. (b) An operand that already lives in a promoted d-register
    is used IN PLACE as the instruction source (`fadd d0, d8, d9`) instead
    of two fmov round-trips through the d0/d1 scratch pair — mbrot emitted
    1456 fmovs for 724 real FP ops; now 203. Measured (interleaved,
    release builds, outputs identical): mandelbrot n=1000 839 → 534 ms
    (−36%), nbody 1M 2505 → 1694 ms (−32%), fannkuch −11%, pidigits −8%,
    spectral/nsieve/binarytrees neutral.

42.5. **Compiled-pattern regex engine** (`core/System/Text/Regex.nm`):
the engine's per-position cost was dominated by re-parsing the pattern
STRING at every candidate position — each `match_here` rescanned its range
for top-level alternation, re-ran `atom_end_pos` per atom, and
`group_index_at` re-walked the pattern from position 0 at every group match.
The pattern is now COMPILED ONCE per public call into flat parallel tables
(seq → alts → steps → atoms + 256-bit class bitmaps) and executed by a
recursive VM whose functions are line-by-line translations of the
string-walking ones — same trial order, same capture record/restore points —
so results are bit-identical (verified by a 1510-case differential fuzz
against the legacy engine on both backends, 0 mismatches). Supporting
changes: class membership (ranges, negation, shorthands, escapes) resolves
at COMPILE time to a single bitmap probe per byte; the candidate-position
capture log is one hoisted allocation reset per position (the old engine
heap-allocated a `List<int>` per candidate); `find_next_byte` prefilter and
`first_byte_set` unchanged. Also in this tranche: the star greedy-run byte
test is inlined per atom kind (no per-byte call in `[^n]+`-style runs), and
per-alternative first-byte-set gates skip alternatives whose first consuming
byte cannot match at the candidate position (sound: the skipped trial fails
at its first consuming atom before touching capture state; nullable/zero-width
leading steps disable the gate for that alternative). Tables are sized from
the pattern length, so overflow cannot happen; a `-1` compile result falls
back to the legacy engine. Measured (benchmark.sh, best-of-3): aarch64
26 → 15 ms, C 14 → 9 ms — now ahead of Go (16 ms) and Zig (18 ms), ~2.5×
off Rust's lazy-DFA (the remaining architectural gap). Compile time rose
(2.2 → 3.2 s aarch64) — the engine is more code through the non-optimizing
pipeline; the run-time trade is the point.

**Fairness (like-for-like):** this is a library-internal fix, not a
workload dodge. `bench/nomen/regex-redux.nm` is untouched and makes the same
calls on the same input with the same patterns; the old engine simply
re-parsed the pattern at every candidate position. The references compile
once and reuse the program (Go `regexp.MustCompile`, Rust
`regex::bytes::Regex::new`; Zig's `mvzr.compile` is inside `countMatches`/
`replaceAll`, i.e. per call like Nomen's API), and every pattern here is used
exactly once per run, so per-call vs per-process compilation is equal work.
The remaining gap is engine quality (backtracking VM vs lazy DFA), not extra
or skipped benchmark work.

42.6. **aarch64 store-clobber fix** (`src/build_aarch64/build_access_node.ts`):
the inline `Buffer.store_int` fast path evaluated the VALUE into x2 and then
staged the index — but a COMPOUND index expression (`cls * 4 + (code >> 6)`)
uses x2 as scratch during its own evaluation, so the final store wrote the
index fragment over the value (observed: every other bitmap word of the
regex engine's class tables landed as `code >> 6`). The store path now
spills x2 across index/data staging whenever the index is not a simple
literal/variable (the folded-receiver path needs no spill). This was a
latent wrong-code bug in the backend — any `buf.store_int(complex_idx,
complex_val)` site corrupted memory.

43. **edigits — reciprocal single-limb division** (`core/System/BigInt.nm`):
    the base-2⁶⁴→decimal conversion loop dominated (≈60% of runtime) and
    called `___udivti3` once per limb. `div_to`'s single-limb path now hoists
    a 128-bit reciprocal `P = floor((2¹²⁸-1)/d)` per call and estimates each
    limb quotient as `(n·P)>>128` via a handful of `umulh`/`mul` products,
    with one `rem >= d` correction (valid for `0 < d < 2⁶³`; short dividends
    stay on the plain path where the reciprocal setup would not pay off). The
    same pass replaced the 64×64 low-product bit-split remainder with the one
    wrapping multiply it actually needs. This is a **library primitive**
    improvement — the benchmark's product-tree / bulk-divmod algorithm is
    untouched, so the comparison stays like-for-like (the same category as
    item 13's `div128` → `___udivti3`). Measured min-of-15 at n=50000:
    aarch64 92 → 62 ms (1.5×), C 75 → 40 ms (1.9×). The JS backend gained
    the missing `mul_wide_hi` mapping (high 64 of the u64 product).

    **Tried and reverted for fairness:** adding the main-cardioid / period-2
    bulb interior tests and a per-iteration escape check to
    `bench/nomen/mandelbrot.nm` was exact and gave 2.6–3.0× (aarch64 202 →
    78 ms, C 191 → 64 ms), but it changes the work the benchmark measures —
    the Go/Rust/Zig references brute-force every pixel. Likewise the
    edigits-source product-tree base-blocking / `pow10` tweaks were reverted
    so the `.nm` sources keep mirroring the references; only the shared
    BigInt primitive was kept.

44. **mandelbrot — 8-lane lane-group rewrite** (`bench/nomen/mandelbrot.nm`):
    the old source computed ONE pixel per `mbrot` call while the Go/Zig/Rust
    references all process 8 pixels per group (`[8]float64` vectors). The
    rewrite mirrors that structure: `mbrot8` fills four 8-element
    `Buffer<float>` lane arrays (zr / zi / d / cr) and runs the identical
    10×5-iteration update with an all-lanes escape check between blocks —
    same floating-point ops per lane in the same order, so the checksum is
    bit-identical to the scalar version (506926 at n=200 verified). Two
    source-level twists keep both backends on their fast paths:
    `tr - ti` is folded into one `d` buffer so each update touches at most
    three buffers (the NEON planner's per-plan pointer budget), and the lane
    loops are bounded by the buffer `cap` hoisted into a local (`var int
    lanes = zi.cap`) — a runtime trip count, which is what clang's loop
    vectorizer needs (a literal-8 group body only ever reached unroll+SLP,
    which declines this shape at any -O level; a runtime-bound loop
    vectorizes to `.2d` pairs). Row bytes are stored to a `Buffer<uint8>`
    and checksummed afterwards, matching the references' pixel-buffer +
    hash traffic (Nomen has no MD5, so the byte-sum is the verifier).
    Measured min-of-5: n=1000 aarch64 51.5 → 36.9 ms, C 48.5 → 24.7 ms;
    n=2000 aarch64 196 → 137 ms, C 185 → 93 ms. Zig/Rust sit at 14.4/45.5
    (8-lane straight-line SIMD; the residual is recorded in docs/ASM_TODO.md).

45. **NEON emitter efficiency + 4-buffer plans** (`neon_emit.ts`,
    `neon_plan.ts`): the vector-loop emitter staged every operand through
    v0 with `mov.16b` shuffles and re-materialized loop-invariant scalars
    (slot load + dup) per group — measured net-neutral on the mandelbrot
    update loops. Three changes: leaf operands (loads, literals, temps,
    splatted scalars) now materialize directly into their operand register
    (`ldr q1` / `mov v1, v9`) instead of staging through v0, so a leaf-side
    op costs no staging moves; loop-invariant scalars splat ONCE into
    v9/v10 in the preheader (one `mov` per reference, instead of
    rebuild+dup per group); and the buffer-pointer pin pool grew from
    x11–x13 to x11–x13+x15 (shifting the shifted-read pointers to x16/x17),
    so plans may touch four distinct buffers. plan_common also plans
    MULTI-store bodies now (the fused update loop writes zi, zr, d in one
    body) — sound under the same exact-induction argument (each lane reads
    base+k before lane k writes it; statements execute in order), and
    `NOMEN_DBG_NEON` refusal messages now carry the loop index. Together
    with item 44 this is what takes the mandelbrot kernel from
    net-neutral-NEON (55 ms) to 1.4× under the scalar baseline (36.9 ms).
    All 49 `test/neon_vector.test.ts` shape assertions hold; the three that
    pinned the old staging shape were updated to the new operand-register
    forms.

46. **edigits — correct digit-buffer sizing + single-write output**
    (`bench/nomen/edigits.nm`): the digit buffer was a fixed
    `alloc_int(5020)` with a silent `idx < digits.cap` store guard — at the
    benchmark's own sizes (n=20000/50000) every chunk past ~5000 digits was
    DROPPED, and the trim loop then printed a wrong mid-number slice
    ("7.127413922…" instead of the first digits of e). The buffer is now
    sized from n (`(n+17)/18*18 + 18`); the print walk hoists
    `digit_count <= digits.cap` (twice — the trim's `digit_count = top + 1`
    reassignment kills the verifier's bound fact, so it is re-established)
    and builds the whole output in one `StringBuilder` (the references
    buffer stdout too — Rust's `BufWriter`, Go's buffered writer) instead
    of ~4 `Console.write` + one `to_string()` allocation per digit; the
    tail group also always emits its `\t:n` count now (n divisible by 10
    previously printed no count). Output is digit-for-digit identical to
    the Go reference at n=20000 on both backends. Time is unchanged-to-
    slightly-better at equal-or-greater work (n=20000: aarch64 15.0 →
    14.5 ms, C 10.0 → 9.5 ms; n=50000 flat at 62/40 ms printing 10× the
    digits the broken version printed).

47. **NEON straight-line lane-group peel** (`neon_plan.ts`, `neon_emit.ts`):
    the mandelbrot residual from item 44 — the Zig/Rust references run
    8-wide f64 SIMD as STRAIGHT-LINE code (4 × `.2d` registers per op,
    zero loop machinery), while the elementwise vector loop pays
    cmp/branch/counter per double-group plus staging movs. The planner now
    decides a PEEL: when a plan's lane values fit the straight-line
    register file (temps × 4 groups ≤ 8 cells in v0–v7, lane-op depth ≤ 3
    in the v15→v11 operand slots, no reductions/fast-math contraction, no
    load after a store to its buffer), the emitter runs the plan ONCE over
    4 whole groups before the counted loop — one compare+branch guard
    (`bound < 4*G + max_shift` skips it; the counted loop resumes at group
    4, so big-N trips keep full vector coverage and no element is computed
    twice). The value-level allocation gives every shared lane temp one
    CELL register per group (zi1 → v0–v3, zr1 → v4–v7 in the kernel), ops
    read cells/splats directly with no staging movs, single-consumer temps
    (the checker-hoisted `d.store_float(l, zr1*zr1 - zi1*zi1)` arg) inline
    into their consumer's tree, same-buffer loads CSE within an expression
    (`(zr.load + zr.load)` is one load), stores address groups by
    immediate offset, and literals pool beside the scalars in the
    preheader. The peel is a prefix, not a replacement: trip counts stay
    runtime-agnostic (mandelbrot's `lanes` local keeps its runtime bound —
    clang needs that on the C backend). Measured min-of-N, bit-identical
    checksums on both backends (12649259 at n=1000, 50626635 at n=2000):
    mandelbrot n=1000 aarch64 36.6 → 30.9 ms (−16%), n=2000 135.8 →
    113.4 ms (−17%); C backend unchanged (25.3/93.5 ms). spectral-norm's
    fill loop also peels; its total shifted +1.3% (363.5 → 369.5 ms
    median at n=3200) — the hot eval_a loops are byte-identical and a
    same-site fixed-size insertion control (13 `mov x8, x8`) measures
    neutral, so this is placement lottery (the peel block's 64-byte shift
    moves the inlined hot loops differently than any fixed shift), not a
    systematic cost. Refusals are `NOMEN_DBG_NEON`-traceable
    (`peel off: ...`).

48. **BigInt — Toom-3 multiplication landed; Newton–Raphson division tried
    and removed** (`core/System/BigInt.nm`): **Toom-3** now runs above
    Karatsuba (gate `TOOM3_MIN_LIMBS = 600`): split at ceil(max/3) limbs,
    evaluate at 0/1/−1/2/∞, interpolate with Bodrato's scheme (exact /2 by
    shift, exact /3 by Hensel digit-lifting with the mod-2⁶⁴ inverse of 3).
    Measured crossover on this codegen: Karatsuba wins to ~300 limbs,
    parity near 750, Toom-3 ~1.15× by 1500 (squaring, aarch64 -O2) —
    neutral on the current suite, whose products peak near that crossover.
    A **Newton–Raphson reciprocal division** for multi-limb `div_to` was
    also built, measured, and REMOVED: truncating-Newton reciprocal (2-limb
    seed by div128 long division, doubling-precision ramp with 2 guard
    limbs, quotient estimate dropping exactly 2k limbs, O(1) ±V correction
    steps, Knuth-D fallback cap). It was correct on both backends (divrem
    invariants at 65536/32768 limbs, zero corrections observed) but loses
    to Knuth-D until divisor ~22k limbs — 0.19× at 500, 0.32× at 3000,
    0.51× at 6000, 0.76× at 15000, parity ~22k, 1.06× at 30k — because the
    path costs ~6 mul-equivalents (reciprocal ramp 2.7 + quotient estimate
    2.2 + remainder product 1.1) against Knuth-D's single m·l pass, and
    mul_to's per-op constant runs ~2× Knuth-D's tight inner loop. At
    edigits' shape (5201÷2600) it measured ~45 ms vs Knuth-D's ~37 ms while
    emitting ~39 KB of extra System asm (+265 ms edigits compile). GMP and
    Java carry this algorithm behind hand-tuned kernels where the
    crossover sits near 30 limbs; here it is ~22–30k limbs (~2 MB numbers).
    Removed as net-negative; recoverable from git (commit 38834c9e in the
    reflog, pre-amend parent) if mul_to ever gets fast enough to pull the
    crossover back into practical range.

49. **edigits — divide-and-conquer radix conversion** (`bench/nomen/edigits.nm`,
    `test/check_output.ts`, `test/bench/helpers.ts`, `test/bench/edigits.test.ts`):
    the digit-extraction loop divided the answer by 10^18 repeatedly — ~len²/2
    single-limb divisions whose dependency chain is latency-bound on aarch64
    (each remainder feeds the next division), the single biggest phase at the
    benchmark sizes (27.7 ms of 62 at n=50000). It is replaced by the
    divide-and-conquer radix conversion `math/big` and `ibig` use inside their
    decimal `to_string` — the very calls the references' output rides: split x
    at a power of 10^18 whose limb count is at most half of x's (a `p.len * 4
    <= x.len` guard — squaring doubles the limb count, so checking halves
    before squaring lets the squared rung reach `x.len` limbs, where the
    divisor can exceed x, the quotient hits 0 and the recursion never
    terminates), recurse low half then high half, base case at ≤ 7 limbs rides
    the old single-limb chain. Each recursion node writes its exact positional
    18-digit-chunk span into the same low-chunk-first buffer the old loop
    produced (split powers sit on chunk boundaries, so between-leaf zero fill
    is the number's real digits; the root's upper-bound padding is trimmed by
    the existing trim walk). Output byte-identical to the previous
    implementation at 23 sizes (1 → 200000) on both backends, and digit-for-
    digit with the Go reference. Measured min-of-11: n=20000 aarch64 14.2 →
    11.6 ms (1.22×), C 9.5 → 8.9 ms; n=50000 aarch64 61.9 → 43.8 ms (1.41×),
    C 38.9 → 34.4 ms (1.13×); n=200000 aarch64 791 → 502 ms (1.58×), C 525 →
    453 ms (1.16×) — the win grows with n as the quadratic term it removes
    dominates. Supporting test changes: `check_output` grew an `args` option
    (argv pass-through, part of the output cache key), `build_and_check_bench_args`
    exposes it, and the edigits test gained a full 500-digit golden run (n=500
    recurses four split levels deep and covers interior-leaf span padding;
    the default n=27 only exercises the base case). The remaining profile is
    Knuth-D — the D&C splits themselves are quadratic, so the next asymptotic
    step needs fast division, which is gated on mul_to's constant factor (see
    item 48's Newton-Raphson measurements).

50. **BigInt — Knuth-D inner-loop restructure** (`core/System/BigInt.nm`,
    `test/bigint_divrem_invariants.test.ts`): the per-digit cost of
    `div_to`'s Knuth-D loop dropped from two full n-limb multiply passes plus
    a subtract pass to ONE multiply pass (aarch64/js) or a single fused pass
    (C). Three changes: (a) the q_hat correction loop materializes
    `q_hat * v` on every tested candidate — when the loop settles, the
    buffer IS the D4 product, so the old code's second full multiply (D4
    step 1) is deleted and the correction's top-limb carry takes the
    product's (n+1)th slot; (b) the loop-invariant `v[n-1]` hoisted out of
    the digit loop and the compare reuses the already-read `u[j+n]`; (c) per
    compile target — the C backend replaces the whole correction machinery
    with the Hacker's Delight two-limb refinement (`q_hat * v[n-2] >
    (r_hat:u_mid)`, one multiply, ≤2 decrements) and a single FUSED
    multiply-subtract pass riding the borrow chain, with the D5 add-back as
    the deferred correction, while aarch64/js keep the two-pass shape
    (measured: the fused body's wider live set spills against the aarch64
    register-promotion pool — 39.7 → 50.2 ms — while clang -O2 keeps it
    unspilled and wins). The refinement needs `r_hat`, the 2/1 division's
    remainder, which only exists unsaturated — and a digit at the cap can
    push the fused borrow chain to 2^64 — so C falls back to the full shape
    when `u_hi >= v_n1-1` (at most one digit per division, selected under
    `#if META.arch` with plain Nomen in both arms, so js rides the aarch64
    shape). The fused path's borrow bound is proven from the guard:
    `u_hi <= v_n1-2` ⇒ `q_hat <= B-3` ⇒ `sub <= B-2`. Correctness is pinned
    by a new differential invariant test — 27 deterministic limb-pattern
    corners (saturated first digits, top-limb-1 divisors, interior 0/FF
    limbs, exact divisions, r = b-1, a<b, a==b) checked against the
    structural identities `b*q + r == a` and `r < b` on both backends.
    Outputs byte-identical everywhere. Measured min-of-11: edigits n=50000
    aarch64 61.6 → 39.6 ms (1.56×), C 38.9 → 24.0 ms (1.62×); n=200000
    aarch64 790 → 445 ms (1.78×), C 525 → 265 ms (1.98×); pidigits n=4000
    aarch64 −6%, C −16% (its spigot divisors are multi-limb). The
    single-limb divisor path is untouched.

51. **aarch64 — duplicate-FPR-load CSE + float conditional-select**
    (`src/build_aarch64/asm_load_cse.ts`, `test/asm_2.test.ts`): two
    straight-line peephole passes over the lifted assembly, motivated by the
    mandelbrot escape check — the scalar min-reduction
    (`s = zr² + zi²; if s < min_s { min_s = s }`) emitted FOUR loads for two
    (the duplicated `zr.load_float(l)` / `zi.load_float(l)` operands had no
    CSE off the item-47 peel path) and a branchy `fcmp + b.<cc> + fmov`
    select. **Duplicate-FPR-load elimination**: a `ldr dN/sN/qN, <mem>` whose
    <mem> was already loaded into a still-valid register is deleted (same
    destination) or rewritten to a width-appropriate register move (fmov
    d/s; the 128-bit `mov vN.16b` alias for q). Records die on labels (join
    provenance), calls (heap may be written + caller-saved clobber), any
    non-frame store (aliasing — [x29]/[sp] slots are call-private and keep
    records), and any def of the holding register, its width siblings, or
    any address register in the key — with d/s/q/v operands
    family-normalized (`fmul v0.2d, …` writes v0, stale-dating a q0/d0/s0
    record; the slp-pair corpus caught the first draft missing this).
    Records key on the load WIDTH (an s-load does not satisfy a d-load).
    **Float conditional-select conversion**: `fcmp fA, fB` + `b.<cc> L` +
    exactly one `fmov dC, dD` + `L:` lowers to `fcsel dC, dD, dC, <!cc>` —
    semantics-identical to the branch (a NaN compare takes the false arm
    both ways; ±0 compare as equal both ways), branchless, and only when L
    has no other reference in the function (a join would bypass the select).
    A wrong-value regression on the slp-pair corpus (a `fmul v0.2d` between
    the duplicate loads whose v0 write the first draft's register-kill
    missed) is pinned by the existing slp-pair binary test — the suite held.
    Measured min-of-9 (aarch64; C unchanged — clang already CSE'd and
    if-converted its own output): mandelbrot n=1000 31.2 → 28.5 ms (−8.7%),
    n=2000 113.7 → 103.4 ms (−9.1%); spectral-norm and nbody byte-identical
    and perf-neutral. The escape check's kernel share fell ~25% → ~14% —
    the remaining mandelbrot gap to the references' straight-line 8×f64
    shape was the value-level lane allocator, not scalar cleanup (item 52
    replaced it with general vectorization; the remaining gap is in
    docs/ASM_TODO.md).

52. **[REMOVED] Value-level lane allocator — resident kernels.** Replaced by
    general pieces: the NEON vectorizer plans `at`/`set` loops over Arrays,
    parameter arrays and local fixed arrays as well as Buffers, and
    `asm_vector_forward.ts` forwards 16-byte stores to later loads of the
    same cell (copying into an unused v16–v31 when the source register is
    overwritten) and drops stores a later store overwrites. mandelbrot.nm is
    one source for both backends with no `#if` and no `cap == 8` guards; on
    aarch64 it runs about 25% slower than with the resident kernel (n=4000:
    0.81 vs 0.63 s on a loaded machine), C is unchanged. The history below is
    kept for the record.
    **Original entry** (`src/build_aarch64/neon_plan.ts`,
    `neon_emit.ts`, `emit_nir.ts`, `build_while_loop_node.ts`,
    `nir_regalloc.ts`, `check/utils/flow_bounds.ts`,
    `check/utils/evaluate_const_condition.ts`, `bench/nomen/mandelbrot.nm`):
    the mandelbrot update kernel's lane state (zr/zi/d) now lives in
    v-registers across the ENTIRE j-loop (10 blocks × 5 iterations), with no
    per-iteration memory round trip — the references' straight-line 8×f64
    shape at last. `plan_resident_kernel` recognizes the enclosing loop's
    shape (scalar prologue + exactly one lane loop with a LITERAL full-width
    bound, no reductions/shifted reads, buffers both loaded and stored once
    each) and attaches the carried buffers to v16-v27; the peel's loads of
    them become register reads, its stores `mov v.16b` writes; the wrapper
    emits one load-group in the preheader and one store-group after the loop
    (scalar consumers — the escape check — read memory). The literal-width
    requirement is the soundness anchor: the peel covers every element, so
    registers ARE the state and no memory tail races them. The aarch64 source
    uses `#if META.arch` to spell the bound as 8 (the C backend keeps its
    runtime-bound loop — clang vectorizes only un-literal) with `cap == 8`
    equality guards; the checker gained literal-bound-vs-pinned-length
    discharge (`where l < 8` + `zi.cap == 8` proves `l < zi.cap`) and
    `.cap` joins the known-length family.
    **Register discipline** (the two-day receipt): the kernel pins buffer
    pointers in x11/x12/x13/x15 across the whole loop, where every existing
    claim system's share proof is vacuous — (a) enclosing loops' emit-side
    brackets bracketed the induction into x13 (the pin clobbered it; the
    kernel exited after one iteration — a wrong-image checksum), fixed by
    publishing a vector-scratch-clobber loop set (`collect_vector_scratch_loops`,
    decision-time-available) that gates `int_ext` off for every loop whose
    body transitively contains a vector plan; (b) the region pool borrowed
    the ext registers for its own receiver pins/induction bindings once the
    kernel temps left the ext pool, fixed by reserving x11/x12/x13/x15 with
    sentinel plan allocations (`__neon_pin_*`); (c) satisfied by excluding
    the ext pool for resident-kernel functions (`exclude_ext_pool`), so
    contained temps fall to frame slots (the vector path keeps them in
    v-cells — zero hot-path cost). Measured min-of-9: mandelbrot aarch64
    n=1000 33.2 → 22.6 ms (−32%), n=2000 115.8 → 77.8 ms (−33%); C neutral
    (94.1 → 93.7); outputs byte-identical at n=200/400/1000/2000/4000 on
    both backends.

53. **aarch64 — exact min/max NEON reductions** (`src/build_aarch64/neon_plan.ts`,
    `neon_emit.ts`, `asm_ir.ts`): the mandelbrot escape check's scalar
    min-reduction (`s = zr² + zi²; if s < min_s { min_s = s }`) now
    vectorizes WITHOUT the fast_math opt-in: `plan_common` recognizes the
    `if (e < acc) { acc = e }` (and `>`) shape and emits an FMINNM/FMAXNM
    vector accumulate plus a scalar minNum horizontal combine. Exactness:
    minNum suppresses NaN operands exactly like the scalar compare chain
    skips them, and the two forms can differ only in the SIGN of a zero
    result — unobservable when every post-loop read of the accumulator sits
    inside a comparison (IEEE compares treat ±0 as equal). That gate
    (`post_loop_uses_comparisons_only` over the NIR after the loop) is what
    admits the shape unconditionally; the reassociating `+`/`*` reductions
    keep their fast_math gate. The IR contract gained `fminnm`/`fmaxnm`.
    Measured (interleaved min-of-9 vs the resident-only build): mandelbrot
    n=1000 22.7 → 20.0 ms (+11.8%), n=2000 82.2 → 80.0 ms (+2.7%) — the
    large-n share is smaller because boundary groups run more kernel blocks
    per escape check. Outputs byte-identical at n=200/500/1000/2000/4000.
    A hang caught in review was a register collision (a bracket-promoted
    loop counter in x14, the vector emission's second-group index) — x14
    joined the resident pin reservation (`__neon_pin_3`). Remaining residual
    (recorded for later): hoisting the per-block register/memory sync to
    once per group needs the escape reduction to read carried v-registers,
    which in turn needs peel support for reductions (a runtime group index
    cannot select a v-register).

### Known issues

**Float register allocation overhead in call-heavy benchmarks.** mandelbrot
was previously regressed (~0.94×) because each function that uses float
registers in loops pays for d8-d15 save/restore in its prologue. With the
float round-trip elimination (item 17), push/pop peephole (item 18), naked
sqrt inline (item 21), and float assignment round-trip elimination (item 22),
mandelbrot is now 2.61× faster than the pre-float-regalloc baseline — the
eliminated `fmov` instructions far outweigh the prologue cost.

**Float arithmetic round-trip — fixed (items 17, 22, 26, 27).** Nested float
expression chains no longer round-trip through x0 (item 17), assignments to
register-allocated float vars go directly `d0 → dN` (item 22), float
comparisons use `fcmp` (item 26), and float returns ride `d0` (item 27).
The remaining half of a full d0-based calling convention — d0–d7 float
params — was deferred: measured value ≈ 0 on the suite, against a broad
`function_param_regs` blast radius (tracked in docs/ASM_TODO.md).

**spectral-norm `nan` — FIXED (item 20).** The `Buffer.load_float` inline fast
path now emits `fmov x0, d0` for non-d0-aware consumers (or consumes the
`float_result_in_d0` flag for d0-aware consumers). The latent `store_float`
bug (stored from stale `d0` instead of `x2`) was also fixed. spectral-norm
now produces the correct result (`1.274224…`); regression tests in
`test/float-buffer.test.ts`.

**`Buffer.data` LICM was implemented, benchmarked, and reverted — it doesn't
pay off.** The per-iteration `digits.data` re-derivation (an
`ldr …, [base, #<fieldoff>]` + `ldr …, [x9, #8]` on every limb load/store)
looked like the obvious remaining cost in pidigits's Knuth-D loop. A sound
loop-invariant hoist was written (`loop_buffer_licm`): it pre-scans each loop
body for Buffer load/store accesses whose data pointer is never mutated
(assignment / `move … swap` / resize / owner reassigned / owner passed to a
`bl`), loads them once into a callee-saved register in the preheader, and
seeds the cache so the body reuses them every iteration. It was correct
(asm-verified: the inner multiply loops no longer reloaded
`remainder.digits.data`) and all tests passed — but A/B benchmarking showed
**no measurable speedup on pidigits (2.76s vs 2.73s) and small regressions
elsewhere (nsieve +9%, fannkuch +5%)** from the per-loop overhead (cache-map
copy + body scan + extra callee-saved saves). It was reverted; only the
behavior-preserving refactor that lifted the cache helpers to module scope in
`build_access_node.ts` was kept. Two reasons the win didn't materialize:

1. **pidigits is dominated by the single-limb `div_to` path** (`b.len == 1`),
   which uses BigInt `get`/`set` — raw `#arch: aarch64` asm that bypasses the
   Buffer data-pointer cache entirely, so the hoist cannot reach it. The
   Knuth-D path (where the hoist _does_ fire) is the minority of the runtime.
2. **Apple Silicon's OoO engine hides the reload latency.** The eliminated
   loads are L1 hits (~4 cycles) fully overlapped with the `mul`/`umulh` work,
   so they were never on the critical path.

- **[codegen] Real next step for pidigits** is not pointer LICM. Candidates:
  extending the data-pointer cache / inlining into the BigInt `get`/`set`
  `#arch` blocks (the actual hot accessors in the single-limb loop); keeping
  the four hot `BigInt` struct pointers themselves in callee-saved registers
  across the loop (see pidigits notes); or source-level changes (static
  constructors to drop the 12 double-allocations). The conservative `bl`
  invalidation in `build_function_call_node` (drops _every_ field cache entry
  on any `bl`) is also worth tightening to per-receiver, since it currently
  defeats within-body field dedup whenever a loop contains any non-inlined
  call.

---

## Original baseline table

| Benchmark      | Nomen (small / large) | Best other (lang) | Ratio (large) |
| -------------- | --------------------- | ----------------- | ------------- |
| pidigits       | 196 / 3562 ms         | 126 ms (Go)       | ~28×          |
| fannkuch-redux | 368 / 4785 ms         | 122 ms (Rust)     | ~39×          |
| binarytrees    | 241 / 2559 ms         | 99 ms (Rust)      | ~26×          |
| merkletrees    | 194 / 907 ms          | 121 ms (Zig)      | ~7×           |
| nsieve         | 289 / 1446 ms         | 39 ms (Zig)       | ~37×          |
| lru            | 39 / 150 ms           | 7 ms (Zig)        | ~21×          |
| knucleotide    | 18 / 18 ms            | 6 ms (Zig)        | ~3×           |
| json-serde     | 46 / 219 ms           | 4 ms (Go)         | ~55×          |
| regex-redux    | 62 / 62 ms            | 4 ms (Rust)       | ~15×          |
| nbody          | 230 / 2281 ms         | 16 ms (Rust)      | ~143×         |
| spectral-norm  | 97 / 875 ms           | 58 ms (Rust)      | ~15×          |
| mandelbrot     | 358 / 1423 ms         | 46 ms (Zig/Rust)  | ~31×          |
| edigits        | 125 / 734 ms          | 3 ms (Go)         | ~245×         |
| helloworld     | 4 / 2 ms              | — (I/O bound)     | —             |

---

## Per-benchmark notes

### pidigits (196 / 3562 ms → 2840 ms — ~22× off Go)

Spigot-algorithm π computed with `BigInt`. The whole runtime is `BigInt.div_to`,
`mul_to`, `sub_to`, `add_to` on numbers of a few hundred 64-bit limbs.

- ✓ **[codegen] DONE (item 15):** `Buffer_int.load_int`/`store_int` (used by
  `div_to`'s Knuth-D loop on `remainder.digits`) are now inlined to strided
  loads/stores instead of `bl Buffer_int_load_int` calls — the binary had ~80 of
  those `bl`s. 3562 ms → 2840 ms at n=4000 (~1.25×).
- ✓ **[codegen] DONE (items 13–14):** `div128` → `___udivti3` and `get`/`set`
  indexed addressing cut the per-limb cost in `mul_to`/`sub_to`/`add_to`/`div_to`.
- ✗ **[codegen] REVERTED — `Buffer.data` LICM does not help pidigits.** A sound
  loop-invariant hoist of the `remainder.digits.data` load was implemented and
  asm-verified, but A/B showed no speedup: pidigits is dominated by the
  single-limb `div_to` path whose BigInt `get`/`set` use raw `#arch` asm that
  bypasses the cache, and the Knuth-D reloads it did eliminate are L1 hits
  hidden by OoO execution. See Known issues for the full finding. The
  behavior-preserving cache-helper refactor in `build_access_node.ts` was kept.
- **[codegen]** `k`, `n1`, `n2`, `d` are heap-allocated `BigInt` structs; even
  their struct pointers spill to the stack between iterations. Keeping the four
  hot `BigInt` pointers in callee-saved registers across the loop would remove
  the repeated `ldr` of their addresses. (Register allocation now exists for
  integer loop vars — see codegen item 3.)
- **[source]/[stdlib] An in-place `div_to(out self, a, b, rem)`** already landed
  (item 9 / item 16), so the Nomen source no longer copies a fresh `BigInt` back
  into `u` every digit.
- **[source]** All 12 `BigInt` locals (`k`, `n1`, `d`, `one`, …) used to be
  allocated with `BigInt()` then re-bound with `= .new(...)`, allocating an
  intermediate empty buffer that was immediately replaced. Constructor
  overloading (`BigInt(1)`) landed, and the benchmark sources now construct
  directly.
- Karatsuba for the multiply would help at large `n`, but at the benchmark
  sizes schoolbook dominates and the fixes above come first. (The Karatsuba
  self-multiply bug has been fixed — see codegen item 3.)

### helloworld (4 / 2 ms — I/O bound)

One `Console.write`. Nothing to optimize in the program itself.

- **[codegen]** Reduce static-init and runtime-startup cost. The 2–4 ms Nomen
  startup vs. sub-millisecond Go startup is pure runtime overhead (init,
  segment setup, etc.). A leaner `_main` prologue matters only for trivially
  short programs.
- **[stdlib]** `Console.write("Hello world!\n")` could special-case string
  literals to a single `write` syscall instead of going through the buffered
  printer.

### fannkuch-redux (368 / 4785 ms → 210 / 2730 ms — ~1.32× speedup)

Pure integer array work on size-16 arrays — `p.at(i)` / `p.set(i, v)` in tight
nested loops. No allocation, no I/O inside the loop. The cost is 100% codegen.

- ✓ **[codegen] DONE (item 18):** Adjacent push/pop peephole elimination removes
  redundant `str x0, [sp, #-16]!` / `ldr x0, [sp], #16` pairs that the
  `.set()` codegen emitted between computing the value and storing it. 1.32×
  speedup (280 ms → 210 ms at n=10).
- ✓ **[codegen] DONE (partial):** `.at()` on fixed-size arrays now uses
  caller-saved x9 (no save/restore). `.set()` now has a fast path when both
  index and value are simple operands (no x19 save/restore).
- ✗ **[source] (rejected for Nomen's scalar codegen):** Replace the
  byte-by-byte rotate with the Rust reference's `NEXT_PERM_MASKS` table of
  fixed 16-element permutation masks. In Rust/Zig the win comes from SIMD
  auto-vectorizing the fixed-size `a[mask[i]]` gathers (and `const fn`
  evaluation). In Nomen's scalar codegen each permutation application would
  become 16 data-dependent gathers plus per-element verifier guards (~100+
  ops) versus the current in-place data-dependent reversal (~5 ops/flip) —
  a large pessimization. Revisit only when the backend can vectorize.
- ✓ **[source] DONE:** Hoist `fact.at(n)` into a `const` before the
  `while true` loop (`const int fact_n = fact.at(n)`).
- **[source]** The flip-count inner loop copies `p` → `pp` then reverses in
  place. The reverse can use two indices into a single copy of `p` (no separate
  `pp`) if the swap is done in-place against `p` and restored after.
- **[codegen]** Loop-invariant code motion: the bound `n`, the array base, and
  `fact.at(n)` are re-derived every iteration. A simple LICM pass over the
  existing SSA-less IR would move them out of the loop body (Buffer.data LICM
  is done; general LICM of array bases/bounds is not).
- **[codegen]** The `rj <= k` memmove-style rotate is a byte loop; for small `k`
  an optimizing compiler unrolls it. Nomen doesn't.

### binarytrees (241 / 2559 ms — ~26× off Rust)

Allocates many small binary trees (`class TreeNode` with nullable `left`/`right`
children), then checksums them recursively — the same per-node allocation
strategy as the Rust (`Box`), Zig (`allocator.create`), and Go (`&Node{}`)
references.

- **The benchmark is an allocation/GC stress test.** The whole point is
  per-node allocate/free churn, so the gap is dominated by Nomen's allocator and
  the non-optimizing codegen, not anything algorithmic.
- ✗ **[source] (unfair — excluded):** Pool the nodes in a flat `Buffer` and
  reclaim them with a counter reset (`pool.restore(saved)`) instead of freeing.
  It's a big speedup, but binarytrees is an allocation benchmark — pooling only
  Nomen removes exactly the work it measures, and no reference does it. (Tried
  and reverted.)
- **[codegen]** Inline the `create_tree` / `check_tree` recursion, or use a
  lighter calling convention. Each node currently pays a full
  `stp x29,x30; sub sp,…` prologue + epilogue frame; the optimized references
  tighten this away.
- **[codegen]** `node.left` / `node.right` field reads each dereference the
  class pointer, plus the `node.left != null` check. Field-access CSE (keep the
  child pointer in a local across the check + read) cuts the pointer chases.
- **[codegen]** `create_tree` returns `TreeNode` by value; the caller copies it
  field-by-field into the parent's `left`/`right`. A first-class struct return
  (or direct pointer assignment) removes the per-node copy that the reference
  languages avoid.
- ✓ **[stdlib] DONE (PERF_PLAN item 14):** `Buffer.load_T`/`store_T` use
  word-pair loads for `T_SIZE ≤ 16` instead of `memcpy` (aarch64; C's clang
  already inlined it). Measured −12% on a 16-byte-element shape micro-bench;
  json-serde is flat — its slot types are `JsonNode` (56 B) and scalars, so
  no 16-byte element exists there (this bullet's premise was wrong about the
  mechanism).

### merkletrees (194 / 907 ms — ~7× off Zig)

Like binarytrees but uses heap-allocated `class MerkleNode` with nullable
`left`/`right` children, and hashes up the tree.

- **`make_merkle` allocates every node with a separate `malloc`** — 130k+ at
  depth 17, which is the main reason merkletrees is only ~7× off rather than
  30×: work per node is tiny so allocation dominates. The honest lever is a
  faster allocator and codegen, not dodging the allocation.
- ✗ **[source] (unfair — excluded):** Replace `class MerkleNode` + per-node
  malloc with a flat `Buffer<MerkleNode>` pool. It would eliminate ~130k mallocs
  at depth 17, but merkletrees is an allocation benchmark and none of the
  references pool their nodes — same call as binarytrees.
- **[source]** `cal_hash(node)` dereferences `node.left` and `node.right` twice
  each (once for the recursive call, once for the `.hash` read). Cache them in
  locals once: `left = node.left; right = node.right;` then use them throughout.
  (The source already does `left_hash = node.left.hash` after the check, but
  `cal_hash(node.left)` re-dereferences — finish the job.)
- **[source]** `make_merkle(depth-1)` is called twice per node and the two
  subtrees are independent — they could share scratch space if converted to an
  iterative bottom-up build (allocate all leaves, then layer up).
- **[codegen]** Null checks (`node.left != null`) and field reads
  (`node.left.hash`) are pointer chases through the class instance each time.
  Field-access CSE would collapse them.
- `cal_hash` recurses twice over each subtree (once implicit via the recursive
  call, once to read children). A single post-order pass would halve traversals.

### nsieve (289 / 1446 ms → 53 / 200 ms — ~1.70× from peephole on top of prior)

Sieve of Eratosthenes over `Buffer<int>` (bit-packed, 64 flags per slot),
marking composites.

- ✓ **[source] DONE:** Use one bit per flag instead of a full `uint32`/`int`.
  The buffer drops 64× in size (better cache), and `flags.store_or_int(slot, bit)`
  becomes a single `ldr`/`orr`/`str` sequence. Implemented as `Buffer<int>` with
  64 flags per slot. Exercised the `store_or_int` inliner for the first time,
  which surfaced and fixed a latent 4-byte-vs-8-byte stride bug. Measured 1.46×
  at n=40M.
- ✓ **[source] DONE:** The outer loop stops at `i*i < n`.
- ✓ **[source] DONE:** Skip even numbers entirely in the outer loop (`i += 2`
  from base 3); `count` starts at 1 for the only even prime (2).
- ✓ **[stdlib/codegen] DONE:** Buffer.store/load inlined to single strided
  instructions. Buffer.data pointer now cached across loop iterations (LICM).
- ✓ **[codegen] DONE (item 18):** Adjacent push/pop peephole elimination. The
  `store_or_int` codegen emitted `str x0`/`ldr x0` pairs around each flag-marking
  operation; removing them lifts nsieve 1.60–1.70× (80 ms → 53 ms at n=10^7).
- **[codegen]** Drop the `0xFFFFFFFF` mask on `uint32` loads — it's a no-op on a
  zero-extended `ldr wN`. (Now N/A for nsieve since it uses `load_int`/
  `store_or_int` on 64-bit slots.)
- The outer/inner loop structure is the standard sieve — no algorithmic change
  needed beyond the above. Pure codegen from here.

### lru (39 / 150 ms → 8 / 27 ms — ~5.5× speedup, now ~4× off Zig)

LRU cache over a `Map<int,int>` plus a doubly-linked-list order tracker.

- ✓ **[source] DONE (item 19):** Replaced the O(n²) shift-array with an O(1)
  doubly-linked list + `Map<int,int>`, matching the Go (`container/list` +
  map) and Zig (`LinkedList` + `HashMap`) references. The list is arena-backed
  (flat arrays of prev/next/key/value indexed by stable node ids). `put` and
  `get` are both O(1). Lifts lru ~2.5–2.8× (150 ms → 27 ms at n=200000).
- ✓ **[source] DONE (item 19):** LCG modulo `% 2147483648` → `& 2147483647`
  (mod a power of 2 = bitmask, removes an `sdiv`).
- **[source]** The keys are bounded by `M = size * 10`. Replace `Map<int,int>`
  with a direct `Buffer<int>` indexed by key — O(1) with no hashing, no probing.
  The "map" is just a slot table; `has(k)` is `table.load_int(k) != 0`.
  (This would dodge the hash-map work the references do; kept as optional.)
- ✓ **[codegen] DONE:** Buffer.load_int/store_int inlined. Buffer.data pointer
  cached across loop iterations (LICM).
- ✓ **[codegen] DONE (item 18):** Adjacent push/pop peephole elimination removes
  redundant `str`/`ldr` pairs in the Map operations.
  probing; the reference Go map is also O(1)-ish but Go's runtime map is far
  tighter than Nomen's.
- ✓ **[codegen] DONE:** Buffer.load_int/store_int inlined. Buffer.data pointer
  cached across loop iterations (LICM).

### knucleotide (18 / 18 ms → 7.6 / 7.6 ms — ~1.3× off Zig)

Reads FASTA, packs bases 2-bit, counts k-mers. Already Nomen's closest-to-par
benchmark because the hot loop is a tight sliding-window hash with no
allocation.

- ✓ **[stdlib/codegen] DONE:** The `count_seq` / `write_freq` inner loops'
  `data.load_int(...)` is now inlined to a single strided load. 1.55× speedup
  measured.
- ✓ **[codegen] DONE (items 25 + 28):** Branch-aware condition lowering plus
  inline `string.at` — the FASTA parse loop's per-byte `text.at(i)` method
  calls and the guard chains dropped to direct loads/branches. 18 → 7.6 ms
  cumulative; now within ~1.3× of Zig (6 ms).
- ✗ **[source] (skipped — marginal):** memcmp/memchr header scan and
  `String.raw_bytes()`. With `.at` inlined the byte loop is already direct
  loads; at 7.6 vs 6 ms the whole remaining gap is smaller than the noise on
  this change.
- ✗ **[source] (skipped — marginal):** Counting sort over the ≤16 found keys;
  the selection sort's O(found²) is ~120 comparisons total.
- ✗ **[source] (skipped for fairness):** Single-pass shared rolling hash
  across the 5 queries. The references scan once per query/length; fusing
  the passes is an algorithmic improvement beyond what they do.

### json-serde (46 / 219 ms — ~55× off Go)

Parses `bench/sample.json` into a `JsonTree` pool N times, re-stringifies,
prints the length.

> **Fairness flag (needs review).** Two structural mismatches vs the references
> make this comparison rougher than the others: (1) the Go reference
> `json.Unmarshal`s into a **typed `GeoData` struct** (schema-aware), while Nomen
> parses into a **generic `JsonNode` DOM**; (2) Nomen **resets the `JsonTree`
> pool between parses** (no per-node malloc/free), the same reuse pattern that
> was unfair in binarytrees. Unlike binarytrees this is a _parsing_ benchmark so
> the pool is defensible (production JSON parsers commonly arena-allocate), but
> both points should be reconciled before trusting the ratio here.

- **[source]** The benchmark calls `Json.stringify(...).length` — building a
  full string just to measure it. Add a `Json.serialized_length(tree, root)`
  that walks the tree and accumulates lengths without allocating. Removes the
  largest per-iteration allocation.
- **[stdlib]** Add zero-copy substring support to the JSON parser — string
  tokens reference a slice of the source text instead of being `strdup`'d. Most
  JSON values are strings; this removes the bulk of allocations.
- **[stdlib]** Arena-allocate the `JsonNode` pool: bump-allocate from a
  contiguous slab and reset the bump pointer between parses instead of going
  through the general allocator.
- ✓ **[stdlib] DONE (PERF_PLAN item 14):** the word-pair fix landed, but
  `JsonNode` is 56 bytes (VT + kind + text + 3 ints) — the pair path covers
  ≤ 16 and `JsonNode` correctly stays on the owning-specialized memcpy. The
  expected json-serde lift from this item does not exist; json-serde
  measures flat before/after.
- **[stdlib]** String handling is a dominant cost: every `+` concatenation and
  tokenize allocates and copies. Go's `encoding/json` is also allocation-heavy
  but Go's allocator and string copy are far faster than Nomen's per-call
  `malloc`/`strdup` + manual free at scope exit.
- **[source]** The first parse + serialize is done outside the loop and
  discarded after printing length; the same work is then done N more times.
  Faithful to the spec, but worth noting.

### regex-redux (62 / 62 ms → 35 / 35 ms — ~9× off Rust)

Reads FASTA, runs 9 regex counts and 5 substitutions. Single-threaded (matches
the GOMAXPROCS=1 treatment for Go).

- ✓ **[codegen] DONE (item 28):** Inline `string.at` — the engine's
  per-character `pattern.at`/`input.at` calls were the dominant cost of both
  the scans and the matcher. −35% (58 → 38 ms).
- ✓ **[stdlib] DONE (item 29):** First-byte-set prefilter now handles groups,
  `?`/`*` nullability, and leading anchors (mirroring RE2/Go/Rust literal
  dispatch); the `(>[^\n]+)?\n` clean pass no longer backtracks at every
  position. Also fixed a pre-existing leading-negated-class miscount. −4%
  more (38 → 35 ms).
- **[source]** Each of the 9 `Regex.count(pattern, cleaned)` calls rebuilds
  the charset (the "compile") — but each pattern is used exactly once per
  run, so a compiled-pattern API would save ~nothing here (there is no loop
  to hoist compiles out of). The remaining cost is the matching itself.
- ✗ **[source] (skipped for fairness):** In-place substitution
  (`replace_all_into`). The references chain `replace_all` and pay for the
  fresh strings; skipping those allocations would dodge work the references
  do. Revisit only if a reference uses in-place replacement.
- **[source]** After the variants are counted once each, the results are printed
  one at a time. Concatenating into one write would save 9 syscall round-trips
  (minor).
- **[stdlib]** A compiled-program engine (parse each pattern once into a
  node/automaton structure instead of re-parsing the pattern string at every
  match attempt) is the honest remaining lever — Go/Rust compile once and run
  a lazy DFA. That architectural gap is the bulk of the remaining ~9×.

### nbody (230 / 2281 ms → 120 / 1310 ms — ~1.76× speedup)

N-body simulation, 5 bodies, `n` steps. Float-heavy inner loop with `Math.sqrt`.

- ✓ **[codegen] DONE (items 17–18):** Float round-trip elimination + push/pop
  peephole. The `advance` and `energy` inner loops are chains of float
  operations (`dx*dx + dy*dy + dz*dz`, `mag = dist * …`, etc.); eliminating the
  per-op `fmov x0, d0`/`fmov dN, x0` round-trip and the redundant push/pop
  gives 1.40× (180 ms → 130 ms at n=500000).
- ✓ **[codegen] DONE (item 21):** `Math.sqrt` was already `inline func` but the
  general inline path added a per-call `str x19`/`mov x19, x0`/`ldr x19` triple
  (one callee-saved save/restore per parameter). The naked-inline path now
  covers all raw-only inline funcs, so `sqrt` emits just `fmov d0, x0` /
  `fsqrt d0, d0` / `fmov x0, d0`. Lifts nbody 130 ms → 120 ms at n=500000.
- **[source]** Unroll the j-loop manually (it's known trip-count 4 for the last
  i, 3 before that, …). Ugly but a 4× reduction in loop overhead and lets each
  iteration keep its own `bj_*` locals in registers.
- **[source]** Mirror the Rust source's `mass_half = mass * 0.5` precomputation
  in `Body` to save a multiply in the `energy` inner loop, and store
  `mass_ratio` separately so `offset_momentum` doesn't multiply by `solar_mass`
  either.
- ✓ **[codegen] DONE:** Field-level access on fixed-size struct arrays —
  `bodies.at(i).x` compiles to a direct `ldr [base + i*64 + fieldoff]`, not a
  whole-`Body` materialization.
- ✓ **[codegen] DONE:** Float loop locals (`dx`, `dy`, `dz`, `dist`, `mag`, …)
  now promoted to `d8`–`d15` registers.
- ✓ **[codegen] DONE (whole-function regalloc, ASM_PLAN phase 4):** the
  hottest scalar locals (`advance`'s `dx/dy/dz/dist/mag` population) are now
  promoted for the ENTIRE function at declaration time — no loop-entry
  load / loop-exit store brackets, and reads outside loops hit registers too.
  Escape-aware: ref-passed, shadowed, and address-taken names are excluded.
  nbody 134 ms → 121 ms at n=500000 (~10%); rest of the suite neutral
  (best-of-7 interleaved).
- The Body is 7 floats = 56 bytes; `.at(i)` materializes the whole thing.
  Passing `ref Body[5]` is correct but the access pattern defeats locality.

### spectral-norm (97 / 875 ms → 40 / 370 ms — `nan` bug fixed)

Approximates the spectral norm via 20 matrix-vector products over the
Hilbert-like matrix `A[i,j] = 1/((i+j)(i+j+1)/2+i+1)`.

- ✓ **[codegen] DONE (item 20):** Fixed the `load_float`/`store_float`
  result-register bugs that produced `nan`. spectral-norm now works: 40 ms at
  n=500, 370 ms at n=1500. The source already had the `eval_a` denominator
  recurrence (see below) and the `Buffer<float>` inlined accessors; the
  remaining gap to Rust (~58 ms at n=1500) is ~6×.
- **[source]** `eval_a(i, j)` recomputes the integer division
  `((i+j)*(i+j+1))/2 + i + 1` from scratch per (i, j). Along a row (fixed `i`,
  increasing `j`) the denominator satisfies a simple recurrence: step from
  `(i+j)` to `(i+j+1)` adds `2*(i+j)+1` to the `(i+j)(i+j+1)/2` term.
  Maintaining the denominator as a running variable removes the multiply and
  divide from the inner loop. (The reference implementations exploit this.)
  — **Already done in the Nomen source** (`denom` running variable in
  `eval_a_times_u`).
- ✗ **[source] (tried and reverted — float `+=` codegen too heavy):** Rewrote
  the recurrence with `denom`/`inc` as float running variables (no per-element
  int→float convert, no per-element transpose branch; exact for values < 2^53).
  Produced correct output, but the _correct_ float compound assignment
  (`denom += inc`, `inc += 1.0`) lowers to ~20 instructions per element —
  `fmov d↔x` round-trips plus stack traffic for each accumulator (neither
  reaches the loop register allocator's reads ≥ 3 threshold, so both stay in
  stack slots) — versus ~8 for the integer recurrence, saving only one
  `scvtf`. Measured **+33% at n=1500** (366 → 487 ms), wiping out the
  item-25 codegen win. Reverted to the integer recurrence. Revisit once
  float compound ops go d0-direct (part of the d0 calling convention work).
- ✗ **[source] (tried and reverted — table too big):** Precomputing the
  reciprocal matrix A into a flat n×n `Buffer<float>` once (removing the
  per-element `fdiv` entirely) was implemented and produced correct output,
  but measured **+29% slower at n=1500** — the 18 MB table strided by the
  transposed pass blows L2, which costs more than the overlapped `fdiv`s it
  saves. Apple Silicon's FP pipeline hides the divide latency behind the
  loop's other work. Reverted.
- **[source]** `eval_a_times_u` reads `u` and writes `au` via Buffers. Cache
  `u.data` and `au.data` in locals once at the top of the function (the
  Buffers don't change during the loop).
- **[source]** The double product `A^T·A·u` does two passes per iteration over
  the n×n matrix. Since `A` is fixed, precomputing the n×n matrix once into a
  `Buffer<float>` and reusing it for all 20 iterations would eliminate
  recomputation — but see the reverted attempt above: at n=1500 the 18 MB
  table is cache-hostile and measured slower than recomputing.
- **[codegen]** Inline `eval_a` (it's one divide). `eval_a` is a function call
  with a float return through a struct-return buffer, so each element costs a
  call + the division.
- **[codegen]** First-class float return — `eval_a`'s float result goes through
  the struct-return buffer (`x8`) even though it's a single double. A
  float-return calling convention removes the indirection.
- ✓ **[codegen] DONE:** `Buffer<float>` `load_float`/`store_float` inlined.
  Buffer.data pointer cached across loop iterations (LICM).

### mandelbrot (365 / 1423 ms → 140 / 550 ms → 37 / 137 ms — ~9.8× total)

Computes a Mandelbrot bitmap checksum. As of item 44 the source processes 8
pixels per group like the references (previously one pixel per call).

- ✓ **[codegen] DONE (items 17–18):** Float round-trip elimination + push/pop
  peephole. The mbrot inner loop's float expression chains (`(zr+zr)*zi+ci`,
  `tr-ti+cr`, `zr*zr`, `zi*zi`) no longer round-trip each intermediate result
  through x0 via `fmov x0, d0` / `fmov dN, x0`. The redundant push/pop
  (`str x0, [sp, #-16]!` / `ldr x0, [sp], #16`) after each expression is also
  eliminated.
- ✓ **[codegen] DONE (item 11):** `mbrot(cr, ci)` is inlined at each call site
  (leaf-function inlining). The per-pixel call frame (prologue/epilogue +
  d8-d15 saves) is eliminated.
- ✓ **[codegen] DONE (item 22):** Float assignment round-trip elimination.
  Assignments to register-allocated float vars (`zi = …`, `zr = …`, `tr = …`,
  `ti = …`) now go directly `d0 → dN` instead of `d0 → x0 → dN`, saving one
  `fmov` per assignment. Combined with items 17–18, lifts mandelbrot 370 ms →
  140 ms at n=1000 (2.64×), 1423 ms → 550 ms at n=2000 (2.59×) vs the
  pre-float-regalloc baseline.
- ✗ **[source] (tried and reverted — changes checksum):** Column recurrence for
  `cr` (`cr += inv` per pixel instead of `(xi as float) * inv - 1.5`). Only ~3%
  faster, but floating-point accumulation shifts boundary pixels and changes
  the checksum (12649259 → 12649257 at n=1000). Since the benchmark verifies
  the checksum, the change was reverted. The reference implementations use the
  multiplication form (not recurrence), so the checksum must match exactly.
- ✗ **[source] (tried and reverted for fairness):** Cardioid/bulb interior
  tests + per-iteration escape check — 2.6–3.0× but dodges the brute-force
  work the references do (see item 43's fairness note).
- ✓ **[source] DONE (item 44):** 8-lane rewrite mirroring the references'
  `[8]float64` groups: `mbrot8` over four 8-element `Buffer<float>` lane
  arrays, the `tr - ti` fold keeping each loop ≤ 3 buffers, cap-hoisted
  runtime trip counts, and a stored pixel buffer with byte-sum checksum
  (matching the references' pixel-buffer + hash traffic). Bit-identical
  checksums on both backends. n=1000: 51.5 → 36.9 ms (aarch64),
  48.5 → 24.7 ms (C); n=2000: 196 → 137 / 185 → 93 ms.
- ✓ **[codegen] DONE (item 45):** NEON emitter operand-direct materialization +
  preheader scalar splats + 4-buffer plans + multi-store bodies. Without it
  the vector loops were net-neutral (55 ms); with it the aarch64 kernel beats
  its scalar baseline 1.4×.
- ✓ **[codegen] DONE (item 51):** Duplicate-FPR-load CSE + single-arm float
  conditional-select (`fcsel`) — the escape check's duplicated loads and
  branchy select. −9% (aarch64); C unchanged (clang already did both).
- ✓ **[codegen] DONE (item 52):** Value-level lane allocator — the lane
  state lives in v16-v27 across the whole j-loop (preheader load-group,
  epilogue store-group; zero per-iteration memory traffic). −32/−33%.
- **Remaining gap:** Zig/Rust run 14.4/45.5 ms (8×f64 straight-line SIMD with
  4 `.2d` registers per op) — the resident shape was Nomen's version until
  item 52 was replaced by general array vectorization plus vector store
  forwarding. The escape check's min-reduction now runs in the straight-line
  peel (four group partials, an `fminnm` tree, no loop: −4% at n=8000);
  the residual is the per-block store/reload of the lane arrays, which the
  forwarding pass can't remove past loads through the `cr` pointer
  (docs/ASM_TODO.md).

### edigits (125 / 734 ms → 8.5 / 39 ms → 9 ms → 6.9 / 24 ms — within ~2× of Rust)

Computes _e_ to `n` digits via BigInt, then prints. Previously Nomen's _worst_
ratio (~245×); within ~15× after the product-tree algorithm; now ~2–3× off
Rust (9 ms vs ~4 ms at n=5000, both dwarfed by the 734 ms starting point),
and faster still at the large tiers since the D&C radix conversion (item 49)
removed the quadratic digit-extraction pass and the Knuth-D restructure
(item 50) cut the per-digit division cost.
Item 46 fixed a silent wrong-output bug at benchmark sizes (the fixed 5020
digit buffer dropped chunks past its capacity — the printed digits at
n=20000/50000 were a mid-number slice, not the first digits of e); output is
now digit-for-digit identical to the Go reference at n=20000 on both
backends, with the whole report built in one `StringBuilder` (buffered like
the references' writers).

- ✓ **[source] DONE:** Bulk divmod-by-10^18 for printing (18 digits per long
  division instead of 1).
- ✓ **[source] DONE:** Binary exponentiation for `10^(precision-1)` and
  `10^trim` (repeated squaring, O(log precision) multiplies).
- ✓ **[codegen] DONE:** Fixed the Karatsuba self-multiply bug that blocked
  binary exponentiation. Root cause: the loop register allocator promoted a
  variable (`carry`) redeclared inside the loop body but loaded it from a
  sibling scope's stack slot with the same name.
- ✓ **[source] DONE:** Product-tree algorithm (`sum_terms` recursive function).
  Computes `e = Σ 1/i!` as a single fraction `p/q` via balanced divide-and-
  conquer multiplication, then one final `mul + div`. Matches the Rust/Go/Zig
  references. Replaces the old iterative term-division loop (`O(k·n)`
  sequential BigInt÷int divisions). 19× speedup at n=5000 (734 ms → 39 ms).
- ✓ **[stdlib] DONE:** `BigInt.set(ref self, int val)` and
  `BigInt.set(ref self, uint64 val)` — in-place init without realloc.
  `BigInt.div_to(ref self, BigInt a, BigInt b, ref BigInt remainder)` —
  in-place division following the `_to` pattern (replaces the old `div` with
  `out BigInt` return). The single-limb fast path is internal to `div_to`.
- ✓ **[stdlib/codegen] DONE (item 13):** `div128` was a 64-iteration bit-by-bit
  software division. It's now an `inline func` calling compiler-rt's
  `___udivti3` (~30× faster, 3.7ns vs 120ns). Saturation to `UINT64_MAX` when
  `hi >= d` preserves Knuth-D's `q_hat` correction. Dominant win for the final
  big divide + base conversion.
- ✓ **[stdlib/codegen] DONE (item 14):** `BigInt.get`/`set` now use AArch64
  indexed addressing (`ldr x0, [x0, x1, lsl #3]`) — 4 → 2 instructions per
  limb access. Biggest single factor for the Karatsuba product tree.
- ✓ **[codegen] DONE (item 15):** `Buffer<T>` load/store now inlines for
  monomorphized types (was emitting `bl Buffer_int_load_int`). Cuts the final
  divide + base conversion to inlined strided loads/stores.
- ✓ **[source] DONE (item 46):** Correct digit-buffer sizing (the fixed 5020
  silently dropped chunks past its capacity — wrong output at n=20000/50000)
  and single-`StringBuilder`-write output (buffered like the references).
  Output now digit-for-digit identical to Go at n=20000 on both backends;
  time flat-to-better while printing 10× the digits.
- ✓ **[source] DONE (item 49):** Divide-and-conquer radix conversion for the
  digit output — the same decimal-to-string strategy `math/big` and `ibig`
  use internally, replacing the O(len²) repeated divide-by-10^18 pass.
  1.41× aarch64 / 1.13× C at n=50000, growing with n.
- ✓ **[stdlib] DONE (item 50):** Knuth-D inner-loop restructure — one
  product per quotient digit (the correction loop's product reused for D4),
  loop-invariant `v[n-1]`, and a per-target D4 shape (fused multiply-subtract
  with the Hacker's Delight refinement on C; the two-pass shape on
  aarch64/js). 1.56× aarch64 / 1.62× C at n=50000, 1.78×/1.98× at n=200000.
- `Math.log(fk)` is used in `test_k` for the initial binary search — that's
  fine, it's O(log) calls. No fix needed there.

---

## Summary — the few fixes that lift _all_ benchmarks

The per-benchmark notes point to the same handful of root causes. They fall into
three families.

### A. Algorithmic / data-structure changes in the Nomen source

These are the **biggest single wins** because they change the work, not just the
constant factor:

| Benchmark       | Source-level change                                        | Impact | Status                           |
| --------------- | ---------------------------------------------------------- | ------ | -------------------------------- |
| **edigits**     | Product-tree algorithm + bulk divmod + binary exp          | ~20×   | ✓ Done                           |
| **lru**         | Doubly-linked list + map (O(1) LRU) instead of shift-array | ~2.8×  | ✓ Done                           |
| **nsieve**      | Bit-pack flags; stop outer loop at `i*i < n`; skip evens   | ~5–10× | ✓ Done (1.46×)                   |
| **regex-redux** | In-place substitution (fairness); compiled API exists      | —      | Skipped — patterns run once each |
| **fannkuch**    | Precomputed permutation masks (no per-iteration rotate)    | ~2×    | Rejected — SIMD-only win         |

(binarytrees and merkletrees source "wins" are **excluded for fairness** — see
the note at the top.)

### B. Stdlib fixes (one-time work, lifts every user)

1. ✓ **DONE (PERF_PLAN item 14):** `Buffer.load_T`/`store_T` for structs
   ≤ 16 bytes → word pairs instead of `memcpy` (aarch64; −12% shape, both
   standard-suite backends otherwise flat — json-serde's `JsonNode` is 56 B
   and stays on the owning memcpy).
2. ✓ **DONE (items 13–15):** Hoist/`div128`/`get`+`set`/`Buffer<T>`-inline
   fixes for BigInt's limb loops. `div128` → `___udivti3`; `get`/`set` use
   indexed addressing; monomorphized `Buffer_int` load/store now inline. (A
   follow-up true LICM hoist of the `digits.data` load was attempted and
   reverted — it doesn't pay off; see Known issues.)
3. ✓ **DONE (item 9):** `BigInt.div_to` (in-place variant) removes the per-call
   value-copy in both BigInt-heavy benchmarks.
4. ✓ **DONE (arena):** JSON tree arena + offset/length text (`JsonTree.nm`):
   no per-node allocation; the typed decode walk is zero-copy. Zero-copy
   source slices (strings referencing the input instead of the arena) are
   not done.
5. ✓ **DONE (compiled API):** `Regex.compile` / `Regex.compile_ci` →
   `CompiledRegex`. In-place substitution is skipped for fairness (see the
   regex-redux note).
6. ✓ **DONE:** bit-packing for **nsieve** — 64 flags per `Buffer<int>` slot,
   1.46× at n=40M.

### C. Codegen fixes (one-time work, lifts every user)

1. ✓ **DONE:** Inline `.at`/`.set` and `Buffer.load_*`/`store_*` to direct
   strided loads/stores. Biggest single fix for **fannkuch**, **nsieve**,
   **knucleotide**, **spectral-norm**. Measured 1.27–1.55×.
2. ✓ **DONE:** Loop-invariant `Buffer.data` dedup — cache the data pointer in a
   callee-saved register so repeated accesses to the same Buffer within a scope
   reuse it. Nested-loop register conflicts resolved (promotion avoids
   outer-loop cache registers; cache reset per function body). Now covers both
   local-variable _and_ field targets (`self.x`, `remainder.digits`) with
   invalidation on assignment / resize / non-inlined `bl` and branch
   snapshot/restore. Lifts nsieve, knucleotide, lru, spectral-norm. (Note: this
   is per-scope dedup, _not_ true loop-invariant hoisting — see #9 for why a
   full preheader hoist was attempted and reverted.)
3. ✓ **DONE:** Inline small leaf functions — scanner + `build_inline_function`
   implemented. Inlines free functions with primitive-only `const` params and
   no calls in body. `mbrot` in mandelbrot is now inlined at every call site
   (eliminating the per-pixel call frame). The float assignment round-trip
   elimination (item 22) then made the inlined body itself cheaper.
4. ✓ **DONE:** Register-allocate hot locals including floats (d8-d15). 1.13× on
   nbody; was regressed spectral-norm/mandelbrot ~8-9% due to prologue overhead,
   but now net-positive after items 10–11.
5. ✓ **DONE:** Field-level access on struct arrays (`bodies.at(i).x` → direct
   `[base + i*stride + off]` load). Biggest single fix for **nbody**, now in
   place.
6. ✓ **DONE:** Fixed register allocation bug — variables redeclared inside loop
   bodies were promoted using stale stack offsets from sibling scopes (the
   BigInt Karatsuba self-multiply corruption).
7. ✓ **DONE:** Constant folding — binary operations on two integer literals
   are folded to a single immediate at compile time; strength reduction and
   float constant folding landed in the always-on / release passes (see
   `docs/PERF.md`).
8. ✓ **DONE (mostly):** Lower per-call prologue cost — shrink-wrapping,
   dead/leaf-frame drops, pair saves and tail calls landed
   (`asm_shrink_wrap.ts`, `asm_pair_saves.ts`, `asm_tail_calls.ts`,
   `asm_elide_unused_saves.ts`). The remaining binarytrees/merkletrees gap is
   pointer-chasing/allocation latency (Box store/destroy), not frames.
9. ✗ **REVERTED — true `Buffer.data` LICM (preheader hoist) doesn't pay off.**
   A sound loop-invariant hoist was implemented (`loop_buffer_licm`): pre-scan
   each loop body, load invariant Buffer data pointers once into callee-saved
   registers in the preheader, seed the cache. It was correct (asm-verified) and
   all tests passed, but A/B benchmarking showed **no speedup on pidigits and
   small regressions on nsieve/fannkuch** from the per-loop overhead. The
   pointer reloads it eliminated are L1 hits hidden by OoO execution, and
   pidigits is dominated by the single-limb path whose BigInt `get`/`set` use
   raw `#arch` asm that bypasses the cache entirely. Reverted; the
   behavior-preserving cache-helper refactor in `build_access_node.ts` was kept.
   See Known issues for the full analysis. The conservative "drop every field
   cache entry on any `bl`" invalidation in `build_function_call_node` remains a
   worthwhile follow-up independent of LICM (it currently limits within-body
   field dedup in any loop with a non-inlined call); tracked in
   docs/ASM_TODO.md.
10. ✓ **DONE (item 17):** Float expression round-trip elimination — float binary
    ops keep their result in `d0` when the immediate consumer is another float op,
    instead of round-tripping through x0. 1.76× on mandelbrot, 1.40× on nbody.
    (The rest of the d0 convention landed in items 26–27: `fcmp` comparisons
    and d0 returns; d0–d7 params are deferred — docs/ASM_TODO.md.)
11. ✓ **DONE (item 18):** Adjacent push/pop peephole elimination — removes
    `str xN, [sp, #-16]!` / `ldr xN, [sp], #16` no-op pairs in the peephole
    optimizer. Broad win: 1.32× fannkuch, 1.60–1.70× nsieve, 1.38× knucleotide,
    and compounds with item 10 on float benchmarks.
12. ✓ **DONE (item 20):** `load_float`/`store_float` result-register bug fix —
    re-enables spectral-norm (was `nan`). See item 20 above.
13. ✓ **DONE (item 21):** Naked inline for all raw-only inline funcs — eliminates
    the per-parameter callee-saved save/move/restore triple for static raw-only
    inline funcs (`Math.sqrt` et al.). Helps nbody.
14. ✓ **DONE (item 22):** Float assignment round-trip elimination — assignments
    to register-allocated float vars go directly `d0 → dN` instead of
    `d0 → x0 → dN`. Biggest remaining win for mandelbrot (1.50× on top of
    items 17–18).
15. ✓ **DONE (items 23–24):** Float compound assignment was _broken_ (integer
    op over double bits) — fixed across all five lowering paths — and the
    compound paths no longer spill around a simple RHS. Also fixes the
    mutable-param `p += r` computing `r + r`.
16. ✓ **DONE (item 25):** Branch-aware condition lowering for `if`/`while`
    heads — direct `cmp` + `b.cond` (and short-circuit branch trees for
    `&&`/`||`) instead of the `cset` materialize-then-test chains. −4…−10%
    across every guarded-loop benchmark.

### Expected payoff

- **Family A (source)** is the cheapest to land (per-benchmark edits, no compiler
  work) and contains the largest individual wins. The edigits, lru, nsieve, and
  spectral-norm (float recurrence) changes are done. The regex compiled-pattern
  API now exists (`Regex.compile`, `CompiledRegex`; the bench patterns are used
  once each, so there is no gain to hoist), and in-place substitution is
  skipped for fairness. fannkuch permutation masks are **rejected** for scalar
  codegen (see its section — SIMD-only win).
- **Family B (stdlib)** is a handful of localized stdlib changes that unblock
  whole classes of code. Items 1–3 and 6 are done; item 4's arena landing and
  item 5's compiled-regex API have since landed too (see the list above).
- **Family C (codegen)** — items 1–6 and 10–16 are done. The float
  round-trip is eliminated for expressions and assignments; branch
  conditions no longer materialize booleans; float comparisons are IEEE
  (`fcmp`); float returns ride d0 (item 27). **d0–d7 float params are
  deferred** — measured value ≈ 0 on the suite (no hot non-inlined
  float-param calls; sqrt is naked-inline), against broad
  `function_param_regs` blast radius. **NEON auto-vectorization has since
  landed** (items 33–53) and did most of the float work; the remaining
  open items are in `docs/PERF_TODO.md` and `docs/ASM_TODO.md`.

The float benchmarks (mandelbrot, nbody, spectral-norm) have moved from
~30–143× off the references into a 6–20× band, and the guarded-loop
benchmarks (spectral-norm, pidigits, nsieve) gained another 5–25% from item
25 (spectral-norm the most — its inner loop is the guard-heaviest). The d0
convention is half-landed (fcmp + d0 returns, items 26–27); d0 params are
deferred as measured-value-free. The current benchmark tables are in
`README.md`; `docs/PERF.md` summarises the optimizer and
`docs/PERF_TODO.md` / `docs/ASM_TODO.md` list what remains.

## fibonacci, loops and levenshtein

From `bench2/README.md`, before the two benchmark folders were merged.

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
- **fibonacci** gained 15% on aarch64 from accumulator tail-recursion
  elimination (`fib(n - 1) + fib(n - 2)` makes one call per level and loops
  on the other), and **loops** 3.5× from carrying its values in registers.
- **levenshtein on the C backend**: `-fwrapv` cost this loop 20% until the
  backend started applying the cell's loop-carried minimum last
  (`src/build_common/reorder_minmax_updates.ts`).

### Profile: the aarch64 levenshtein loop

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
machine was busy, so compare within the session).
