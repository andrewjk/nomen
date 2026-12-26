# Vow

Vow is a systems language for agents, built around contracts. Functions state `requires`, `ensures` and loop `invariant` clauses, and the compiler hands them to a model checker (a tool that explores a program's possible states, here up to a limit). A failure comes back as JSON with the input that broke the rule, and the agent tries again. It produces native code through Cranelift. The compiler is written in Vow and checked against a second one in Rust. It is the most careful project in this group about what "verified" means, and the least advertised.

Repo: <https://github.com/vow-lang/vow> | 10 stars, created 2026-02-25, last commit on the default branch 2026-11-13 (later pushes are on other branches) | MIT | Written in Vow and Rust | Read at `a9f4a90`

## How it differs from Nomen

| Area             | Vow                                                                                        | Nomen                                                        |
| ---------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| Proof method     | ESBMC, an outside model checker; a native backend using the Bitwuzla solver is in progress | Built into the checker, no solver                            |
| When it can't    | `unknown`, `timeout` or `Skipped`, each reported as itself                                 | The program is rejected                                      |
| Result contracts | Checked against the body                                                                   | Only the equality form is ([FOLLOWUP.md](../../FOLLOWUP.md)) |
| Indexing         | Checked at run time, and an obligation for the native backend                              | Proved, or written with `at_or` and similar                  |
| Memory           | An arena (a block of memory freed all at once) per scope, chosen by the compiler           | One owner; freed at a known point                            |
| Must-use values  | `linear struct`: consumed exactly once, or `drop`ped                                       | `checked` enums only                                         |
| Effects          | `[io]`, `[read]`, `[write]`, `[panic]` in the signature                                    | Not in signatures                                            |
| Overflow         | `+` wraps; `+!` stops the program                                                          | Wraps                                                        |
| Output           | JSON for every command, with schemas                                                       | Text with position, code and link                            |

**The two put the uncertainty in different places.** Vow accepts any contract and may then answer "unknown". Nomen accepts only what it can prove, so a passing check has one meaning. Vow's default backend also proves less than it sounds: `proven` holds for a model with a limited number of loop steps and at most 128 elements in a `Vec`. The [contract guide](https://github.com/vow-lang/vow/blob/HEAD/docs/spec/contracts.md) says this openly.

**No region appears in Vow source.** The compiler places each value in the smallest scope that covers its uses, and nothing can be freed earlier ([design](https://github.com/vow-lang/vow/blob/HEAD/docs/design/arena_memory.md)). That is simple to write, but a value that outlives its use stays until the scope ends, and there are no destructors.

## A taste

After `examples/divide.vow`:

```vow
fn divide(x: i64, y: i64) -> i64 vow {
  requires: y != 0
  requires: x >= -9223372036854775807 || y != -1
} {
  x / y
}
```

The second clause excludes the one division whose answer doesn't fit. Nomen needs only the first, `int b: b != 0`: dividing the smallest `int` by `-1` wraps to itself on both native backends _(ran)_.

## Worth adapting

### 1. Point out constraints that say nothing (small)

**Vow.** A contract can hold and still be useless, and Vow looks for three cases:

- **Always true.** `ensures: result >= 0` on an unsigned result is a compile error with no way to silence it, even through a widening cast ([rule](https://github.com/vow-lang/vow/blob/HEAD/docs/spec/errors.md)).
- **Impossible.** If the `requires` clauses contradict each other, everything "holds". A probe tests whether any input satisfies them.
- **Too weak.** A probe replaces the result with a default such as `0`. If every `ensures` still passes, the contract doesn't describe the function.

**Nomen today** accepts the first two without a word _(ran)_:

```nomen
func half = (uint64 n: n >= 0, out uint64) => n / 2

func pick = (int x: x > 5 && x < 3, out int) => x
```

The second can never be called, but the error appears only at a call. If `pick` is in a library, its author sees nothing.

**In Nomen.** Report both where the constraint is declared. `evaluate_const_condition` already folds comparisons, and the ranges in `flow_bounds.ts` can show that a set of bounds is empty. This belongs with item 6 of [SUMMARY.md](SUMMARY.md) (constraints the checker can't use), and one pass could do all three. An impossible constraint should be an error, an always-true one a warning.

The "too weak" probe waits until result constraints are checked at all. Then it is cheap: substitute the default value for `out` and see whether the constraint still holds. Keep it to a report, because Vow's own guide shows it flagging a useful contract.

### 2. Run the failing input it reports (small, on top of SUMMARY item 12)

With `--replay-cex`, Vow builds a small program that calls the function with the reported input and checks that the same contract fails. The answer is `confirmed`, `diverged`, `aborted` or `skipped`. A `diverged` result means the checker's idea of the language and the real program differ.

If Nomen starts showing a failing input for a rejected constraint ([CLEVER.md](CLEVER.md)), test the feature this way: for each rejected program in the suite, run the input and require it to break the rule. Otherwise a wrong example sends the reader after a bug that isn't there.

### 3. Notes for planted bugs (evidence for an existing idea)

SUMMARY item 7 proposes planting bugs and expecting a test to fail. Vow [built this](https://github.com/vow-lang/vow/blob/HEAD/docs/mutants.md), and its notes would save some time:

- **Run the tests on unchanged code first.** With a broken setup, every planted bug counts as caught.
- **Order the checks by cost.** Build, then a ten-minute subset, then the full suite only for survivors.
- **Work in a throwaway worktree**, so an interrupted run can't leave a planted bug behind.
- **Weakening a contract to `true` is the most useful change** for a language like this.

Its first audit, in July, recorded that no full run had ever finished. Start with one folder.

## Not worth adapting

- **An outside model checker.** Answers of "unknown", a time limit per function and a pinned solver binary are a poor trade for a checker that runs on every keystroke.
- **Effects in signatures.** They colour every caller. Vow's default verifier also skips functions that have effects, so the label has a cost there too.
- **An arena per scope as the only memory.** It gives up early freeing and destructors. Nomen has `Arena` for the cases that suit it.
- **Big-O clauses** (`complexity: O(n)`). A [proposal](https://github.com/vow-lang/vow/blob/HEAD/docs/design-performance-guarantees.md) that would fit a curve to operation counts. The current `vowc complexity` command is about code metrics, not this.
- **Installing an agent skill during a build.** Vow writes to `.claude/skills/` the first time you build in a project that has a `.claude/` folder. `nomen init` is a better moment.

## Evidence and gaps

- Read: README, contract guide and methodology, the retry rules for the verifier, six design records, the memory design, linear functions, status values, the mutation testing guide and the July audit summary. Vow was not run.
- Its [standard library page](https://github.com/vow-lang/vow/blob/HEAD/stdlib/README.md) says only `geometry` passes verification; the other five modules are blocked, skipped or failing. The contracts there still run in debug builds.
- The July audit listed gaps in the self-hosted compiler (no exactly-once tracking, no check that a `match` covers every case). I didn't check which are fixed.
- Its 40-task agent benchmark is compared with published figures for other languages. The tasks differ, so that isn't a ranking.
- Results marked _(ran)_ used Nomen at `213c5d78c`.
