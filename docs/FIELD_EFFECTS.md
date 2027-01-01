# Field-Scoped Borrow Invalidation by Declared Effect Sets

> **The design, as it was made for 0.19.** The files and tests that this names were those of a compiler in TypeScript, and are
> gone. [SPEC.md](../SPEC.md) says what the language does now, and the compiler is in [`compiler/`](../compiler/README.md).

Written 2026-10-23. **Implemented 2026-11-07.** Tests:
`test/field.test.ts`, `test/field.test.ts`,
`test/spec/types_and_data.test.ts` ("spec: declared field effects").

**Limited to `ref self` (2026-12-27).** Any `ref` parameter could declare a set
until then; now only a method's receiver can. Passing an object to a function
ends every borrow taken from it, and calling a method on it ends only those the
method declares:

```
ref self                   // wildcard — may displace anything
ref self { name }          // may displace `name` (and paths through it)
ref self {}                // displaces nothing (value-type writes still OK)
ref Item item              // always a wildcard; a set here is an error
```

The sets on other parameters were what made the feature a chore: they spread up
the call chain, listed another type's private fields (one demo function named 27
of `Container`'s), and lints asked for them. Trying it first showed the cost was
small: nothing broke in the demos and benchmarks, and two `{}` methods in the
library passed `self` on whole. A function that needs the precision becomes a
method, and one that only reads takes a plain parameter. `nomen format` removes
old sets. Two parameters with disjoint sets could share an object; that went too.

**Final syntax (2026-11-07): the keyword was dropped — the set is a bare
brace group.** Every `mutates { … }` spelling below is superseded by it, and
where the text below speaks of `ref` parameters, read `ref self`.

Bare braces are unambiguous (anonymous structs use `[ field = value ]`, and
no other grammar produces `{` in a parameter list). The bare form also made
the `mutates nothing` spelling unnecessary: `{}` says "no fields" without a
verb that contradicts an `int` write. Everything below is the design
record; read `mutates { … }` as the brace set.

**Lints (implemented).**

- a `ref self` method that writes only value storage is told to declare `{}`
  (with a quick fix), so calls stop invalidating callers' borrows. One that DOES
  displace heap fields stays a silent wildcard;
- a `ref self` reader is told to use bare `self`, with a quick fix, whether or
  not it declares `{}`;
- a `ref` parameter that is only read says to drop the `ref`: a plain parameter
  lends the argument read-only and invalidates nothing (no fix: the call sites
  would change too). It is held back when something needs the `ref`: a borrow
  taken from the parameter is changed (`const n = tree.nodes.at(0)`,
  `n.bump()`), the function lends from it (`ref out T`), it is a `Box`, or the
  signature is fixed by a trait, an event registration or use as a func value
  (`src/check/utils/plain_parameters.ts`);
- **a `ref self` receiver on a concrete value struct derives `{}`** (landed
  2026-11-25): every field a Copyable struct can declare is value storage
  (owning/string/view fields all force `mv struct`), so the wildcard provably
  displaces nothing and the empty set is supplied instead of asked for. The set
  is marked derived, so signatures and hovers still show the author's text.
  `mv struct` receivers keep the wildcard and the lint (their sets are
  load-bearing), and lifecycle receivers (`#init`) keep theirs too — there `{}`
  is the RESTRICTIVE spelling (rule 3 would block forwarding `self` to helpers,
  the shape the #init-completeness analysis follows);
- `_`-prefixed parameters are exempt (the discard convention).

The warning pass runs whenever the checker reports no USER-addressable
errors; internal errors on synthesized nodes (`start: -1`) no longer
suppress it.

Picks up the field-scoped invalidation shortfall recorded 2026-10-12 out of
the Valen comparison in [GROUP_BORROWING.md](./GROUP_BORROWING.md) and
replaces the originally proposed mechanism (a body scan): instead of scanning
method bodies for the fields they touch, each mutator **declares** the fields
it may displace, and the checker verifies the declaration against the body.
The declaration is the whole truth; nothing is inferred.

This document is self-contained — it can be implemented from scratch without
the conversation that produced it.

## The problem

Nomen's borrow checker keys borrows on the **root variable name** of the
owner. `borrow_owner_of` (`src/check/utils/borrow.ts`) resolves any borrow
down to its ultimate owner variable; `var Box<Data> b = h.data` records only
`borrowed_from: "h"`. When any `ref self` method is called on the receiver,
the single invalidation site — `check_access_node.ts:956` — fires
`invalidate_borrows_of(status, owner)`, poisoning **every** live borrow with
that owner:

```nomen
import System

mv struct Data {
	var int value
}

mv struct Holder {
	var int scratch
	mv Box<Data> data

	func poke = (ref self) {
		self.scratch = self.scratch + 1
	}
}

pub func main = () {
	var h = Holder(0, mv Box<Data>(Data(1)))
	var Box<Data> b = h.data   // borrow rooted at h, via `data`
	h.poke()                   // writes only `scratch`...
	Console.write_line("\{b.value}")
}
// Error: Borrow 'b' was invalidated by a mutation of its owner of 'h';
// re-fetch it after the mutation
```

`poke` cannot have displaced `b`, but the checker cannot say so, because the
borrow's key does not include the field it came through. The error message is
the workaround ("re-fetch it after the mutation"), and that false-positive
class is the cost of the coarseness. GROUP_BORROWING.md's shortfall list
("mutate-one-part-while-borrowing-another", view-field poisoning) are the
same coarseness at larger shapes.

## Why declared effects, not body scans

The original 2026-10-12 sketch derived effect sets by syntactically scanning
each method body (mirroring the whole-program scans like
`src/build_common/scan_borrow_returns.ts`), unioning callees' sets in a
memoized fixpoint. That design was rejected on 2026-10-23 for two reasons:

1. **Reasoning burden.** With a scan, understanding what a call invalidates
   means stepping into the callee's body — and transitively into everything
   it calls. The design goal is that **the function's signature is all you
   need to know to understand the code**: one line, no recursion. A scan
   turns "step through each line" into "step through each line and recurse
   into functions."
2. **A memory/speed trap.** The scan needs a second AST pass, a memoized
   call-graph table, and cycle-safe fixpoint logic, all to derive information
   that is cheaper to _state_.

The declared form inverts the flow: the author states the effect set in the
signature, and the checker verifies the body against it. The signature
**cannot lie**, which is what makes it safe to reason from — the same
prove-it philosophy as Nomen's bounds contracts
(`entity_id: entity_id >= 0 && entity_id < world.entities.length`):
declared _and_ enforced, never inferred.

A side benefit: it encourages the right shape of program. Most functions
should not mutate anything, and those stay bare-`self` readers with nothing
to declare. The annotated population is mutators only.

## The design

Two halves: borrow-side plumbing (unchanged from the original sketch) and the
declared effect set as the source of truth (new, replacing the scan).

### 1. Borrow-side plumbing: `borrowed_via`

- `borrowed_via?: string` on `StackValue` (`src/check/StackValue.ts`),
  stamped alongside the existing `borrowed_from` at borrow-creation time:
  - field-access borrows get the accessed field name (`h.data` → `data`);
  - method-return borrows get the terminal field of the receiver path
    (`z.animals.at(i)` → `animals`).
- `invalidate_borrows_of(status, owner, fields?)`: with a field set, poison
  only borrows whose `borrowed_via` is in the set. Unstamped/unknown borrows
  are still invalidated (conservative default). Without a set, today's
  whole-owner behavior.
- Object-level aliases (`ref Box<T> q = b` — no `borrowed_via`) are never
  touched by field effects: they point at the instance itself, which only
  owner reassignment/destroy can displace, and that path is deferred
  reclamation today.
- Data-structure note (from the Ante places-over-lifetimes addendum in
  GROUP_BORROWING.md): key borrows as place-sets — `(owner root, field path)`
  pairs — rather than bare field-name strings, so a future place-carrying
  container (`at_ref` returning element references) extends this structure
  instead of reworking it. `borrowed_via` can stay the serialized string;
  path comparison is what matters.

This half is inert on its own: with no source of field sets, every
invalidation is whole-owner, byte-for-byte today. It can land first.

### 2. The declared effect set

A `ref self` parameter may carry a `mutates` clause naming the fields of
`self` the method may displace or free:

```nomen
func poke  = (ref self mutates nothing) { ... }   // touches only value-type fields
func load  = (ref self mutates data, cache) { ... }
func merge = (ref self mutates items, mv List<T> other) { ... }
func take  = (var self) { ... }                   // whole receiver; no narrowing exists
```

Defaults and scope:

- **Un-annotated `ref self` = wildcard** — today's whole-owner invalidation.
  Zero churn: existing code and tests are untouched; precision is opt-in per
  method. The System library opts in everywhere it can (see "Library
  annotations"); un-annotated user/third-party methods stay coarse until
  their authors opt in.
- **bare `self` unchanged** — reader, invalidates nothing. The immutability
  exemption is structural, as today.
- **`var self` unchanged** — takes the whole receiver; every borrow rooted
  there dies regardless of any clause. The clause narrows `ref self` only.
- **Value-type fields never need declaring.** Writing an `int` (or a fixed
  array, or any field with no heap interior) cannot free or displace
  anything, so value-type writes are exempt from rule 1 below. This is
  Nomen's version of Valen's "type stability exception," and it is why
  `poke`'s body checks clean against `mutates nothing`.

Verification is entirely **local** — three rules checked against the method's
own body in the existing per-method check pass. No second pass, no call-graph
fixpoint, no memoization beyond the parsed signatures:

1. **Direct displacement**: `self.X = …` or an `mv` transfer into `self.X` →
   `X` must be in the declared set, unless `X` is a value type.
2. **Receiver-field mutators**: a `ref self` call on a `self.X` receiver
   (`self.items.push(…)`) → `X` must be in the declared set. This rule is
   call-site-local: it needs nothing from `push`'s body — any mutator on the
   `self.X` receiver threatens `X`.
3. **Callee subsets**: a call to another `ref self` method → the callee's
   declared set must be a **subset** of the caller's declared set. This is
   the entire transitivity story, checked one call at a time: when writing a
   method you read only the signatures of what you call — which you have open
   anyway, same as parameter types. When reading a call site, the clause is
   the answer.

Violation examples:

```nomen
func bad = (ref self mutates nothing) {
	self.data = mv Box<Data>(Data(0))
}
// Error: 'bad' declares mutates nothing, but the body writes self.data

func calls_wider = (ref self mutates nothing) {
	self.replace()   // replace declares mutates data
}
// Error: 'replace' may mutate 'data', which 'calls_wider' does not declare
```

### The user-facing payoff

```nomen
pub func main = () {
	var h = Holder(0, mv Box<Data>(Data(1)))
	var Box<Data> b = h.data   // borrow rooted at h, via `data`

	h.poke()                   // declared: mutates nothing → invalidates nothing
	Console.write_line("\{b.value}")   // ACCEPTED — b survives

	h.replace()                // declared: mutates data
	Console.write_line("\{b.value}")
}
// Error: Borrow 'b' was invalidated by a mutation of its owner of 'h';
// re-fetch it after the mutation
```

The false-positive class shrinks to the cases where the borrowed field
genuinely could have been displaced. Direction of compatibility is safe:
this is purely a relaxation — anything that compiles today still compiles.

### Traits

The trait's method declaration carries the set. Calls through the trait type
use the trait's declared set; a conformer may declare a **subset**, never a
superset (a conformer that widens is rejected at the declaration). Read the
trait, know the contract — no body knowledge anywhere, including at the
definition sites of conformers' callers.

### Unchanged invalidation paths

- **View-source reassignment** (`check_assignment_node.ts:404`,
  `invalidate_view_borrows_of`) stays whole-field: a `view` slice's backing
  buffer actually frees at reassignment, so there is nothing to narrow.
- **`var self` / owner reassignment / destroy**: whole-receiver by nature
  (deferred reclamation keeps same-scope borrows alive, as today).
- **View-field struct poisoning** (GROUP_BORROWING.md shortfall 2) —
  **landed 2026-11-09** on the same machinery: direct field stores and
  constructor arguments record the field→owner attribution
  (`view_field_source_of`), so a mutated source poisons only the fields it
  sourced (`CheckStatus.invalidated_view_fields`); sibling fields sourced
  from untouched variables stay readable. Unattributable dependencies
  (embedded merges like `o.inner = inner`, unresolvable ctor shapes) keep
  the wholesale poison as the conservative fallback, and a copy inherits the
  source's staleness field-for-field. The full place-path key
  (`animals[i]`-style) remains the forward-compatibility extension above.

## Recorded syntax decisions

Decisions made 2026-10-23, with the alternatives and why they lost:

- **Direction — capability, not invalidation.** Declare what the method _may
  mutate_ (`mutates data`); derive the invalidation (borrows via `data` die).
  The alternative phrasing, `mutate(self) invalidates self.data`, has the
  direction backwards: "invalidates" is a promise about callers' state, which
  is the wrong ownership. Capability declarations compose (rule 3); promises
  about callers do not.
- **Placement — receiver-attached, in the param list**
  (`ref self mutates data`), not a trailing clause
  (`func load = (ref self) mutates data { … }`). Reasons:
  1. The clause is a property of the _borrow_, not the function. Nomen
     already encodes receiver capability through the receiver param (bare
     `self` / `ref self` / `var self`); field-narrowing is a refinement of
     that same axis.
  2. Precedent: parameter constraints (`entity_id: …`) already live in the
     param list, next to the thing they constrain. Effects constrain the
     receiver borrow; same home.
  3. It generalizes for free: when free-function `ref` params invalidate
     (the `step(ref World world, …)` shape), the syntax extends with no new
     grammar — `func step = (ref World world mutates entities, int id: …)`.
     (Verified 2026-10-23: the checker then had exactly two invalidation
     sites — the `ref self` arm and view-source reassignment. Free `ref`
     params gained their own whole-owner invalidation site in
     `check_function_call` before the feature landed, so the implemented set
     applies to EVERY `ref` parameter, not only `ref self`.)
- **Keyword — none (final, 2026-11-07).** The keyword was dropped entirely;
  the set is written as bare braces (`ref Item item { name }`). Earlier
  candidates and why each lost:
  - `mutates` (the original choice): misleading — the set is about
    _displacing_ storage, not about writes. `self.n = self.n + 1` mutates but
    declares nothing; a keyword that says "mutates" while the empty set is
    legal reads as a contradiction.
  - `mut` (Valen's word): differs from `mv` by one letter, and `mv`
    saturates transfer positions. `mv data` / `mut data` in adjacent lines
    are misread as typos forever.
  - `in` (Valen's `entity in world.entities[]`): reads as _placement_
    ("self lives in data"); the set is _capability_.
  - `writes`: same misleading axis as `mutates` — a scalar write is a write.
  - `displaces`: semantically exact, but unpleasant to say and read, and
    jargon for a surface-level feature.
  - `takes`: reads as "the function takes…" and connotes consumption (`mv`),
    and `takes nothing` contradicts the parameter list itself.
  - Overloading `mv`: rejected — ownership transfer is an orthogonal axis;
    `ref x mv { … }` reads like moving fields out.
  - A symbol (`&`, `~`, `!`, `@`, …): every candidate collides with an
    operator or has no precedent; Nomen is keyword-forward.
  - **Bare braces** won: practically unambiguous (anonymous structs use
    `[ … ]`), the shortest spelling, and the brace group already reads as "a
    set of names". Once seen in a signature it is self-explanatory, and the
    empty case is just `{}` — no verb, no contradiction.
- **Set delimitation — braced (final).**
  - Comma list terminated by the first non-identifier token (`mutates items,
    mv List<T> other`): rejected — needs an LL(k) rule and formatter/LSP
    awareness, and reads worse than a grouped set.
  - Braced set: unambiguous, visually grouped, tidy empty case (`{}`).
    `pure` was rejected — bare-`self` already _is_ the read-only case, and an
    empty-set `ref self` method is a genuinely different middle ground
    ("writes self, but only value-type storage").
  - With the keyword gone there is no `nothing` spelling: `{}` is the empty
    set, and the idle-reference lint catches a `ref` parameter that is never
    written through at all (drop `ref`, or use bare `self`).

## Honest costs (accepted)

- **Abstraction leak, for real.** A field name is now contract surface —
  exactly the constraint GROUP_BORROWING.md flagged as the reason the
  original sketch kept effect sets compiler-internal. Softened by the fact
  that callers never _write_ the field name (they call `h.poke()`; the
  difference is behavioral, not textual). Hiding `data` behind an accessor
  later means editing the declaration. If that ever actually hurts, the
  mitigation from GROUP_BORROWING.md is named field groups —
  `group payload = { data }`, then `mutates payload` as a stable effect
  name. Not designed; recorded as the escape hatch.
- **Annotation churn.** Extracting a write into a helper updates declared
  sets up the call chain — the Java-checked-exceptions feeling. This is the
  irreducible price of "the signature is the whole truth": someone maintains
  the truth. Valen pays it; Rust avoids it by being coarse.
- **Wildcard default coarseness.** Un-annotated mutators (third-party
  library code you don't control) keep whole-owner invalidation —
  practically the same outcome as the scan design's opaque-body fallback.
  The bundled System library is annotated, so using it does not pay this.

## Library annotations

`core/System/**` declares a field set on every concrete `ref self`, inferred
bottom-up from the effects of the bodies and then reviewed: heap fields are
named, a receiver that only touches value-type storage is `{}`, and an opaque
raw (`#arch`) body conservatively declares every displaceable field of the type.
Consequently borrowing a library container and then calling a mutator
invalidates only the fields that mutator can displace, instead of the whole
variable. `Window.run` has none: it passes itself to the app's handlers.

Two deliberate exceptions remain wildcards:

- **Trait `ref self` receivers.** A trait method's receiver state belongs to
  whichever conformer is dispatched; the trait cannot name fields it does not
  declare, and a fixed contract would wrongly constrain user implementations
  (e.g. `App`). Concrete conformers still declare their own sets.
- **Primitive receivers** (`ref self` on `string`/`int`/…) cannot carry a
  field set — the grammar requires a struct-typed parameter. These mutators
  displace only the primitive value itself, which has no named field.

Generic struct methods are checked as templates, so their sets are declared
on the template and copied to every monomorphization. Field lookup resolves
the template's own fields, which keeps the value-type exemption working for
generic state (`self.started = true` in `Coroutine<T>.start` needs no clause).

## Forward compatibility

The declared set is a serialized field path today (`data`), with the
place-path half already landed for List slots (2026-11-09): element borrows
stamp `items[i]`-style places and the modeled `set` family invalidates at
place granularity — same clause, same data, no grammar change (see
MEMORY.md, "List<T> slot writes are place-scoped"). The Ante note (the
GROUP_BORROWING.md addendum) applies to what remains: general place-paths
(`animals[i].hp`, nested containers) when place-carrying containers arrive.
The trait-narrowing rule and the subset rule are already phrased over sets,
not names.

## Implementation plan (staged)

1. **Plumbing (inert).** `borrowed_via?: string` on `StackValue`; stamp it at
   borrow-creation sites (field-access reads in `check_access_node.ts`,
   method-return borrows in `borrow_owner_of`); add the optional `fields`
   parameter to `invalidate_borrows_of` (`src/check/utils/borrow.ts`); call
   sites pass nothing yet. No behavior change.
2. **Parse.** The `mutates` clause on the `self` param (`src/parse/`); store
   the set on the self param node (`src/nodes/` — params carry
   `is_self_param`/`is_ref` already). Both delimitation options evaluated
   here.
3. **Verify.** The three local rules in the method-body check
   (`src/check/`). Error messages suggested in the examples above.
4. **Wire.** At `check_access_node.ts:956`: resolve the receiver owner (as
   today), take the callee's declared set (or wildcard when un-annotated),
   pass it to `invalidate_borrows_of`. `var self` path unchanged.
5. **Traits.** Trait-declared sets on trait methods; the conformer-subset
   rule at conformance check; call-through-trait uses the trait's set.
6. **Tooling.** Formatter/LSP awareness if the comma-list form is chosen.

## Test plan

- `poke` (int write, `mutates nothing`) keeps a `data`-rooted borrow — the
  GROUP_BORROWING.md example flips to accepted.
- `self.items.push` in a `mutates items` method kills `items`-rooted borrows
  but not sibling-field borrows.
- Declared-but-violated body → compile error (rules 1 and 2 each).
- Subset violation: `mutates nothing` caller invoking a `mutates data` callee
  → compile error.
- Value-type write with an empty declaration compiles (the exemption).
- Un-annotated `ref self` = wildcard: every existing invalidation test
  unchanged (`test/borrow-loop-invalidation.test.ts`, the GROUP_BORROWING
  examples, etc.).
- `var self` invalidates everything regardless of any clause.
- Unstamped borrow (no `borrowed_via`) invalidated conservatively.
- Object-level alias (`ref Box<T> q = b`) untouched by field effects.
- Traits: conformer-narrower accepted; conformer-wider rejected;
  call-through-trait invalidates per the trait's set.
- Transitive chain: `a` declares `{items}`, calls `b` declaring `{items}`,
  which pushes to `self.items` — accepted; `a` declaring `nothing` calling
  `b` — rejected.

## Pointers

- Origin: the field-scoped invalidation shortfall recorded 2026-10-12 out of
  the Valen comparison in [GROUP_BORROWING.md](./GROUP_BORROWING.md) — this
  document is the surviving record of both the original body-scan proposal
  and the place-set data-structure note.
- Valen comparison: [GROUP_BORROWING.md](./GROUP_BORROWING.md) — Valen's
  `mut` effect ("mutability as a function effect, not a type") is the
  signature-level idea this design adopts; the doc's "abstraction leak"
  constraint is the cost this design accepts and mitigates.
- Checker machinery: `src/check/utils/borrow.ts` (`borrow_owner_of`,
  `invalidate_borrows_of`, `invalidate_view_borrows_of`);
  `src/check/check_access_node.ts` (the `ref self` arm);
  `src/check/check_assignment_node.ts` (view-source reassignment);
  `src/check/StackValue.ts` (where `borrowed_via` lands).
- Scan precedent (now unused by this design, still relevant as a pattern):
  `heap_returning_functions` in `src/build_common/string_return_analysis.ts`
  (`scan_borrow_returns.ts` was removed once returns followed `ref out`).
- Memory model: [MEMORY.md](./MEMORY.md) — "Borrow Lifetimes" (deferred
  reclamation), view borrows.
