# Aver

Aver is a small, pure functional language for code that AI writes and someone else reviews. Examples sit directly under each function, effects are in the signature, and design decisions are part of the syntax. It runs on its own virtual machine and compiles to Rust and WebAssembly. Laws about pure functions can be exported to the Lean proof assistant. It says plainly that it will never be a general-purpose language.

**Facts.** [jasisz/aver](https://github.com/jasisz/aver), [averlang.dev](https://averlang.dev), 80 stars, created 2026-02-24, last commit 2026-12-22, MIT, compiler in Rust with an interpreter in Aver. Read at `24832ee` (0.41.0-dev). Not run.

## How it differs from Nomen

| Area          | Aver                                                                          | Nomen                                         |
| ------------- | ----------------------------------------------------------------------------- | --------------------------------------------- |
| Memory        | Immutable values                                                              | Owned values, borrows, mutation               |
| Integers      | Unbounded                                                                     | Fixed width, wrap                             |
| Control flow  | `match` and recursion; no `if`, loops or closures                             | `if`, `switch`, `match`, loops, closures      |
| Generics      | None for users                                                                | Yes                                           |
| Checked facts | Examples and laws in `verify` blocks; types built through a checking function | Constraints on parameters, fields and results |
| Can't decide  | "Declined": neither passed nor failed, and it fails the command               | "Cannot be verified", a compile error         |
| Division      | `Int.div` returns a `Result`, unless the divisor is a nonzero literal         | `b != 0` must be proved                       |
| Effects       | `! [Http.get]` in the signature; allowed hosts and paths in `aver.toml`       | Not in signatures                             |
| Concurrency   | `(a, b)?!`: independent parts, order not fixed                                | `async { }` with `Thread` and `Coroutine`     |
| Tests         | Beside the function; an untested pure function is an error                    | `*.test.nm` files                             |

**Three strengths of evidence, kept apart.** This is Aver's best habit.

1. `aver verify` runs the listed cases. A `law` runs every combination of the values you list, up to 10,000. Its guide calls that a finite check, not a proof.
2. `aver proof` states the law for all inputs and asks Lean. If no strategy works, the theorem is marked unproved, or the claim is declined and listed. Neither is reported as proved.
3. A WebAssembly build can carry a [certificate](https://github.com/jasisz/aver/blob/24832ee/docs/certification.md): a Lean proof about those exact bytes, checked by a separate program.

**What each one trusts.** For laws, the translation from Aver to Lean is trusted, and [lean.md](https://github.com/jasisz/aver/blob/24832ee/docs/lean.md) says so: a mistranslated law can be proved and still say the wrong thing. The defence is to run examples in both systems and compare. The certificate has limits too. It says that the bytes match the compiler's plan for a function, not that the function is right. Functions outside its supported set are listed as uncertified, and some helpers appear as assumptions. The basic level only covers calls that return.

**How this compares.** A Nomen constraint is a fact the compiler uses, so it must be right or memory safety fails. An Aver law is a claim about behaviour that nothing else relies on. That is why Aver can afford "not proved yet" and Nomen can't.

## A taste

Shortened from its README:

```aver
fn charge(account: String, amount: Int) -> Result<String, String>
    ? "Charges account. Returns txn ID or a human-readable error."
    match amount
        0 -> Result.Err("Cannot charge zero")
        _ -> Result.Ok("txn-{account}-{amount}")

verify charge
    charge("alice", 100) => Result.Ok("txn-alice-100")
    charge("bob",   0)   => Result.Err("Cannot charge zero")
```

In Nomen, with `error ChargeError { case zero_amount }`, the examples go in a test file:

```nomen
pub func test_charge = (ref Tester t) {
	t.expect((charge("alice", 100) !! "") == "txn-alice-100", "a normal charge")
	t.expect((charge("bob", 0) !! "none") == "none", "zero is refused")
}
```

## Worth adapting

**1. Warn when a coroutine runs too long without waiting.** _Small to medium. New._ Aver can count the steps a program takes [between two waits](https://github.com/jasisz/aver/blob/24832ee/docs/cli.md) and warn when a turn goes over a limit. The warning names the test case and the innermost function.

Nomen has the same problem and no tool for it. Coroutines share a small pool of workers (four by default, [ASYNC.md](../ASYNC.md)), and the runtime never interrupts one. A few long computations in `Coroutine(...)` can hold up every other task. NOMEN_AGENTS.md says to use `Thread` for that work, but nothing notices when you don't.

- The scheduler already knows when it resumes a coroutine and when the coroutine parks. In a `--trace` or test build, measure that gap and report the longest ones by task function.
- Start with a line in the `--trace` report: "`crunch` ran 340 ms without waiting; consider `Thread`".
- Use elapsed time for the report. Don't fail a test on it, because a loaded machine would make that flaky.
- It needs no language change, and is useful for the UI thread too.

**2. Say which results a test never saw.** _Medium. New._ `aver check` [warns](https://github.com/jasisz/aver/blob/24832ee/docs/diagnostics-slugs.md) when a function's examples never produce one of its possible outcomes, such as the `Err` side, an empty list, or one case of an enum. This is narrower than line coverage and easier to act on. Nomen knows the full set of cases for `T ! E` and for enum results. An instrumented `nomen test` could count which cases each `pub` function returned and print the ones never seen: "`charge` never returned `.zero_amount`". Aver works from the examples' text. We would count at run time, because our tests aren't attached to a function. Make it a report on request, not an error.

**3. When a proof breaks, say what changed.** _Small, after the obligation record in [VERA.md](VERA.md) item 1._ Aver stores a hash of each law's proof and of every definition it depends on. When a law stops closing, `--compare-manifest` says whether its own text changed or a definition below it did. For Nomen, the useful form is in the corpus diff: "this index is no longer proved; its function is unchanged; `flow_bounds` is".

**4. Extreme inputs and answers.** _Adds to property tests (BLOOD.md item 1, SUMMARY item 18)._ `aver verify --hostile` adds boundary values to a law's own inputs, and replaces stubs for the clock, random numbers and other effects with awkward ones. Failures get a separate code, so a team can tell "our example broke" from "an extreme case broke". Trying the edge values first is already on our list. The separate code is new, and cheap.

**5. Compare two back ends through the examples.** Aver runs each example on its VM and, on request, in the exported Lean. We have three back ends and could do the same with `nomen test`. The write-up is in [INTENT.md](INTENT.md) item 2.

## Not worth adapting

- **Failing the build when a function has no example.** Good for a review-only language. In a systems language it produces filler tests.
- **`decision` blocks as syntax.** Comments and `docs/` do this. The checked part, that the names in a decision still exist, isn't enough to justify a keyword.
- **`(a, b)?!` for effects.** Aver doesn't check that the two sides are independent; its docs call it a contract nobody checks. Nomen should close its own task races first (SUMMARY item 5).
- **Host and path limits in a config file.** These act at run time. The first step for us is the dependency report in BLOOD.md item 5.
- **Certificates for compiled code.** Impressive, but they cover pure functions in a small set of shapes, and need a Lean toolchain. Our back ends would need a formal model first.
- **No mutation, closures or loops.** They make its proofs possible, and would remove most of what Nomen is for.

## Evidence and gaps

- Read: README, the language guide on `verify`, common objections, diagnostic codes, the parts of the command-line guide on `verify` and budgets, about half of the Lean document, and the start of the independence and certification documents.
- I didn't check the certificate's Lean code, or how much of a real program it covers.
- Its study of how readable Aver is to an AI reviewer is a separate repository, which I didn't read.
- One gap it admits: nobody has measured which language features the "run it twice" examples reach.
