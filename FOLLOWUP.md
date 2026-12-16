# Follow-ups

Recorded issues that were deliberately not fixed inline (out of scope for the
task that surfaced them). Each entry: what was seen, where, and any context
needed to pick it up later.

## Struct-plan residuals

(The plan documents are consolidated in [`docs/STRUCTS.md`](./docs/STRUCTS.md);
the "STRUCT_PLAN_3" labels below are its section names.)

### D3 residuals (`string` is mv)

- **`string` captures are read-invalidated but memory-snapshotted**: the
  E2 endgame (a real transfer) is deferred; the current model is sound
  and matches the pre-D3 output for capture-then-reassign shapes.

### Trait-typed FIELDS on mv structs (the B5 remainder)

Rejected with a named fix ("declare it with the concrete type, or
`Box<Concrete>`") until the boxed-handle field lowering exists — field
storage as a `void*`-shaped handle plus vtable dispatch THROUGH a field
(both backends; the aarch64 field-shaped dispatch path still carries the
pre-B4 inline shape and the C field member type needs `void *`). Not in
the R shape menu (fields hold concrete types / `Box` / `WeakHandle`), so
this may stay rejected permanently if R doesn't need it.

### B4 residual corners (deliberate, recorded for later)

- **Root-scope trait consts** (`const Named n = Alice()`) are still
  inlined at use sites via `top_level_consts` — each use re-derives the
  box (and a use as a bare value re-runs the constructor). Fine for
  constants; revisit if root-scope trait bindings need identity.

## `for ref x of` over user Enumerables

`for ref x of xs` and `ref x = xs.at(i)` bind the slot in place on the
System containers that conform to the internal `SlotBorrowable<T>` trait
(List, StableList, LinkedList, Tree, Graph; Map's `get_or_panic` through
`KeyBorrowable<K, V>`). A user `Enumerable` still rejects both: its `at` is
an ordinary call, and the traits are internal because `slot_ptr` hands out
a raw address. Letting a wrapper whose `at` returns an inner container's
element (`return self.items.at(i)`) borrow through to that container's slot
would need the checker to follow the `ref out T` return into the callee.

## Buffer `modify_T` displaced containers/closures leak

The mv `modify_T` specialization identity-frees displaced STRING leaves
but nothing else — a modify on an element holding containers, a `Box`,
a class field, a closure descriptor, or an enum payload leaks the
displaced state (`store_T` had the same hole; its guarded reclaim
landed 2026-10-15). The store_T-style pass is NOT sound here: the fn
receives a BYTE COPY of the slot whose container words alias the slot's
slabs, and an in-place mutation through the copy (`h.items.push(x)` →
`grow` → `realloc`) leaves the slot's data pointer dangling-but-
different from the returned value — indistinguishable from an intact
non-aliased slab, so the identity guard would free an already-
realloc-released block. (The string leaves stay safe: a fn mutating the
copy's string field repairs the copy's own field through its write
path, so the identity compare sees a consistent state.) A sound fix is
an ABI change — pass `modify` a deep copy (the `load` treatment) and
destroy the copy after the call — which changes the primitive's
in-place economics; only worth it if a System container needs
mv-container modify. Both backends' modify emitters carry pointers to
this note.

## Trait-declared field ownership corners

The aarch64 layout/size model includes trait-declared fields
(`layout_fields` in `src/build_aarch64/utils/struct_layout.ts`), and
destroy reclamation frees trait-declared `string` fields on both backends
— see `test/trait_2.test.ts`. One ownership corner remains,
deliberately left:

- **Runtime-conformer-aware frees** (a vtable compare per owning
  conformer at the write): a trait-typed reassignment today frees the
  displaced value only when EVERY known conformer owns its trait field;
  per-conformer knowledge would let mixed-set writes dup/free only for
  owning instances.

## Kill-trampoline teardown for parked fibers (deferred)

Nursery cancel/timeout wakes a parked fiber and the fiber exits
cooperatively by polling `Task.current_cancelled()` at its checkpoints —
or by `Channel.receive` returning the zero value once cancelled.

A task that NEVER observes cancellation (a long raw blocking call such
as a `nanosleep` in a raw body, a tight CAS loop, a raw blocking FFI call)
now hangs its nursery's join instead of corrupting memory — the
join-before-exit contract holds, liveness doesn't. The full fix is the
kill trampoline: push a teardown frame onto the parked stack, switch to
it, and let normal scope-exit `#destroy` unwinding run every live frame.
That needs forced stack unwinding of suspended frames (or a longjmp-style
teardown entry), a substantial runtime feature; until then cancellation
is cooperative only. The hang is at least reported now: the cancel
watchdog (`src/build_common/cancel_watch_runtime.ts`) aborts with the
task's name once a waiter has waited on it past `NOMEN_CANCEL_GRACE_MS`.
It doesn't see a cooperative-mode (`__nomen_fiber_coop`) fiber spinning on
the waiting thread itself, or a cancelled task nobody waits on until the
exit-time pool drain.

## Advisory parking-lint content (remaining)

The lint is scoped to fiber-reachable code; the deadlock-design
discussion settled its content:

- Baseline: flag park-capable calls (`Task.result`/`result_uint64`/`wait`,
  `Channel.receive`, `Mutex.lock`, `wait_for_io`-backed
  primitives) transitively reachable from a `Coroutine(...).start()` — shows
  the wait edges without judging them.
- Channel-end advisory (uses existing move/borrow tracking): when a
  receive-end flows into a nursery and no send on that channel is
  reachable inside the block, note "waits on a producer outside this
  block" — the join-before-communicate shape, as a hint.
- Explicitly advisory, never a rule: produce-inside /
  consume-after-the-brace must keep compiling, and timeout/race recovery
  choreography relies on cross-block sends.

## Opaque-closure spawn result leaks the original string (closure form)

The function-value spawn construction (`Thread(() => …)` / `Coroutine(() => …)`,
or a moved func-typed local, or a named function) duplicates and leaks a
`string` result when the closure is opaque to the compiler. For a capturing
lambda literal the result is alias-checked against the captured strings and
only `strdup`'d when it aliases the env (balanced, no leak); for a
capture-free literal it transfers as-is. An opaque closure (a moved
func-typed local, or a named function materialized as a thunk) instead gets
`nomen_str_dup(_r)` with the original leaked — "leak-never-dangle", bounded
at one allocation per run (`src/build_c/build_magic_ctor.ts`,
`src/build_aarch64/build_magic_ctor.ts`).

The direct-call form (`Thread(fn(args))`) is unaffected: its trampoline
calls the function and stores the result with no aliasing question.
Posture decided in docs/ASYNC.md ("Design decisions"): keep the documented
leak for now. Possible fixes if it matters: extend the closure descriptor
ABI to carry result ownership so the adapter can transfer vs duplicate
exactly, or reject an opaque string-returning closure with a diagnostic
(forcing a lambda literal whose captures the compiler can see).

## Caller-provided coroutine stacks (`start_on`, removed)

`Coroutine(...).start_on(buf)` was removed: the checker validated a
fixed-size ≥ 16 KB buffer, then rewrote the call to the ordinary
`Coroutine.start` and dropped the buffer, so the coroutine always ran on a
heap stack. A call now errors and points at `.start()`
(`src/check/check_access_node.ts`). To bring an embedded/no-heap path back,
two things are needed first:

Two things are missing to make it real:

1. **Storage for `T[N]` no-init declarations.** `var uint64[2048] stack_buf`
   lowers to an UNINITIALIZED `T*` element pointer in the C backend
   (`build_declaration_node`: a stack C array requires a literal/range
   initializer) — there is no buffer to hand the fiber. Both backends need
   a no-init `T[N]` form that materializes the caller's storage (or an
   explicit zero-init/`uninit T[N]` spelling).

2. **A method-body representation of the buffer's compile-time byte size.**
   A `start_on` raw body would need `len * sizeof(elem)` (strings are the
   16-byte fat pair, everything else one word). A method signature has no
   way to accept "any fixed array, byte size known at compile time": no
   sized-array parameter form, and no `T_SIZE`-style substitution for a
   parameter's element size.

When both exist: declare `start_on` as a real `Coroutine` method over the
runtime seam (mirroring `Thread.start`'s body) and drop the removal error.
It can stay Coroutine-specific; `Spawnable<T>`'s surface remains
`start`/`detach`.

## aarch64 code-quality notes

### Post-processing passes dominate large builds

On a synthetic 1609-function corpus, ~15 s of an ~18.8 s build phase is
the UNCONDITIONAL asm post-processing pipeline, all linear but with heavy
per-line regex work (the three profiled hotspots were cheapened
2026-10-01, byte-identical outputs, ~30% off the pipeline). If
large-program builds need more headroom, the remaining cost is each
pass's own per-line analysis — a shared `label/directive/alias/code` memo
keyed on the trimmed line is the next candidate.

## Tranche-3 shelved pieces (measured, not shipped)

ASM_PLAN_5 tranche 3 landed the ext-borrow machinery + hardenings; these
were tried in the same session and reverted (full bench matrix
byte-identical; pidigits baseline-relative arc 1.89× → ~1.53× vs C `-O2`):

- **x15 reservation**: withholding x15 function-wide whenever any loop
  holds a pinnable accessor cost +0.02 on pidigits and LOST the D6
  x23/x24 pins. Verdict: pool-shift cost exceeds pin benefit at this
  shape; revisit only with a per-function proven trade.
- **Nested-loop pin refusal**: skipping pins for loops containing nested
  loops — unmeasured benefit, shelved to keep the tranche codegen-neutral.
- **collect_var_refs coverage** (method-arg params under `access_func`,
  if/match/switch branch fields, ref/mov address-taken): broad promotion
  effects need their own tranche with isolated timing receipts. (The
  coupled `_param_N`/`_vn_N` promotion exclusion SHIPPED — neutral.)
- **Promotion site-sharing**: sharing loop claims onto decl-site regs
  under the adjacency proof — needs an isolated receipt (the D-arm
  collision it targets refuses by construction, but no bench proves the
  gain).
- **Session-2 forensics**: the preheader `_vn = wd_off + u_len + 1` hoist
  IS firing in div_to's D4 loops; the in-body index chains still read
  u_len from its slot and rebuild. Whether the recorded eval+argN splice
  survives to the eval dispatch for these statements is the open
  question — rebuild the repro from the test harness (check_output's
  audit path), not a hand-written mini.

### ASM gotchas (kept for future work)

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

## Endgame: compiler magic keyed on marker traits (the `#spawn` retirement)

`#spawn` began as a one-time construction hook (Thread/Coroutine) and `#weak`
followed it; the family is now cited as the extension point, and Box's
representation magic is NAME-keyed (`stamp_box_wrapper_representation`
matches `name === "Box"` at src/check/check_block_node.ts — the one place
`is_class` is stamped — with `is_box_type` gating ~15 call sites). This
section records the converged endgame (design discussion 2026-10-11) so
the next "add a hook" request lands here instead of growing `#`-members.

### The design: one mechanism — traits — carrying three axes

- **Functions** → vtable dispatch (operation lowering; the `Enumerable`
  tier). `for x of y` was the first to formalize: it now requires declared
  `Enumerable<T>` conformance (done; it used to key on member presence, the
  C#-GetAwaiter-style duck typing). `Indexable<T>` and the `StableIndexable`
  marker followed for the List/StableList borrow facts. All future
  operation magic (hashing, formatting, serde) lands here: a new operation
  trait with a member contract, a deliberate act.
- **Fields** → layout participation. Already shipped for conformers
  (`layout_fields` in src/build_aarch64/utils/struct_layout.ts,
  test/trait_2.test.ts): a trait-declared field is inherited
  into the conformer's layout, ctor-seeded, destroy-reclaimed. This is
  also the shape-validation story: a marker that declares `mv T __value`
  makes the trait BE the representation contract — conformance checks the
  shape AT the declaration site (a compile error where you write
  `: HeapWrapper<T>`, never silent misbehavior at a use site), and the
  declared field is the same offset information the B5 field-dispatch
  design needs (see "Trait-typed FIELDS on mv structs" above).
- **Nothing** → pure semantic marker that TRIGGERS a compiler contract.
  Markers trigger, they don't encode — the semantics live in the compiler
  and conformance is the opt-in (Rust's `Copy`/`Send`/`Sized` are the
  precedent that this scales to representation).

This supersedes the "representation attributes" idea (which waited on the
comptime attribute system, since shipped — see docs/COMPTIME.md): marker
traits use the existing conformance clause, so there is no syntax
prerequisite. It also absorbs the C# analogy correctly: interface
magic in C# lowers OPERATIONS to member calls (IEnumerable/foreach),
while representation (Span) stays compiler-known — triggering markers
unify both without a second mechanism.

### Naming

Markers are traits: PascalCase, and every trait the compiler gives meaning
to ends in `-able`, markers included: `Enumerable`, `Indexable`,
`Hashable`, `Equatable`, `Spawnable<T>` (operation traits with members) and
`Sendable`, `Viewable`, `StableIndexable` (memberless markers). The plain
nouns in core (`Control`, `App`) are ordinary UI traits, not markers. So
the proposed representation markers for Box and WeakHandle (never created)
should take `-able` names too, not `HeapWrapper`/`RegistryHandle`. Marker
names live in the type namespace (no collision with the runtime `Task`
type) and are reserved in core with the same shadow-proofing `Box` gets at
parse today.

### Work items (all extensions of existing machinery)

1. Required trait fields: today a trait field means provided-with-default
   (inherited, ctor-seeded). Markers need required-no-default — "the
   conformer must declare `__value` itself" — a small checker rule on the
   existing feature.
2. Generic markers: field conformance under T-substitution. Generic traits
   already clone with substitution for functions; ride the same machinery.
3. Reserved marker set: declared in core; the checker rejects shadowing.

`is_box_type` keeps its exact semantics — the stamp function checks marker
conformance instead of the name, and every downstream call site is
unchanged. A core wrapper conforming to `HeapWrapper` then gets the whole
family for free, including the construct-in-place Box elision (landed
2026-10-11: `Box<T>(T(...))` builds the wrapped value directly into the
malloc'd slot, both backends).

### `#spawn`/`#weak` demotion path

The construction special forms become implementation details of declared
strategies — `: Spawnable` (async) and `: RegistryHandle` (weak) — with a
deprecation cycle for the user-Awaitable `#spawn` spelling. INTERIM
guardrail until this lands: freeze the `#`-member namespace (the checker
rejects unknown `#foo` members as reserved) so the family stops growing.

## TextView.set_placeholder relies on AppKit's private KVC placeholder

`core/System/Controls/TextView.nm`, `set_placeholder`: AppKit has no public
NSTextView placeholder API, so the implementation goes through KVC
(`setValue:forKey:@"placeholderString"`). It draws correctly in a live window
on this macOS version, but two caveats:

- `cacheDisplayInRect:` (offscreen rendering, e.g. a screenshot-based test)
  does NOT draw the placeholder — the value round-trips through KVC but stays
  invisible. So placeholder rendering cannot be verified offscreen; only in a
  real window.
- Being private API surface, a future macOS could drop it entirely.

If that happens, the fallback is an NSTextField hint overlaid on the text
view (subview, pinned to the top edge via autoresizing mask, hidden through a
runtime-built `textDidChange:` delegate — same pattern as Container's
NomenResizeDelegate), plus an explicit visibility update in `set_text`.

## Generation-checked views for dynamic-removal safety

Dynamic removal (a removed todo's stale view — `demos/todo` deletes
controls at runtime) wants generation-checked views: reuse the
`WeakHandle` registry (pointer + generation slots, destroy bumps) so a
view whose owner is gone is detected at use instead of pointing at freed
state. Split out of the on_click work (2026-10-20).

## Borrowed-or-owned string fields need multi-source view returns

The allmark port wants node text fields like Zig's: a slice of the source
that allocates only when the text is decoded, unescaped or joined (Zig
parses the corpus in 0.25 ms, nomen C in 0.55 ms). In nomen that is
`content_start` / `content_len` plus an owned `content` per field, each
read sliced by hand. The ask was a System type (`SpanOrOwned`) holding a
`(start, len)` span into a buffer the user names or an owned `string`, with
`set_span`, `set_owned(mv string)`, `is_owned`, a read that takes the
buffer and returns a `view string`, and a teardown that frees only the
owned arm.

**It can't be written as library code today.** A returned view may borrow
only from `self`; the call site ties it to the receiver
(check_return_node.ts). The read returns from the buffer (span arm) or from
the field's own string (owned arm), so whichever one isn't `self` is a
view of a parameter and is rejected. That holds for a method on the
field, a method on the buffer's owner, and a free function.

**Tried and dropped (2026-12-08):** a `TextStore` that owned the source and
every owned piece, with copyable `TextRef`s (span or piece index) and a
`self`-rooted `read`. It checks, but it changes the design: owned text
lives until the store is destroyed, not freed per field. Worse for a
parser, `own` is a mutation of the store, so each allocation invalidates
every view from the store, the parser's view of the source included, in
the middle of a scan. Hand-rolled `(start, len)` doesn't have that problem.
It was no safer (a ref read against the wrong store is only a runtime
bounds panic) and likely no faster (a call, a branch and a bounds check per
read).

**Proposed design:** let a function declare that its returned view borrows
from several parameters, and have the call site treat the result as
borrowed from all of the matching arguments, so mutating or reassigning
any of them invalidates it. For example (syntax open):

```
pub func read = (view string buf, SpanOrOwned s, out view string from buf, s)
```

The body check accepts a return whose borrow roots at any listed parameter.
With that, `SpanOrOwned` is ordinary library code in the shape asked for: an
owned `string` arm plus a span arm, a free `read(buf, field)`, and the
field's own destructor freeing only the owned arm.

**Checking the buffer (open question):** catching a span read against the
wrong buffer at compile time per instance needs region-style typing (a
span's type names the binding it came from). A phantom type parameter (as
`ArenaRef<T>` does) separates buffer _types_ only, and costs every user a
tag type. A runtime buffer id in each span (one compare per read) is the
cheap option; `Arena` has the same gap (an `ArenaRef` from arena A used on
arena B), so one answer could cover both.

## Bounds-contract discharge residuals (indexed reads and element borrows)

`List.at`'s parameter contract (`i >= 0 && i < self.length`) is verified at
every call site — including the element-borrow rewrite
`ref T x = container.<read>(i)`, which verifies `at`'s bounds contract at
the rewrite site like any call (`element_slot_load`,
src/check/check_declaration_node.ts, recognizes `List.at` and
`Map.get_or_panic` on the slot-container monos — `slot_ptr`/`get_ptr` — so
`ref int v = map.get_or_panic(k)` needs nothing, no parameter contract). The
machinery is `evaluate_const_condition`
(src/check/utils/evaluate_const_condition.ts) and
`apply_list_length_effect` (src/check/utils/flow_bounds.ts). Exact lengths
(one-value path ranges — for `List` on `.length`; for `LinkedList`/`Tree`
on their `count` field through the same model: a fresh constructor is
0, `add` appends one, the link setters preserve it), guards (including
field-path guards, landed 2026-11-09; `&&` conjuncts and early-return
zero-guards, landed 2026-11-24 — `if n == 0 { return }` proves `n != 0`
after, `if n != 0 { return }` pins `n` to 0, and every conjunct of a
compound guard records), inclusive bounds, singleton-range indices,
negated guards, and length-snapshot aliases discharge it (a `.length`
snapshot is known `>= 0`). What
still needs a guard (or a contract-free spelling — `at_or_panic`/`at_or`/
`at_or_null`,
`get_or_panic`, `pop`):

- **Unknown provenance**: a container from a function return or a parameter
  has no facts UNLESS the signature carries a contract — `ships: ships.length
  > 0` on a parameter (verified at the call site, assumed in the body; the
caller's exact length forwards through the call-site check) or a return
constraint (`out List<T>: out.length > 0`). That is the spelled fact
  > source; without one, guard or use the contract-free read.
- **Globals**: exact tracking is locals-only (`flow_bounds` bails on
  `decl.is_global`) — a global's length can change behind the caller's back
  through any opaque callee. By design: no exact tracking is sound here, so
  a guard before the read is the spelling (the same posture as any storage
  an opaque callee can reach).
- **Declared length effects: body-check gaps** (check_length_effects):
  the check covers the declared targets only, so a method declaring
  `out: self.items.length += 1` that also shrinks `self.other` passes,
  and callers keep `self.other`'s facts (any declared effect on a
  parameter marks it as declared). Raw (`#raw`) bodies are trusted.
  Readonly fields are protected (kept across undeclared calls, and a
  function that changes one must declare it) only one level below the
  parameter (`p.size`). Nested ones (`self.nkeys.cap`, a Buffer field's
  cap) are dropped by any undeclared `ref` call, so code that indexes a
  Buffer field must re-guard after a helper call. Covering every depth would need
  declarations on ~60 library methods (List/Map/StableList internals,
  Regex's rx_compile), but it would bring those facts back. There is also
  no form for "may change to any value" (a write of a local the signature
  can't name). Regex's rx_shift_and switched from `alloc_int` to
  `grow_int` so it could declare `t.cap += 0`.
  Replacing the list outright (`self.items = List<int>()`) counts as an
  unknown change, not `= 0`. Amounts must be integer literals. Also open:
  effects on trait methods (a trait call doesn't apply its conformer's
  effects), and `record_fresh_list_length` still names the library
  containers for the fresh = 0 fact.
- **Buffer.store's `i < self.cap` isn't enforced from user code**: in
  `var b = Buffer<int>(); b.alloc(8); if n > 0 && n <= b.cap { b = Buffer<int>(); b.store(n - 1, 1) }`
  the store verifies although `b` was just replaced (cap 0). Seen while
  testing path facts; probably the internal/inline accessor's constraint
  is skipped or discharged by the buffer-cap tracking. Worth checking
  which, since user code can call `Buffer` directly.
- **Bare-container guard facts on the variable**: exact values are
  ordinary path facts now (a one-value range on `xs.length`, `h.xs.length`,
  `b.cap`), but a guard on a bare container (`if xs.length > 2`) still
  also records on the variable's own bound arrays, which the evaluator
  reads as `.length` / `.count`. That is the last field-name check in
  `change_field` (`on_decl`). Moving those readers to the path entry
  would remove it.
- **Exactness after a floor effect**: `push` declares `+= 1` (a floor),
  so after `xs.push(1)` the caller knows `xs.length >= 1`, not `== 1`.
  An out-of-bounds literal index after pushes ("push, at(1)") now reads
  "cannot be verified" instead of "not satisfied" — still an error, but
  the exact count is lost. An exact form (`== +1`?) would bring it back
  if the weaker message ever matters.

## Mutable-in-Immutable residuals (the syntax-gated remainder)

The contract half of Valen's Mutable-in-Immutable shipped piecemeal as the
declared-effects machinery: `{ entities }` on a ref param IS "may displace
`entities` and nothing else", body-verified; the aliasing relaxation
(disjoint declared sets) is the call-site distinctness; place-scoped List
slot writes are element-level mutation-without-displacement for modeled
calls. What remains is gated, recorded so the next request lands here:

- **Element-place declared effects** (`{ entities[i] }`-style): letting a
  signature promise in-place element writes without displacing the field,
  so wrapper methods over `set` pass place precision through to callers.
  The sound floor today is rule 2 as-is — any mutator call on a `self.X`
  receiver requires `X` in the set — because a wrapper declaring less would
  let callers' element borrows survive its internal slot displacement
  (unsound for mv-element lists). Needs signature surface (new syntax).
- **Scalar-element `set` exemption from rule 2**: a modeled `set` on a
  scalar-element list (`List<int>`) writes a slot that cannot dangle
  anything (the type-stability exception, type-derived from the
  signature's element type), so rule 2 could exempt it and shave annotation
  churn for scalar-state methods. Sound but type-dependent set semantics;
  do it with the first concrete churn complaint.
- **The noalias harvest**: disjoint-set aliased params prove may-write
  disjointness an optimizer could exploit — but the C backend's `restrict`
  is per-pointer (all-or-nothing), not per-field-disjoint, and aarch64 has
  no per-instruction aliasing hints. Parked until a backend that can
  express it exists.

## Context measurement hazard: agent/background shells are not the interactive baseline

Recorded 2026-11-03 (full story: docs/scratch/ALLOCATOR_PLAN.md). The same
binaries measure consistently slower — ~25-40% on clock-bound code — when
run from agent-spawned shells vs an interactive terminal on this fanless M2
Air, varying with machine state, and the penalty falls specifically on
OS-memory-service-heavy allocation paths (page-allocator churn, libc
malloc/free churn); memory-reusing workloads and pure compute are
context-equal (verified with a spin probe: ~2.7s in both contexts). An A/B run
entirely inside an agent shell can therefore turn a neutral change into a
phantom "Large" win if one side sits on the clock-bound side of the line.
This produced a false −22%/−31% "Large" receipt for the allocator attempt
(reverted; the implementation is preserved on branch `allocator-eager`).
Rules of thumb:

- Measure performance from an interactive terminal, or verify an
  agent-context measurement with the same run from a terminal.
- Bracket A/Bs with a context-stable control row (Go binarytrees matched to
  the millisecond across contexts here; it served as the canary).
- A workload whose interactive-vs-agent ratio is ~1 is latency-bound; far
  from 1 is clock-bound. That ratio is itself a useful diagnostic (see
  ALLOCATOR_PLAN.md).
- The QoS mechanism was tested and REFUTED: a `pthread_get_qos_class_np`
  probe reports USER_INTERACTIVE (the highest class) for agent-shell
  processes — the gap is not a QoS/E-core placement effect. Exact
  attribution (P-core contention with the desktop session's load, or
  sustained-load frequency state on a fanless Air) needs `sudo powermetrics`.

## JS backend: strings are UTF-16 code units, Nomen strings are UTF-8 bytes

Recorded 2026-11-10. `src/build_js` maps a Nomen `string` onto a JS string,
so `s.length` counts UTF-16 code units while the C/aarch64 backends count
bytes. ASCII agrees; `"héllo".length` is 5 in JS and 6 natively, and astral
characters (emoji) are 2 units in JS vs 4 bytes natively. `Text.Utf8.encode`
/ `decode_at` / `char_count` are natively mapped onto the JS model
(`String.fromCodePoint`, `codePointAt`, `[...s].length`), so they are
self-consistent with the rest of the JS backend but do NOT produce the same
byte sequences as native. Any other byte-oriented library code that builds a
string one `char` at a time from byte values (0xC0 | … style) will produce a
different string on JS. Modeling strings as `Uint8Array` would fix parity at
the cost of making every JS-facing operation awkward; decide before the JS
backend is treated as byte-compatible with the native backends.

## JS backend: Buffer views and raw slab protocols

Recorded 2026-11-11. `Buffer<T>`/`ClassBuffer<T>` map onto JS arrays (capacity =
array length), which is enough to run the containers built on them
(`LinkedList`, `Graph`, `Tree`, `Arena`, `StableList`, `JsonTree`, `BigInt`).
Two native-only shapes are deliberately not mapped:

- `Buffer.slice` returns a JS array COPY, not a `view T` borrow — a write
  through the slice does not reach the source buffer. `StableList` is modelled
  natively (its public methods never expose a `Buffer` view to user code), so
  the JSON pool is unaffected.
- The raw slab protocols — `Buffer.init_view` / `clear_view` /
  `store_in_slab` / `slot_ptr` — cannot be expressed when the "slab" is a
  `uint64` pointer (`malloc` has no JS analogue). Library code that uses them
  reaches the warning-stub path (`js backend: skipping unavailable feature`).
  `StableList`'s chunked bodies are bypassed by its native array mapping.

Uninitialized grown slots hold `undefined` rather than the native all-zero
bytes; container code stores before it loads, so this only shows up in code
that reads inside `cap` without writing first.

## JS backend: concurrency is a synchronous fallback

Recorded 2026-11-11. The JS backend has no scheduler, so concurrency runs
synchronously rather than being skipped:

- `async { ... }` runs inline; `Thread(...)`/`Coroutine(...)` store a thunk and
  `.start()` runs it to completion, returning a finished `Task`. `.detach()`
  also runs it immediately, so a process-lifetime daemon loop never returns
  (the site's 5-second watchdog stops it). The native form returns from
  `detach` while the daemon lives on.
- `Channel.receive` does not block: it returns the zero value when the queue
  is empty, so producer/consumer choreography that relies on blocking changes
  shape. `Mutex.lock`/`unlock` are no-ops and `Atomic` is single-threaded.
- A nursery's `timeout` and `mode: "race"` are ignored: every started task is
  already complete when the join runs, so there is nothing to cancel.
- `Task.result` consumes once (a second call yields the zero value), matching
  the native move-out; `Task.wait` is a no-op.
- The must-start contract is not enforced: a `Thread`/`Coroutine` value that is
  never started is simply dropped (the JS backend emits no auto-`#destroy`),
  and calling `.start()` twice runs the thunk once and reuses its result
  instead of aborting.

These are semantic divergences, not crashes: a cross-compiled program runs
deterministically, single-threaded.

## Use Fira Code in the bitmap share-card fallback

Recorded 2026-11-11. Share cards are rendered by Browser Run with Fira Code
(`site/src/lib/card_browser.ts`); both `pnpm dev` and `pnpm preview` carry the
remote `BROWSER` binding and use it. The pure-Worker fallback
(`site/src/lib/card.ts`: an ASCII 8x8 bitmap font) still looks rough. It is
only used when Browser Run is unavailable or fails (no binding/auth, quota, or
a screenshot error), but it could use Fira Code without a browser:

- **Precomputed alpha atlas (preferred)**: rasterize printable ASCII in Fira
  Code at the card's sizes at build time, embed the atlas (~20-40 kB gzipped),
  and blit it with coverage blending. Needs a build-time rasterizer
  (opentype.js plus a small scanline filler, or a committed atlas plus a
  regeneration script).
- **On-demand resvg-wasm**: include resvg's ~1.4 MB wasm as a static asset and
  render SVG text with the Fira Code TTF only when the fallback runs. The
  Worker script grows little, but the deployment carries a large asset.
- Either route remains ASCII-only unless a Latin-1/Unicode font subset is
  added; the browser path's ASCII subset has the same limitation for unusual
  identifiers.

Not done because Browser Run covers normal dev and production.

## Assignment-position lifting for `T ! E` bindings

Recorded 2026-11-13 from docs/ERRORS_PLAN.md's deferred item, when the plan
retired into docs/ERRORS.md — the plan's only open work. `var r = 0`
against a declared `int ! FileError` BINDING does not lift: only return
position lifts (the checker's bare-return lifting), and `expr!` propagates
from declaration initializers. Assignment lifting would apply the same
resolution order (as-is, then `T`, then `E`) to plain assignments against a
`!`-declared binding, so a result variable can be built up incrementally
without a match at every step. No in v1: no real consumer. Open design
questions when someone wants it: does the binding itself carry the set
(making every read of it checked-discarding), or does only the assignment
lift (the binding types `T`, checked-ness discharges at the lift)? And does
`r = expr!` compose with the in-flight-binding machinery the initializers
use?

## Struct layout: the 8-byte vtable word on every struct

Recorded 2026-11-25 (from the docs review's §1.6, verified against
`META.size_of`). Every struct value starts with an 8-byte vtable word —
SPEC's "Layout Introspection" states it, and the compiler matches it
exactly (`Pair { int64, int32 }` is 24 bytes, `offset_of(Pair, "b")` is 16,
`META.size_of(int)` is 8). Considered and DEFERRED: dropping the word for
structs with no trait conformance would split the struct ABI — trait casts
need the vtable AT the value, and out-of-line `extend` conformance means a
struct's trait set isn't fully known at declaration time, so "vtable only
when it conforms" forces upfront conformance declarations or boxing. The
uniform 8-byte prefix is what makes `extend` conformance, trait casts, and
the META layout surface trivial. Revisit only if small-struct array density
becomes a MEASURED problem (today's escape hatch is packing small fields
into fixed arrays or explicit numeric fields).

## Share-card tokenizer: replace Shiki on the server

Recorded 2026-11-11. `/s/<code>/card.png` tokenises with `nomen-shiki` on the
server, but a card only needs the dark-plus token colours. If the Worker bundle
needs to shrink further, a small Nomen-specific tokenizer could replace it.

## Bundle macOS GUI builds into `.app`

Recorded 2026-11-12. A `nomen build` output is a bare executable
(`build/main`), so the Dock hover label is the binary's filename — "main".
The label is not a runtime property: `NSProcessInfo.setProcessName:` has no
effect, and the LaunchServices SPI `_LSSetApplicationInformationItem` +
`_kLSDisplayNameKey` (Avalonia/WebKit's workaround) reports success and
changes what `_LSCopyApplicationInformationItem` returns, yet the Dock still
shows the executable name for an unbundled process. `lsappinfo setinfo
--name` behaves the same way. macOS resolves the hover label from the bundle
at launch, not from live process state.

Emit a minimal bundle for macOS `run`/`build` instead:

- `build/<Name>.app/Contents/MacOS/<Name>` — the linked binary.
- `Contents/Info.plist` — `CFBundleExecutable`, `CFBundleIdentifier`,
  `CFBundleName`, `CFBundleDisplayName`, `CFBundlePackageType` (`APPL`),
  `CFBundleShortVersionString`, `CFBundleVersion`, `CFBundleIconFile`,
  `NSHighResolutionCapable`, `LSMinimumSystemVersion`.
- `Contents/Resources/<Name>.icns` — generated from
  `core/assets/nomen.png` (or a project icon); the runtime
  `setApplicationIconImage:` normalisation stays for custom `set_icon` art.

Name the bundle from `package.jsonc` (`name`), and keep the folder name and
both plist names identical — the Dock has historically preferred the folder
name over the plist keys. `nomen run` should exec the inner
`Contents/MacOS/<Name>` binary (not `open -W`) so stdout, exit codes and
Ctrl-C keep working. Tests stay on bare executables.

This gives the _app_ name, not the live window title. Renaming/re-execing a
bundle at startup to track the title is possible but not worth the complexity
and double-launch.

## `#if`-unified raw blocks (COMPTIME.md stage 5) — behavior changes

- **`nomen format` and `#raw` body indentation.** Raw bodies are emitted
  verbatim (one shared body scanner with the tokenizer), so the formatter
  never re-indents them; a one-off pass normalized `core/` and the test
  fixtures to `#raw` indent + one level with internal structure preserved
  (the compiler strips per-line leading whitespace from raw text anyway —
  emitted C/asm is unindented). The formatter's layout check compares the
  tokenized BODY text, so teaching it to re-indent would need the tokenizer
  to normalize body whitespace first; a future `nomen format` pass could do
  that, purely cosmetically.

## Declaration/type generation (stage 6)

Two ideas surfaced by the stage-6 work, neither scheduled.

**Trait-conformer iteration.** `META.types_with("attr")` collects types
by attribute; the same mechanism could enumerate a trait's conformers
(`META.conformers("Sendable")`) for registry- or vtable-style
generation. It is the deepest of the iterable ideas because the
conformer set is open-ended — a conformance declared later in the file,
or in another module, must still participate — while every current
iterable is closed at the point it runs. Waiting on a concrete
consumer: runtime trait dispatch already covers the vtable case, so this
only earns its keep if generated code needs the list itself, not the
dispatch.

## Comptime residuals (from the retired plan documents)

TODOs carried over from the retired working notes `COMPTIME_PLAN.md` and
`COMPTIME_PLAN_2.md`, now folded into [`docs/COMPTIME.md`](./docs/COMPTIME.md)
and the comparison in [`docs/COMPTIME_COMPARISON.md`](./docs/COMPTIME_COMPARISON.md).

- **Type-level `#if` conditions** — conditions are limited to
  `META.arch`/`META.platform` because the fold runs before gather, so
  `#if META.info(T).field_count > 0` (or `META.is_struct(T)`) cannot
  resolve there. A second fold stage after gather (or a deferred
  type-condition pragma) would allow it.
- **Richer attributes** — arguments are single comptime literals and
  `.attr("x")` returns the first value only. D1 deferred per-field
  metadata (serde-style `default`, `skip`, `rename` grammars) until `#for`
  worked; it works now, so structured/named attribute arguments and a
  multi-value query surface are the next step for ORM/CLI-grade
  configuration.

## Resident-region extension (value-level lane allocator, phase 2)

**Attempted, reverted, designed-to-completion-minus-one-bug** (2026-11-22).
Goal: hoist the resident kernel's register/memory sync from once per block
iteration to once per `mbrot8` call — the remaining ~5-8% of the
mandelbrot residual. The committed state (item 52/53) syncs per block
because the escape check reads zr/zi from memory; feeding the escape check
from the carried v-registers requires the sync at the block-loop boundary.

What was built and reverted: `plan_resident_region` (wraps the enclosing
loop: preheader load-group before, store-group after; the inner kernel and
escape-reduce loops consume carried v-registers via a pending-plan stash),
`plan_resident_reduce` (a load-only min/max loop over carried buffers with
a literal full-width bound), and `emit_resident_reduce` (a straight-line
register-fed reduce that reuses `emit_peel_expr`'s carried-load hook).
Reverted because the classification has a hole and the fallback was wrong:

1. **Kernel/reduce misclassification**: `plan_resident_kernel` treats any
   single inner while as "the kernel" — but the escape check (a load-only
   min/max loop) ALSO plans (`plan_vector_loop` accepts the new min/max
   shape), comes back with `resident` undefined (no stores → no carried
   buffers), and the region then misfiles the J-LOOP as the reduce
   candidate. Fix design: classify the inner loop by its SHAPE — the
   kernel's inner loop must contain a STORE of a carried buffer; the
   reduce's must be store-free with all loads carried — before
   registering either.
2. **The fallback was unsound, not merely slow**: with the region
   declined, the kernel ran the memory-based peel and the escape read
   memory — that pairing is correct — but the escape's own min/max VECTOR
   reduction (which plans fine standalone) and the kernel's peel interleave
   with the region-less bracket promotions in ways the current discipline
   does not model (the all-255 receipt). The region must be all-or-nothing
   per enclosing loop, and the enclosing loop's `int_ext` gate must fire
   from the clobber set BEFORE the body builds (the
   `collect_vector_scratch_loops` mechanism, which landed and works).
3. **Build-order coupling**: `collect_vector_scratch_loops` and
   `has_resident_kernel` must run on the SAME NIR tree the emitter walks
   (`plan_nir`, not `nir.body` — the emission cursor may replace the body
   list). The landed `int_ext` gate works because both sides agree; the
   region's inner-loop pending stash keyed on AST-node identity also
   agreed in traces, but the classification hole (item 1) masked the
   verification.

Recovery path: reimplement `plan_resident_region` with shape-first
classification (store-carrying inner loop = kernel; load-only min/max =
reduce), keep the comparison-only exactness gate for the reduce, reserve
x11/x12/x13/x15 (+x14, the second-group index) with sentinel plan
allocations when a resident kernel exists (`exclude_ext_pool` — landed and
working), and gate every enclosing loop's `int_ext` off the published
clobber set (landed and working). Expected: ~5-8% mandelbrot (the per-block
24-op sync), on top of the landed −32/−33%.

**Update (2026-11-23, round 2)**: the region was re-implemented with
shape-first classification and reached a _working, correct, green_ state —
the region fires at the block loop, the kernel rides v16-v27, and the
escape check emits as a straight-line register-fed min/max reduce. The
classification fix that made it work: `plan_resident_kernel` refuses
store-free inner loops (a store-free loop is a reduce, never a kernel), and
the region classifies every child while by shape before registering (an
enclosing loop hosting the kernel span classifies as the kernel span even
though its body contains another while). Two encode fixes also landed
en route: element extraction is `mov dN, vM.d[1]` (fmov has no vector
element form) and `fminnm`/`fmaxnm` joined the IR contract.

**Result: perf-neutral (+4.8% @ n=1000, −2.4% @ n=2000, interleaved) —
reverted.** The region emits its sync at the region boundary, but an inner
region ALSO fires at the j-loop (both loops classify as regions), so the
per-block sync remains — the nested double-sync eats the escape
vectorization win. The remaining work is region-composition discipline:
`in_resident_region` must suppress the inner region entirely (the gate
exists but the inner kernel/reduce wrapping still fires through the
pending-stash path), and the outer region's sync must then be the only one.
With that, the expected win is the escape vectorization (~~+10%) plus the
per-group sync hoist (~~+5%). The scaffolding (region/reduce planners, the
comparison-only exactness gate, the clobber set, the sentinels, the .cap
discharge) is correct and green — recovery is straightforward from this
note plus the round-1 analysis below.

## Early-exit coalesce: deferred shapes

`x ?? return` / `r !! return` (also `break`/`continue`) is a post-parse
lowering (`src/parse/utils/lower_early_exits.ts`): a binding's whole
initializer, or an exit hoisted ahead of its statement (assignments,
arguments, operands). Not done:

- **Exits after an earlier call in the same statement.** `g(h(), f() ??
return)` is refused: hoisting would run `f()` before `h()`. Lowering it
  would mean hoisting every earlier operand into its own temp, in order.
  Conditional positions (`a && (f() ?? return)`, `?.`) and loop headers
  are refused for the same reason.
- **`else return` on an `if`.** Not added: the `if` guard already narrows
  the code after it (`if v == null { return }`), so it would be a second
  spelling for the same thing.

## Package dependencies — remaining wiring

Package dependencies (`package.jsonc` `dependencies`, `nomen install`/`update`,
`src/packages.ts`, `cli/src/install.ts`) work in the CLI and compiler. Still to do:

- **allmark's migration is not pushed yet.** allmark's Nomen port now builds
  and passes all 1980 tests on the current compiler, merged into `main` of the
  local `~/Source/allmark` checkout (commit `bbbd054`) but not pushed. Until it
  is, a dependency on `https://github.com/andrewjk/allmark` (folder `nomen`)
  fetches the old, non-compiling code from GitHub.

## Implicit copies that remain

Owning an element read of a `mv` struct (`Array`, `List`, `Map.get_or_panic`)
and passing a named `mv enum` to a `mv` parameter now require `.copy()` (or
`mv` / `ref`). What still copies silently:

- **`Map.get(k)` and `List.at_or(i, d)`** hand back an owning copy (no slot
  borrow exists for a zero-on-miss or defaulted read), so they stay exempt.
- **A for-of over a `List` whose body declares a nested function** keeps an
  owning per-iteration copy of each `mv` element, since a lambda could capture
  the borrow past its iteration (`is_loop_iterator` is exempt from the
  element-read error).

## A standard `Error` trait

Error enums already take methods and traits like any enum (SPEC, "Error
Enums"), but nothing says how an error describes itself, so generic code
can't report an arbitrary error. A standard `Error` trait — a `message()`
(or `describe()`) returning a human-readable string, perhaps defaulting to the
derived `to_string()` — would let:

- an uncaught failure from `main` (`pub func main = (out ! E)`, or `!!`
  aborting) print the error's message instead of only its case name;
- `!!` include the message in its panic text;
- library code (logging, `Process` helpers, test assertions) accept `E: Error`
  and format any error.

Open questions: whether every `error` conforms automatically (with a derived
default) or opts in; the method name (`message` vs `describe`, and how it
relates to `Stringable.to_string`); whether it carries a cause chain
(`source()` in Rust's terms); and whether `HttpError`, `FileError` etc. in
`core/` should adopt it in the same change.

## HttpServer: TLS and protocol gaps

Server-side HTTPS (`HttpServer.listen_tls`, core/System/Stream/Tls.nm) works
on macOS through Network.framework's listener (TLS 1.2 and 1.3) and elsewhere
through dlopen'd OpenSSL over the accepted socket. Still open:

- **The OpenSSL server path has only run on macOS** (`--platform linux` with
  Homebrew's libssl, as the client path did), not on a real Linux machine.

## tcp_scale segfaults about 1 run in 100 (C backend)

`test/tcp.test.ts` "many concurrent fiber connections echo on few workers"
(test/out/c/tcp_scale) segfaulted once in a full-suite run. Rerunning the
binary crashes roughly 1 in 30–150 runs, and a build from 758085c0 (before the
netpoller deadlines) crashes at the same rate, so it predates them. It doesn't
reproduce under lldb (timing), and macOS wrote no crash report for it. 64
client fibers and 64 handler fibers on few workers; suspect a fiber/netpoller
wake race.

## Found porting distilled to Nomen (~/Source/distilled-nomen)

Issues hit while writing the distilled-nomen runtime (`src/Distilled/` there) with the
compiler at `c483da18`. Each workaround in that repo points back here. aarch64 unless
noted.

### Namespaces, packages and tests

- **Test compile time** (partly fixed: the distilled suite went from 1,053 s to 253 s).
  Each test file still recompiles the whole library, now in parallel on worker threads.
  What remains per file is the always-on asm passes (`step`, ~23 s on the largest
  smoke test), clang, and running the binary. Caching the checked library between
  files, or compiling all test files into one binary, would cut the rest.

## Loop bodies see first-iteration facts

`check_while_loop_node` / `check_for_loop_node` check the body once, in a
cloned status, starting from the pre-loop facts. A `var` the body assigns
therefore still carries its pre-loop value inside the body: in
`var count = 0; while m > 0 { chars.set(count, x); count += 1 }` the `set`
"proves" `count < chars.length` from `count == 0`, though later iterations
exceed it. After the loop the facts are now forgotten
(`forget_loop_assigned_bounds`, keeping the bound a one-way `+= k` / `-= k`
mover preserves), but calling that before the body as well turned 12 System
proofs (BigInt, Format) into errors and would reject common user loops, so
it needs a real design: widening the assigned vars at loop entry, plus a
story for the counters those library loops rely on (an explicit guard, or
induction over the loop condition).

Also lost with the post-loop forgetting: the exact exit value of a unit
counter. `while j < 3; j += 1 { … }` leaves `j == 3`, but the prover now
only knows `j >= 3`, so `ps.at(j)` on a `P[4]` after the loop needs an
explicit `if j < 4` guard (see test/array_2.test.ts). Deriving
`j <= max(start, N)` when the step is the only `+= 1` assignment would
restore it.

## JSON encodes floats with six fixed decimals

`json_append_float` (core/System/Text/Json.nm) writes every float as
`whole.ffffff` with integer math, so `1e-9` encodes as `0.000000` and
`0.1 + 0.2` loses digits; it also has no exponent form for large values.
`float.to_string` now gives the shortest round-trip text, which is what a
JSON number wants (inf/NaN still need a decision: JSON has no spelling for
them). The serializer kept its fixed format because its hot path avoids
snprintf, so switching it is a speed trade-off to measure.

## aarch64: write-only emitter temp slots stay in hot loops

Emitter temporaries such as the `i + 1` index of `perm.at(i + 1)` are stored
to frame slots every iteration and never read back (fannkuch's flip loop:
`str x0, [x29, #744]` inside `L.while_33`). `asm_fp_dce.ts` already prices
frame slots but deletes only FP-source stores, and it gives up on any
function that keeps an `add xD, x29, #k` address live (every array local
does). A text-level experiment that deleted GPR stores to slots no
`[x29, #k]` load names — even restricted to functions with no frame address
at all — changed the output of every bench tried, so these slots are read
through paths a line scan cannot see; where it did apply, the instruction
gain was small (pidigits −1.4%, most benches flat). A sound version needs
object bounds from the emitter (`allocate_stack_space` knows each
allocation's offset and size, so a derived pointer could only reach its own
object) plus the FP-DCE liveness extended to GPR stores.

## aarch64: x19–x22 as extra homes for hot slots — measured, no gain

Prototype (bench `.s` post-pass): in a function where every x19–x22
mention sits inside a balanced `stp/str … [sp, #-16]!` … `ldp/ldr …
[sp], #16` wrapper (the emitter's scratch protocol, which preserves the
register), move up to four loop-touched 64-bit `[x29, #k]` slots into the
free registers, saving each register into its now-unused slot after
`mov x29, sp` and restoring it before the epilogue. Outputs matched on 11
benches, but instruction counts were flat (within ±1%): the hot kernels
use x19–x22 unwrapped (method `self`, argument pointers, struct params), so
the functions that qualify are the cold ones. A real gain needs the
emitter's ABI/scratch use of x19–x22 moved elsewhere first.

## Nullable-element slots carry a vtable word

An `int?[]` slot is the wrapper struct, so it carries every struct's leading
`_vt` word (24 bytes for `int?`, 16 for `bool?`). A layout flag for
compiler-generated structs that never dispatch through a vtable would cut the
slot to `{ value, value_has }`; the aarch64 field-offset walk and the C
`build_struct_body` both assume the word today.

## mandelbrot: aarch64 kernel is 1.2x C in cycles, cause not found

`mbrot8` on aarch64 runs about 2.3x the instructions of the C build and about
1.2x the cycles (all samples land in `mbrot8`). Three hand experiments on the
generated assembly each left cycles unchanged within noise, so none of these is
the cause:

- removing the 12 vector register moves per kernel iteration (temps computed
  straight into the carried registers; instructions -8%);
- hoisting the 12 `ldr q16..q27` state reloads out of the block loop;
- stripping the per-iteration pointer pins, the `mov/asr/bic` bound math and the
  never-taken counted-loop and scalar-tail checks.

Next step is an instruction-level profile of `mbrot8` (the zero-init loops, the
min-reduction escape check and the scalar `accu` loop are the unexamined parts),
not more guessing. Also seen while here: `drop_dead_labels` in the middle of the
pipeline removes nothing, because it only matches `L`-prefixed labels and the
prefix is added at the end; making it match the internal names was neutral on
most benches and cost fannkuch about 3%, so it was left alone.

## Per-instruction profiles: xctrace works where `sample` and lldb don't

`sample` collapses offsets within a function, and an lldb interrupt loop is too
slow. `xcrun xctrace record --template 'Time Profiler' --time-limit 6s --launch -- <bin> <args>`
then `xctrace export --xpath '/trace-toc/run[@number="1"]/data/table[@schema="time-profile"]'`
gives one row per sample with frame addresses; subtracting the load slide (a
page multiple that puts a named frame inside its `nm` symbol) gives offsets to
line up with `otool -tv`. Samples pile on the instruction waiting to retire, so
a hot spot right after a load or at a loop's first instruction usually means a
slow dependency chain or a mispredicted exit, not that instruction.

## Packed structs and odd-width integers

Nomen's integers stop at the 8/16/32/64-bit sizes, and `bitset` only covers
flags, so tagged pointers, NaN boxing and other compact layouts mean hand-
written shifts and masks over a `uint64`. Zig's packed structs with
arbitrary-width integers (`u3`, `u61`) express these directly; the Rust
equivalent needs bitfield crates, and zackoverflow's "Zig vs Rust in 2026"
names this as a Zig advantage (an Objective-C tagged NSNumber pointer read
cleanly as a packed struct, but took raw shifts and masks in Rust).

A possible shape:

```
packed struct Tagged {
    var uint3 tag
    var uint61 payload
}
```

lowering to a single backing integer (here `uint64`) with field reads and
writes compiled to shift/mask sequences on both backends, and `as` casts to
and from the backing integer for interop. Open questions: whether odd-width
integers exist outside packed structs (arithmetic, overflow rules, literal
coercion), field ordering (LSB-first like Zig), the backing type's maximum
width, how `META.size_of`/`offset_of` report bit fields, and whether
`#for` reflection exposes bit offsets. Needs parser, checker, both backends,
the JS backend, tree-sitter grammar and SPEC coverage.

## Loops as values: `break` with a value and a loop `else`

`break` carries no value and `for`/`while` have no `else`, so "find the first
match" needs a nullable variable plus a flag or an early `return` — the shape
where "forgot to set it" and off-by-one bugs live. Zig lets a loop yield a
value through `break` and gives it an `else` arm that runs when the loop ends
without breaking (matklad, "Zig's Lovely Syntax"). It fits Nomen's existing
`->`/`let` branch values:

```
const hit = for b of boxes {
    if b.contains(p) {
        break b
    }
} else -> null
```

Open questions: the loop's value type is the join of every `break` value and
the `else` arm (a `null` arm makes it nullable); whether a value loop without
an `else` is an error (like a `switch` expression without `case _`); whether
`while` gets the same form; how a moved (`mv`) break value is owned and
destroyed on the paths that don't take it. Needs checker, both backends, the
JS backend, tree-sitter grammar and SPEC coverage. Pairs with labeled breaks
(next section), which could carry a value too.

## Labeled `break` / `continue`

There's no way to leave or continue an outer loop from an inner one, so nested
loops need a flag or a helper function. Zig spells it `break :outer` on a
labeled loop. A possible Nomen shape (syntax not settled):

```
outer: for row of grid {
    for cell of row {
        if cell == target {
            break outer
        }
    }
}
```

Auto-free already cleans up intermediate scopes on `break`/`continue`; a
labeled jump must run the destroys of every scope it leaves, not just the
innermost loop's. Small on its own; if loop values (previous section) land,
`break outer value` should work too.

## Trait bounds on generic function type parameters

Only struct type parameters may carry trait bounds (docs/GENERICS.md); a
generic function's `T` is unconstrained, so a misfit surfaces inside the
body, with only an "instantiated with" note pointing at the call. Allowing `func describe_all<T: Stringable> = ...`
would check conformance at the call ("Cat does not conform to Stringable",
at the call site) and check the body against the trait's methods once,
independent of any instantiation. Reuses the struct-parameter bound check;
open questions are `+`-joined multiple bounds (as on structs), bounds on
`type T` parameters, and whether the body may still call methods outside the
bound (strict, like Rust, is the point). Needs parser, checker, SPEC and
tree-sitter coverage.

## `Map.add` could be marked `inline`

Explicit `inline` on `Map.add` used to segfault knucleotide on aarch64 (a
moved `int` key spliced as an address). It no longer does: the hit path
splices into `count_all` (only `add_insert` stays a call) and the output
matches C. C inlines it already, at about half aarch64's instructions per
window; whether `pub inline func add` pays off on aarch64 needs a timing run
on a large input (bench/knucleotide_input.txt runs in ~10 ms).

## Generic methods on System structs don't link in split builds

A generic method on a non-generic System struct (`func add<T> = (self,
Channel<T> ch, out int)` on `ChannelSet`) specializes onto the library
struct (`ChannelSet_add_int`, check_function_call_node.ts's generic-method
specializer), but struct methods follow their struct's TU classification
(`is_system_definition`): the precompiled `system.o` can't hold a
per-program specialization and the user TU skips the System struct, so the
aarch64 link fails with an undefined `ChannelSet_add_int`. That is why the
API is `ch.add_to(set)` (a method on the generic `Channel<T>`) rather than
`set.add(ch)`. Fix direction: emit a System struct's specialized generic
methods (and only those) into the user TU on both backends.

## errno read across a park on Linux release builds

Recorded 2026-12-08; fixed 2026-12-09 without a Linux machine to run it on.
glibc's `__errno_location` is `const`, so clang could reuse errno's address
across a park. The C netpoller runtime (`build_spawn_node.ts`) now redefines
`errno` on Linux to go through a noinline helper whose result an empty
volatile asm hides, and `test/coroutines.test.ts` checks the redirect lands
ahead of the library code. Still to do: build a release binary on Linux, read
its disassembly for a Tcp send loop, and confirm `__nomen_errno_location` is
called after each park.

## Share non-empty string literals too

Recorded 2026-12-08. An owned empty string now points at a shared,
never-freed buffer (`nomen_empty_buf`, see `C_EMPTY_STRING_RUNTIME` in
`src/build.ts`), which removed about a quarter of the allocations in the
allmark benchmark. Short literals stored into owning slots (`node.type =
"text"`) still copy: `nomen_str_dup(nomen_str_lit(...))` on C, `emit_strdup`
on aarch64. Sharing those means not copying a literal until it is written,
which needs an owns-buffer bit per string (a flag or a tagged pointer) and is
a change to the string ABI on both backends.

## Cancellation-loop warning: misses

The warning (src/check/utils/cancel_loops.ts) finds task code by function
name. It misses `for` loops over huge ranges, recursion, blocking foreign/raw
calls, and counted `while cond; update` loops. A check bound to a named
variable counts even if the variable is never inspected. Short `while k < m`
loops stay flagged on purpose: each pass can take arbitrarily long.

## Cancel watchdog aborts the program, not the task

A cancelled task that never checks is caught by the cancel watchdog after
`NOMEN_CANCEL_GRACE_MS`, which stops the whole program. Stopping just the
stuck task isn't possible with cooperative cancellation; the open question is
whether a per-task kill (threads only) is worth having.

## Cancellation gaps on smaller paths

- JS backend: nothing is ever cancelled; `Task.check_cancelled()` and
  `Task.sleep_ms()` always succeed.
- A cancelled thread waiter polls and can take up to 20ms to notice.

## In-place push assumes the bumped field is `length`

The in-place `push` lowering follows the receiver's `Appendable<T>`
conformance and `push`'s declared `out: self.length += 1`, but both backends
still bump a field named `length` (at a fixed offset in the mono layout)
after building into `append_slot_ptr`'s slot. The field could be read from
the declared effect instead. Low value while `Appendable` is `internal` to
System and only `List`/`StableList` conform.

The GUI dynamic-tree dispatch (`list_forward_loop` in
`src/check/utils/handlers.ts`) has the same assumption: it accepts any
`Indexable` + `SlotBorrowable` field, but its generated `while` loop bounds
the index with a field named `length`. A generated `for ref row of
self.rows` would drop that and also take `LinkedList`/`Tree`/`Graph` fields,
but the dispatch bodies are built after `for` loops are desugared: a
synthetic `ForLoopNode` there is lowered as an empty array loop (tried and
reverted). It would need the desugared form built directly, or the
dispatch bodies built before the for-loop pass.

## `Channel`'s element rule is keyed on its name

`monomorphize` (`check_function_call_node.ts`) runs
`reject_unsupported_channel_element` when the generic is the library
`Channel`. The rule (no classes but `Box`, `mv` enums need deep-copyable
payloads, no bare arrays/nullables) comes from how `Channel` stores values:
it copies them into its nodes as bytes. It isn't `Sendable` (a `Sendable`
class is still rejected), so no existing trait states it. A declared bound
(`Channel<T: ChannelElement>` with a compiler-derived marker trait, the way
`Sendable` auto-derives) would replace the name check.

## Terminal stack: remaining gaps

- `Console.resized()` polls TIOCGWINSZ; there is no SIGWINCH notification.
- System::Term on JS works on UTF-16 code units (see the JS strings entry):
  only ASCII is tested there, and ptys are unsupported under Node.
- Canvas and TerminalView have iOS stubs only.
- Canvas keyboard input has no IME / dead-key composition (no
  NSTextInputClient): keys arrive as AppKit's `characters`.
- TerminalView has no reflow on resize, and finds URLs only in the text it
  shows (OSC 8 hyperlinks aren't kept, and a URL that wraps onto the next
  row is cut at the row's end). Mouse reporting covers presses, drags and the wheel; mode 1003's
  motion without a button isn't sent (Canvas has no hover events).

## Crypto residuals (after encryption and key derivation landed)

Recorded 2026-12-12, when `ChaCha20Poly1305`, `XChaCha20Poly1305`, `Scrypt`,
`Pbkdf2HmacSha256`, `SecureRandom` and `Console.read_password` went in.

- **Argon2id** (RFC 9106) isn't there; scrypt covers password key derivation.
  It needs BLAKE2b (64-bit words, as `Sha512` already has).
- **AES-256-GCM** isn't there either; ChaCha20-Poly1305 is the AEAD.
- **Linux untested at run time.** `SecureRandom` uses `getentropy` and
  `read_password` uses termios; both build for `--platform linux`, but only
  macOS has run them.
- **Salsa20/8 on aarch64 is about 2x the C backend** (scrypt at 16 MiB: 185 ms
  vs 95 ms release). The core keeps 16 `uint32` locals that don't all get
  registers, and `.at`/`.set` on `List<uint32>` inside guarded copy loops
  dominate the rest. 64 MiB is about 0.75 s, so it's fine for now; an
  aarch64 `#raw` arm for `sc_salsa20_8` would close it.
- **`inline` made `sc_rotl` slower** (284 ms vs 113 ms for 512k Salsa calls),
  and the calls stayed: the inline splice doesn't seem to apply to a small
  pure `uint32` helper.
- **Bounds facts don't follow a hoisted check into a loop**:
  `if base + words > v.length { return }` before `for k of 0 .. words` does
  not prove `v.set(base + k, …)`, so the scrypt copy loops keep a per-word
  guard.

## `Init.args` holds at most 16 arguments

`Init.args` is a `string[16]`, so a program can't see its 17th argument.
bench2/'s levenshtein reads upstream's 88 words from a file for that reason.
Turning `args` into an `Array<string>` would break every `init.args.at(1)`
(about 40 programs under bench/ alone): the index is provable against the
fixed length 16, but not against a run-time length. The additive fix is a
second field (`argv: Array<string>`, all `argc` entries), which needs the
startup code on both backends (`build_c/build_function_node.ts` and
`build_aarch64/build_function_node.ts`, the `is_main_with_init` paths) to
allocate and fill it.

## Perf ideas investigated but not landed

- Inlining Map.add's hit path on aarch64 (knucleotide) made it ~25% slower
  with the current inline-splice codegen.
- nbody: inlining the single-call-site `advance` and scalar-replacing the
  local `Body[5]` found no small sound piece with a real gain.
- Finding 52 (nsieve's Buffer cap/data reloaded every iteration) is fixed on
  aarch64. The C backend never had it: clang inlines `alloc`, scalarizes the
  Buffer and hoists both fields. On aarch64 the early loop-promotion round
  saw the inlined accessors' `add x0, x29, #8` + `ldr x0, [x0, #16]`
  receiver derivations, which it refuses for frame bases; only the later
  address fold turned them into plain `[x29, #24]`/`[x29, #16]` reads. A late
  read-only round (`promote_loop_slots_late_lines`, before loop rotation)
  now hoists them, gated on every in-loop store going through a pointer
  loaded from a slot that never holds a frame address. nsieve 12: -16%
  instructions, about -3% cycles (the strided byte stores dominate). Left:
  the loop still rebuilds `mov x2, #1` every iteration (the
  loop-invariant-constants item below).
- The regex shift-and skip prefilter (rx_sa_prefilter in Regex.nm) landed for
  rare sets only (weight 7: uppercase, digits, punctuation, no lowercase).
  Scanning for a byte as common as one DNA base (`a[NSt]|BY` -> {a, B}, about
  25% of regex-redux's input) lost 3% instructions and up to 10% cycles on
  both backends, and scanning on every pattern (the plain first-byte set,
  {a, t} for the variant counts) lost 20% instructions and 50% cycles: the
  scan/step switching mispredicts. A two-byte or rarest-byte filter can't
  help the nine DNA counts either, since every byte there is equally common;
  their remaining cost is the automaton step itself (17 aarch64
  instructions a byte against about 9 hand-written), which is the next lever.
- Moving the shift-and loop's match/alive bookkeeping into helper functions
  (rx_sa_take / rx_sa_alive) cut the C build's regex-redux counts by 13%
  instructions but cost aarch64 8%: a call anywhere in a loop makes the
  allocator spill the loop's invariants (starts, finals) to the frame. The
  plain loop keeps them inline for that reason.

## aarch64 keeps loop-invariant constants inside loops with calls

lru's main loop rebuilds `movz/movk x0, #1103515245` and `mov x2, #12345`
on every iteration (clang hoists both into callee-saved registers), and its
counter `i` and the `n0`/`n1` temporaries round-trip through stack slots.
asm_loop_promote only handles call-free cycles; a loop with calls needs a
callee-saved register the function doesn't use (and the prologue/epilogue
to save it). About 6 instructions per lru iteration, more in other loops.

Tried (branch `worktree-agent-a400ac1cba4be2875`, commit d6afed07, not
landed): a pass hoisting the constants into unused callee-saved registers,
pushing them in the prologue (padded to 64 bytes) when no saved one is free.
lru: -2.1% instructions but cycles flat within noise (about -0.4% median),
other benchmarks at most -1.7% instructions, so the frame rewriting wasn't
worth its risk. The bigger cost is the stack slots: main passes `&lru` to
its calls, so at the assembly level nothing bounds that object and `i`,
`n`, `n0`, `n1` can't be proved distinct from its fields. Promoting them
needs the emitter (it knows the locals are separate); treating the update
clause as a write in `promote_loop_locals` promoted `i` for another -1%
on lru but cost edigits 0.17% (it took asm_inline_rebind's spare register).

## aarch64 compile times are still above 0.17.4

bench/compile_nomen.ts, median of 3, against nomen-lang@0.17.4 on the same
machine (ms, total / check / build; the machine was busy, so ±50 ms):

| program          | backend | 0.17.4            | now               |
| ---------------- | ------- | ----------------- | ----------------- |
| pidigits         | aarch64 | 1776 / 297 / 1134 | 2147 / 361 / 1449 |
| pidigits         | C       | 908 / 267 / 138   | 947 / 384 / 177   |
| json-serde-typed | aarch64 | 2242 / 387 / 1452 | 2706 / 465 / 1954 |
| json-serde-typed | C       | 1438 / 361 / 230  | 1509 / 528 / 309  |
| regex-redux      | aarch64 | 2349 / 458 / 1472 | 2940 / 594 / 2015 |
| regex-redux      | C       | 1559 / 457 / 211  | 1306 / 537 / 245  |
| helloworld       | aarch64 | 552 / 147 / 167   | 440 / 180 / 163   |
| helloworld       | C       | 494 / 140 / 68    | 353 / 178 / 86    |

Done since 0.17.4: clang no longer sees library functions `main` can't
reach (build_c/prune_c_functions.ts); the literal-realloc path is out of
line; the CLI keeps the System library's file scans between runs
(src/lib.ts, about 0.1 s per compile); the aarch64 companion no longer
carries the concurrency runtime unless the program uses it; the asm prune
drops unused trait tables and constant arrays; and the CLI, `nomen test`
and the bench runner skip checking and building the library functions
nothing live names (check/utils/dead_library.ts, compile_program.ts:
20–90 ms per compile, least on regex-redux, which uses most of the
library).

Left:

- Checking is still 40–170 ms slower. The dead-body skip is by name, so
  shared method names keep a lot alive: any `append` keeps
  `StringBuilder.append(float)`, which keeps `float` and its formatter. A
  skip keyed on receiver types would need the checker's types, so it
  would have to run during checking rather than before it.
- The aarch64 build is 300–550 ms slower: about 15 passes added since
  0.17.4 (10–30 ms each), and live code is about 20% larger (regex-redux
  14.9k → 18.2k `.s` lines). The largest costs are still dead float
  values, dead cycle moves and copy coalescing at about 0.1 s each; each
  pass re-parses the lines, so one shared parsed form is the bigger lever.
- The C prune itself costs about 30 ms per build.

## Leftovers from checking generic struct methods per instantiation

`monomorphize` now checks every mono method clone (`check_mono_method`).
Two things were left:

- The backends still carry fallbacks for mono bodies that were never
  checked (comments saying "never re-checked" in
  `build_c/build_function_call_node.ts`, `build_c/build_declaration_node.ts`,
  `build_aarch64/build_declaration_node.ts`,
  `build_aarch64/utils/scan_inline_candidates.ts`,
  `build_aarch64/utils/auto_destroy.ts`, and the `#for` hook in
  `check/utils/comptime.ts`). They should now be dead; remove each one
  with a test run on both backends.
- A System library template's clone is checked but its diagnostics are
  dropped (`errors: struct.is_library ? [] : …`). Under an owning `T`
  (`BigInt`, `HttpHeader`, tuples of strings) the check rejects spellings in
  `List.nm`/`Array.nm`/`Buffer.nm`/`StableList.nm` (`dst.push(v)` without
  `mv`, `return fallback` from a `ref out T`, `self.at(i)` read as a copy)
  and `Map.get`'s `return 0` for a string `TV`. Fix the spellings (or the
  checker rules for `ref out` returns) and then report library errors too.

## Flaky: https loopback failure test leaks under load

`test/http.test.ts > Https > https on a refused port, and a plain-text server,
fail with connect and tls` reported `LEAK: 1 allocation(s)` once in a cold
full run at a load average near 100 (2026-12-15), and passes alone. The
program races a TLS handshake against a coroutine serving plain text on a
fixed port (18094); some interleaving of the failed handshake leaks one
allocation. Likely a real leak on a timing-dependent TLS error path in
System/Stream/Http.nm, not a test-harness problem.

## aarch64 perf: what's left on nbody and mandelbrot

Measured 2026-12-16 (Mcycles, aarch64 / C / Rust): nbody 5M 536 / 433 / 420,
mandelbrot 4000 686 / 655 / 594. Cheap fixes are used up; the rest needs:

- **Inlining a big leaf with array/`ref` params into its only call site.**
  C inlines nbody's `advance` (and mandelbrot's `mbrot8`) into `main`'s
  loop; with `__attribute__((noinline))` C's nbody goes 433 → 496, so this
  is most of the gap. Our inliner (`scan_inline_candidates.ts`) rejects
  array params and bodies over 15 statements, and an explicit `inline` on
  a free function taking `ref Body[5]` is ignored (the call stays a `bl`).
  The win also needs the body state kept in registers across steps, not
  just the call removed: C's inlined nbody step does 18 loads and 10 stores
  against our 43 and 29, and pairs the sqrt/div into `.2d` ops across the
  unrolled pairs.
- Mandelbrot after precomputing `cr` like the references (2026-12-16):
  aarch64 672, C 607, Rust 594. C with `mbrot8` out of line was 692 (vs our
  680 then), so aarch64's remaining gap is the same inlining.
- **Liveness-based renaming of callee-saved registers in leaves.**
  `mbrot8` saves x19–x28 and d8–d15 on every call (once per 8 pixels) but
  calls nothing. No caller-saved register is unused across the whole
  function, so a textual rename can't free them; it needs interference
  (live ranges) per register. Removing five saves from nbody's `advance`
  measured 0%, so expect 1–2% at most.
- **Reloads inside nbody's `advance` (fixed).** Swapping C's compiled
  out-of-line `advance` into our binary (with `fmov d0, x1` for dt) runs
  about 7% faster than ours (min over noisy runs: 546 vs 586), with the
  same instruction counts. It was not instruction order (a critical-path
  list schedule gained nothing) but eight store-then-reload round trips of
  body velocities; asm_spill_forward.ts now forwards them through spare
  registers (about 8%, now level with C's out-of-line body).
- Tried without gain: hoisting loops' 100000 bound out of the loop, pairing
  nbody's sqrt/div into `.2d` ops by hand (one pair: 536 → 535), a
  single-writeback prologue for fibonacci, `-mcpu=native` for the C build.

## aarch64: a float `+=` of array reads spills through the stack

`total += a.at(i) * b.at(i)` on two `Array<float>` params (with `total` in
`d8`) loads each element into `d0` and round-trips the accumulator and the
first product operand through `str …, [sp, #-16]!` / `ldr …, [sp], #16`
every iteration. Not investigated: a likely cause is that the compound
form doesn't reach build_assignment_node's call-free float expression tree
(v16+ temps). Seen in `test/public_buffer_array.test.ts` ("a float Array element
loads straight into a d register"); the same code at 46e0caa93.

## aarch64: mandelbrot's remaining gap to the old resident kernel

The resident kernel (built for mandelbrot's exact shape) was replaced by
general array vectorization plus `asm_vector_forward.ts`; aarch64
mandelbrot is about 13% slower than with it (n=8000, quiet machine: 0.88
vs 0.78 s). The peel now covers the escape check's reduction, and frame
alias facts (`asm_frame_escape.ts`) let the lane state stay in registers
between blocks (16 vector loads and 12 stores per call, down from 32 and 60) — which bought only ~2%: the forwarded loads were cheap L1 hits.

`asm_vector_copies.ts` then removed the register copies forwarding left
behind (95 `mov vD.16b, vS.16b` in the block loop down to 3; about 2%
faster on a quiet machine, ~17% on a loaded one). Not yet investigated:
what of the gap to the resident kernel remains. Candidates in the block
loop are its per-block setup (the frame addresses and the `ci` splat are
rebuilt for every lane loop) and the scalar escape-test bookkeeping.

## js: `int.parse` is stricter than native

`int.parse` documents C `atoll` semantics (leading whitespace and a sign
allowed, parsing stops at the first non-digit, no digits gives 0), and the
C and aarch64 backends do that. The JS backend's lowering panics instead
(`panic: invalid int:   42` for `"  42"`, and for `"-17x"`). Make the JS
lowering of `int.parse` follow the documented rules (seen while moving
`int.parse` to `atoll`, test/number_to_string.test.ts).

## aarch64: inlining a probe loop costs knucleotide 28%

The Map/Set probe loop is hand-copied into `Map.add`, `get`, `get_or`, `has`
and `Set.has`, `get`, `get_or` (the "find_slot's probe, inlined" comments).
Replacing the copies with one `internal inline func probe` (slot on a hit,
`-1 - slot` on a miss) was tried and measured, interleaved best-of-7 user time:

| bench | aarch64 old → new | C old → new |
|---|---|---|
| knucleotide (input ×40) | 0.18s → 0.23s (+28%) | 0.16s → 0.16s |
| lru 1000 20000000 | 1.19s → 1.16s | 0.89s → 0.90s |
| map_remove 200000 40 | 2.14s → 2.11s | 2.08s → 2.10s |

C is unchanged; aarch64 regresses because the spliced callee is worse than the
hand copy in `Map_int_int_add`: a 96-byte frame appears, the hash tag spills to
`[x29, #24]`, x24/x25 get saved, and the early `return i` becomes
`mov x0, x24; b inline_ret` followed by `cmp x0, #0; b.lt` after the loop.
Once the aarch64 inliner splices a one-loop callee with an early return
without the frame and spills (and threads the return value's sign test into
the branch), the copies can collapse into the helper. Until then they stay.

## String and StringBuilder raw bodies: Nomen versions measured slower

Rewriting `String`'s `==`, `<`, `to_string`, `+` and `*`, and
`StringBuilder`'s `append_char`, `append_int` and `take_since`, in Nomen
(over `memcmp`/`memcpy` foreign funcs, with a StringBuilder and an
exact-size `reserve_exact` for the allocating ones) gave the same output and
passed `--audit`, but lost on the release benchmarks (cycles, new vs raw,
load ~10):

| op | C | aarch64 |
|---|---|---|
| `==` | -5% | +20% |
| `<` | -2% | +7% |
| `append_char` | -9% | +10% |
| `to_string` (copy) | +2% | +25% |
| `+` | +8% | +27% |
| `append_int` | +31% | +24% |
| `take_since` | +27% | +30% |
| `*` | +71% | +48% |

So they stay raw. What the aarch64 code showed, for whoever revisits:

- A fat `string` parameter (`other`) is spilled to an 80-byte frame and
  reloaded just to read its length.
- `foreign func memcmp = (…, out int32)`: the narrow result needs a `sxtw`
  in the adapter, which keeps it off the direct-call fast path
  (`register_passthrough_foreign`), so every compare goes through
  `foreign_memcmp`. Folding the extension into the call site would let a
  narrow-result foreign be called directly.
- `+`, `to_string`, `*` and `take_since` pay for a StringBuilder (init,
  `ensure` per append, `to_string`'s capacity check and field resets) that
  the raw bodies don't have. `*` appends `count` times through `append`.
- `append_int` divides once per digit; the raw versions do two digits per
  step (C) or build the digits in registers (aarch64).

The primitives (`String.slice`, `StringBuilder.view_range`,
`StringBuilder.to_string`) are how a pointer and length become a string or
view, and `Console.write`/`unbuffered` need `printf`'s C varargs or the
`stdout` global; those have no Nomen form at all.

## Indexing a `string` array with an unproven index: misleading error

`const a = words[i & 7]` (an `Array<string>` element bound to a local, or
used directly as `words[i] == words[j]`) fails with "Pointer indexing
requires an unsafe context" and "Cannot index Array<string>: only a 'ptr T'
value or an Array can be indexed (in unsafe code)". The index simply isn't
proven in range; `words.at_or_panic(i & 7)` works. The error should say
that (and `words[i] < words[j]` compiles, so the two paths disagree about
when the proof is needed). Seen while writing string benchmarks.

## `sb.append(int expression)` picks the `char` overload

`sb.append(i * 7919 - k * 104729)` and
`sb.append(-9223372036854775807 - 1)` fail with "Type mismatch in param:
int (expected char)": overload resolution of `StringBuilder.append`
(`view string` / `int` / `float` / `char`) chooses `char` for a subtraction
expression. `sb.append(-42)` and `sb.append(n)` resolve to `int`.


## Async values, `Task.race`/`Task.all` and scoped tasks (design agreed)

Agreed 2026-12-15; implemented 2026-12-16 (SPEC: "async value",
"AsyncScoped", "The Task Handle"). Left open: `any` (below), and the
escape check covers assignment, `return`, `detach`, and a method or
function moving a task (or a closure capturing one) into an outer receiver
or `ref` argument that can hold it. Conservative: a function taking a
`ref` container that can hold a task plus an `mv` task is assumed to store
it (its body isn't read). Replaces per-mode nursery options and
library combinators that take unstarted jobs. One construct scopes, times out
and yields; combinators only combine started tasks.

```
const page = async(timeout = 500) {
	let Thread(fetch_from_cache(key)).start()
} !! ""

const page = async(timeout = 500) {
	let Task.race(
		Thread(fetch_from_cache(key)).start(),
		Thread(fetch_from_db(key)).start(),
	)
} !! ""

async(timeout = 500) {
	Thread(fetch_from_cache(key)).start()
}
```

- **`async` as an expression** yields with `let`, under the branch-value rules
  (SPEC, "Branch Values"): every path ends in `let`, `return` or `panic`;
  `return` leaves the enclosing function; all `let`s share one type. The
  expression's type is `T ! Cancelled` (timeout or outer cancellation fails
  it). Without `let` it is the existing statement.
- **`let` of a `Task<T>` waits and yields `T`**; the task's cancellation
  becomes the block's. A plain value (`let compute()`) runs inline and can't
  be interrupted by the timeout.
- **`Task.race(...Task<T>)` returns a `Task<T>`** that finishes with the first
  input and cancels the rest. It never reads a result itself, so a fallible
  `T` (a `Result`) passes through and the waiting `let` gets the flattened
  `U ! E, Cancelled` from the existing `Task` specializer (`task_result.ts`).
  Needs a derived/runtime-completed task (or a coroutine per combinator) and
  the runtime wait, not polling.
- **`Task.all(a, b)` is settled only**: it waits for every input and returns
  `Task<[A, B]>` holding each result, errors included (per-arity overloads; a
  `List` form for one type). No error sets are joined, so it is plain generic
  Nomen. There is no fail-fast combinator: fail-fast is `!` inside the block
  (next rule).
- **Leaving an `async` block early cancels its remaining tasks, then joins
  them.** `return`, `!` and `break` out of the block cancel what is still
  running; falling off the end still waits for every task. Today an early
  exit only joins (a failing `!` waited ~3 s for a 2 s sibling on both
  backends), and the SPEC doesn't say which. Behaviour change.
- **`any` (first success) is deferred** until needed. It needs a
  non-consuming `failed()` on `Task` (finished, not cancelled, result tag 1 —
  the runtime already reads that tag in `__nomen_future_release`), after which
  it's a short loop.
- **Other tasks in the block** are joined when it ends normally; `race`
  cancels only its own losers; the timeout and an early exit cancel everything.
- **`async(mode = race)` is removed** (`Task.race` covers it); `timeout` stays.
- **`AsyncScoped` marker trait** (in `core/`, like `Sendable`; the compiler checks
  the trait, never the name `Task`): `Task<T> : Awaitable, AsyncScoped`; a struct
  with an `AsyncScoped` field is `AsyncScoped`; user types may opt in.
  - An `AsyncScoped` value can't outlive the `async` block it was created in: not
    yielded by `let` (it waits instead), not stored outside the block, not
    moved into a `detach()`ed task, never `Sendable`.
  - `.start()` needs a lexically enclosing `async` block or a named nursery
    (`pool.start(...)`). **`main` is not implicitly async**: top-level code
    writes `async { }` too.
  - Functions may take and return `AsyncScoped` values (`Task.race`); the result is
    tied to the caller's block.
  - `detach()` stays the only unscoped launch (it returns nothing).
  - Breaking: code that starts tasks outside an `async` block (helpers without
    a `Nursery`, top-level `main` spawns) stops compiling. Needs `!Feat:` and a
    `BREAKING:` line. The escape check is the real work; the region checks for
    async-borrowed values are the likely base.

Groundwork already done: generic spawnables, trait and owning variadics and
the related leaks are fixed (`test/generic_function_args.test.ts`); a blocking
`race` works as plain Nomen over `mv ...Spawnable<T>` and `mv List<Coroutine<T>>`.

Generic code can't join a type parameter's error set with another
(`out T ! Cancelled` with `T = int ! FetchError` doesn't compile), which is why
the combinators pass `Task<T>`s through instead of reading results.

Still open alongside: `var t = c.start()` warns
"never changed" although `cancel()`/`result()` take `ref self`; `List` has no
`[]` (use `ref x = list.at(i)`).

## Tuples holding owned values: remaining leaks and gaps

Found 2026-12-16 while adding `Task.all`. Fixed since: an unread task result
of any owning shape (`string ! E`, tuples, structs: the future's
`slot_free`, `build_common/result_slot_free.ts`), a tuple read through `!!`
(both arms own every string field, `build_common/tuple_join_copies.ts`), and
a tuple bound in a `match` arm (tuple payloads now count as owning). Still
open, each one allocation on both backends (`test/task_result_leaks.test.ts`
has the shapes that are clean):

- A tuple local doesn't own strings assigned into it later:
  `var res = [0, ""]` then `res = mv v` (an arm moving its binding out) and
  `return res` leaks the moved-in strings — the return copies a tuple's
  strings, and the local never frees its own. The match no longer frees
  the moved payload (`scrutinee_payload_moved` / `payload_moved_out`), so
  the value is right.
- A `match` yielding a tuple into a binding (`const x = match t.result() {
case .ok(v) -> v ... }`): the yielded payload is moved out, but the
  binding isn't recorded as owning its strings (the C record in
  `build_declaration_node.ts` covers calls, literals and `!!`), and a
  literal arm (`[0, "f"]`) would need copying first, as `!!` does.
- A nested tuple through `!!` (`const [a, b] = both.result() !! [[0, ""],
""]` over `Task.all`): only direct string fields are owned.
- A tuple type written with a generic enum element (`[int, Result<string,
E>]`) or a `T ! E` element (`[int, string ! E]`) doesn't check in plain
  code: the element stays the bare generic `Result`. `Task.all` gets there
  only through substitution. A function can't return `out [A, B] ! E`
  either.

## A channel of tuples drops the sent strings

Seen 2026-12-16 on both backends: `ch.send([1, "one" + 1.to_string()])` on
a `Channel<[int, string]>` frees the tuple temp's string right after the
send (`nomen_free(_param_0._1.ptr)` in the C), while the channel's queue
still holds it; `ch.send(mv p)` of a tuple local corrupts the same way. A
later `receive()` reads freed memory (wrong text), and anything that then
frees the received string double-frees (a destructuring `!!` aborts under
the system allocator; the audit runtime doesn't notice). Not caused by the
`!!` work — the base commit does the same.

## A renamed error type and a task's flattened error set

Seen 2026-12-16 in `test/async_value.test.ts`: in a batched test (each
test's declarations get a `batch_test_N_` label), `Coroutine(fetch(3))`
with `fetch` declared `out int ! FetchError` fails with "Unknown type:
FetchError" and "'!' propagates 'batch_test_0_FetchError' but the enclosing
function expects one of the set's error enums (FetchError, Cancelled)". The
`Task.result()` specializer (`task_result.ts`) builds the flattened
`FetchError, Cancelled` set from the source name rather than the type's
label, so any relabelled error type (`assign_type_label`, e.g. one declared
inside a function) likely hits it too. The test declares `fetch` with both
errors to sidestep it.
