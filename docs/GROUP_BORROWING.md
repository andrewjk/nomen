# Nomen vs. Valen's Group Borrowing

A comparison against Valen's "flexible borrow checker" —
[Valen's Memory Safety: A New Kind of Borrow Checking](https://verdagon.dev/blog/valen-group-borrowing)
(2026-10-11) — and the group-borrowing proposal it builds on, as discussed
on [HN](https://news.ycombinator.com/item?id=50042362),
[Reddit](https://www.reddit.com/r/ProgrammingLanguages/comments/1x37bbs/valens_memory_safety_a_new_kind_of_borrow_checking/),
and [Lobsters](https://lobste.rs/s/gmnqhj/valen_s_memory_safety_new_kind_borrow).
Written 2026-10-12 to record what each language offers, where they diverge,
and what is worth taking from the design.

## Valen's model

Valen keeps single ownership (as in Rust, C++) but attaches two ideas to it:

- **Paths.** Every object is described by a path from its owner:
  `world.entities[]`, `world.entities[].hp`. Every reference _remembers the
  path it points into_ — a parameter can be typed
  `entity in world.entities[] mut`, i.e. "a reference to one of `world`'s
  entities' elements, writable".
- **Mutability as a function effect, not a type.** There is exactly one kind
  of borrow reference. A mutating method declares `mut(self)` (sugar:
  `self &Vec<T> mut`) as part of its _signature_, not its parameter types.
  Callers use that to know precisely what was invalidated.

Safety rule: when an object at path P is modified or destroyed, references
pointing _inside_ P are invalidated; using one is a compile error. This
relaxes "shared-xor-mutable" to "no use-after-free" — multiple references to
one object may all read and write it, as long as invalidation is respected
when the object's _interior_ is displaced or freed.

The relaxation is additive: Valen retains the ability to express
shared-xor-mutable. A `mut` effect on a group with no `in`-declared aliases
is effectively a unique reference; references with no `mut` effects are
effectively shared; mutable aliasing is the opt-in, so code drifts toward
exclusivity by default.

On top of that:

- **Mutable-in-Immutable** — mutate one element group while the containing
  object stays read-only (`entity in world.entities[] mut`).
- **Temporary uniqueness** — hand a Valen reference to Rust as `&mut` when
  provably exclusive for the call.
- **Wildcard descendant paths** — `in self.gem...`, "somewhere inside", for
  interop and API flexibility.
- **Path unions** (planned) — a reference that may live at one of several
  paths, for conditionally-returned references.
- **Type-stability exception** (planned) — mutations never invalidate
  pointers to type-stable sub-objects (a struct's `int` fields, fixed-size
  arrays), only interiors of type-unstable things (enum contents, pointees).
- **A blend with reference counting** (planned) — describe RC'd classes to
  the borrow checker as groups, so borrows can reach into them.

The model is essentially a compile-time generational reference: the checker
remembers where each reference points, the way a generational reference
remembers its target's generation. ("Path borrowing" is the direction the
name is drifting, since groups aren't central to the idea.)

Control flow: branch invalidations merge. A loop's invalidations are scouted
and replayed before the body — a reference can outlive an iteration, so a
conservative pre-pass hoists them.

## Nomen's model

Nomen makes the same core trade — invalidation on mutation instead of
aliasing-xor-mutability — with a scope-depth + owner-name tracker instead of
paths:

- **Single ownership with explicit transfer.** `mv` moves; re-use after a
  move is rejected until reassignment; `swap` moves out of a field with a
  replacement.
- **Object-level aliases are lenient.** `ref Box<T> q = b` names the same
  heap instance; mutation through any alias is visible; aliases never
  invalidate each other. One boundary: the same object may not arrive as
  two `ref` parameters of one call — `attack(ref list, ref list)` is
  rejected ("Aliasing: 'list' passed as both 'a' and 'b' — mutable
  parameter aliasing can cause use-after-free") — UNLESS both parameters
  declare field sets and the sets are provably disjoint (2026-11-09, the
  declared-effects machinery: displacing `items` cannot dangle anything
  borrowed through `other`). A wildcard parameter keeps the rejection; an
  ownership (`var`/`mv`) parameter always rejects — it frees the shared
  object, which no field precision makes safe. Aliasing freedom is a
  local-alias affair, and now a declared-effect affair, not a signature
  affair. The rule (`src/check/utils/param_aliasing.ts`) covers any pair
  where one side can free: a plain borrow beside a `ref`, the receiver, and
  a field of the same object (`f(ref b, b.items)`), in either order.
- **Box-field reads are borrows** rooted at the owner variable
  (`borrow_owner_of`); any `ref self` call on the owner invalidates them
  (`invalidate_borrows_of`, `src/check/utils/borrow.ts`, called at
  `src/check/check_access_node.ts:907`).
- **Container element reads are copies** (Buffer deep-copy-on-store):
  owner mutation or replacement cannot dangle them, so there is nothing to
  invalidate.
- **View borrows** (`view string` slices, `view T` accessors) root at their
  source variable and are invalidated by source mutation or reassignment.
- **Structs carrying view fields are poisoned by field**: when a source
  mutates, reads of the fields that point into it are rejected. If the checker
  can't tell which fields those are, all of them are.
- **`ref self` is the mut effect**; bare-`self` methods are read-only and
  invalidate nothing — the immutability exemption is structural.
- **Deferred reclamation.** Same-scope owner reassignment frees the old
  instance at scope exit, not eagerly, so in-scope borrows stay valid
  (MEMORY.md, "Borrow Lifetimes").

## Where the models diverge

The divergence is **granularity**. Nomen's "path" is a single root variable
name, and _any_ `ref self` call on that root invalidates _all_ borrows
rooted at it:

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
	h.poke()                    // writes only `scratch`...
	                            // ...but b is invalidated anyway
	Console.write_line("\{b.value}")
}
// Error: Borrow 'b' was invalidated by a mutation of its owner of 'h';
// re-fetch it after the mutation
```

(Still the behavior for an un-annotated `ref self` — wildcards keep
whole-owner invalidation. The fix that landed since: a declared field set,
`func poke = (ref self {})`, after which the `data` borrow survives —
[FIELD_EFFECTS.md](./FIELD_EFFECTS.md).)

Valen's paths would make `poke` invalidate only references pointing inside
`h.scratch`; the `data` borrow survives. (A `mv h.data swap …` transfer of a
user mv struct revalidates instead — the swap result is owned, so `poke`
can't hurt it.)

The same coarseness shows up in the `step(world, entity)` shape:

```nomen
// Valen:
func step(world &World, entity in world.entities[] mut) {
    entity.advance()
    let collision = world.get_collision_for_entity(entity)
    entity.resolve(collision)
}
```

In Nomen the same program is spelled Rust-shaped — the world plus an index
carrying a compile-time bounds contract (the user-suggested
`entity_id: entity_id >= 0 && entity_id < world.entities.length`). The
contract discharges the bounds checks inside the body and is proven at the
call site by flow analysis (a length guard, a loop range); unprovable call
sites are rejected outright. The loop binds the element's slot directly, so
writes land in place and there is no re-fetch per use — a plain pointer
can't be invalidated the way a `&mut` must be dropped. Prints `0` (10 + 1 − 11):

```nomen
import System

mv struct Entity {
	var int hp

	func advance = (ref self) {
		self.hp = self.hp + 1
	}

	func resolve = (ref self, int collision) {
		self.hp = self.hp - collision
	}
}

mv struct World {
	mv List<Entity> entities

	func collision_for = (self, Entity entity, out int) {
		return entity.hp
	}
}

func step = (ref World world, int entity_id: entity_id >= 0 && entity_id < world.entities.length) {
	var Entity entity = world.entities.at(entity_id)
	entity.advance()
	const collision = world.collision_for(entity)
	entity.resolve(collision)
	world.entities.set(entity_id, mv entity)
}

pub func main = () {
	var world = World(List<Entity>())
	world.entities.push(mv Entity(10))

	if world.entities.length > 0 {
		step(ref world, 0)
	}

	Console.write_line("\{world.entities.at_or_panic(0).hp}")
}
```

Drop the length guard and the call is rejected:
`Parameter constraint cannot be verified: entity_id`. What remains of the
gap: when one part of the hierarchy must _mutate_ while another part is
borrowed, Nomen's whole-receiver invalidation forces a re-fetch (or a
restructure), where Valen's `mut(world.entities[])` effect names exactly
what the callee may touch — and Rust's shared-xor-mutable forces the same
re-fetching, plus a panic check per fetch.

And view fields used to have their own coarseness: one mutated source
poisoned every view field of a struct. Since 2026-11-09 the poison is
per-field — mutating `a` rejects reads of the `a`-sourced field only, so the
`b`-sourced sibling survives:

```nomen
import System

struct Holder {
	var view string first
	var view string second
}

pub func main = () {
	var a = "aaaa"
	var b = "bbbb"

	var h = Holder(a.slice(0, 2), b.slice(0, 2))

	Console.write_line(h.first.to_string())

	a = "XXXX"   // mutates only `first`'s source

	Console.write_line(h.second.to_string())   // ACCEPTED — `b` was untouched
}
```

while the genuinely stale field is still rejected:

```nomen
import System

struct Holder {
	var view string first
	var view string second
}

pub func main = () {
	var a = "aaaa"
	var b = "bbbb"

	var h = Holder(a.slice(0, 2), b.slice(0, 2))

	a = "XXXX"   // mutates `first`'s source

	Console.write_line(h.first.to_string())
}
// Error: view field 'first' was invalidated by a mutation of its
// source; re-fetch it after the mutation
```

Control flow: Valen's checker scouts a loop body's invalidations and
replays them before the body, because a reference there can outlive an
iteration. The same is true in Nomen: a borrow taken before a loop, read at the
top of the body and invalidated further down, is dead from the second pass on.
Nomen checks the body once and compares two lists instead of replaying it
(`src/check/utils/loop_borrows.ts`): the borrows the body reads as it found
them, and those that some way into the next pass (the end of the body or a
`continue`) leaves invalidated. A borrow on both is an error, reported at the
read. Taking the borrow again before the pass ends takes it off the second
list. After the loop, `persist_invalidated` merges what the body invalidated,
as a branch does, and what a `break` or `continue` left invalidated is merged
too. Pinned by
[test/borrow-loop-invalidation.test.ts](../test/borrow-loop-invalidation.test.ts).

## The blog's examples in Nomen

Every full program below was written against the current language
(`List<T>`, `Box<T>`, `ref`/`view`/`mv`), checked with `nomen check`, and
run on the aarch64 backend from this tree (2026-10-12); the two error
examples check with exactly the error shown. Expected output or the exact
compile error is noted under each.

**1. Two read-write references to one list** (the headline
`ref_a.push(42); ref_b.push(73)` example). Local aliases of a heap-resident
list; both mutate, neither invalidates the other — prints `2`:

```nomen
import System

pub func main = () {
	const Box<List<int>> list = Box<List<int>>(List<int>())

	ref Box<List<int>> ref_a = list
	ref Box<List<int>> ref_b = list

	ref_a.push(42)
	ref_b.push(73)

	Console.write_line("\{list.length}")
}
```

(The parameter-spelled version — `attack(ref list, ref list)` — is
rejected for un-annotated params; with disjoint declared field sets on
both parameters it is accepted — see the aliasing note above.)

**2. Use-after-free caught at compile time** (`world.entities = new Vec;
first_ref.hp`). Both halves, because Nomen's answer differs by shape. The
element read is a copy, so Valen's rejected program is _correct_ here — the
copy owns its `hp` and nothing dangles; prints `42`:

```nomen
import System

mv struct Entity {
	var int hp
}

pub func main = () {
	var list = List<Entity>()

	list.push(mv Entity(42))
	const Entity first = list.at_or_panic(0)

	list = List<Entity>()

	Console.write_line("\{first.hp}")
}
```

The Nomen program that IS rejected is the one holding a real borrow across
the mutation — a `view` slice invalidated by its source's reassignment:

```nomen
import System

pub func main = () {
	var s = "entities"

	var view string v = s.slice(0, 3)

	s = "replaced"

	Console.write_line("\{v.length}")
}
// Error: Borrow 'v' was invalidated by a mutation of its owner of 's';
// re-fetch it after the mutation
```

**3. `step(world, entity)`** — mutate one element while reading the world.
Same signature shape as the contrasting example in the post: the world plus
an index, with a compile-time bounds contract in place of a panic-check.
The contract discharges the `at`/`set` bounds checks in the body and is
proven at the call site; the loop binds the element's slot directly —
Nomen never re-fetches, because the borrow is a plain pointer rather than a
checked `&mut`. Prints `0` (10 + 1 − 11):

```nomen
import System

mv struct Entity {
	var int hp

	func advance = (ref self) {
		self.hp = self.hp + 1
	}

	func resolve = (ref self, int collision) {
		self.hp = self.hp - collision
	}
}

mv struct World {
	mv List<Entity> entities

	func collision_for = (self, Entity entity, out int) {
		return entity.hp
	}
}

func step = (ref World world, int entity_id: entity_id >= 0 && entity_id < world.entities.length) {
	var Entity entity = world.entities.at(entity_id)
	entity.advance()
	const collision = world.collision_for(entity)
	entity.resolve(collision)
	world.entities.set(entity_id, mv entity)
}

pub func main = () {
	var world = World(List<Entity>())
	world.entities.push(mv Entity(10))

	// the call site proves the constraint
	if world.entities.length > 0 {
		step(ref world, 0)
	}

	Console.write_line("\{world.entities.at_or_panic(0).hp}")
}
```

Without the guard, the call is rejected:
`Parameter constraint cannot be verified: entity_id`. Valen's version
avoids all three costs — no re-fetch (the reference stays live), no
write-back (mutation is in place), no index at all (the path IS the
reference); its signature, `func step(world &World, entity in
world.entities[] mut)`, also pins the callee to the `entities` group while
Nomen's and Rust's signatures accept a whole-`World` mut reference.

**4. `vec_ref` survives `push`, `elem_ref` does not.** In Nomen both
survive: the alias is never invalidated, and the element read is a copy —
the dangling shape is unspellable for container elements. Prints `42 3`:

```nomen
import System

mv struct Ship {
	var int fuel
}

pub func main = () {
	const Box<List<Ship>> vec = Box<List<Ship>>(List<Ship>())
	vec.push(mv Ship(42))

	ref Box<List<Ship>> vec_ref = vec
	const Ship elem = vec.at_or_panic(0)

	vec.push(mv Ship(73))

	vec_ref.push(mv Ship(81))
	Console.write_line("\{elem.fuel} \{vec.length}")
}
```

**5. The `push` signature** (`func push<T>(self &Vec<T> mut)` — mutability
as a function effect). List's actual signature — `ref self` is the `mut`
effect, `mv T` is ownership transferring in:

```nomen
pub func push = (ref self, mv T value) { ... }
```

**6. Single ownership** (`struct Engine { fuel int }`, `struct Ship {
engine Box<Engine> }`, `foo(&ships)`). The Ship owns its Engine through a
box, stored in a list; element reads are copies, so the cycle is fetch →
mutate → write back. Prints `Kestrel 50`:

```nomen
import System

mv struct Engine {
	var int fuel
}

mv struct Ship {
	mv Box<Engine> engine
	mv string name

	func refuel = (ref self, int amount) {
		self.engine.fuel = self.engine.fuel + amount
	}
}

pub func main = () {
	var ships = List<Ship>()
	ships.push(mv Ship(mv Box<Engine>(Engine(10)), "Kestrel"))

	var Ship ship = ships.at_or_panic(0)
	ship.refuel(40)
	ships.set_or_panic(0, mv ship)

	const Ship after = ships.at_or_panic(0)
	Console.write_line("\{after.name} \{after.engine.fuel}")
}
```

**7. `gem` — "somewhere inside the receiver"** (wildcard descendant paths).
A `view` accessor; the result re-roots at the receiver argument at the call
site, so no path spelling is needed. Prints `diamond`:

```nomen
import System

pub func main = () {
	const doc = "gem: diamond"
	const chest = Chest(doc.slice(5, 12))

	view string g = chest.gem()
	Console.write_line(g.to_string())
}

struct Chest {
	var view string gem_field

	func gem = (self, out view string) {
		return self.gem_field
	}
}
```

**8. The type-stability exception** (the appendix: `add_entity` mutates the
Level's maps; the `terrain` reference survives). Under copy semantics this
is structural: the terrain read is a copy of a value-type field, and
`add_entity`'s `ref self` mutation touches only the map. Prints `64`:

```nomen
import System

struct Terrain {
	var int tiles
}

mv struct Entity {
	var int id
}

mv struct Level {
	var Terrain terrain
	mv Map<int, Entity> entities

	func add_entity = (ref self, mv Entity entity) {
		self.entities.set(entity.id, mv entity)
	}
}

pub func main = () {
	var level = Level(Terrain(64), Map<int, Entity>())

	const Terrain terrain_ref = level.terrain

	level.add_entity(mv Entity(1))

	Console.write_line("\{terrain_ref.tiles}")
}
```

The boundary of "for free" is the view-field case: a `ref self` method is
only as innocent as the sources of the views a caller still holds. Since
2026-11-09 the checker names those sources per field (field-scoped
invalidation, item 1 below): a mutated source rejects reads of the fields it
sourced, and a `b`-sourced sibling stays readable (probe above).

**9. The RC blend preview** (`class World` — references without paths).
Nomen's spelling of that shape is deterministic: `WeakHandle<T>` for
back-pointers and observers, arena containers (flat `Buffer`s, single
owner, flat free) for graph shapes — see "No reference counting needed"
below. A shared mutable graph across tasks is spelled with `Mutex` /
`Channel` (SPEC.md, "Concurrency").

**10. Temporary uniqueness** (handing Valen references to Rust as `&mut`).
No Nomen analog: `foreign func` boundaries take plain values, and raw
`#arch` bodies don't carry a borrow calculus across (item 3 below).

## Concurrency

The classic objection to invalidation models: shared-xor-mutable isn't just
a restriction, it's what buys data-race freedom — and an invalidation
checker needs to know where every reference lives. A reference captured in
a closure, stored in a higher scope, or sent to another thread escapes the
checker's knowledge; without an answer, the model is confined to
straight-line code with second-class closures.

Valen's design answer: a function or scope declaring no `mut` effects is
effectively taking an immutable reference, so mut-free closures can be
shared across threads under structured concurrency; a `Mutex` applies a
mut-effect closure without itself being a `mut` effect; a future effect
kind may let partially-`mut` values cross threads. As specified today,
though, a `mut` effect anywhere in a group taints the whole value from a
thread-sharing perspective, permissions are blanket per group (there is no
"all other entities are readonly"), and there is no Send/Sync analog.

Nomen's design answer (SPEC.md, "Concurrency"; ASYNC.md, "Sharing data
between tasks"):

- **Nurseries bound the share.** `async { Thread(...).start() }` must
  rejoin before its lexical scope exits — the join is the borrow region.
- **The freeze is shared-xor-mutable for the shared window.** A borrowed
  root is const from the `async` block's construction to its closing
  brace — no writes, no move-out, no `ref self` calls. Nothing aliased by
  a running task can change while it runs.
- **`Sendable` is the Send analog.** What crosses is spelled at the call
  site: moved (exclusive — the caller gives up access), copied
  (independent), or borrowed (freeze-bounded). Trait handles cannot cross;
  `.detach()` rejects every shared capture (no join to bound them);
  process-lifetime globals are their own region proof.
- **`Mutex`/`Atomic` are the sanctioned escape** for genuine shared
  mutability — opt-in, never the default; the freeze deliberately exempts
  `Atomic`'s methods as the sanctioned mutation path.

The escape routes are closed by construction rather than by an effect
calculus: lambda captures are eager copies/moves ("every capture is an
eager argument"), borrows cannot be stored into fields or containers
(MEMORY.md, "Borrow Lifetimes"), and `ref` fields are rejected outright.

Honest residue, both sides: the freeze is whole-root — no per-field
precision — and neither language has a Rayon-style auto-parallelization
story (in Rust, shared^mutable proofs are what let a `Vec` parallelize for
free). If element-level parallel access is ever wanted, Nomen's
compile-time bounds contracts could extend to index-disjointness proofs
(`i != j`) — the same constraint machinery, one more relation.

## What is worth stealing

1. **Field-scoped invalidation** — the cheap, high-value piece. Record which
   owner _field_ each borrow came through (`borrowed_via`), compute a
   per-method effect set (which fields a `ref self` method might displace or
   free, including mutator calls like `self.items.push(...)` and the union
   of callees' effects), and invalidate only borrows rooted at those
   fields. Value-type fields drop out entirely — writing an `int` can't free
   anything — which is the Nomen-shaped version of Valen's type-stability
   exception. Implemented 2026-11-07 as declared effect sets — see
   [FIELD_EFFECTS.md](./FIELD_EFFECTS.md). No path algebra needed; sound
   fallback to today's behavior keeps it incremental.
   _Design constraint:_ effect- or path-shaped signatures leak
   representation — a field-path depends on the concrete implementation, so
   hiding fields behind accessors breaks "the paths a function modifies",
   and path clauses appear to require access to private fields. Three
   mitigations preserve abstraction: a conservative whole-owner fallback
   (the wildcard-path analog, already the plan), re-exporting an internal
   field group under a public name so an API has a stable effect name, and
   the immutability exemption (annotations are only ever needed for
   mutation — Nomen has this already: bare-`self` methods invalidate
   nothing). Nomen's root-name model is abstraction-proof — nothing
   path-shaped appears in any signature — and preserving that property is
   the constraint on how effect sets get exposed.
2. **Mutable-in-Immutable** — the contract half shipped piecemeal (see the
   residuals note in FOLLOWUP.md). `world.entities[]`-and-nothing-else is
   spelled as a declared field set (`ref self { entities }` — body-verified,
   signature-is-the-whole-truth), the call-site distinctness as the aliasing
   relaxation for disjoint sets, and element-level mutation-without-
   displacement as place-scoped List slot writes (2026-11-09). What remains
   is syntax-gated: declaration-level place effects (`{ entities[i] }`) so
   wrapper methods pass place precision through to callers, and the
   optimizer (noalias) half, which the C backend's per-pointer `restrict`
   cannot express.
3. Not worth stealing: **wildcard descendant paths** (Nomen's re-root-at-
   `self` return convention for method borrows already approximates "points
   somewhere inside the receiver" — the same reasoning covers **path
   unions**, Valen's planned answer to conditionally-returned references; a
   Nomen return re-roots at the receiver, so there is no return-path to
   union), **temporary uniqueness** (that exists to bridge Rust's `&mut`;
   Nomen's raw `#arch` boundaries don't carry a borrow calculus across),
   and the **RC blending** (see below).

## Where Nomen differs by choice

- **Compile-time bounds contracts.** Group borrowing sidesteps indexing via
  references, but indexing still pays a runtime bounds check (the source of
  most of Valen's Rust-contrast examples). Nomen proves most indices in
  bounds at compile time — parameter constraints on accessors
  (`at(index: index >= 0 && index < self.length)`) discharged by
  flow-sensitive analysis over loop ranges, conditions, and return
  contracts, with unprovable indices rejected outright (MEMORY.md,
  "Compile-time bounds checking"). Orthogonal to borrowing; complementary
  to Valen's mechanism.
- **No reference counting needed.** Valen's roadmap blends in RC to handle
  graphs, observers, and back-pointers. Nomen covers those
  deterministically: `WeakHandle<T>` — a generational (pointer, generation)
  slot table, the Vale-style runtime mechanism — for the cyclic/back-pointer
  cases, and arena containers for graph shapes. The two halves of the
  "compile-time generational reference" idea usually live in different
  languages; Nomen has both — the compile-time half (invalidation) and the
  runtime half (`WeakHandle`) — without GC or RC.
- **Deferred reclamation.** Same-scope owner reassignment frees the old
  instance at scope exit rather than eagerly, so in-scope borrows stay
  valid (MEMORY.md, "Borrow Lifetimes"). Valen invalidates eagerly here.
  The philosophies are opposite: Nomen biases toward "don't free while
  borrowed" (cost: peak memory), Valen toward "invalidate precisely, free
  eagerly" (cost: false positives without path precision). Both are sound;
  worth naming because it explains why the same program can be accepted by
  one and rejected by the other.
- **Enum payload safety by construction.** The tagged-union hazard Valen's
  type-stability machinery exists to manage — invalidate interior
  references when an enum changes variant — cannot arise in Nomen: no
  interior reference into an enum payload can be created (MEMORY.md,
  "Tagged-union type confusion").

## Shortfalls

- **Mutate-one-part-while-borrowing-another** (the `step` case): Nomen
  handles the read-only callee case cleanly but re-fetches under mutual
  mutation. Field-scoped invalidation (item 1 above) narrows this, and
  since 2026-11-09 List slot writes are place-scoped: `list.set(j, …)`
  spares an `at(i)` slot borrow under a proven `i != j` (the element-level
  slice of the precision Valen's paths give). Full Mutable-in-Immutable
  would close the rest.
- **View-field poisoning** — one mutated source poisoned every view field
  of a struct (probe above). **Narrowed 2026-11-09** on the field-effects
  machinery (see [FIELD_EFFECTS.md](./FIELD_EFFECTS.md)): direct field
  stores and constructor arguments record which field borrows from which
  source, so mutating `a` now rejects only the `a`-sourced field — the
  `b`-sourced sibling stays readable. Unattributable dependencies (embedded
  merges) keep the whole-struct poison as the conservative fallback.
- **Many structs referencing a common subsystem** (the `File` →
  `FileSystem` shape, zero-cost in group borrowing): Nomen rejects `ref`
  fields outright (a non-mv borrow field could outlive its target), so the
  shape costs a `WeakHandle` slot lookup at runtime or a restructure.
- **Containers of view-carrying structs**: the "not lifetime-checked"
  limitation is gone — closed by construction. View-carrying structs are
  now rejected across call boundaries (as arguments — a container store IS
  an argument — as returns, and to outer scopes; MEMORY.md "Borrow
  Lifetimes"), so no container can ever hold one. Valen's paths would have
  covered the shape uniformly; Nomen made it unspellable instead.
- **Exclusivity is only expressible via `mv`.** Valen keeps
  shared-xor-mutable _sayable_ (unique = the only reference into a group
  carrying a `mut` effect; shared = references with no `mut` effects;
  aliasing opt-in via `in`). Nomen's aliases are unconditional — there is
  no way to state "this is the only reference" — which matters for
  optimizer noalias hints and any future data-parallel story. The async
  freeze recovers exclusivity, but only inside nurseries.

## Addendum: Ante's places-over-lifetimes (recorded 2026-10-22)

Jake Fecher's [Borrow Checking Zero-Cost Cyclic
Mutability](https://antelang.org/blog/safe_cyclic_mutability/) (2026-10-19)
is the shipping version of this lineage — the post says Ante's new rules
"blended many elements from group borrowing" (the Verdagon post above).
The philosophy was already on our books when it landed; what is genuinely
new relative to Valen:

- **Places as first-class, union-able entities.** `'x`, `'(x, y)`,
  `'z.bar` — the exact set of things a reference may borrow from,
  generalized past Valen's paths with unions and anonymous places. The
  checker core becomes "on use, error if any place the value refers to
  has been moved" — the same shape as Nomen's checker
  (invalidate-on-mutation, check-on-use) keyed on a much coarser key:
  the owner root name.
- **The explicit, nestable stability marker `!`.** Valen's type-stability
  exception was _planned_; Ante ships it as an inferable marker. A
  reference into shape-unstable storage (a Vec element, an Rc interior)
  carries `!`; mutating place `a` invalidates `a!` borrows but not `a`
  borrows — so `first_mut` and `last_mut` coexist, which Rust rejects.
- **`Rc 'p t`, the place-parameterized shared pointer.** Valen's "RC
  blend" was a roadmap item; Ante shows it concretely. Every clone shares
  one place variable, so mutation through clone 1 invalidates unstable
  borrows through clone 2 — statically, zero runtime checks — and cyclic
  mutability falls out for free (the headline).

Honest costs the post glosses: "zero-cost" covers the _checking_, not the
memory — footnote 7 concedes Rc cycles still leak, so the headline does
not touch Nomen's determinism story; signatures carry place annotations
(`mut 'v! t`, `can Mutate 'ctx.events`); and the planned "abstract
places" fix for abstraction leaks is left "up to the library author to
keep the translation sound."

Mapped onto the lists above:

- **Shortfall 1 (`step`):** unstable places are the genuine fix, not a
  mitigation — an element reference typed `mut 'v! t` stays live across
  sibling-field mutation and only dies when its container actually
  displaces. The Nomen analog is a place-carrying container (`at_ref`
  returning a `(p!, container!)` reference), which needs interior
  references and place-carrying generics vs. Nomen's simple
  monomorphism — the third design's route to the granularity Valen's
  planned Mutable-in-Immutable targets. (Shortfall 2, view-field
  poisoning, falls to the same per-place precision.)
- **"What is worth stealing" item 1:** the stability framing sharpens
  the field-scoped sketch's justification — classify mutations by _what
  the storage shape lets them displace_, not by "is it `ref self`".
  Same idea, better stated. Concrete process note: key borrows as
  place-sets (owner root + field path) so the container case above
  extends the structure instead of reworking it — **landed for List slots
  (2026-11-09)**: element borrows stamp `items[i]` places and the modeled
  `set` family invalidates at place granularity under proven index
  disjointness (MEMORY.md, "List<T> slot writes are place-scoped").
- **Shortfall 3 (`File` → `FileSystem`):** `Rc 'p t` covers this shape
  statically. A Nomen analog _without_ refcounting: place-threaded
  handles into an **owned arena** — every handle into one arena shares
  a place, the arena owner stays the single destructor (determinism
  intact, wholesale free per MEMORY.md's arena containers), handles are
  unstable borrows so mutation through one invalidates borrows through
  others at compile time. Zero-runtime-cost cyclic _mutability_;
  collection remains the arena's job. Plausible future design note for
  `Graph<T>` element references.
- **Shortfall 5 (exclusivity):** Ante's `Mutate 'p` call-site
  distinctness is a place-precise refinement of Nomen's
  two-`ref`-param rejection — the gap over what Nomen has is precision,
  not a missing guard. The precision piece landed 2026-11-09 for the
  declared-shape: two aliased `ref` params with disjoint declared field
  sets are accepted (`declared_sets_disjoint`); wildcards and ownership
  params keep the rejection.

Not worth stealing, same as before plus: `imm`/`uniq` reference kinds
(exclusivity via `mv` plus the async freeze covers Nomen; the want is
optimizer noalias), the `get_default`/Polonius contrast (copy semantics
dissolves that shape differently), Ante's
FnOnce-when-invalidating-captures closure rule (Nomen's eager captures
sidestep it entirely), places in user-facing signatures wholesale (the
abstraction risk this doc already flags — Ante's own abstract-places
footnote admits it; Nomen's root-name model stays abstraction-proof),
and Rc-based cycles as-is (Nomen does not want refcounting, and theirs
leak).

The philosophical line: Ante takes the dangerous shapes and _proves them
safe_ with `!`; Nomen makes them _unspellable_ (copies, no interior
refs, no `ref` fields). They get no-write-back ergonomics; Nomen gets no
annotation surface and no dangle-able borrows. Residue on Nomen's side
is write-back noise; on Ante's, annotation surface, cycle leaks, and the
abstraction hole.

## Pointers

- Checker machinery: `src/check/utils/borrow.ts` (`borrow_depth_of`,
  `borrow_owner_of`, `receiver_owner_of`, `invalidate_borrows_of`,
  `invalidate_view_borrows_of`, `persist_invalidated`); invalidation call
  site `src/check/check_access_node.ts` (the `ref self` arm).
- Memory model: [MEMORY.md](./MEMORY.md) — "Borrow Lifetimes",
  "Compile-time bounds checking", `WeakHandle`, "Tagged-union type
  confusion".
- Concurrency: SPEC.md, "Concurrency" (`Sendable`, the freeze, `Mutex`,
  `Atomic`, `Channel`, `WeakHandle`); [ASYNC.md](./ASYNC.md), "Sharing data
  between tasks".
- Follow-up: [FIELD_EFFECTS.md](./FIELD_EFFECTS.md) — the declared effect-set
  design (implemented 2026-11-07); its "Why declared effects, not body scans"
  section records why the original body-scan sketch lost.
- The Ante follow-up in this lineage (places, `!` stability, `Rc 'p t`):
  [Borrow Checking Zero-Cost Cyclic Mutability](https://antelang.org/blog/safe_cyclic_mutability/)
  — see the addendum above.
