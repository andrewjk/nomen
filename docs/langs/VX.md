# Vx

Vx is a compiled systems language for programs that run across CPUs, GPUs and AI accelerators. Where a value lives (`Memory::GPU_HBM`) and where code runs (`Topology::GPU[0]`) are part of the type system, so reading device memory from the host is a compile error. Under that sits a Rust-like language with ownership, no lifetime annotations, and contracts checked by a solver. It targets x86-64, ARM64, NVIDIA and Apple GPUs, and the Apple Neural Engine. The project calls 0.0.7 an early research compiler.

Repo: [vx-lang/Vx](https://github.com/vx-lang/Vx) · Site: [vxlang.org](https://vxlang.org) · 340 stars · created 2026-09-09, last push 2026-12-24 · Apache-2.0 with LLVM exceptions, per the README (GitHub doesn't classify it) · written in Rust, with C++ for its MLIR passes · read at `43fc16f`

## How it differs from Nomen

| Area                   | Vx                                                                                                          | Nomen                                                                     |
| ---------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Main subject           | Placing data and work on devices                                                                            | Applications, tools and services                                          |
| Machine model          | Machine files declare memories, sizes and links; the compiler checks capacity and routes                    | None                                                                      |
| Contracts              | `requires`, `ensures`, loop and struct `invariant`, proved with an SMT solver (an automatic theorem prover) | Constraints on parameters, fields and variables, proved by built-in rules |
| Borrowing              | `&T`, `&mut T`, a borrow ends at its last use. What a result borrows is read from the function body.        | `ref`/`view`, with `ref out` and field effects in the signature           |
| Errors                 | `Result<T, E>` and `?`, which doesn't convert the error                                                     | `T ! E`, with error sets that combine                                     |
| Types on code          | Return types, `self` types and closure parameter types are all written                                      | Lambda types and many returns inferred                                    |
| Derives and attributes | None                                                                                                        | Derive traits by reflection, attributes                                   |
| Packages               | Not built yet                                                                                               | Git dependencies with a lockfile                                          |
| Back end               | MLIR and LLVM 22                                                                                            | C, its own AArch64, JavaScript                                            |

**The contracts reach further, and cost more.** Vx can prove `ensures return == n` through a loop, given an invariant. It needs a solver at compile time; when none can start, invariants go unchecked, with a warning. Nomen's constraints cover less, but they are fast and need nothing installed.

**Vx documents its guarantees unusually well.** [Its guarantees page](https://github.com/vx-lang/Vx/blob/main/www/book/src/guarantees.md) lists each concurrency promise, where it stops, and how it was checked: a Lean proof, a model checker or a test. It says plainly that most proofs are about a model, not the compiler.

## A taste

A fact about two fields, stated once. From the [contracts chapter](https://github.com/vx-lang/Vx/blob/main/www/book/src/contracts.md):

```rust
struct Interval {
    lo : i64,
    hi : i64,

    invariant lo <= hi,
}
```

Nomen can already write this as a field constraint:

```nomen
struct Interval {
    var int lo
    var int hi: hi >= lo
}
```

## Worth adapting

1. **Make field constraints hold, then use them (small for the hole, medium for the rest).** Vx keeps an invariant true at every return and call, and gives it to every function that receives the type. Nomen does neither fully. I checked these with `nomen check` on the current source:

   - `Interval(5, 1)` is an error, as it should be.
   - With `var s = Interval(1, 5)`, the line `s.lo = 10` is **accepted**. Only the constraint on the assigned field is checked, not others that mention it.
   - A function taking a struct whose field says `start >= 0` can't pass `s.start` to a parameter needing `>= 0`. It reports `parameter_constraint_not_verified`, even when the field is `const`.

   The first fix is to check every constraint in the struct that names the assigned field, or to reject constraints that name a mutable sibling. The second is to treat a field's constraint as a known fact when the field is read. That removes guards in callers, and is the field version of the named types in [BLOOD.md](BLOOD.md) item 4. Updating two linked fields needs a rule for the moment between the writes. Assigning a whole new value is the simple answer, and needs no solver.

2. **Generate valid programs to test the checker (medium).** [vx-gen](https://github.com/vx-lang/Vx/blob/main/docs/discussions/vx_gen_fuzzer.md) builds random programs that are valid by construction, so any refusal is a compiler bug. It also makes edits that keep the meaning, plants one mistake that must be caught, and shrinks failures by shortening the list of random choices rather than the text.

   Comparing the C and AArch64 output, as mentioned in BLOOD.md item 1, finds code generation bugs. This finds false errors and missed errors as well. Nomen's ownership and constraint rules are where both would hurt most. A small generator covering structs, `mv`, `ref` and constraints is enough to start.

3. **A guarantees page (small).** For memory safety, data races, bounds, deadlocks and integer overflow: what Nomen promises, where it stops, and what tests it. [MEMORY.md](../MEMORY.md) and [ASYNC.md](../ASYNC.md) hold much of this already, including the blind spots of the deadlock detector. It fits [ULTRA.md](ULTRA.md)'s advice to say what wasn't checked.

4. **Name the caller in `panic` (small to medium).** A Vx function can end its parameters with `at : Caller`. A call that leaves it out passes its own file, line and column. So `unwrap` reports the user's line, not the library's. In Nomen this could be a default argument that the compiler fills in, and would help assertion helpers in tests too. It is cheaper than the stack traces suggested in [H.md](H.md), and useful without them.

`vx-api diff` prints what changed between two versions of a library and the smallest safe version bump, along with what it did not compare. That is the API check in [SWEAT.md](SWEAT.md) item 3, with the bump level as a good addition.

## Not worth adapting

- **Placement in types, machine files and tensor types.** They are the reason Vx exists, and nothing in Nomen's current goals needs them.
- **An SMT solver.** It adds a large dependency, and proofs can succeed or fail for reasons a user can't see. Nomen's simple rules are easier to predict.
- **Borrows inferred from function bodies.** Vx's own [design note](https://github.com/vx-lang/Vx/blob/main/docs/discussions/borrow_facts_in_contracts.md) names the problem: editing a body can break callers. Nomen's `ref out` and `{ fields }` keep the fact in the signature.
- **`Result` without error conversion.** Every mismatch needs `map_err`. Nomen's error sets are better.
- **Autodiff and correctly rounded maths.** Good work, for a different audience.

Vx stops a deadlocked program with a report of who waits for whom. Nomen already does this for tasks and shows the holder of a mutex. Vx's extra step is recording which task holds each end of a channel, so the report can name the cycle. It is worth a look only if the current dump proves hard to read.

## Evidence and gaps

Read: README, the book's contracts, ownership, errors, guarantees and Rust-programmer chapters, parts of the design notes on invariants, borrow facts, deadlock reports and vx-gen, and one test program. The GPU and tensor parts got only the README.

- I ran none of Vx. The Nomen results above come from running `nomen check` on small files.
- The README reports over 1,200 Rust tests and 2,200 test programs, and says its placement checks were compared with real CUDA failures on an NVIDIA A100. I didn't check either.
- The invariants note is marked "proposed", but the book documents the feature as working.
- vx-gen is marked as implemented in part.
