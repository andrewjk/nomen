# ASM TODO — outstanding aarch64 performance work

> **About 0.19 and before.** This describes the compiler that was written in TypeScript. The reasoning may still be of use, but the
> files and tests that it names are gone. The compiler is in [`compiler/`](../compiler/README.md) now.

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
  I-cache/layout cost; the store-store kill clawed back ~0.7% of it. A
  splice cost model (tried and removed) set its threshold between the
  pidigits and json chains' AST weights without a receipt; a real fix needs
  a measured size-vs-call-frequency heuristic, not one fitted to two cases.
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
- **Large-leaf inlining into the sole call site** — clang inlines nbody's
  `advance` and mandelbrot's `mbrot8`, but the call itself is not the gap: an
  asm-level pass that moved each optimized body, frame and all, into its sole
  call site (tried and reverted) measured 0% on both (nbody +0.2%,
  mandelbrot −0.4%, hyperfine ×12). Any gain needs cross-boundary
  optimization of the inlined body, not the removed `bl`/`ret`.
  Our splice path rejects array/`ref T[N]` params and explicit `inline` on
  free functions (`scan_inline_candidates.ts`), and experimentally admitting
  them compiled correctly but ran slower (`mbrot8` ~+2–5%; `advance` ~1.9×
  slower) because the spliced body loses its register/frame state. Needs an
  inliner that keeps loop-carried state in registers and pairs the body's
  loads/stores, not just a scanner relaxation.
- **Liveness-based renaming of callee-saved registers in leaves** — `mbrot8`
  saves x19–x28/d8–d15 but calls nothing; removing five saves from `advance`
  measured 0%, so the expected gain is 1–2% and needs live-range interference.
- **Mandelbrot kernel gap (~1.1× clang)** — remaining candidates are
  per-copy frame-address / `ci`-splat rederivation in unrolled blocks and
  scalar accu-loop stack spills.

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

## Parked / closed-unless (moved from FOLLOWUP.md / ASM_PLAN_7)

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
- **Inlining the Map/Set probe loop (tried, regressed)** — replacing the
  hand-copied probes in `Map.add/get/get_or/has` and `Set.has/get/get_or`
  with one `internal inline func probe` cost knucleotide 28% on aarch64
  (0.18→0.23 s, input ×40), neutral on C (0.16→0.16 s), and was
  ~flat/slightly better on lru/map_remove. The spliced `Map_int_int_add` grew
  a 96-byte frame, spilled the hash tag to `[x29,#24]`, saved x24/x25, and
  turned the early return into `mov x0,x24; b inline_ret` + `cmp x0,#0;
  b.lt` after the loop. Revisit only if the aarch64 inliner can splice a
  one-loop callee with an early return without a frame/spills and thread the
  return-value sign test into the branch; until then the copies stay.
- **`drop_dead_labels` on internal labels** — the mid-pipeline pass matches
  only `L`-prefixed labels, while internal labels are `.while_...` until the
  late localization; matching internal names was neutral on most benches and
  cost fannkuch ~3%, so left alone.
- **PERF.md** is current as of 2026-10-03 (rewritten for the post-arc
  reality; the release-vs-debug table re-measured).

## ASM gotchas (kept for future work)

- `ldp/stp` simm7-scaled range tops out at **+504** — use the guarded
  helpers (`emit_pair_load_x29` / `emit_pair_store_x29` /
  `emit_string_pair_load/store` in `src/build_aarch64/utils/string_pair.ts`)
  or split ldr/str pairs.
- String-receiver methods: self pair occupies AAPCS slots 0–1 → first real
  param starts at x2 (`start_reg = 2` at call sites; callee prologue
  `slot_idx += 2`). `ref string` self stays ONE slot (&slot) — see
  `self_is_string` gating in build_struct_node.
- Call-site pair detection is by ARGUMENT static type
  (`type_from_value_node(param)?.name === "string"`), NOT callee param
  types — generic signatures (`TK key`) stay generic post-mono.
- `_string_interpolate_N` (aarch64, build.ts): overflow pairs k≥3 read
  from `[x29_helper, #(16 + (k-3)*16)]`.
- Raw `#arch: c` bodies see FAT nomen_string values directly (the thin
  `_raw_`-adapter ABI was removed 2026-09-15) — a C `char*` is an explicit
  `.ptr` (docs/MEMORY.md, "Raw blocks"). T-generic container bodies
  (Buffer_/Array_/…) are natively fat via checker substitution
  (`raw_c_type_name` → nomen_string, `raw_type_size` string→16 — and it
  must mirror struct_layout's ALIGNED sizes).
- String literal lengths come from
  `src/build_common/string_literal_length.ts` (unescape-aware); do NOT use
  sizeof-1 (escapes miscount) or the raw token length.
- Any emitted assembly that must survive a `bl` may only rely on
  callee-saved registers (x19–x28, sp) or stack slots — x0–x18 are
  caller-saved and clobbered by the callee.
- An aarch64_use_c FREE function is emitted into the C companion with an
  `__asm__("name")` label — and clang rejects a label applied after first
  use, so every `extern` declaration of it (e.g. a walker in another file's
  `#scope: file` block) must carry the SAME `__asm__` label. Externs must
  also spell parameters with the companion's `nm_` typedef names
  (`nm_Container`, `nm__Tuple_int_int`, …) — `struct Container *` is a
  different (incomplete) type there and conflicts. Pure-Nomen free
  functions are asm-emitted instead (no companion definition, no label);
  their externs keep the plain `struct`/`_Tuple` spellings. Live example:
  `nomen_scroll_thunk`/`set_content_size`'s registry/`nomen_scroll_measure`
  in core/System/Controls/{Scrollable,Container}.nm. Related
  hoisting rule: `#scope: file` blocks hoist to the top of the generated
  TU regardless of where the carrier function sits — and the aarch64
  backend only hoists them from GENERATED functions (methods, or free
  functions with bodies); an empty-body free function used purely as a
  file-scope carrier gets skipped on aarch64 (its content never emits —
  put such blocks in a real method, e.g. set_content_size).
