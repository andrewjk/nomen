# Calor

Calor is a language for coding agents that compiles to C# and runs on .NET. Expressions are ordinary C#; what it adds is declarations: contracts on functions, and the side effects each public function may have. Z3, a general solver, tries to prove the contracts, and a run-time check stays wherever it can't. It is one person's experiment with a large test and measurement effort around it. We should read it mainly for that effort: it is the most careful test here of whether such a language helps agents, and it found no benefit that lasted.

**Facts.** [juanmicrosoft/calor](https://github.com/juanmicrosoft/calor), [calor.dev](https://calor.dev), 7 stars, created 2026-01-28, last commit 2026-12-24, Apache-2.0, compiler in C#. Read at `9241bca` (after 0.35.0). Not run.

## How it differs from Nomen

| Area          | Calor                                                                              | Nomen                                                     |
| ------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Memory        | .NET garbage collector                                                             | Ownership and borrows, no collector                       |
| Preconditions | `int:port \| (# >= 1 && # <= 65535)`, checked on entry at run time                 | `int port: port >= 1 && …`, proved by the caller          |
| Results       | `=> result >= 0`, proved or checked at run time                                    | `out int: …`, trusted ([FOLLOWUP.md](../../FOLLOWUP.md))  |
| Array indexes | .NET's own bounds check always stays                                               | Proved, no check                                          |
| Prover        | Z3 with fixed-width integers, so wrap is modelled                                  | Built in, ignores wrap ([FOLLOWUP.md](../../FOLLOWUP.md)) |
| Effects       | Required on public functions and callbacks (`! cw,fs:r`), inferred on private ones | Not in signatures                                         |
| Errors        | C# exceptions, plus `Option` and `Result`                                          | `T ! E`, no exceptions                                    |
| Backend       | C# source                                                                          | AArch64, C, JavaScript                                    |
| Tooling       | `calor fix`, JSON output, language server, MCP server for agents                   | Language server, stable error codes                       |

**A failed proof costs different things.** In Calor it leaves a run-time check behind. In Nomen it is a compile error, and a wrong proof is a bad memory access. Calor has the softer rule and still spends far more effort looking for wrong proofs.

## What it measured

The project keeps an [evidence ledger](https://github.com/juanmicrosoft/calor/blob/9241bca/docs/benchmarking/evidence-ledger.md) that lists every experiment, including the failed and abandoned ones, and says whether each supports an advantage over C#. All figures here are its own.

| Experiment                                      | Result                                                                                                                                                                                                    |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Planted bugs, July, older syntax and model      | Calor 9 of 9 caught, C# 4 of 9. The C# side had its rules only as comments                                                                                                                                |
| The same nine bugs, December, `claude-opus-5-5` | Calor 9, C# with executable rules 9, plain C# 9. [The July result did not replicate](https://github.com/juanmicrosoft/calor/blob/9241bca/bench/phase0-agent-native/epochs/w5-replication-033b/VERDICT.md) |
| New code, two tasks, against C# and Rust        | Every run passed on the first build. Calor cost about [twice as much](https://github.com/juanmicrosoft/calor/blob/9241bca/bench/phase0-agent-native/epochs/rust-b1-033/REPORT.md) as either               |
| Editing converted C# modules                    | Calor took [1.7 and 2.4 times](https://github.com/juanmicrosoft/calor/blob/9241bca/bench/phase0-agent-native/epochs/rerun-1645-033/REPORT.md) the build attempts, at 1.2 and 1.3 times the cost           |
| Bugs left behind, about 165 runs                | None in either language, so nothing could be concluded                                                                                                                                                    |
| Does checking effects help?                     | Closed without a verdict                                                                                                                                                                                  |
| Contracts proved on eight real modules          | [0, before and after](https://github.com/juanmicrosoft/calor/blob/9241bca/docs/plans/0.35-close-out.md) the release that added loop invariants                                                            |

These are small fixtures, mostly one model and one author, as the reports say themselves. Three points still carry over to Nomen:

- **Improving models erased the advantage.** Plain C# went from 4 of 9 to 9 of 9 between July and December.
- **The control matters.** July compared "a language with contracts" with "a language without". Giving C# the same rules in executable form is the fair comparison, and it scored the same.
- **One odd rule can dominate the errors.** On converted code, most first-build failures were `Calor0125`: writing an effect row on a private function, where it is forbidden. The rule is required in one place and an error in another.

This agrees with [Thera's study](THERA.md). Nomen's case should rest on speed and memory safety, not on agents.

## A taste

From its [documentation](https://github.com/juanmicrosoft/calor/blob/9241bca/docs/syntax-reference/refinement-types.md), shortened:

```calor
func Transfer (int:balance | (# >= 0), int:amount | (# > 0 && balance >= #)) → int
  !
  => result >= 0
  return balance - amount
```

The lone `!` means no side effects. In Nomen the caller has to prove the constraint, so nothing is checked at run time:

```nomen
func transfer = (int balance, int amount: amount > 0 && amount <= balance, out int) {
	return balance - amount
}
```

## Worth adapting

1. **Search for false proofs by crossing facts with ways to break them (medium).** Every day Calor's [soundness sweep](https://github.com/juanmicrosoft/calor/blob/9241bca/bench/Calor.Soundness.Sweep/README.md) generates 863 small programs, asks the prover about each, and compares the answer with separate code that looks for an input breaking the claim. [GOOSE.md](GOOSE.md) item 5 and [VX.md](VX.md) already suggest generated programs. Calor adds three things: the cases are arranged by feature, so gaps show; a set of known-bad cases must keep failing, which tests the sweep itself; and any changed verdict fails the run, not only a wrong one.

   It pays off at once. Calor's latest fix is a fact that survived an assignment the prover hadn't counted as a write ([changelog](https://github.com/juanmicrosoft/calor/blob/9241bca/CHANGELOG.md)). I tried that idea on Nomen: guard a value, change it some other way, use it. Changing it through a `ref` argument or a method is caught. **Changing a global through a function call is not:**

   ```nomen
   var g = 0

   func set_g = () {
   	g = 40
   }

   func read = (int[] xs, out int) {
   	if g >= 0 && g < xs.length {
   		set_g()
   		return xs.at(g)      // accepted; reads past the end
   	}
   	return -1
   }
   ```

   This printed garbage on AArch64 and C. Replacing a global `List` in the call crashed, and a global `int?` set to `null` in the call was still treated as non-null. A call should drop every fact that mentions a `var` global.

   In Nomen the grid would be kinds of fact (range, length, non-null, view) against ways to invalidate them (assignment, `ref`, method, global, closure, loop, task). Each cell is a program that must be rejected. The build that keeps bounds checks ([ZERO.md](ZERO.md) item 3) is the independent judge.

2. **Give the control group the same rules (small, adds to [ULTRA.md](ULTRA.md) item 3).** If we measure agents, fix the pass rule before running, keep failed runs in the count, and first check that the tasks are hard enough to fail. Calor's 165 runs with no bugs in either arm bought nothing. Compare Nomen with an earlier Nomen, as [THERA.md](THERA.md) suggests.

3. **A fixed list of correct programs the prover rejects, with the first reason for each (small).** Calor counts proved, unsupported and assumed claims on a frozen set, and ranks what blocks the rest. That is how it learned that its loop work proved nothing new in real modules. Nomen's list starts with "Correct index code the prover rejects" in [FOLLOWUP.md](../../FOLLOWUP.md). Turned into a test that records the count, it would show whether work on loop facts pays.

## Not worth adapting

- **Effects required on public functions.** The project's central feature, with no measured benefit so far and a known source of build failures. See [SUMMARY.md](SUMMARY.md) for the alternative.
- **Z3.** It handles wrap, but the published numbers show how little of real code it proves, and it is a large dependency. Calor's lesson is to model fixed-width integers, which our own prover can do.
- **An MCP server with 19 tools.** `nomen check --json` ([ZERO.md](ZERO.md) item 1) covers the useful part.
- **Signed approval for contract changes.** `calor classify-change` reports whether a commit changes only bodies or also contracts. The question is useful in review, but `nomen docs --json` already writes the public API, and comparing two of those is enough.

## Evidence and gaps

- Read: README, evidence ledger, the three December reports named above and the 0.30 report (in part), refinement and effect references, `calor fix`, the direction document and its postscript, the sweep's README, the prover's list of supported forms (in part), and the changelog's newest entries.
- I didn't run the compiler, the sweep or any analysis. Raw agent transcripts aren't published, so the results can be recalculated but not checked from the source.
- The Nomen programs were run at `213c5d78c` with this branch's compiler.
