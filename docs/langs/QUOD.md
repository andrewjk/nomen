# Quod

Quod (Quodlang) is a verified language for agents. Contracts are proved with the Z3 solver, as in Dafny, and must also be **complete**: if two different results could satisfy a contract, the program doesn't compile. Proved code becomes Python, C# or Rust. It is meant for the rules inside an ordinary application, such as prices, rights and dates. The compiler is written in Quod and proves itself.

**Facts.** [quod-lang/quodlang](https://github.com/quod-lang/quodlang), [site and playground](https://quod-lang.github.io/quodlang/), 1 star, created 2026-10-21, last commit 2026-12-23, Apache-2.0, compiler in Quod (the first one, in F#, is kept). Read at `eda4ff0` (1.6.0). Not run. Nomen results marked _(ran)_ come from this branch's compiler.

## How it differs from Nomen

| Area           | Quod                                                                         | Nomen                                           |
| -------------- | ---------------------------------------------------------------------------- | ----------------------------------------------- |
| Purpose        | A proved core, called from another language                                  | Whole native programs                           |
| Memory         | Immutable values; the target language manages memory                         | Owned values and borrows                        |
| Contracts      | Checked against the body, and must decide the result                         | Facts for the prover; may say little            |
| Can't decide   | An error with a reason; the completeness check only warns                    | An error                                        |
| Loops          | Hand-written `invariant` and `decreases`                                     | Facts found by the compiler                     |
| Integers       | `int` is unbounded in proofs; `i32` and `i64` must be proved not to overflow | Fixed width, wrap                               |
| Interfaces     | Carry contracts; each implementation is proved to keep them                  | Traits; constraints aren't compared (see below) |
| Outside access | Only through a capability passed as a parameter                              | Any code                                        |
| Agent tools    | `quod mcp`, JSON diagnostics                                                 | Language server, stable error codes             |

**Verified isn't the same as meaningful.** The authors asked a small model for verified Dafny. By their count, 5 of 8 contracts passed while saying almost nothing. Quod's answer is to ask the solver a second question: can two results both satisfy this contract? If so, it prints an input and both results. Freedom must be declared with `loose`. This doesn't make a contract _right_, and Quod says so.

**What happens when the solver gives up.** An undecided proof is an error, with the solver's reason. The limit counts solver steps, not seconds, so a slow machine gets the same verdict most of the time. `--runtime-checks` builds anyway, with contracts checked at run time in the functions that weren't proved, and names them. An undecided _completeness_ check is only a warning.

**What is trusted.** Z3, the conditions sent to it, and the three translators. The translators are tested against the evaluator, not proved. In C# and Rust, plain `int` is 64-bit by default and stops on overflow, which the proof didn't foresee. The README reports four adversarial reviews by a language model, which found several false proofs, since fixed.

**Did completeness help?** Its own [held-out study](https://github.com/quod-lang/quodlang/blob/eda4ff0/bench/runs/t7-heldout/report.md) of 72 runs found no measurable gain in correct contracts, because none of the accepted ones was wrong. It also corrected two of its own reported bugs. That is unusually honest, and a reason to take the idea as promising and unproven.

## A taste

This is refused, with `x = 0, lo = -1, hi = 0` and the two results `0` and `-1`:

```quod
fn clamp(x: int, lo: int, hi: int) -> int
  requires lo <= hi
  ensures lo <= result <= hi
{ if x < lo { lo } else if x > hi { hi } else { x } }
```

In Nomen the same contract is enough, because callers want the range:

```nomen
func clamp = (int x, int lo, int hi: hi >= lo, out int: out >= lo && out <= hi) { ... }
```

## Found in Nomen on the way

Quod's rule for interfaces is that an implementation may ask no more of its callers than the interface does. I tried that here. Nomen has no such rule, and **a parameter constraint disappears when a function is called indirectly** _(ran)_:

```nomen
func third = (int i: i >= 0 && i < 3, out int) {
	const xs = [10, 20, 30]
	return xs.at(i)
}

func apply = (func (int, out int) f, int n, out int) {
	return f(n)
}

apply(third, 4000)      // accepted; reads element 4000
```

- **Function values.** The program above passes `check`, prints a stray value on aarch64 and crashes on C. SPEC lists what is compared for a function value (parameter count, types, result). Constraints aren't on the list.
- **Traits.** `struct Three : Pick` may add `i >= 0 && i < 3` to a method that the trait declares with a plain `int i`. A call through a `Pick` parameter with 4000 is accepted, with the same results.
- **Generics are fine.** `p.pick(i)` with `T = Three` is checked per instantiation and rejected.

## Worth adapting

**1. Constraints must survive an indirect call.** _Small to reject, medium to support. New; a soundness fix._ The rule is the usual one for replacing a function: the replacement may accept more and promise more, never the reverse.

- **First step:** make it an error to use a constrained function as a function value, or to add a parameter constraint to a trait method that the trait doesn't state. A lambda that guards the value first is the workaround.
- **Later:** let a trait method state the constraint, check each implementation against it, and check calls through the trait. Function types could carry constraints in the same way.
- Result constraints need the reverse rule. An implementation must promise at least what the trait does.
- `core/` may already do this somewhere, so count the uses before choosing.

**2. Know which way a contract changed.** _Small to medium. New._ `quod seal` records public contracts in a text file for a person to commit. Later, a change must be proved at least as strong, and even then a person accepts it. The [reference](https://github.com/quod-lang/quodlang/blob/eda4ff0/spec/quod-0.1.md) gives the test: ask no more of callers, and lose nothing that was promised.

The sealing ceremony is too much for most Nomen code, but the comparison suits packages. In Nomen a constraint is part of the API: tightening `n >= 0` to `n > 0` breaks callers at compile time. `nomen docs --json` already writes each `pub` signature with its constraints _(ran)_. `nomen docs --compare <old api.json>` could sort changes into compatible and breaking, using the prover to compare constraints and calling anything it can't compare breaking. That gives `BREAKING:` lines evidence, and pairs with the list of breaking changes in [MAXON.md](MAXON.md) item 1.

**3. Run a counterexample before showing it.** _Adds to SUMMARY item 12._ Quod marks each one `run` (the function was run on that input and broke), `solver` or `unconfirmed`. It also tries small inputs before asking the solver. Our version would guess inputs from known facts, and some guesses would be impossible. The label tells an agent whether to fix the code or add a hint.

**4. Keep open holes in the test suite.** _Small. Adds to SUMMARY item 3._ Its [attack tests](https://github.com/quod-lang/quodlang/blob/eda4ff0/tests/attacks/attacks.py) are marked "holds" or "open". An open one is expected to fail. When it starts to pass, the run reports that and exits with an error until someone moves it. FOLLOWUP.md's soundness bugs should be tests of this kind today, before they are fixed.

**5. Reject a contract nothing can satisfy.** _Adds to SUMMARY item 6._ Since 1.6, Quod says when two guarantees contradict each other, not that the code is wrong. Nomen accepts `int i: i > 5 && i < 3` with only a warning that the function is unused _(ran)_. For simple integer bounds, checking that some value exists is a few lines.

## Not worth adapting

- **Complete contracts.** Quod's contract is the whole specification. Nomen's is one useful fact, and `out >= 0` is worth stating alone. Requiring completeness would push people to repeat the body, a habit Quod now warns about.
- **Hand-written loop invariants.** Its binary search needs three and a `decreases`. Learn more facts instead ([FIRE.md](FIRE.md)).
- **Z3.** Same reasons as in FIRE.md. The study also hit a hang, with one solver process reaching 23 GB.
- **Capabilities as parameters.** Every caller has to pass them along.

## Evidence and gaps

- Read: README, most of the reference (functions, integers, interfaces, verification, completeness, sealing, diagnostics), related work, the held-out protocol and part of its report, the 0.4 and 1.6 release notes, and the start of the attack tests.
- "The compiler proves itself" means no bad index, no zero divisor, preconditions met and termination. About 270 of 3,607 functions also state something about their result. It doesn't mean the translation is proved correct, and the README says so.
- All study results are the project's own.
