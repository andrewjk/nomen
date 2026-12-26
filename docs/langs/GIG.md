# Gig

Gig is a fork of Zig 0.17.1 that adds compile-time memory safety. It keeps `comptime`, error unions, explicit allocators and `defer`, and removes mutable pointers: safe references are always read-only, global variables can't change, and owned values change by being consumed and returned. It is for people who like Zig but want Rust's guarantees without `&mut` or lifetime names. The repository is ten days old, and much of the code and nearly all of the design and audit documents are written by AI models, by name.

[Repo](https://github.com/GigLang/gig) · 81 stars · created 2026-12-15, last push 2026-12-23 · MIT · compiler in Zig, with a port to Gig itself · Linux x86-64 is the only target its tests run on · read at `7050cb5`

## How it differs from Nomen

| Area                    | Gig                                                                       | Nomen                                                          |
| ----------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Mutable references      | None. `&T` and `[]T` are read-only                                        | `ref T`, and aliases may coexist; mutation invalidates borrows |
| Changing an owned value | `list = push(move list, 1)`; `with(move s, .{ .n = s.n + 1 })`            | `list.push(1)` through `ref self`                              |
| Ownership               | `unique T`, `move`, automatic `deinit`, runtime drop flags                | `mv struct`, `mv`, `#destroy`, owns-flags                      |
| Must be used            | `struct(.must_consume)`: dropping it silently is an error                 | `checked`, on enums and bitsets only                           |
| Returned borrows        | Inferred; `region(a) []u8` narrows it, and is part of the function's type | Rooted at `self`; not tracked for free functions (see below)   |
| Arenas                  | `region name { … }`, a lexical arena; escaping references are errors      | None built in; `Arena<T>` is a container                       |
| Shared immutable data   | `freeze(move x)` gives a `frozen T`, readable from any task               | An `async` block freezes a borrowed value until it ends        |
| Bounds                  | Runtime checks, on in all four build modes                                | Proved at compile time                                         |
| Globals                 | Constants only                                                            | Mutable globals allowed                                        |
| Unsafe                  | `unsafe { }` anywhere, `unsafe fn`                                        | System library only                                            |
| Concurrency             | `scope { spawn f() }`, `join`; fibers or OS threads                       | `async { }`, `Coroutine`, `Thread`, `Channel`, `Locked`        |
| Allocators              | Passed explicitly; identity checked at run time                           | None visible                                                   |

### No mutable references

This is the design's one big bet. If a reference can't write, then aliasing is harmless, and the only conflict left is between a borrow and an assignment to the variable it came from. The checker is much simpler than Rust's.

The cost lands on containers. `with` rebuilds the struct field by field today; reusing the storage is listed as future work. Any type that must change through a shared reference, such as a writer or a mutex, needs `.interior_mutable` and `unsafe` inside. Those types are where several of the holes below were found.

Nomen keeps `ref` and pays with invalidation. That is more convenient at the call, and it means every route that produces a borrow must be recorded. The next section is about exactly that.

### What the audits found

Gig publishes its [memory-safety audits](https://github.com/GigLang/gig/tree/gig/doc/audit), with a failing program for each problem. One model audits, a second checks the findings and the proposed fixes, and the first answers.

- [17 December](https://github.com/GigLang/gig/blob/gig/doc/audit/fable5.2-memory_safety-2026.12.17-zig-be248cc1-gig-704f13e0.md): nine ways to crash, double free or read freed memory without `unsafe`, plus one correct program that was rejected. The audit says it is incomplete, since most of its reviewers stopped early.
- [The second model](https://github.com/GigLang/gig/blob/gig/doc/audit/gemini4carbon-memory_safety-2026.12.17-zig-be248cc1-gig-3f552363.md) reproduced all nine, and found that seven of the proposed fixes were themselves incomplete or unsound.
- [21 December](https://github.com/GigLang/gig/blob/gig/doc/audit/fable5.2-memory_safety-2026.12.21-zig-be248cc1-gig-0a88b843.md): five more, found with 229 test programs and fixed with regression tests. It reports no hole in the core rules on moves, borrows and tasks. The `unsafe` code in the standard library was not reviewed line by line.
- Another [report from the 17th](https://github.com/GigLang/gig/blob/gig/doc/audit/astra6.3ultra-memory_safety-2026.12.17-zig-be248cc1-gig-704f13e0.md), on the same commit as the first, says Gig "passed all tested memory-safety requirements". Running the project's tests and trying to break the compiler gave opposite answers.

The causes are more useful than the count. Most apply to any checker of this kind:

| Cause in Gig                                                                       | The question for Nomen                                        |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| A field moved in one branch is forgotten where branches join                       | Are facts that first appear inside a branch kept at the join? |
| A function pointer type can promise a narrower borrow than the function keeps      | What does a call through a function value record?             |
| A method that changes its object through a read-only reference doesn't end borrows | Do any System types mutate through plain `self`?              |
| Copying a list of borrows loses what they borrow from                              | What does `.copy()` of a struct with `view` fields record?    |
| An annotation on a function with `unsafe` code is believed, not checked            | Are the field effects on `#raw` bodies right?                 |
| A check is off in a context "that never runs"                                      | What do dead `#if` arms and comptime skip?                    |

## A taste

Adapted from the repo's test of borrow lifetimes:

```gig
fn pickFirst(a: []u8, b: []u8) region(a) []u8 { _ = b; return a; }

const chosen = pickFirst(buf_a.asSlice(), buf_b.asSlice());
alloc.free(u8, move buf_b);          // fine: the result borrows only from `a`
std.debug.assert(chosen[0] == 11);
alloc.free(u8, move buf_a);
```

## Found on the way: a hole in Nomen

Asking the second question in that table of Nomen turned up a use after free. These were run on the current source (`213c5d78c`); the first also misbehaves in the released 0.17.4.

```nomen
import System

func same = (view int a, out view int) {
	return a
}

pub func main = (Init init) {
	var xs = List<int>()
	xs.push(7)
	view v = same(xs.slice(0, 1))
	for i of 0 .. 1000 {
		xs.push(i)               // moves the buffer v points into
	}
	for x of v {
		Console.write("\{x}\n")   // printed 2609, not 7
	}
}
```

Without the call to `same`, the compiler rejects the program with "Borrow 'v' was invalidated by a mutation of its owner". So the borrow is lost when a **free function** returns it. The cases I tried:

| How the view was obtained                       | How the owner then changed           | Caught |
| ----------------------------------------------- | ------------------------------------ | ------ |
| `xs.slice(0, 1)`                                | `xs.push(8)`                         | Yes    |
| `h.label()`, a method returning `self.name`     | `h.rename(…)`, a `ref self` method   | Yes    |
| `h.label()`                                     | `h.name = "…"`, a direct field store | **No** |
| `label(h)`, a free function returning `h.name`  | `h.rename(…)`                        | **No** |
| `same(s)`, for a `string`                       | `s = "…"`                            | **No** |
| `f(s)`, where `f` is a function-typed parameter | `s = "…"`                            | **No** |
| `V(s.slice(…))`, a struct with a `view` field   | `s = "…"`                            | Yes    |
| `.copy()` of that struct                        | `s = "…"`                            | **No** |

Views that leave a scope are still caught: assigning the result of a free function to a longer-lived variable is an error. Only invalidation is missing. `--audit` reported nothing for the program above.

The gaps look separate. For free functions and function values, the result should borrow from every argument it could point into ([GOOSE.md](GOOSE.md) item 2). For the direct store, the field written has to be matched against a borrow that came through a method. For `.copy()`, the copy's view fields should record the same sources as the original's.

## Worth adapting

### 1. Audit by attack, and publish it (small, repeatable)

**Gig.** Read the checker, write a program for each suspected weakness, and count it only if the compiler accepts the program and it misbehaves. Every finding becomes a test. A second reviewer checks the fixes.

**In Nomen.** docs/MEMORY.md has a "Known Soundness Gaps" section that currently lists nothing reachable. The table above took about a dozen small programs. Do a full pass with the same method, starting from the six questions, and keep the programs in one folder, `test/soundness/`, each with its expected error. A list of borrow sources against ways to mutate the owner is a grid that a script can fill in. Run each accepted program under AddressSanitizer, which catches this one ([WEIR.md](WEIR.md) item 1).

### 2. `checked` on an `mv struct` (medium)

**Gig.** `struct(.must_consume)` can't just go out of scope. It has to be moved into something that finishes it, on every path including errors. Goose has an experimental `linear` for the same purpose, and Blood has linear types too.

**In Nomen.** `checked` already means "you must deal with this value", but only for enums and bitsets. Allow it on an `mv struct`:

```nomen
// proposed
checked mv struct Transaction {
	mv Connection connection

	pub func commit = (mv self, out ! DbError) { ... }
	pub func rollback = (mv self) { ... }
}
```

Leaving scope while still holding one is an error, in place of a `#destroy` that has to guess between commit and rollback. The checker already tracks moves per path, including "moved on some paths". The work is in containers and errors: a postfix `!` that leaves early must have consumed it first, and a `List` of them can't be dropped. Start by not allowing them as elements or fields. It needs a consuming receiver (`mv self`), or a free function taking `mv Transaction`.

### 3. Wipe secrets on drop (small)

**Gig.** `struct(.wipe_on_drop)` zeroes the storage in a way the optimiser can't remove. Its docs admit that unnamed temporaries are missed.

**In Nomen.** I found no zeroing anywhere in `core/System/Crypto`. A library function `Crypto.wipe(ref Array<uint8>)`, and an `mv struct Secret` whose `#destroy` calls it, would be enough. No language change.

## Not worth adapting

- **No mutable references.** It would remove `ref self` and field effects, which are Nomen's answer to the same problem and nicer to use.
- **`region` arenas.** Useful where allocators are explicit. Nomen's scope already frees everything in it.
- **`freeze` and `frozen T`.** The one thing it adds is immutable data that outlives a block and is shared between tasks. A global or an `async` block covers most of that.
- **`unsafe` in user code.** Most of Gig's library problems were at that boundary. Nomen's is smaller.
- **Folds, spreads and array comprehensions.** They make up for the early lack of `var`, which Gig later added back.
- **Guaranteed tail calls.** Nice for interpreters, but a loop with a `match` serves.

## Evidence and gaps

- **Read:** README, [Gig compared to Zig](https://github.com/GigLang/gig/blob/gig/doc/gig-vs-zig.md), four of the audits (the two longest in part), one behaviour test, and parts of the keyword reference. I did not build Gig.
- **Not confirmed:** that the fixes hold. The audits' own test counts (391, then 684, then 700 passing) come from the project.
- **Platforms.** The LLVM backend isn't linked in the audited build, and OS-thread tasks are untested beyond Linux x86-64.
- **Documents disagree** on whether the compiler has been ported to Gig: the README says it has, and `gig-vs-zig.md` says the port hasn't started. Trust the README, which is newer.
