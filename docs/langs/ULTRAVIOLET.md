# Ultraviolet

Ultraviolet is a systems language about making authority visible. Every reference says whether it is read-only, exclusive or shared; every function that touches the outside world must be handed the right to do so; shared data can be reached only while holding a statically checked "key". It is specified first, in a very large formal document, and compiled through LLVM by a compiler written in C++. It targets Linux and Windows on x86-64 and macOS on Apple Silicon. The README calls it public alpha and says not to depend on it.

**Facts.** [blacklight-foundation/ultraviolet](https://github.com/blacklight-foundation/ultraviolet), [ultraviolet-lang.org](https://ultraviolet-lang.org), 30 stars, created 2026-05-04, last commit 2026-07-03 (0.4.0-alpha), Apache-2.0. Read at `2880fdd`. Not run. No commits for almost six months.

## How it differs from Nomen

| Area             | Ultraviolet                                                                             | Nomen                               |
| ---------------- | --------------------------------------------------------------------------------------- | ----------------------------------- |
| References       | `const` (read, any number), `unique` (write, only one), `shared` (write, through a key) | Plain parameter, `ref`, `Locked<T>` |
| Ownership        | `move`; `unique` says nothing about who frees                                           | `mv`                                |
| Memory           | Arenas in the syntax: `region`, `frame`, `^value`                                       | Owned values freed at scope end     |
| Constraints      | `u32 \|: { self != 0 }`, may be named; proved, or checked inside `#dynamic`             | `int x: x != 0`, unnamed; proved    |
| Integer overflow | Panics                                                                                  | Wraps                               |
| Outside access   | Needs a value such as `$IO`, handed down from `main`                                    | Open to any function                |
| Shared data      | `%read` / `%write` blocks on a path; overlap is a compile error                         | `with(locked) (ref x) { … }`        |
| States           | `modal` types: methods exist only in some states                                        | Enums, or one type per state        |
| Tasks            | `parallel`, `spawn`, `dispatch`                                                         | `async { }`, `Thread`, `Coroutine`  |

**Overflow is what makes its proofs simple.** Both languages treat `i + j` as ordinary arithmetic when proving a bound. That is safe in Ultraviolet, because a sum that overflows stops the program before anyone uses it. Nomen wraps instead, which is why the same reasoning is a hole here ([FOLLOWUP.md](../../FOLLOWUP.md)). So we have two choices: teach the prover about wrap, or trap in the sums it relies on. The first keeps arithmetic free.

**Keys compared with `Locked<T>`.** A key is taken on a path, such as `world.chunks[i]`, rather than on a whole object, and the compiler drops the lock when it can prove no other task is involved. That is finer than `Locked<T>`. It also brings a small language of its own: coarsening marks, nested release, ordering options, speculative blocks. And the check is incomplete. The project's own audit reports that calling a method on a shared value [can skip the key check](https://github.com/blacklight-foundation/ultraviolet/blob/2880fdd/Docs/COMPILER_SPEC_AUDIT.md) (UV-AUDIT-0017), and that a caller holding a read key may call a function that writes (0044). `Locked<T>` can't fail that way, because the value is unreachable outside the block.

**Specification and compiler are far apart.** The specification says accepted safe programs have no data races. The audit, dated June 2026, lists 322 findings; about a third rest on reading the source rather than a failing program. Treat the design as a design.

## A taste

Adapted from the README:

```ultraviolet
public procedure worker(counter: shared i32) -> i32 {
    var observed: i32 = 0
    %write counter {
        counter = counter + 1
        observed = counter
    }
    return observed
}
```

The same in Nomen:

```nomen
func worker = (Locked<int> counter, out int) {
	var seen = 0
	with(counter) (ref c) {
		c = c + 1
		seen = c
	}
	return seen
}
```

## Worth adapting

1. **Give each rule in the specification a test, and check that the test is real (small to medium).** Every rule in Ultraviolet's specification has an identifier, and [a script](https://github.com/blacklight-foundation/ultraviolet/blob/2880fdd/Tools/ExtractObligationLedger.py) extracts them into a table of about 6,000 rows. Each maps to a program that must work or one that must be refused; there are over 1,300 files of refused source.

   Nomen tests every code block in SPEC.md, but not the rules stated only in prose. About 90 lines there say that something is an error or is rejected. Listing those and giving each a refused program is a contained job, and those rules are the ones safety rests on. It would feed the folder of programs that must fail ([SUMMARY.md](SUMMARY.md) item 3), and a check could fail when a new "is an error" sentence arrives without a test.

   **Copy the idea, not the scale.** The audit shows how the full version went wrong (findings 0291 and 0292). Accepted rules were counted as covered if their program ran, whether or not it tested the rule. One program was credited with 500 rules, and some tests only returned success. A test should count for a rule only if it fails when the rule is broken. For refused programs that is easy: name the expected error code.

2. **Evidence for two existing items.**
   - _Named constrained types_ ([BLOOD.md](BLOOD.md) item 4). `type NonZeroU32 = u32 |: { self != 0 }` is the form, with one rule we would need too: `self` for the value in a named type, the parameter's own name in an inline constraint. A stronger constraint is accepted where a weaker one is asked for.
   - _Tasks that write separate parts of one array_ ([BEND.md](BEND.md) item 1). Its list of reasons an access is safe without a lock includes "indexed by the loop variable of the parallel loop". That is the same simple rule as Goose's ([GOOSE.md](GOOSE.md) item 4): no arithmetic to prove, so it is the one to start with.

## Not worth adapting

- **Rights passed as values.** A function without `$IO` can't write a file, and rights can be narrowed (`restrict(root)`), which is a good property. But every caller up to `main` has to carry the value. It is the cost [SUMMARY.md](SUMMARY.md) warns about, and [ASYNC.md](../ASYNC.md) rejects its concurrency form. Limits per package ([BLOOD.md](BLOOD.md) item 5) give most of the benefit.
- **Three permissions on every type.** `const` is Nomen's plain parameter and `unique` is `ref`. Making `shared` a third kind of reference spreads locking through signatures; `Locked<T>` keeps it in one type.
- **`#dynamic`, a scope where failed proofs become run-time checks.** It is honest and easy to search for. In Nomen a guard, `at_or` or `at_or_panic` does the same for one access, and shows what happens on failure.
- **Modal types.** A method that takes one type with `mv` and returns another covers the common case ([KORU.md](KORU.md)).
- **Arenas in the syntax.** The compiler must then track which arena each pointer came from. Nomen's owned values avoid the question.
- **A formal rule for everything.** The handbook gives typing rules in logical notation for each feature. The gap between that document and the compiler is this project's main problem.

## Evidence and gaps

- Read: README, handbook chapters on permissions, authority (first part), refinement types, keys (most), parallelism (first part) and contracts (searched), the test suite's README, the rule table and its script, the compiler's audit (introduction, titles, and five findings in full), and parts of the contract prover. The specification itself I used only through the handbook.
- I didn't run the compiler. Whether the audit's findings have been fixed since June is unclear; the last release notes don't say.
- The count of SPEC.md lines is a text search, so it is approximate. The Nomen snippet was checked and run at `213c5d78c`.
