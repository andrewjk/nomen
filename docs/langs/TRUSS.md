# Truss

Truss is a language for agents to write and people to verify, by Bret Taylor. Every package is a contract plus one or more providers, and a provider ships a proof file showing that it meets the contract. It compiles straight to machine code for ARM64 macOS and ARM64/x86-64 Linux, through a Rust bootstrap compiler and a self-hosted one. Its README calls it a prototype, but it has a large standard library (HTTP, SQLite, compression, collections) and unusually exact documentation.

**Facts.** [finiteloop/truss](https://github.com/finiteloop/truss), 953 stars, created 2026-11-30, last commit 2026-12-04, Apache-2.0, bootstrap in Rust, compiler in Truss, audits in Lean. Read at `281b961`. Not run. Nomen results marked _(ran)_ come from this branch's compiler.

## How it differs from Nomen

| Area            | Truss                                                                    | Nomen                                                             |
| --------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| What is proved  | Bounds, overflow, termination, results, contents of memory before/after  | Bounds, divisors, simple comparisons, length and field effects    |
| Contracts       | `requires`, `ensures`, `old(x)`, `forall`, `exists`, `snapshot`          | `name: <bool expr>`, `out: self.length += 1`, `ref self { data }` |
| Loops           | Author writes `invariant` and `decreases`                                | Checker guesses invariants from facts known before the loop       |
| Without a proof | Bounds and overflow checks run and trap                                  | `.at(i)` is rejected; `at_or` and friends check at run time       |
| Overflow        | Traps; `checked_*` and `wrapping_*` forms                                | Wraps                                                             |
| Who checks      | A search writes a certificate; two separate replayers check it           | One checker, whose answer removes the runtime check               |
| Interfaces      | Contract packages bound to providers in the manifest                     | Traits and packages                                               |
| Effects         | `effects { read(x), write(y), host_io }` on every function that has them | Not in signatures; `{ field }` sets on `ref` parameters           |
| Cleanup         | `defer`, and every path must release or transfer an owner                | `#destroy`                                                        |
| Errors          | `Result`, `Option`, `try` with the same error type                       | `T ! E`, postfix `!`, `!!`, `??`                                  |
| Concurrency     | `spawn`/`join`, `parallel_each`, bounded channels, mutex                 | `async { }`, `Coroutine`, `Thread`, `Channel`, `Locked`           |
| Backends        | Own machine code                                                         | Own AArch64 assembly, C, JavaScript                               |

**What is actually proved.** Proof is opt-in per claim. A plain function compiles with runtime bounds and overflow checks. Adding `terminates` makes the checker prove that no such trap can happen and that each loop ends; adding `ensures` makes it prove the result ([contracts](https://github.com/finiteloop/truss/blob/main/docs/language/09-writing-contracts.md)). The logic is integer comparisons with constant coefficients plus rules for arrays: "the first `n` elements are unchanged", "every earlier key differs from this one". It is not a general solver, and the guide is largely a catalogue of the shapes it accepts.

**What is trusted.** The best part of the design is that finding a proof and checking it are separate. Search produces a certificate: a list of steps, each a positive weighted sum of earlier inequalities, ending in a contradiction. Replaying it is simple arithmetic, done by both the Rust and the Truss compiler, and Lean theorems cover the replay rules ([proof checker](https://github.com/finiteloop/truss/blob/main/docs/compiler/proof-checker.md)). Trust remains in parsing, typing, generating the right obligations, the operating system, and most of code generation. The README says proof reaches as far as code generation; the [compiler docs](https://github.com/finiteloop/truss/blob/main/docs/compiler/native-verification.md) are narrower. Checks of the linked binary cover selected functions and operations, some by bounded interpretation, and the rest is assumed.

**What it costs.** The [sort provider](https://github.com/finiteloop/truss/blob/main/library/collections/sort/inline/inline_sort.truss) is 3,491 lines, and about a third of them carry a contract, an invariant or a proof step (a rough keyword count). Its generated `package.proof` is 45,384 lines, 1.5 MB. A binary search needs four invariant lines, a measure and three lemma calls. The result is strong: sorted, stable pairing of keys and values, and "not found" proves absence. The stated bet is that agents pay this cost. Nomen's bet is the opposite one: only accept claims cheap enough that nobody writes a proof.

## A taste

```truss
function spend(budget: &mutable Budget, amount: UInt32) -> UInt32
    effects { read(budget), write(budget) }
    requires amount <= budget.remaining
    ensures result == budget.remaining
    terminates
{ budget.remaining = budget.remaining - amount  budget.remaining }
```

The nearest Nomen, which states the precondition and the result but can't mention the value on entry:

```nomen
func spend = (ref Budget b {}, int amount: amount <= b.remaining, out int: out == b.remaining) {
	b.remaining -= amount
	return b.remaining
}
```

## Found on our side

Comparing `ensures` with our `out` contracts turned up three gaps (a fourth, on field constraints, is in [RATTLE.md](RATTLE.md)). Each was tried on this branch _(ran)_. The first two are memory-safety bugs.

**1. A result contract is not checked against the body, except in one form.** `out int: out == self.count` is checked, in `check_return_node.ts`. Comparisons such as the one below are not, but callers believe them, so a false one reads out of bounds. (FOLLOWUP.md, "Result constraints are trusted", has the same bug, found separately.) This compiles without a warning and prints a garbage number on both AArch64 and C:

```nomen
func pick = (int k, out int: out >= 0 && out < 3) {
	return k                      // nothing checks this
}

pub func main = () {
	const xs = [1, 2, 3]
	Console.write_line("\{xs.at(pick(40))}")
}
```

`check_length_effects` verifies the _effect_ terms (`self.length += 1`), but any other _boolean_ term is just handed to the caller by `check_function_call.ts`. A false `out Array<int>: out.length > 5` is accepted too.

**2. An inclusive result bound is accepted as an index.** With a true contract, `out int: out >= 0 && out <= xs.length`, `xs.at(full(xs))` through a `const` compiles and reads one past the end. `test/flow_bounds_contracts.test.ts` ("const binding carries the contract") expects this shape to be clean, so the test needs changing with the fix.

**3. A constrained local isn't checked when reassigned from a runtime value.** SPEC, "Variable Constraints", says it is. `var int n: n >= 0 && n <= xs.length = 0` followed by `n = k` compiles for any `k`. The constraint isn't assumed at later uses either, so this one doesn't reach memory.

## Worth adapting

**1. Check result contracts at every `return`.** _Small to medium; do this first._ In Truss an unproved `ensures` is an error at the exit that breaks it. Nomen has the pieces: substitute the returned expression for `out` and evaluate the condition with the facts at that point, as a call argument already is. Raw bodies stay trusted, as they are for length effects. Expect library fallout: `Tree.left`, `Graph.edge_target` and `Map.find_slot` return values read from buffers, which no guard proves. They need a guard, or an explicit "trusted" spelling limited to the System library.

**2. Let the author supply a loop invariant.** _Medium._ LOOP_FACTS.md, "Known limits", says a fact is only a candidate if it was known before the loop. This is safe, but rejected _(ran)_:

```nomen
var n = 0
while left > 0; left -= 1 {
	if n > 0 { total += src.at(n - 1) }     // Error: cannot be verified
	if n < src.length { n += 1 }
}
```

The missing fact is `n <= src.length`. The trial pass already takes candidate facts, assumes them, and proves them again on every path back to the top, so a written invariant is one more candidate, reported if it fails. No new syntax is needed: `var int n: n >= 0 && n <= src.length = 0` already parses and says exactly this. Making it work means fixing gap 3 (prove it at every write to `n`), then assuming it wherever `n` is read. Anything that can shrink `src` has to drop or re-prove it.

**3. Separate the proof from the check, for our own testing.** _Medium to large._ Our prover is trusted code, and its mistakes become unchecked reads: the loop bug in BLOOD.md, now fixed, and gaps 1 and 2 above. Truss's answer is to have the prover write down which facts it used and a tiny second checker replay them. A debug build that keeps the bounds checks (BLOOD.md, "Fixed: a hole on our side") is much cheaper and also catches wrong contracts, so build that first. Certificates are only worth it if the prover keeps growing.

**4. Static `assert`.** _Small._ `proof { assert x <= y }` asks "do you know this here?" and erases. When Nomen says "cannot be verified", there is no way to ask which half is missing except calling a dummy constrained function. A check-only statement would help people and agents bisect a failure.

## Not worth adapting

- **Quantifiers, snapshots and lemmas.** They are what make the sort proof possible, and also what make it 3,491 lines.
- **Termination proofs.** They matter to Truss because `terminates` also means "no traps". Nomen's constraints cover the useful half.
- **Published proof files.** They pay off when proving is much slower than checking. Nomen's proofs are instant.
- **Contract packages bound in a manifest.** Traits plus packages cover the need without a second binding system.
- **Effects on every signature.** BLOOD.md item 6 and ULTRA.md, "Evidence for the effects question", already cover the trade.

`defer`, checked arithmetic and rerunning only affected tests are also here; see BLOOD.md's smaller items and item 7. Truss's `defer` adds one good rule: registering the cleanup reserves the owner's final move, so closing it twice is a compile error.

## Evidence and gaps

Read: README; language chapters 5, 6, 8 to 10, 12, 13 and 16 (some in part); the compiler docs on proof checking, evidence and native verification; the sort library. I didn't build it, replay a proof or run the Lean audits. That checking a proof is about ten times faster than finding it is the README's estimate; I found no measurement. The last commit is three weeks old.
