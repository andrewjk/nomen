# Sweat

Sweat is a systems language with value semantics, reference counting and escape-free borrows, written for people and coding agents to share. It is self-hosted, writes its own executables without LLVM, a C library or an external linker, and ships a very large toolchain in one binary. Linux x86-64 is the main target. Linux ARM64, macOS on Apple silicon, Windows x64, WebAssembly and UEFI have varying support. It calls itself alpha, and its [readiness page](https://github.com/taserob/sweat-lang/blob/main/docs/READINESS.md) says memory safety and security still await outside review.

Repo: [taserob/sweat-lang](https://github.com/taserob/sweat-lang) · Site: [sweat.sh](https://sweat.sh) · 14 stars · created 2026-12-16, last push 2026-12-24 · MIT · written in Sweat (GitHub labels it GLSL) · read at `10936e3` (1.2.4)

## How it differs from Nomen

| Area                       | Sweat                                                                                                                                | Nomen                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| Assignment                 | `let b = a` shares a string or list and copies it on the first write. Resources such as files move.                                  | A named owner needs `mv` or `.copy()`; plain structs copy       |
| Borrows                    | `ref` and `inout`, for parameters and short-lived locals. They can't be returned or stored.                                          | `ref` and `view`; a function can return either                  |
| Reference counts           | Yes, with redundant ones removed by the optimizer                                                                                    | None                                                            |
| Overflow, bounds, division | Trap in every build                                                                                                                  | Overflow wraps; bounds and divisors are proved at compile time  |
| Contracts                  | `requires` runs in release too, `ensures` in debug. An optional verifier reports each clause as proved, refuted or left to run time. | Constraints must be proved, or it doesn't compile               |
| Errors                     | `fails E`, `fail`, `?`, and `f() else fallback`                                                                                      | `T ! E`, `!`, `!!`, `try … catch`                               |
| Effects                    | `io`, `async`, `unsafe` and `fails` in the signature, plus user-defined effects                                                      | Only errors and field effects are visible; no `async` colouring |
| Cleanup                    | `Drop`, block-scoped `defer`, `with`                                                                                                 | `#destroy`, `with` for locks                                    |
| Tests                      | Unit, property, simulation, fuzzing, allocation budgets, coverage                                                                    | Unit tests, benchmarks, leak audit                              |
| UI                         | A software-rendered toolkit with headless snapshots                                                                                  | Native AppKit controls                                          |

**Costs are hidden in different places.** Sweat lets you write `let b = a` and decides between a move, a shared count and a later copy. It then gives you tools to find the copies: `sweat query copies`, and `copy_bytes` in test reports. Nomen makes the author write the copy. Sweat reads more lightly, but it needs those tools because the source doesn't show the cost.

**Borrows stay simple by doing less.** A Sweat borrow never leaves the call or scope that made it, so there are no lifetimes, and also no `view` return. Its answers are shared slices, callbacks (`xs.with(i, f)`) and copies. Nomen's `ref out` and `view` returns cover those cases with neither a count nor a callback.

**The size is worth noticing.** The specification's early sections promise a small core and list effect handlers and macros as non-goals. Section 25 then describes algebraic effects with resumable continuations. The repository is eight days old by GitHub's date.

## A taste

Adapted from the [spec](https://github.com/taserob/sweat-lang/blob/main/SPEC.md) and frame-metrics package:

```sweat
@realtime
fn process(inout buf: [F64; 64], g: F64) -> Unit {
  var i: USize = 0usize
  while i < 64usize {
    buf[i] = buf[i] * g      // fine: no allocation, lock or system call
    i += 1usize
  }
}
```

## Worth adapting

1. **A real-time contract that shows the path to the violation (medium).** `@realtime` promises that nothing reachable from the function allocates, frees, blocks, does I/O or calls an unknown function value. The compiler walks the call graph and reports the shortest chain, such as `via cb -> f -> g`. Only the root needs the mark, and `@realtime_assume` covers trusted leaves ([spec, section 11.1](https://github.com/taserob/sweat-lang/blob/main/SPEC.md)).

   This is a better shape than H's `@[nogc]` ([H.md](H.md), item 1), where every callee must be marked. Marking the root alone avoids the spread that [ULTRA.md](ULTRA.md) measured for effect lists. Freeing counts too, which people forget: in Nomen a scope exit can run a chain of `#destroy`. A possible form:

   ```
   pub realtime func step = (ref self {}, float dt) { … }     // proposed
   ```

   It would touch the checker (a walk over calls after generics are specialized), implicit destroys, trait calls (every conforming type counts), and `System`, whose raw blocks need a trusted mark. The cost of root-only marking is that a library can break a caller by adding an allocation. Letting a `pub` function carry the mark as a promise covers that.

2. **Allocation counts and budgets in `nomen test` (small to medium).** Sweat reports count, bytes, peak and bytes copied per test, and a limit fails the test at the first allocation past it ([guide](https://github.com/taserob/sweat-lang/blob/main/docs/TEST_ALLOCATIONS.md)). BLOOD.md suggests the budget ("Smaller things"). Two details are worth adding to it: peak and cumulative bytes are separate limits, and a missing number is reported as missing, never as zero. `--trace` and `--audit` already count allocations, so this is mostly plumbing. Do it before item 1. It gives most of the value and shows whether anyone wants the static version.

3. **A public API check (small).** `sweat api-check --snapshot` saves a package's public signatures and contracts. `--check` later compares them and marks removals and wider effects as breaking. `nomen docs --json` already writes `docs/api.json`, so Nomen needs a comparison and a `--check` mode. Our signatures say more than most (constraints, `ref self { data }`, `out:` effects, error sets), so the diff would catch changes that a type-only tool misses. The first user would be `core/` itself, when writing `BREAKING:` lines.

4. **Show both sides of a failed comparison (small to medium).** `assert twice(7) == 15` reports left 14, right 15. Nomen's `t.expect(cond, "msg")` receives only a `bool`, so the message has to contain the values. A `t.expect_eq(actual, expected)` for `Equatable, Stringable` types would do it without compiler work, though trait bounds on a function's own type parameters are still a gap (see [FOLLOWUP.md](../../FOLLOWUP.md)). The alternative is for the harness to rewrite a comparison passed to `expect`.

5. **Search the installed docs from the command line (small).** `sweat context std.collections.lower_bound --budget 300` prints the declaration, its docs or a diagnostic's explanation, up to a size limit. This extends the `nomen show` idea in BLOOD.md and `nomen spec` in ULTRA.md: one command that accepts a name or an error code. The error catalogue and `api.json` hold the data.

Sweat has also built several things BLOOD.md recommends: property tests with replay (item 1), virtual time (item 2), native dependency grants (item 5) and `test --affected` (item 7). Its [comparison page](https://github.com/taserob/sweat-lang/blob/main/docs/LANGUAGE_COMPARISON.md) credits Blood for them and lists each one's limits, so it is a useful second implementation to read when we start. Its `defer` rules (section 12.8) are clear as well: last in, first out, before the scope's drops, with no `return` or propagation inside.

## Not worth adapting

- **Copy on write.** It needs reference counts, and it hides copies.
- **`requires` as a run-time check in release.** Nomen's constraints are the stronger version. The proved/refuted/residual report only makes sense when the residue is allowed to run.
- **Terse forms** such as `#s` for length, `cond ? a : b`, `sum i=1..10: i` and `var table[257], best`. Each is a second way to write something, which works against the stated goal of one canonical form.
- **Effects with resumable handlers.** Large, and unrelated to our problems.
- **A self-drawn UI toolkit.** Same reason as in BLOOD.md. One part does transfer: a semantic snapshot of a window (roles, labels, focus, frames) that a test can compare. AppKit's accessibility tree could supply it for `System::Controls`.
- **Its own linker, and standard library packages for everything.** Different priorities.

## Evidence and gaps

Read: README, about a quarter of [SPEC.md](https://github.com/taserob/sweat-lang/blob/main/SPEC.md) (goals, control flow, memory, safety argument, contracts, real-time), and all or part of the pages on workflows, allocation tests, readiness, language comparison, the UI package and frame metrics.

- Nothing was run. Performance and test results are the project's own.
- The spec says the native implementation doesn't yet enforce all of the cancellation, transfer and task rules it describes.
- `defer` is rejected on macOS and Windows targets in this version.
- I didn't look for programs that slip past `@realtime`. The spec does say what the check ignores: stack depth and trusted functions.
