# Goose

Goose is a compiled, statically typed systems language with no heap at all. Every growable value lives on one of a few "data stacks" that the compiler assigns at compile time, and it is freed when its scope ends. There is no garbage collector, reference counting, destructor, lifetime syntax or `unsafe`. It is by Wouter van Oortmerssen (Lobster, FlatBuffers) and aims at C++ and Rust programmers writing games, compilers and data-heavy tools. It compiles the whole program to one C file; a bundled TinyCC also runs it in process. It is young (public since the end of August 2026) but far along: a long specification, compiler notes, a fuzzer for its bounds analysis, 31 samples and a large benchmark suite.

[Repo](https://github.com/aardappel/goose) · [docs](https://aardappel.github.io/goose/docs/) · 4,253 stars · created 2026-08-30, last push 2026-12-24 · Apache-2.0 · compiles to C · read at `6a4acbf`

## How it differs from Nomen

| Area                     | Goose                                                                                              | Nomen                                                                     |
| ------------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Dynamic memory           | N data stacks: large address reservations with a bump pointer                                      | malloc/free, inserted by the compiler at scope exit                       |
| Freeing                  | One store per scope, whatever was in it                                                            | `#destroy` walk of what the owner holds                                   |
| Growth                   | Never moves; references stay valid                                                                 | `List.push` may move, so it invalidates borrows; `StableList` never moves |
| Ownership                | Every value is owned by a variable; no moves, no move-only types (an experimental `linear` exists) | `mv struct`, `mv`, `swap`, `Box<T>`                                       |
| Borrow rule              | A reference may not outlive the variable that owns its target; aliasing is unrestricted            | Scope-depth check plus invalidation on mutation; aliasing allowed         |
| What invalidates         | Only shrinking (`pop`, `clear`, reassignment), if a live reference may point in                    | Any `ref self` call, narrowed by declared field effects                   |
| Cross-function lifetimes | Functions specialised per distinct argument root; the whole program is needed                      | Signature only: `ref out`, `out view`, `ref self { … }`                   |
| Bounds                   | Runtime checks, removed where proved; `checkfree fn` rejects any that remain                       | Proved at compile time, or a different accessor                           |
| Indexes loaded from data | `u32 in nodes`: checked once, then trusted                                                         | Guard again at each use                                                   |
| Stale handles            | A reused pool slot reads as another value of the same type                                         | `ArenaRef<T>` generation check panics; `WeakHandle<T>` gives null         |
| Errors                   | Trailing `bool`, `T?`, or `return E from f` across frames                                          | `T ! E`, postfix `!`, `!!`                                                |
| Closures and traits      | Function values exist only at compile time; no traits, no dynamic dispatch except enums            | Storable closures, traits                                                 |
| Threads                  | Separate memory per thread, typed queues of flat values; experimental `par for`                    | `async { }`, `Channel`, `Locked`, `Sendable`                              |

### How the stacks replace the heap

Each data stack is a big reservation of address space, committed as it is touched, with a guard gap after it ([spec §1.2–1.3, §10.3–10.4](https://github.com/aardappel/goose/blob/master/docs/goose_spec.md)). The rule that makes it work: **at most one resizable value is live on a stack, and it is always on top.** So growing is a pointer bump with no capacity check, nothing ever moves, and leaving the scope resets the pointer.

The compiler walks the call graph from `main` and gives each resizable local the lowest stack number not in use there. In the implementation this is a hidden integer argument plus a constant per function ([implementation notes §6.2](https://github.com/aardappel/goose/blob/master/docs/implementation.md)). Two lists alive at once are on two stacks; two that follow each other share one. Returned values are built directly in the caller's variable, so there is no move to do.

Nested data is stored inline: an array of strings is one block of length-prefixed bytes.

### What becomes awkward

These follow from "one growing value per stack", and the project documents them openly in its [translation guide](https://github.com/aardappel/goose/blob/master/docs/Goose%20for%20C%2B%2B%20and%20Rust%20Programmers%20Translating%20Common%20Patterns.md):

- **No list of growable lists.** `List<List<int>>` has no direct form. You use runs from a pool, a flat array plus offsets, or a fixed inline capacity.
- **A struct can hold one growable field, and only as the last one.** A `root struct` may hold several, but it must be a local or global variable: not a field, an element or a return value.
- **Arrays of variable-size elements can't be indexed,** only walked. You keep a second array of references beside them.
- **Recursion is restricted.** A function in a recursive cycle must be marked, and can't have a growable local in scope at the recursive call, because each activation would need its own stack.
- **Lifetimes that don't nest need a pool.** `slot_pool` and `slice_pool` are allocators inside one array: you call `free` yourself, nothing checks for a stale reference, and memory is never returned while the pool lives.
- **No destructors.** Files and GPU handles are released by hand, helped by `defer`. The translation guide still says `defer` doesn't exist; the spec (§6.6) and compiler have it.
- **No stored callbacks and no separate compilation.**

So the heap has not gone; for programs with interleaved lifetimes it comes back as a library pool with manual `free`. What Goose guarantees is that the mistake is a wrong value, not corrupted memory. Nomen's `Arena` already does better on that case, because it detects the stale handle.

### What this would mean for Nomen

Goose's model can't be added to Nomen as an option. It depends on whole-program specialisation, on nothing owning a destructor, and on lists never being elements of lists. Nomen's `mv string` in a `List` in a struct is the case it rules out.

What does carry over is the observation underneath: **growth and shrinking are different events.** Nomen has that in two places already, the `StableList.push` exemption and length effects (`out: self.length += 1`). The first two items below build on it.

## A taste

```goose
var items: Item[>..] = [];
let first .= items.push(Item { 1, 0.5 });    // a reference to element 0
for i: i32 in 2..1000001 { items.push(Item { i, 0.0 }); }
first.weight = 99.5;                         // still valid
```

Nomen can do the same with a `StableList`, and rejects it for a `List` (both checked against the current source):

```nomen
var items = StableList<Node>()
items.push(Node(1))
if items.length > 0 {
	ref first = items.at(0)
	for i of 0 .. 1000 {
		items.push(Node(i))
	}
	first.key = 99
}
```

## Worth adapting

### 1. Index types: check an index once, where it enters the data (medium to large)

**Goose.** `u32 in nodes` is an unsigned integer known to be below `nodes.len`; `u32 upto edges` may equal the length. Converting into the type is the only check. After that the value can sit in a field or an array and `nodes[id]` needs none ([spec §3.11](https://github.com/aardappel/goose/blob/master/docs/goose_spec.md), [design note](https://github.com/aardappel/goose/blob/master/docs/design/index_types.md)). It is sound because the named array may never shrink anywhere in the program. The benchmark report credits this with 1.08x to 1.21x on its graph traversals, for the whole rewrite.

**Nomen today.** Facts attach to variables and fields, not to elements. This is rejected, and the fix is a guard inside the loop, on every read:

```nomen
func total = (int[] dist, int[] edges, out int) {
	var sum = 0
	for e of edges {
		sum += dist.at(e)   // Error: Parameter constraint cannot be verified: index
	}
	return sum
}
```

**In Nomen.** Extend named constrained types ([BLOOD.md](BLOOD.md) item 4) so that the constraint can name a sibling container:

```nomen
// proposed
mv struct Graph {
	readonly mv nodes = StableList<Node>()
	type NodeId = int: self >= 0 && self < nodes.length
	mv edges = List<NodeId>()
}
```

- `NodeId.check(n)` gives a `NodeId?`; a guard also proves it. A `NodeId` read back out of `edges` carries the fact.
- It is only sound if `nodes` never shrinks or gets replaced. Nomen can state that already: `readonly`, plus every method on the owner having the effect `length += 0` or more. The checker would reject a shrinking method on any field that a type names.
- A `NodeId` from one `Graph` used on another is the hard part. Goose avoids it by allowing only global arrays. Tying the type to the owner variable is the same problem FOLLOWUP.md records for `ArenaRef` used on the wrong arena, so one design should cover both. A first version could keep such values inside the struct's own methods.

### 2. Say what a returned view can borrow from (small to medium)

**Goose.** A returned reference has a set of possible roots, worked out from the `return`s. `longest(a, b)` may point into either argument, and the caller must keep both alive and unshrunk.

**Nomen today.** FOLLOWUP.md ("Borrowed-or-owned string fields need multi-source view returns") proposes `out view string from buf, s`, and says a view of a parameter is rejected today. That is out of date: a free function returning a view of a parameter compiles, and the call site does not track it, which is [a memory-safety hole](GIG.md#found-on-the-way-a-hole-in-nomen).

**In Nomen.** The hole and the feature have the same fix. Without a `from` clause, treat the result as borrowed from every argument it could point into by type; mutating any of them invalidates it. `from` then only narrows that, and the body is checked against it. No whole-program analysis is needed, and the signature stays the contract.

### 3. A packed list of strings (small, library only)

**Goose.** An array of strings is one block. Its report puts its `records` benchmark, which stores text inline this way, at a quarter of the memory of the Rust version.

**In Nomen.** A `StringPack` in System: one byte buffer and one list of end offsets, `push(view string)`, and `at(i)` returning a `view string` that borrows from `self`. Two allocations in total instead of one per string, and random access works, which Goose's own form gives up. Append-only, with `truncate`. Useful for tokens, lines and column data. A compact list of numbers with the same shape would cover nested arrays.

### 4. A rule for parallel loops (large; keep for later)

**Goose.** `par for` was added in November as an experiment. The rule is short: everything captured is read-only; iteration `i` may write only element `i`, or chunk `i`, of an array; one accumulator per operator is allowed ([spec §11.3](https://github.com/aardappel/goose/blob/master/docs/goose_spec.md)). That needs no proof of index arithmetic.

**In Nomen.** There is no data-parallel loop, and GROUP_BORROWING.md notes the gap. The freeze that `async { }` puts on borrowed values is already half of the rule. The other half could be a `ref` element binding, `for ref x of xs`, run in chunks on the worker pool. It should wait for a program that needs it.

### 5. Fuzz the bounds prover (small)

**Goose.** `bench/bce_fuzz.py` generates loops with deliberate off-by-one changes, and runs each with the check-removal pass on and off. A difference is a compiler bug. The notes say it finds a known old bug within a few hundred programs.

**In Nomen.** BLOOD.md already wants a build that keeps the bounds checks. This is what to do with it: generate small loops, run the accepted ones with checks on, and treat any trap as a prover bug.

## Not worth adapting

- **Data stacks in place of malloc.** See above. A faster allocator was also tried in Nomen and gave nothing on performance cores (docs/PERF_TODO.md).
- **Specialising functions per argument root.** It gives precise lifetimes with no syntax, but needs the whole program, and the rules for shrinking through references run to pages of special cases. Nomen's signatures already carry the information.
- **`return E from f`.** Checked and cheap, but it skips frames that would own values in Nomen, and it hides an exit from the functions in between. Postfix `!` is visible.
- **Reading a stale slot as another value.** `ArenaRef` detects it.
- **Packed structs by default,** silent wrapping only in release builds, and generics checked only when used.
- **A thread as a separate program with its own copy of every global.** Simple to reason about, but nothing can be shared for reading.

## Evidence and gaps

- **Read:** README, spec sections 1, 3, 5, 9 and 10 and parts of 7 and 11, the ownership, prior-art, nested-growth and child-threads notes (in part), the implementation notes on stacks, bounds checks and audit findings, the translation guide and benchmark summary. I did not build or run it.
- **Safety.** The implementation notes (§11) list nine audit findings, now marked resolved. Three allowed a stale or corrupted read: an overflowing length field, a shrink hidden in a field default, and stores through a slice parameter that the caller never saw. The model is sound on paper; the checker is large and had real holes.
- **Speed.** The README reports 3.3x idiomatic C++, 1.16x hand-optimised C++ and 1.12x the best safe Rust, as an average over sixteen benchmarks, using the fastest Goose version of each. The report also lists its losses. The benchmarks are the project's own.
- **An outside data point.** Ent's author [used Goose for plug-in functions](https://github.com/mzaks/ent-lang/blob/main/docs/devlog/12-goose-and-device-languages.md) and measured C, Rust and Goose within about 20% of each other on that kind of work. They also found that Goose functions with a growable local can't be called from several C threads, since the data stacks belong to the program.
- **Only planned or experimental:** `linear` handles, coroutines, `par for`, growing a nested value in place, and a WebAssembly target.
