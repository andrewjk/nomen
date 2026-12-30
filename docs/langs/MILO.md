# Milo

Milo is a compiled, memory-safe systems language with no garbage collector and no lifetimes. A reference can only be a function parameter: it can't be returned, stored or kept, so it can't outlive what it points to. Contracts (`requires`, `ensures`, `invariant`) are part of a signature. `milo prove` proves them with Z3 or gives the input that breaks them, and whatever isn't proved is checked at run time in every build. It is one of the nearest languages here to Nomen in what it wants, and it differs most in what happens when a proof fails. It is seven months old but well used: its README counts over 250,000 lines of Milo, including a JavaScript engine, emulators and a port of its own compiler.

[Repo](https://github.com/milo-language/milo) · [docs](https://milo-language.github.io/milo/) · 37 stars · created 2026-05-14, last push 2026-11-20 · MIT · compiler in TypeScript, through LLVM · read at `ad4210e`

## How it differs from Nomen

| Area                      | Milo                                                                            | Nomen                                                                 |
| ------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| References                | Parameters only                                                                 | `ref` and `view`; a view can also be a local, a result or a field     |
| Pointing into other data  | A slice inside one function; otherwise an index, a `Span` or an arena handle    | A `view`, tied to its owner                                           |
| Changing an argument      | Marked at the call: `f(&mut x)`                                                 | Marked at the call: `f(ref x)`                                        |
| Moves                     | Not marked                                                                      | Marked with `mv`                                                      |
| Reading an element        | Copies it, deeply; an error if it owns a resource                               | A view, or an explicit `.copy()`                                      |
| Index out of range        | Stops the program in every build                                                | Proved, or a named alternative (`at_or`, `at_or_null`, `at_or_panic`) |
| Integer overflow          | Stops the program; `wrappingAdd`, or `@wrapping` on a function or file          | Wraps                                                                 |
| Contracts                 | Any `requires` and `ensures`, loop and struct invariants, `old(e)`, `decreases` | Constraints on parameters, results, fields and variables              |
| A contract it can't prove | Checked at run time                                                             | Compile error                                                         |
| Prover                    | Z3, installed separately and run by its own command                             | Built in, part of every check                                         |
| Tasks                     | Many tasks on one thread, no `async`; `Promise.blocking` for a real thread      | `async { }` blocks, with coroutines and threads                       |
| Unsafe code               | `unsafe { }` blocks                                                             | None in user code                                                     |

### Proved or checked

Milo's rule is that a clause in a signature is never decoration. If it isn't proved, it runs. So adding a contract never stops a program from building, and the prover can be a separate step.

The cost shows in its own figures. With `milo prove --rte`, which tries to prove that no index, division or sum can fail, [35% of 4,056 places](https://github.com/milo-language/milo/blob/main/docs/verification-roadmap.md) in its library and embedded examples are proved. The rest keep their run-time check. Nomen has no such remainder for indexes, because it refuses the program, but it pays with guards that the programmer has to write.

Milo also has a [proof in Lean](https://github.com/milo-language/milo/blob/main/proofs/README.md) that its contract rules are sound. It covers the rules, not the compiler, and not memory safety.

### What parameter-only references buy

A function can be checked by itself, since nothing outside it can point at its values. Tasks can't share a reference either. The price is stated plainly: a parser can't hold a view of its input, and a tree with parent links has to be an arena with handles. Nomen's stored views allow both, and need the owner tracking in [BORROW.md](../BORROW.md) to do it.

## A taste

From the README. The prover finds the bug:

```rust
fn clamp(x: i64, lo: i64, hi: i64): i64
    requires lo <= hi
    ensures result >= lo && result <= hi
{
    if x < lo { return lo }
    if x >= hi { return x }    // bug: should return hi
    return x
}
```

```text
✗ [postcondition] clamp: failed — counterexample: x = 0, lo = -1, hi = -1, result = 0
```

## Worth adapting

### 1. Don't let a view of a global, or a fact about one, cross a wait (medium)

**Milo.** A task that waits lets others run, and they may change a global. So a view of a global's element [can't be live across a call that may wait](https://github.com/milo-language/milo/blob/main/docs/language-reference.md). The compiler works out which calls may wait: one runtime function is marked `@parks`, and so is everything that reaches it. Milo added the rule after a real use after free.

**Done** (2026-12-30), as described under "In Nomen", except for threads.

**Nomen before.** There was no such rule, and it was a hole. The checker accepted this:

```
var List<string> names = List()

func empty = () { names.clear() }

func read = () {
    if names.length > 0 {
        view first = names.at(0)
        Coroutine.yield()
        Console.write_line(first)      // `names` was cleared during the yield
    }
}

pub func main = () {
    names.push("number \{names.length}, long enough for the heap")
    async {
        Coroutine(read()).start()
        Coroutine(empty()).start()
    }
}
```

I ran three forms of it on the C backend under AddressSanitizer, with coroutines on one thread (`Coroutine.set_cooperative(true)`):

| Held across the yield                       | Result                                     |
| ------------------------------------------- | ------------------------------------------ |
| A view of an element                        | Reads freed memory                         |
| `if xs.length > 50`, then `xs.at(50)`       | Crashes                                    |
| The element of a `for` loop over the global | Prints a string that was freed as `(null)` |

A direct call that changes the list was already caught ("Borrow 'first' was invalidated by a mutation of its owner"). Only the change made by another task was missed.

**In Nomen.** Treat a call that may wait as a call that may change any global:

- Work out which functions may wait, from the runtime's own waiting functions upwards. `callee_effects.ts` already carries what a function does to its callers.
- At such a call, end every view of a global, and forget every fact about one, as already happens for a call that writes it.
- To accept more, do it only for globals that some function writes after startup. A global filled once and then read stays free to use.
- Threads are a harder case, since another thread can change the global at any moment, not only at a wait. The [task race warning](IYI.md) is the place for that.

### 2. Property tests that reach real states (small to medium)

**Milo.** `milo test --contracts` writes a test for each function with a contract, using `requires` to filter random inputs and `ensures` to judge the result. The [interesting part](https://github.com/milo-language/milo/blob/main/docs/testing.md) is how it makes a struct. It never fills in fields, since that builds values no program could have. It calls one of the type's constructors, then up to eight random functions that change it, each only when its own `requires` allows. A test whose inputs were all rejected is not a pass.

**In Nomen.** This settles the open question in [SUMMARY.md](SUMMARY.md) item 18, which so far covers only numbers. Nomen's constraints are already the filter. Build a value with `#init`, then call its `ref self` methods with arguments that meet their constraints. `Queue`, `Map` and `SortedMap` would be good first subjects.

### 3. One table of how every container behaves (small)

**Milo.** [aliasing-matrix.golden.md](https://github.com/milo-language/milo/blob/main/tests/aliasing-matrix.golden.md) has a row for each kind of container and a column for each risky operation, such as changing it while borrowed. A test regenerates it and fails on any difference. It came from a rule that was enforced for fields but not for indexes.

**In Nomen.** Several holes found for these pages had that shape: a rule that held for one kind of source and not for another. Rows could be a local, a field, a `ref` parameter, a global, a tuple and an element of a list. Columns could be push while viewed, move while viewed, and view then wait. The last column would have shown item 1.

### 4. A filter that matches nothing should fail (small)

**Milo.** A `-t` pattern that matches no test exits with 1: "a mistyped filter is not a green run".

**Nomen today.** `nomen test -f zzz` prints `Found 0 test file(s)` and `0 passed`, and exits with 0. A typo in a CI script would pass forever.

**In Nomen.** Exit with 1 when a filter was given and matched nothing. A folder with no tests and no filter can keep exiting with 0.

### 5. Known holes as tests (small)

**Milo.** A program that shows an open hole goes in the test folder and is listed in `known-red.txt` with a reason. Normal runs skip it, the AddressSanitizer run still fails on it, and a listed program that starts to pass is an error until it is taken off the list.

**In Nomen.** The holes in `FOLLOWUP.md` are described in words, so nothing says when one closes. The failing tests in `test/spec/` already work this way for missing features.

## Considered and rejected

- **Checking unproved contracts at run time.** It is a sound design, and most languages here choose it. In Nomen it would turn a compile error into a crash.
- **Parameter-only references.** Simpler than Nomen's views, but Nomen's library and programs rely on returning and storing them.
- **Record and replay.** Any Milo program can record its clock, files, network and task order, then [run again on the same answers](https://github.com/milo-language/milo/blob/main/docs/record-replay.md). It is impressive, and large: every call to the system needs a wrapper. Seeded task order (item 19) comes first.
- **Requirement tags traced to machine code** (`@req`, `milo trace`). Built for certified avionics and medical software, which Nomen doesn't aim at.
- **`@wrapping` on a whole file.** Worth remembering for item 48, but a mark on each operation shows the reader more.
