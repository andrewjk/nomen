# Vera

Vera is a small functional language for models to write. Every function must state what it requires, what it guarantees and which effects it has. The Z3 solver tries to prove each contract. What it can't decide becomes a run-time check, and the tool says so. It compiles to WebAssembly for the command line, the browser, or a WASI host. The language is a draft and still breaks between releases, but its testing is some of the most thorough I have read.

**Facts.** [aallan/vera](https://github.com/aallan/vera), [veralang.dev](https://veralang.dev/), 431 stars, created 2026-02-22, last commit 2026-12-24, MIT, compiler in Python. Read at `bf8af7e`; the latest entry in its changelog is 0.2.11. Not run. Nomen results marked _(ran)_ come from this branch's compiler.

## How it differs from Nomen

| Area         | Vera                                                                | Nomen                                                  |
| ------------ | ------------------------------------------------------------------- | ------------------------------------------------------ |
| Memory       | Immutable values, conservative garbage collector                    | Owned values, borrows, no collector                    |
| Names        | None for variables: `@Int.0` is the latest `Int` in scope           | Ordinary names                                         |
| Contracts    | Required on every function, checked against the body and every call | Optional, on parameters, fields, variables and results |
| Can't decide | A run-time check, reported as "Tier 3"                              | A compile error                                        |
| Array index  | Proved if the length is known; otherwise checked at run time        | Proved or rejected; no run-time check                  |
| Overflow     | An obligation on each `+`, `-`, `*`; traps at run time              | Wraps                                                  |
| Effects      | In every signature, required of callers                             | Not in signatures                                      |
| Errors       | `Result`, plus an exception effect                                  | `T ! E`, checked enums                                 |
| Loops        | Recursion with `decreases`                                          | `for`, `while`                                         |
| Tests        | `vera test` makes inputs from `requires` and checks `ensures`       | `*.test.nm` functions                                  |

**"Couldn't decide" has several names.** This is the main contrast. A [proof obligation](https://github.com/aallan/vera/blob/bf8af7e/vera/obligations/core.py) (one thing that must be shown at one place) ends as `verified`, `violated`, `tier3` (checked at run time), `timeout`, or `tier3_unguarded` (neither proved nor checked). The last is a warning, and isn't counted with the others. Nomen has two answers, yes and "cannot be verified", because it has nothing to fall back on. That is the right default for us. The cost is that a reader can't tell a wrong index from a weak prover.

**Claims are compared with the generated code.** `vera verify` compiles the program and matches every "checked at run time" claim to a check in the module. A claim with no check is an error. Contracts it can't turn into a check, such as a guarantee about a returned `String`, are listed as warnings.

**What is trusted.** Z3, the translation to it, and code generation. A proved contract normally keeps its run-time check, so a wrong proof usually traps. `assume` is an explicit hole, and each use is a warning. [KNOWN_ISSUES.md](https://github.com/aallan/vera/blob/bf8af7e/KNOWN_ISSUES.md) lists open wrong-value and wrong-proof bugs one by one.

**What limits it.** `forall` and `exists` always fall to run time, because the solver tier that would handle them isn't built. Array lengths are opaque, so most real indexing is checked, not proved. Nomen proves more here with a much smaller prover.

## A taste

Adapted from its [`safe_divide` example](https://github.com/aallan/vera/blob/bf8af7e/examples/safe_divide.vera). The first parameter is `@Int.1`, because numbering counts back from the latest.

```vera
public fn safe_divide(@Int, @Int -> @Int)
  requires(@Int.1 > 0)
  ensures(@Int.result == @Int.0 / @Int.1)
  effects(pure)
{ @Int.0 / @Int.1 }
```

```nomen
func safe_divide = (int a, int b: b > 0, out int) => a / b
```

## Found in Nomen on the way

Vera [fixed a bug](https://github.com/aallan/vera/blob/bf8af7e/CHANGELOG.md) where a proof used a fact from the wrong point in evaluation order. I tried the matching cases here _(ran)_. A guard on a local list, followed by a call that empties the list, is rejected, as it should be. So is a guard on a field of a `ref` parameter. **A guard on a global isn't:**

```nomen
var n = 1

func bump = (out int) {
	n = 4000
	return 0
}

func pick = (int[] xs, out int) {
	if n >= 0 && n < xs.length {
		const z = bump()
		return z + xs.at(n)      // accepted; reads element 4000
	}
	return -1
}
```

With a three-element array this passes `check`, prints a stray value on aarch64 and crashes on C. The same happens when the global is a `List` that the call empties. FOLLOWUP.md says a guard before the read is the intended way to index a global. That is only safe if a call in between drops the fact, unless the callee is known not to write globals.

## Worth adapting

**1. Record what the prover accepted, and diff it.** _Small to medium. New._ Vera stores each obligation as a record with its function, kind, position, expression and outcome. It can compare two runs, and separates "an obligation moved" from "a proof was lost". Its [testing guide](https://github.com/aallan/vera/blob/bf8af7e/TESTING.md) asks for a corpus-wide comparison whenever a change moves where a decision is made, with the intended differences named first.

For Nomen: an internal `nomen check --obligations` that prints one line per proved or failed constraint, and a script that runs it over `core/`, `demos/`, `bench/` and the spec programs and compares two compiler revisions. A lost proof is a regression users will meet. A **new** proof needs a reason, because that is what a soundness bug looks like. A green test suite shows neither. The sites are few: `check_function_call.ts`, `check_assignment_node.ts`, `check_operation_node.ts` and `utils/loop_induction.ts` report the failures today. Do it before the fixes in [SUMMARY.md](SUMMARY.md) items 1, 21 and 22, since each changes what is accepted.

**2. Programs that are correct by construction.** _Medium. New._ A [generator](https://github.com/aallan/vera/blob/bf8af7e/TESTING.md) writes whole programs from a seed, with contracts it knows to be true. Any refusal, trap or mismatch is then a compiler bug. A small Nomen version would write functions with guards, loops and array reads, and compute the expected output itself. Two things can go wrong, and both are useful: a rejection is a prover gap, and a different answer between the aarch64 and C backends is a code bug. It complements the folder of false claims (SUMMARY item 3), which only tests rejection.

**3. Run proved code against its own checks.** _Adds to SUMMARY item 4._ `vera test --distrust` runs functions whose contracts were proved and treats a trap as a **refuted proof**, naming the obligation. Vera runs this over all its examples: a few inputs per function on each pull request, a thousand nightly. If we add a build that keeps bounds checks, its message should name the proof that was wrong, and the whole corpus should run under it.

**4. Mutation testing with a budget.** _Adds to SUMMARY item 7._ Vera breaks its own compiler line by line and [samples 2% of the mutants](https://github.com/aallan/vera/blob/bf8af7e/MUTATION.md) per cycle, with an error margin on the score. A full run would take months, by its own estimate. Its triage rule is worth copying: a surviving mutant must be dealt with if it makes the compiler accept, assume or prove more, or check less. Others are only listed.

## Not worth adapting

- **No variable names.** Two parameters of one type are told apart by counting backwards. Its own guide warns about swapped arguments, and `check --explain-slots` exists to show which is which.
- **Contracts on every function.** Many end up as `requires(true)` and `ensures(true)`, including in its README.
- **Falling back to a run-time check.** This gives up Nomen's main promise. A checking build behind the proof is enough.
- **Effects in every signature.** They colour callers. See BLOOD.md item 6.
- **SQL text must be a literal.** A good rule, but a library type can do it. See the `Html` idea in [U.md](U.md).

## Evidence and gaps

- Read: README, known issues, the contracts chapter of the spec, parts of the testing, mutation, toolchain, FAQ and language server documents, recent changelog entries, the obligation module's header, and one example.
- The README reports results from VeraBench, its own 60-problem benchmark. I didn't check them.
- Data invariants, the hint-guided solver tier and effect-polymorphic functions are specified but not built.
- "Proved" depends on the kind of contract. I didn't count how many obligations in a typical Vera program fall to run time.
