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

## Endgame: compiler magic keyed on marker traits

`#spawn`, `#weak` and Box's representation are keyed on marker traits now
(`Spawnable<T>`, `WeakReferable`, `BoxReferable<T>`), and the reserved marker
set and unknown-`#`-member errors are in place. This section records the
converged design (discussion 2026-10-11) so the next "add a hook" request
lands here instead of growing `#`-members.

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
  design used.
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
`Sendable`, `Viewable`, `StableIndexable`, `WeakReferable`, `BoxReferable`
(memberless markers). The plain nouns in core (`Control`, `App`) are ordinary
UI traits, not markers. Marker
names live in the type namespace (no collision with the runtime `Task`
type) and are reserved in core with the same shadow-proofing `Box` gets at
parse today.

### Still open

- Required trait fields in general: only `BoxReferable` holds a conformer to
  the trait field's exact spelling (`check_box_referable_shape`). Other
  traits' fields are still provided-with-default (inherited, ctor-seeded). A
  general rule ("a conformer that declares a trait field's name must match
  its spelling") is the next step if another marker needs one.
- The JS backend's library mapping still names `Box` along with `List`,
  `Map` and the rest (src/build_js/build_function_call_node.ts).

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

**It can't be written as library code today.** A body may return a slice
only of `self` (check_return_node.ts), though call sites now tie a returned
view to every argument, so that rule could be relaxed. The read returns from the buffer (span arm) or from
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
  > caller's exact length forwards through the call-site check) or a return
  > constraint (`out List<T>: out.length > 0`). That is the spelled fact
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
  effects).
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
- `Channel.receive` does not block: an empty queue reads as closed (it
  returns the error Result), so producer/consumer choreography that relies on blocking changes
  shape. `Mutex.lock`/`unlock` are no-ops and `Atomic` is single-threaded.
- A nursery's `timeout` is a deadline for the code inside the block:
  `Task.current_cancelled()`, `Task.check_cancelled()` and `Task.sleep_ms`
  report cancellation once it passes, and sleeps stop at it. A task that
  never polls still runs to the end.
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

Server-side HTTPS (`HttpServer.listen_tls`, core/System/Net/Tls.nm) works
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

## Headerless wrappers for sub-word nullable scalars (`bool?`, `char?`, `int8?`, …)

`is_headerless` drops the vtable word from non-owning nullable wrappers whose
headerless layout stays multiword (`int?[]` 24→16 bytes). Sub-word wrappers
(`bool?` etc.) would shrink to one word (≤8 bytes), below the aarch64 raw
Buffer/Array bodies' `T_SIZE > 8` value-struct convention; making them
headerless needs a `T_IS_VALUE_STRUCT` split through those generic bodies.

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

## errno read across a park on Linux release builds

Recorded 2026-12-08; fixed 2026-12-09 without a Linux machine to run it on.
glibc's `__errno_location` is `const`, so clang could reuse errno's address
across a park. The C netpoller runtime (`build_spawn_node.ts`) now redefines
`errno` on Linux to go through a noinline helper whose result an empty
volatile asm hides, and `test/coroutines.test.ts` checks the redirect lands
ahead of the library code. Still to do: build a release binary on Linux, read
its disassembly for a Tcp send loop, and confirm `__nomen_errno_location` is
called after each park.

## Cancellation-loop warning: misses

The warning (src/check/utils/cancel_loops.ts) finds task code by function
name. It misses `for` loops over huge ranges, recursion, and blocking foreign/raw
calls (counted `while cond; update` loops are skipped on purpose). Short `while k < m`
loops stay flagged on purpose: each pass can take arbitrarily long.

## Cancel watchdog aborts the program, not the task

A cancelled task that never checks is caught by the cancel watchdog after
`NOMEN_CANCEL_GRACE_MS`, which stops the whole program. Stopping just the
stuck task isn't possible with cooperative cancellation; the open question is
whether a per-task kill (threads only) is worth having.

## Cancellation gaps on smaller paths

- JS backend: only an `async(timeout = N)` deadline cancels (the polls report
  it once it passes, and sleeps stop at it). `Task.cancel()` can't: every task
  has already finished by the time `start()` returns.
- A cancelled thread waiter polls and can take up to 20ms to notice.

## The GUI table dispatch assumes the count field is `length`

The in-place `push` lowering bumps the field `push`'s declared effect names
(`out: self.length += 1`, stamped as `in_place_push_bump_field`). Its
inline fast path for `List`/`StableList` (`fast_slot_layout` in
src/build_aarch64/build_in_place_push.ts) still reads `length` and
`items.cap` directly, but it is keyed on those two library containers'
layouts on purpose.

The GUI dynamic-tree dispatch (`list_forward_loop` in
`src/check/utils/handlers.ts`) still assumes the name: it accepts any
`Indexable` + `SlotBorrowable` field, but its generated `while` loop bounds
the index with a field named `length`. A generated `for ref row of
self.rows` would drop that and also take `LinkedList`/`Tree`/`Graph` fields,
but the dispatch bodies are built after `for` loops are desugared: a
synthetic `ForLoopNode` there is lowered as an empty array loop (tried and
reverted). It would need the desugared form built directly, or the
dispatch bodies built before the for-loop pass.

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

## Leftovers from checking generic struct methods per instantiation

`monomorphize` now checks every mono method clone (`check_mono_method`).
One thing was left:

- The backends still carry fallbacks for mono bodies that were never
  checked (comments saying "never re-checked" in
  `build_c/build_function_call_node.ts`, `build_c/build_declaration_node.ts`,
  `build_aarch64/build_declaration_node.ts`,
  `build_aarch64/utils/scan_inline_candidates.ts`,
  `build_aarch64/utils/auto_destroy.ts`, and the `#for` hook in
  `check/utils/comptime.ts`). They should now be dead; remove each one
  with a test run on both backends.

## Flaky: https loopback failure test leaks under load

`test/http.test.ts > Https > https on a refused port, and a plain-text server,
fail with connect and tls` reported `LEAK: 1 allocation(s)` once in a cold
full run at a load average near 100 (2026-12-15), and passes alone. The
program races a TLS handshake against a coroutine serving plain text on a
fixed port (18094); some interleaving of the failed handshake leaks one
allocation. Likely a real leak on a timing-dependent TLS error path in
System/Net/Http.nm, not a test-harness problem.

Seen again above a load average of 200 (2026-12-23). Likely cause:
`nomen_tls_close` (core/System/Net/Tls.nm) cancels the connection and drops
its own reference, but the state-changed handler holds another until
Network.framework reports `cancelled` on the connection's queue. A program that
exits first never frees the state. The server side already waits
(`nomen_tls_await_last_ref`); the client could do the same before its release,
at the cost of a short wait in `close`.

## C backend: an Array and a List of the same name in sibling scopes

A block that declares `var a = Array.with(0.5, n)` followed by a sibling block
that declares `var a = List<float>()` fails to compile on the C backend, in
0.18.0 as well: every call on the second `a` passes the struct, not its
address (`passing 'struct List_float' to parameter of incompatible type
'struct List_float *'`). aarch64 is right. Something recorded about the first
`a` by name outlives its scope. Seen with two `for` loops in `main`, one after
the other (2026-12-22).

## aarch64: `_main` overwrites x20 without saving it

The argument loop in `build_function_node.ts` starts with `mov x20, x1`, and
`_main`'s prologue doesn't save x20, which the calling convention says it must
(0.18.0 as well). Harmless so far: main's caller only passes its result to
`exit`. A scratch register with a spill around the `strlen` call, or a save in
the prologue, would fix it (2026-12-23).

## Flaky: `TerminalView` "runs a program on a pty" under load

Failed once in a full run (the last line, `got:ok`, was missing, though the exit
status arrived) and passed three times alone. Not reproduced since, and not
fixed: about 19,000 runs of the pty transport on both backends (delays to 8 s,
up to 50 at once), 72 of the GUI program and 240 with the terminal resized as
the program exits lost nothing. Untested ideas: `run_pty` takes any failed
read as the end, so a spurious error would drop the rest; or the kernel
discards the output under extreme load (2026-12-24).

## Debug info residuals (docs/DEBUGGING.md)

- **AArch64 sampling granularity**: locations are exact at statement starts
  (where breakpoints land). Mid-statement — e.g. inside a loop-promotion
  bracket that moves a slot into a register partway through a statement —
  the location can be stale until the next statement. Fixing it means
  sampling at every register-allocation change, not only per statement.
- **AArch64 heap-array parameters** are emitted as `DW_TAG_variable`, not
  `DW_TAG_formal_parameter`: lldb resolves a parameter's dynamic
  `DW_AT_count` only the first time it shows the type, and lists `{}` after
  another frame's array was shown. So they don't appear in `bt`'s argument
  list.
- **AArch64 Mach-O label renaming**: so DWARF ranges fold to constants, the
  debug post-pass renames every defined label that is neither `.globl` nor
  a detected function entry to an `Lnm…` temporary. Detection
  (`find_functions`) takes labels after `.p2align`/`.text` or a symbol
  directive, and labels that are called (`bl`) or taken as code pointers
  (`adr`/`adrp`/`.quad`); across the benchmark corpus it misses none, but a
  routine reached some other way would lose its symbol.
- **AArch64 backend on Linux**: `--arch aarch64 --platform linux` builds
  assemble and link (checked with `zig cc -target aarch64-linux-gnu.2.36`
  over the benchmarks, about 105 library test programs and the whole
  System object), but none has been RUN on Linux yet. Known limits:
  - The atomics are LSE (`swpal`, `ldaddal`), so a binary that uses
    channels or atomics needs an ARMv8.1 CPU (not a Cortex-A53/A72, e.g.
    a Raspberry Pi 4). ARMv8.0 would need `ldxr`/`stxr` loops or
    compiler-rt's outline atomics.
  - `char` is unsigned in Linux AArch64 C and signed on macOS; companion
    C bodies haven't been audited for it.
  - The test harness (`test/system_lib.ts`, `postprocess_macos`) reads
    Mach-O `.globl _name` exports, so the suite's AArch64 half can't run
    on a Linux host.
  - That link check ran before the merge to `main`, on a base 175 commits
    older. It hasn't been repeated over the newer library code (`Signal`,
    `FileLock`, the reworked `Console`), which may hold macOS-only calls or
    constants. `test/asm_elf.test.ts` only assembles five benchmarks, so it
    wouldn't catch one: relink the library test programs and the System
    object with `NOMEN_CC` (docs/AARCH64.md).
- **C column info**: C debug info is line-only (`-gno-column-info`). Clang
  records the column of each C expression, not of the statement, so
  `#line` plus indentation can't carry the Nomen column; it would need the
  C emitter to lay each expression out at its `.nm` column, or a
  post-link rewrite of the line table.
- **JS source maps**: statements and calls are mapped; other expressions
  are not, and there are no `names` (identifiers keep their Nomen names,
  except JS reserved words, which get a `$` prefix).

## `parse_or_null` only where `parse` exists

`int`, `float` and `float64` have it. The other widths (`uint64`, `int32`,
`uint8`, …) have neither form; a `uint64` above the largest `int` can't be parsed
at all.

## `--trace` untested on Linux at run time

Traced programs build and link for `--arch aarch64` and `--arch c` with
`--platform linux` (checked with `zig cc -target aarch64-linux-gnu.2.36`,
debug and release), but have only run on macOS. Still to do: run one on
Linux, including one with coroutines, and check the call counts and the
reports (docs/CLI.md, "Tracing").

## Values that must be finished can't be held in containers

A type with a `final func` and no `#destroy` can be a local, a parameter, or a
field of a struct whose own finishers move it out. It can't yet be a list or
array element, nullable, or captured by a closure: nothing would make the
holder take each value out and finish it. `report_must_end_holder`
(`src/check/utils/must_end.ts`) rejects these; captures are checked in
`src/check/utils/captures.ts`.

Related limit: `mv x.field` (a partial move, `src/check/utils/partial_moves.ts`)
only works in the block that declares `x`, not inside a nested `if` or loop.
Allowing it there needs runtime flags per field, so that `x`'s teardown knows
which fields are left.

## System::IO on Linux has only been cross-compiled

`FileOs` (core/System/IO/FileOs.nm) reads file info with `statx` on Linux and
picks its own flag and errno values there. Its struct offsets and flags were
checked against glibc's and musl's headers for x86_64 and arm64 (`zig cc`), and
programs using all of it link for both with glibc, on the C and AArch64
backends, but none has run on a Linux machine. `test/file_system.test.ts` is the
test to run there.

Linking against musl fails before that: the C runtime's fibers call
`swapcontext`, which musl doesn't have.

## A variadic `...string` parameter takes its arguments over

`func join = (...string parts, out string)` rejects `join(dir, name)` when `dir`
is a parameter or `name` is read again ("cannot transfer ownership out of
parameter", "is read again after the literal"), because the arguments become an
array literal that owns them. The callee only borrows the array, so the call
could borrow too. `Path.join` takes two strings instead because of it.

## A task that writes an ordinary global races

```nomen
var names = List<string>()
func add = (string name) { names.push(name.copy()) }

async {
	Thread(add("a")).start()
	Thread(add("b")).start()    // accepted: both write `names` at once
}
```

A variable lent by `ref` belongs to one task (`task_lends.ts`), but globals aren't
checked. `call_writes` in `callee_effects.ts` already lists the globals a call writes,
so reporting them where a task is made is about 60–80 lines. It needs a decision first,
because it would also reject two correct patterns:

- a plain global guarded by a separate `Mutex` (`mu.lock(); n += 1; mu.unlock()`).
  Writes inside `with(mu)` could be exempt; `lock`/`unlock` pairs need flow analysis.
- one task that writes a global which is read only after the block.

It could start as a warning. It also wouldn't cover the block's own code writing a
global that a task reads. Two `.detach()`ed tasks given the same global by `ref` are the
same hole.

## C backend: calling a function parameter as a statement

`func twice = (func () body) { body() }` passes `nomen check` and runs on aarch64. In C
it fails: "member reference base type 'void' is not a structure or union".

## File-scope initializers that still don't build

`split_computed_globals.ts` and `string_global.ts` cover numbers, bools, strings and
their nullable forms. Left (2026-12-25):

- **A string global set from an `if`, `switch` or `match`.** `var string m = if c -> "a"
  else -> f()` fails in C ("expected expression"), and leaks on aarch64 when the chosen
  arm made a new string. Each arm needs its own store and ownership.
- **Enums, plain or with a payload, and arrays computed from calls**, read outside `main`: they
  have no file-scope storage, so the name is undeclared.
- **`const string m = f()`** calls `f` at every use, on both backends.
- **A `const` of a payload enum or an `mv` struct** fails to link on aarch64.

## Generics can't return a nullable or an array through a func parameter's result

`apply<int, int?>(3, (x) => null)`, for `func apply<T, U> = (T x, func (T x, out U)
f, out U)`, reports "Type mismatch in return: int? (expected _Wrap_int_opt)", and
`int[]` does the same. The lambda's result isn't wrapped as a `T` argument is
(`src/check/utils/generic_arg_wrap.ts`). Inference says so instead of binding one
(`bind_func_arguments`, check_function_call_node.ts) (2026-12).

## Constraint checker: index proofs that are still wrong

Found while making result constraints, inclusive bounds and wrapping sums
sound. Each of these compiles and shouldn't:

- **A literal minus a variable.** `5 - i` is read as `i - 5`:
  `if i >= 5 && i < xs.length { xs.at(5 - i) }` passes, and reads `xs[-1]` for
  `i == 6`. See `c = -c` in `value_facts` (src/check/utils/value_facts.ts); by
  reading, `apply_shifted_bound`, `numeric_interval` and
  `evaluate_numeric_comparison` do the same.
- **A guard on another field.** With `func want = (Pair p: p.a < 10)`,
  `if q.b < 10 { want(q) }` passes, because a variable's shared bound arrays
  don't say which field they are about. Result constraints avoid this by giving
  each field an entry of its own (`field_facts`,
  src/check/check_return_contract.ts).
- **Unchecked indexes in the library.** `Graph.edges_of`, `edge_target` and
  `next_edge`, `Tree.left`, `right` and `parent_of`, and `LinkedList.next_at` and
  `previous_at` take any int, so `Graph<int>().edge_target(77)` compiles and
  reads out of bounds. Their `out` constraints are trusted as library code, but
  hold only for a valid index.

And one that is rejected but is safe: an index kept from a search loop
(`var found = -1`, then `found = i` in the loop, then `return found` with
`out < xs.length`). No fact covers both the start value and the later one;
return from the loop instead.

## Stale values and constraints: cases still accepted

Left over from the fixes in `src/check/utils/callee_effects.ts`,
`global_facts.ts` and `constrained_function.ts` (2026-12-25):

- **System's element traits don't state their bound.** This passes `nomen check`:
  `func f = (Indexable<int> xs, out int) { return xs.at(4000) }`. `List.at` constrains
  its index, but `Indexable.at` and `Enumerable.at` can't, because the trait has no
  length to name. An implementation of a System trait is therefore exempt from
  `stricter_than_trait`. Either the traits need a length, or `at` shouldn't be callable
  through them.
- **A lambda that runs during the call.** Passing a global to a function that changes
  the same global inside a lambda it calls isn't reported (`global_argument_changed`
  ignores lambdas, which usually run later). Nor is a lambda or function value that takes
  a lock the caller holds (`lock_already_held` follows calls by name only).
- **A method of an unknown type.** The walk reads bodies before they are checked. Where it
  can't tell a receiver's type, it assumes any method of that name, so an unrelated
  method that writes a global can drop facts it doesn't need to.
- **Waiting for a thread that wants a held lock.** Inside `with(jobs)`, a call to a helper
  whose `async` block starts and joins a thread that locks `jobs` never returns.
  `lock_already_held` skips calls made in another task, so it doesn't report this.

## A field's constraint isn't checked when a field it names is written

```nomen
struct Range {
	var int lo
	var int hi: hi >= lo
}

var r = Range(1, 5)
r.lo = 10    // accepted: hi is 5
```

Only the written field's own constraint is checked (`assigned_constraint.ts`). Nothing
assumes a field's constraint when the field is read, so this proves no bad index; it
only breaks the promise. SPEC.md says so ("Only the constraint of the field being
written is checked"). Which rule to use is a design choice:

1. **Check every constraint in the struct that names the written field.** No new syntax.
   Moving both fields needs an order in which each step is valid, or a new value:
   `r = Range(a, b)`. Construction would have to record its arguments as facts, or
   `r.hi = 50` right after `Range(1, 5)` needs a guard.
2. **Reject a constraint that names a `var` field.** The smallest change, and nothing in
   the repo breaks, but it gives up the `lo`/`hi` pattern.
3. **Make fields tied by a constraint read-only one at a time**, so only the whole value
   can be replaced. Simple to explain, stricter than 1.
4. **Check at the end of a run of writes to the same struct.** The most convenient, but
   the checker has to track a "broken" state through branches, loops, calls and `ref`.

1 is a compatible start: 4 could relax it later.

## Borrows the checker still loses

Left after tying views to every source (2026-12-25). Each passes `nomen check` and
can read freed memory:

- **Tuples and array literals.** `[line, 1]` and `[doc.slice(0, 1), 1]` forget what
  their `view` parts point into.
- **A replaced box.** `ref q = h.box` stays readable after `h.box = mv Box<T>(…)`.
  `test/field.test.ts` stores `item.spare` while it is borrowed, so rejecting it
  means changing those programs.
- **A field moved out with `swap`.** `const old = mv h.name swap "x"` keeps the bytes
  alive only as long as `old`. A view of `h.name` taken earlier isn't tied to `old`.

`h.label()` returning `self.name` is also invalidated by a store to an unrelated field
of `h` that owns memory: callers read the signature, which doesn't name the field.

## Scanning loops still slower than C

From `nomen-language-index` (`bench.py --work`), against `clang -O3`:

- **aarch64:** `edit` (6x), `max_degree`, `trades`, `luhn`, `words_ascii` and
  the other small-table programs (3–5x). Not looked into since string pairs
  moved to registers (`asm_leaf_param_regs.ts`) and one-instruction
  `if`/`else` became a select (`asm_branch_cinc.ts`). Vectorizing accounts
  for little of it: C built with `-fno-vectorize` is 1.0–1.5x C on these.
- **C:** other methods on a fixed-size array of scalars (`at_or_null`,
  `at_end`), and every checked read of one holding strings or structs, still
  copy the whole array per call (`array_receiver_wrap`).

## C: a `ref` argument doesn't change a later argument in the same expression

`grow(ref n) == show(n - 1)`, where `grow` adds 5 to `n`: the C backend works
`n - 1` out ahead of the whole expression, so `show` gets the value from before
`grow`. aarch64 goes left to right and passes the new one. The checker hoists
the argument into a `_param_N` temp, and the C backend emits every temp of a
statement (or of a `&&`/`||` operand) first (`emit_allocations.ts`). The two
calls also have no fixed order in C.

## Named time zones

`DateTime` has fixed offsets and the machine's local one. There is no `Europe/Paris`:
no way to read a moment in another place's time, or to add days to a local time and
have daylight saving followed. It would take a `TimeZone` type that reads the TZif
files in `/usr/share/zoneinfo` (and something else on Windows and JS, where `Intl`
knows them), and `TimeOs.local_offset` is the function it would stand in for.

## Time on Linux has only been cross-compiled

`TimeOs` (core/System/Time.nm) picks its clock ids by platform and reads `tm_gmtoff`
at byte 40 of `struct tm`. Those, and `struct timespec`, were checked with static
asserts against glibc's and musl's headers for x86_64 and arm64 (`zig cc`), and a
program using them links for both with glibc (C) and for arm64 (AArch64), but none has
run on a Linux machine. `test/time.test.ts` is the test to run there.

## JS backend: time gaps

- `DateTime.now` is only as fine as `Date.now()`, a millisecond.
- Local offsets are whole minutes (`getTimezoneOffset`), so a local time from before
  standard time (New York in 1874 was -04:56:02) is up to a minute off what the native
  backends give.

## A constraint on `self` isn't checked at the call

`Array.first`, `LinkedList.first`, `Tree.first` and `Graph.first` declare
`self: self.length > 0`, but `check_function_call` only checks the constraints of the
arguments, so `LinkedList<int>().first()` compiles and reads an empty buffer. The method
body still relies on it. `Queue` and `PriorityQueue` check at run time instead. Enforcing
it would be a breaking change for calls that aren't guarded (2026-12).

## A method can store a view argument that dies before its struct

This compiles without an error, and AddressSanitizer reports a heap
use-after-free in the C build (2026-12-25, main at ff5d9fb4e; also with
d6fc35643 on claude/pensive-goodall-6e2003). Assigning a view to an outer
variable is rejected, but the same store through a method isn't:

```
struct Keep {
	var view string text
	func put = (ref self, view string v) {
		self.text = v
	}
}

const doc = "name"
var k = Keep(doc.slice(0, 4))
{
	const inner = "inner " + doc
	if inner.length >= 5 {
		k.put(inner.slice(0, 5))
	}
}
Console.write_line(k.text.to_string())   // reads inner's freed bytes
```

Either reject the store in `put`, or check at the call that the source outlives
the receiver. Fix this before structs with view fields can be passed as
arguments: a `ref` one would allow the same store from any function.

## The editor grammar rejects variables named `final` or `checked`

`final` and `checked` are modifiers only before `func`, and the compiler accepts
both as ordinary names (found 2026-12-25). `var final = 1`, then `final = 2`,
compiles and runs, but the tree-sitter grammar gives parse errors for it, because
`tree-sitter/grammar.js` always reads the two words as modifiers. `Deflater.nm`
avoids it by calling its variable `last_bit`.

Let the grammar take them as names unless `func` follows, with a corpus case for
each. Reserving the words in the compiler would also make the two agree, but
breaks programs that use them as names. `inline` isn't affected: the compiler
rejects it as a name too.

## A lambda inside a lambda can't capture a moved value from outside both

A string, owning struct or closure is moved into the lambda that captures it, and
`maybe_record_capture` (`src/check/utils/captures.ts`) only passes copied captures
through the outer lambda ("moving it through the lambda around this one comes
later"). For a string, the single-lambda message about a borrowed parameter also
calls it an "mv-struct" (2026-12).

## Replacing a matched variable while its payload is still bound

This compiles without an error, and the arm then uses freed memory (seen in the
generated C, main at b274eebac; aarch64 not checked):

```
var p = Pick.some(Node())
match p {
	case .some(b) {
		p = Pick.none
		b.grow(1)
	}
	case _ -> Console.write("")
}
```

The assignment destroys `p`'s old payload, which `b` still names: a pointer to it
when the arm changes `b`, a shallow copy when it only reads. The checker should
treat a struct or enum payload binding as a borrow of the matched variable, so
that using `b` after `p` is replaced, moved or passed to a `ref` parameter is an
error, as it is for `ref b = p.field` (2026-12-25).

## Nothing checks that `core/docs/System` matches the source

The pages are generated (`nomen docs --in core`, then `vp check --fix core/docs`)
and were out of date until they were regenerated on 2026-12-25. A test
could regenerate them and compare, or they could be built only for the site and
not be tracked.

## `nomen test`: a test in an unselected `#if` arm fails the whole file

`#if META.platform == "linux" { pub func test_epoll = (ref Tester t) { ... } }` on macOS
reports "Function not found: test_epoll" and no test in the file runs. `find_tests`
(`cli/src/discover_tests.ts`) reads the source, so it finds the tests in every arm; the
list has to come from the tree after `#if` is folded (2026-12-25).

## Constraints on writes: valid programs that aren't proved

Each write is right, but the prover can't show it (2026-12-25):

- `if n >= 0 && n <= x { x = x - n }`, with `var int x: x >= 0`: it doesn't turn `n <= x`
  into `x - n >= 0`.
- `if r.low < 100 { r.high = 100 }`, with `high >= low` on the field: a guard on a field
  isn't used for its sibling.

## C backend: a name that starts with `_nomen_`

`var _nomen_double = 1` beside `var double = 2` is a redefinition in C, because `double` is
written as `_nomen_double`. Escaping the first as well needs `c_function_name` to be
applied only once per name; some callers apply it twice.

## Some programs are checked and built twice

A program that uses `Layout` (test/layout.test.ts) reaches the skipped
`Duration.to_string`: nothing names `Duration`, but the build still emits its
trait table, which points at the method. `compile_program` then starts again
without the skip, so the output is right but the compile takes twice as long.
`NOMEN_SKIP_DEBUG=1` names the function reached. The fix is to not emit a trait
table for a struct `mark_dead_library_bodies` found dead (2026-12).
