# ASM TODO — outstanding aarch64 performance work

The ASM_PLAN arc is **closed**: `ASM_PLAN.md` through `ASM_PLAN_7.md` (and
`ASM_STRING_PLAN.md`) are all discharged and were removed from the tree.
Code comments still cite them ("ASM_PLAN_5 tranche 3"); read them from git
history with `git show 6e17a461:docs/scratch/ASM_PLAN_5.md`. PLAN_4's remaining items (shifted
reads, byte kinds, the checker discharges) and PLAN_7's tranches 1–8 (incl.
the tranche-7 auto-inline unlock and the frame-slot store-store kill) all
landed; PLAN_7's pidigits target is met-or-structurally-accounted
(~1.5× vs C `-O2`, with the residual decomposition written up in
`ASM_PLAN_7.md` addendum 5). What follows is the genuinely open work.

## aarch64 codegen

- **pidigits +1.2% net regression from the call-bearing auto-inline**
  (measured 2026-10-04, pre-session `7b36feac` vs HEAD, 10 interleaved
  pairs, distributions cleanly separated). The spliced `ensure`→`grow_int`
  chains grow the hot functions' text (~+96 lines in mul_to alone) at an
  I-cache/layout cost; the store-store kill clawed back ~0.7% of it. The
  candidate fix is a splice **cost model**: skip expansion when the callee's
  text growth lands in a function whose hot loops would be displaced
  (a size-vs-call-frequency heuristic). Small tranche, clear receipt
  (pidigits back to ~500 ms, lru keeps its win).
- **NEON variable-shift reads — planner support.** The checker now
  discharges `load_int(j + d)` against `while j < n - d` (variable-shift
  discharge, 2026-10-03), but the NEON planner's `shifted_index_of` still
  requires a LITERAL `c >= 1` (the adjusted-pointer materialization and the
  trip-limit `sub` are compile-time-constant forms). Planner support needs
  a register-held shift: `add xK, buf, d_reg` for the adjusted pointer and
  `sub`/`asr` with a register operand for the trip limit — both encodable;
  the soundness model (per-element event-order, c >= 0 at runtime — note
  a NEGATIVE runtime d with a literal-shaped discharge would break the
  event-order rule, so the discharge must also prove `d >= 0`, which
  `range_lower >= 0` already covers) carries over.
- **mul_to's residual** (the pidigits hot loop): accessor staging movs that
  are LIVE (register-pressure artifacts — `mov x13, x0` holds the lo product
  across the `umulh` clobber) and the result-tracking diamond
  (`if result != 0 { last_nonzero = i + 1 }` — 6 instructions the
  if-conversion pass cannot merge: the arms are empty-vs-computed, not
  one-operand-different). Both need allocator-level insight (live ranges
  for the staging temporaries), not text passes.

## Runtime / library

- ~~**Faster allocator**~~ **ATTEMPTED + REVERTED (2026-11)** — a complete
  mmap-reserve/freelist runtime (`src/nomen_alloc.c`, preserved in
  stash@{0}; full record in docs/scratch/ALLOCATOR_PLAN.md) was built,
  suite-green, and reverted: **P-core-neutral on every bench measured**
  (trees, json-serde, lru, nsieve, both backends). With allocation made
  cheap the tree benches are pointer-chasing, cache-latency-bound — nearly
  insensitive to machine state that heavily penalizes clock-bound code —
  so there was no clock-bound allocator cost left to remove. Any future
  attempt must move the latency-bound floor itself (item-level pooling,
  arena reuse, or the Box store/destroy walk in codegen); allocator swaps
  cannot.
- **Tighter `bl` cache invalidation (per-receiver)** — any non-inlined call
  drops every field data-pointer cache entry
  (`build_function_call_node.ts:1221` deletes all `"."` keys);
  per-receiver invalidation would re-enable within-loop cache hits across
  calls. **Scoped 2026-10-04 — paused, may be affected by planned ownership
  work.** The shape: replace the blanket drop with a ROOT-SET drop — a call
  invalidates entries whose root segment is the receiver's root or the root
  of a `ref`/`var`/`mv` argument (by-value struct args can't reach the
  caller's buffers; foreign calls stay fully opaque). The core change is
  small (~30–50 lines in the two call builders); the risk is the soundness
  surface: (1) the ownership/borrow rules must guarantee a cached
  one-level-field entry can't alias a surviving entry's slab (ref-param
  record-transfer machinery is a good sign); (2) module-level `var buf`
  keys as a bare name — under the CURRENT rule such entries wrongly survive
  calls (a potential live stale-pointer bug independent of this change —
  investigate first); (3) `func`-typed params can invoke escaped closures
  (`address_escaped` flag reusable). Receipt-gated: the win needs a bench
  with hot field-buffer access loops containing calls to unrelated
  receivers — none of the current benches has that shape (lru is Map-based,
  knucleotide is raw asm), so step 0 is building one; without it this lands
  as neutral infrastructure. Revisit after the planned ownership changes
  settle.
- **d0–d7 float params** — params still arrive as raw bits in x-registers;
  only the `fcmp` + d0-return halves of the convention landed. Deferred
  because the measured win on the suite is ~0 and `function_param_regs`
  has a broad blast radius — do it only with a receipt.

## Parked / closed-unless (already recorded in FOLLOWUP.md / ASM_PLAN_7)

- **Function-scoped write-only-slot elimination** — closed: "never-loaded"
  slots have invisible consumers (foreign adapters and helper frame
  conventions read caller frames at fixed low offsets — the
  `Console_write` parks receipt, ASM_PLAN_7 addendum 5). Reopen only with
  a convention registry.
- **ASM_PLAN_5 tranche-3 shelved pieces**: x15 reservation, nested-loop pin
  refusal, `collect_var_refs` coverage, promotion site-sharing.
- **Loop-invariant constants in call-bearing loops** — tried (branch
  `worktree-agent-a400ac1cba4be2875`, commit `d6afed07`, not landed):
  hoisting constants into unused callee-saved registers cut lru
  instructions 2.1% but cycles were flat (~−0.4% median); update-clause
  write promotion gained 1% on lru but cost edigits 0.17%. lru's
  `i`/`n0`/`n1` stack slots need emitter object bounds because `&lru`
  escapes.
- **x19–x22 as extra homes for hot slots** — prototype post-pass matched
  outputs on 11 benches, instructions flat within ±1%; hot kernels use
  x19–x22 unwrapped (`self`, args), so only cold functions qualify. Reopen
  only after emitter ABI/scratch changes.
- **Write-only emitter temp slots above an escaped array** — dead GPR frame
  stores below the lowest escaped address already drop (`asm_fp_dce`, since
  `19748c5b3`); fannkuch's flip-loop `str x0, [x29, #744]` sits above an
  escaped array and needs per-object allocation bounds from
  `allocate_stack_space` + GPR liveness. Text-level deletion was unsound
  (changed output on every bench tried) and small where it applied
  (pidigits −1.4%, most flat).
- **`Map.add` marked `inline`** — rejected: on aarch64 the explicit splice
  spills heavily (frame 224→384 bytes) and measured **1.60× slower** on the
  ×40 knucleotide input (12 interleaved pairs, 0.432 s → 0.692 s); output
  matches C. C already inlines it.
- **PERF.md** is current as of 2026-10-03 (rewritten for the post-arc
  reality; the release-vs-debug table re-measured).
