# Lom

Lom is a small scripting language built around one loop: a model writes code, the compiler reports what is wrong in a structured form, and a tool or the model fixes it. It is dynamically checked at heart. Type, effect and immutability errors are warnings, and the program still runs. It has a tree-walking interpreter and a WebAssembly backend, and part of the compiler is written in Lom itself. The language was frozen in September 2026 at 20 keywords and 43 built-in functions; work since then is on tools and tests. Diagnostics and most internal documents are in Chinese.

**Facts.** [lom-lang/lom](https://github.com/lom-lang/lom), [playground](https://lom-lang.github.io/lom/playground/), 4 stars, created 2026-08-02, last commit 2026-11-25, Apache-2.0, written in Rust with no dependencies. Read at `ff81047` (1.18.0). Not run.

## How it differs from Nomen

| Area             | Lom                                                                  | Nomen                                                       |
| ---------------- | -------------------------------------------------------------------- | ----------------------------------------------------------- |
| Purpose          | Short scripts written and repaired by models                         | Native programs and libraries                               |
| Memory           | Managed values                                                       | Ownership and borrows                                       |
| Type errors      | Warnings; the program runs anyway                                    | Compile errors                                              |
| Syntax errors    | A "hole" replaces the bad statement; it fails only if reached        | Compile errors; several are reported at once                |
| Immutability     | Reassigning a `let` is a warning                                     | Compile error                                               |
| Effects          | `! [IO]`, a warning if missing                                       | Not in signatures                                           |
| Failures         | `Result`, `Option`, `?`                                              | `T ! E`, `T?`, postfix `!`, `!!`, `??`                      |
| Run-time errors  | Line and column of the failing expression                            | The panic message only                                      |
| Automatic fixes  | `lom fix`, with a confidence for each edit                           | In the language server, and in `nomen format` for ownership |
| Missing features | No `break`, list literals, indexing, substrings or bitwise operators | All present                                                 |

**Lom accepts, Nomen rejects.** Lom keeps going so that one run shows every problem. That works for throwaway scripts. Nomen depends on refusing wrong programs, but it already gives part of the benefit: a file with two syntax errors and a type error in three functions reports all of them in one `nomen check`.

**How the fixes work.** Each diagnostic maps to edits marked high, medium or low confidence. `lom fix --apply` makes only the high ones, checks again, and repeats for up to five rounds. High covers mechanical cases: add a missing import, close a string, change `let` to `let mut` on the one matching declaration. A guess at a misspelled name is medium and is never applied. After every round it reports the errors left, so an edit that breaks the file isn't called a success ([reference, section 11e](https://github.com/lom-lang/lom/blob/ff81047/SPEC_FOR_AI.md#11e-ai-repair-plan-phase-27)).

One high-confidence fix deserves caution: a missing effect is repaired by adding it to the signature. That silences the report and widens what the function may do. Calor and Mage both refuse to automate it ([CALOR.md](CALOR.md), [MAGE.md](MAGE.md)).

**What its numbers show.** Its reports give 98.3% and 98.5% first-try passes for two models on 128 tasks. These are small exercises made for the suite, given together with the language guide, and there is no other language to compare with; the README says that comparison is still open. The more interesting result is on nine repair tasks: 23 of 180 attempts failed the first round, and [all 23 passed in the second](https://github.com/lom-lang/lom/blob/ff81047/eval/REPORT-2026-10-28-iter-repair-first.md) once the model saw the real diagnostics. There was no group that retried without them, so it doesn't show that the diagnostics were the reason.

## A taste

Adapted from the README. The import is missing:

```lom
fn main() -> Unit
    println(len("hello"))
end
```

`lom fix hello.lom --apply` inserts `from string import {len}` and reports the errors left.

## Worth adapting

1. **Say where a panic happened (small to medium).** Since 1.17 a Lom run-time error names the line and column of the innermost failing expression. A Nomen panic prints its message and nothing else:

   ```nomen
   func half = (int x, out int) {
   	if x % 2 != 0 {
   		panic("odd")
   	}
   	return x / 2
   }
   ```

   `half(3)` prints `odd` and exits with status 1. An agent, or a person reading a log, has to search for the text. The compiler knows the position at every `panic`, `todo` and `!! panic(…)`, so it can add `at src/main.nm:5:3` to the message as a constant, with no cost until it fails. Panics inside System (`at_or_panic`, `get_or_panic`) are harder: they would name a library line. Passing the caller's position to them costs code size, so that part could be for debug builds only. This touches both native backends, the JavaScript one, and tests that compare panic output.

   This is the only new idea here, and it helps people as much as agents.

2. **Details for `nomen check --fix` ([ZERO.md](ZERO.md) item 1, [MAGE.md](MAGE.md) item 2; small).** Lom has run this design for several months, and its [list of fixed mistakes](https://github.com/lom-lang/lom/blob/ff81047/SPEC_FOR_AI.md#11e-ai-repair-plan-phase-27) is a test plan for ours:
   - Find the declaration through the syntax tree, not by searching text. An early version changed a variable of the same name in another function.
   - Leave shadowed names alone unless the binding is certain.
   - Merge identical edits from several diagnostics on one line.
   - Report success only if something was applied **and** no errors remain.
   - Convert byte columns before editing lines with multi-byte characters.

3. **A list of what the language does not have (small).** The guide has [a table](https://github.com/lom-lang/lom/blob/ff81047/SPEC_FOR_AI.md#11i-common-features-that-do-not-exist-verified-absent--do-not-write-them) of features people assume, what each attempt reports, and what to write instead. [NOMEN_AGENTS.md](../../NOMEN_AGENTS.md) covers the main ones in prose (`else if`, exceptions, `private`). A short table would be easier to scan, and could share its data with the hints for wrong names in [THERA.md](THERA.md) item 1, so each row is tested.

## Not worth adapting

- **Running programs that have type errors.** It would remove the reason to use Nomen.
- **Running the program to help fix it (`lom fix --run`).** Lom adds a time limit and refuses programs that write files. A native Nomen program can do much more than that, and `nomen run` followed by reading the output is the same step without the risk.
- **A trace of every call as JSON lines.** `nomen run --trace` gives totals per function. A full call log slows native code heavily, and a debugger answers the same question ([DEBUGGING.md](../DEBUGGING.md)).
- **Removing `break` and indexing to keep the language small.** The guide needs a page of workarounds, which costs more than the features would.

## Evidence and gaps

- Read: README, `SPEC_FOR_AI.md` (most of it), the benchmark card, and the reports of 7 and 28 October (summaries and tables). I read the fix engine's behaviour from the reference, not its source.
- The model results are the project's own. Raw model outputs aren't in the repository.
- The claim that the compiler compiles itself to identical bytes applies to a subset of Lom, and the README says so. I didn't reproduce it.
- Reviews described as "adversarial" were done by agents inside the project; the README says they are not outside review.
- The panic example was run on AArch64 at `213c5d78c`.
