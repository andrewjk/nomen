# Brass

Brass is a language designed around what a coding agent has to read. Every declaration sits in an `interface` section with its types, promises (`before`, `after`), one-line examples and access to outside services; bodies come after. A companion tool, `brass`, answers questions about the code and checks patches before writing them. **There is no compiler, runtime or prover yet.** The tool is a Python prototype that checks structure and evaluates examples, and the documents say so plainly. What the project does have is a careful specification and 40 recorded agent sessions comparing it with Python.

Repo: [brass-lang/brass](https://github.com/brass-lang/brass) | Site: [brass-lang.github.io/brass](https://brass-lang.github.io/brass/welcome-to-brass-language.html) | 6 stars | created 2026-10-27, last commit 2026-12-23 | Apache-2.0, documents CC BY 4.0 | prototype in Python | read at `9f70b5c`

## How it differs from Nomen

| Area             | Brass (v0.3 specification)                                                  | Nomen                                                    |
| ---------------- | --------------------------------------------------------------------------- | -------------------------------------------------------- |
| Exists           | Specification, structure checker, example runner                            | Compiler, library, editor support                        |
| Values           | Immutable; `with` makes a changed copy                                      | Ownership and in-place mutation                          |
| Contracts        | `before` / `after` proved, or the program is rejected _(designed)_          | Constraints on parameters, fields, variables and results |
| Named conditions | `type OpenPaddock = Paddock where it.status in {…}`, tested with `is`       | Not yet; BLOOD.md item 4                                 |
| State changes    | `machine` lists the allowed moves; `enters` is the only way to make one     | Enums and exhaustive `match`                             |
| Loops            | Bounded `for` only; no `while`, no recursion                                | `for`, `while`, recursion                                |
| Overflow         | Aborts; ranges avoid the check                                              | Wraps silently                                           |
| Outside access   | Only through an access parameter, granted per entry point in `system.brass` | Any code may call `File`, `Http`, `foreign func`         |
| Failure          | `Outcome<T>` with a fixed list of codes, `?`                                | `T ! E`, `!`                                             |

**The same bet on proof, from the other end.** Both languages reject what they can't prove instead of adding a run-time check. Nomen has built a prover for bounds and lengths. Brass has written down what its prover must accept and reject, and has no prover.

**What the trials showed.** By the project's [own measurements](https://brass-lang.github.io/brass/ai-token-efficiency-of-brass.html) (one model, five sessions per setup), Brass with its tool used under half the model calls and cost 14 to 24% less than Python with ordinary file tools. The rest matters as much: Brass without the tool cost more than Python; an earlier trial gave Python a similar tool and most of the difference in text sent went away; Brass needed 1.4 to 1.8 times the reasoning; and 13 of 15 Brass sessions passed every hidden test against 15 of 15 for Python. The evidence favours the tool, not the language.

## A taste

From the [README](https://github.com/brass-lang/brass/blob/9f70b5c/README.md):

```
interface
  fn add(a: Int, b: Int) -> Int
    before a > 0 and b > 0
    after result == a + b
    example add(2, 3) == 5

body
  fn add(a, b) = a + b
```

Nomen can already write both promises:

```nomen
func add = (int a: a > 0, int b: b > 0, out int: out == a + b) {
	return a + b
}
```

The README's point is that a wrong body must be rejected. Change Nomen's body to `return a - b` and it still compiles, which is item 1.

## Worth adapting

1. **Check a function's body against its return constraint (medium, and a real bug today).** Brass's rule for `after` is that the body makes it true and the checker proves it. In Nomen the caller relies on `out int: out > 0`, but the body is not checked. This compiles, and reads far outside the array _(ran, AArch64)_:

   ```nomen
   func idx = (int[] xs, int a, out int: out >= 0 && out < xs.length) {
   	return a
   }

   func read = (int[] xs, int a, out int) {
   	const i = idx(xs, a)
   	return xs.at(i)
   }
   ```

   `read(xs, 1000)` on three elements ran without an error. SPEC's returned-field form (`out == self.count`) and length effects are checked against the body; other result constraints, including the `out == a + b` above, are not. `FOLLOWUP.md` now has an entry for this, "Result constraints are trusted but not checked against the body", found separately while writing ALIEN.md.

   The fix is to treat each `return e` like passing `e` to a constrained parameter: prove it from the facts at that point, or report "cannot be verified". The machinery exists. The work is in the library, where `find_slot`, `alloc` and `grow` in `Buffer`, `Map` and `Set` declare results that the prover may not be able to follow. Those need a marked, internal way to say "assumed", which also makes a list of what to audit. This matters more than anything else in these seven documents, together with CHELIS.md item 1.

2. **Label each promise proven, checked at run time, or assumed (small, after item 1).** Brass prints one of three words beside every promise: `proven`, `enforced`, `assumed`. Nomen would need only two, and the useful one is `assumed`: raw bodies, `foreign func` signatures and the exceptions from item 1. `nomen docs --json` could carry it.

3. **A list of what the prover must accept (small).** Brass's [checker design](https://github.com/brass-lang/brass/blob/9f70b5c/docs/design/brass-checker-design.md) has a table of required cases with their verdicts, on the grounds that a checker that rejects everything would otherwise pass. SPEC explains Nomen's fact sources in prose. A table of accepted and rejected shapes, each one a test, would tell users what to write, and writing the rejected half might have exposed the two bugs above.

4. **Examples in the declaration (small).** `example add(2, 3) == 5` sits under the signature, runs on every check, and appears wherever the declaration is shown. Nomen's doc comments could carry the same thing: a fenced block that `nomen test` compiles and runs. The repo already does this for README and SPEC through `test/docs_fences.ts`; this offers it to users for their own code.

5. **Lessons for `nomen show` and ULTRA.md item 3 (small).** The usage counts say what agents asked for. Whole files, several per call, were two thirds of the text returned. The command that shows one declaration's users was called in 5 of 15 sessions, and the one for "this declaration and everything that uses it" was never called. So start with an index of modules and names, and let one call return several files. For the benchmark, copy the design: hidden tests, a "language without its tool" setup, and a setup that gives the other language the same tool.

## Not worth adapting

- **`machine` and `enters`.** A list of allowed moves is easy to read, but MECH.md and NUTRIA.md cover the same need with an enum and an exhaustive `match`, which also runs. Fields that exist only in some states are enum payloads in Nomen.
- **Interface and body apart.** Each function is written twice, once with types and once with names. `nomen docs` can print the interface without that.
- **Bounded loops only, no recursion, no function values.** Reasonable for approving refunds; not for a systems language.
- **Access as a parameter, granted in one file.** The strictest form of BLOOD.md items 5 and 6. The parameter passes through every function on the way, which is the function colouring Nomen rejects. Limits per dependency remain the better fit.
- **Aborting on overflow.** BLOOD.md covers the trade. Brass's rule that a ranged integer needs no check is the interesting half, and only item 1 plus CHELIS.md item 1 would make it safe here.

## Evidence and gaps

- Read: README, history, principles, cheat sheet, the checker and report designs, parts of the specification, the tool's manual, and the trial write-up. I didn't check the raw session records or run the tool.
- Every statement above about proving describes the design. The README says a formal compiler and runtime are next.
- The trials are small, from one author and one model, and the tool was developed against one of the two tasks. The write-up says so, and reports results that count against Brass. Some earlier figures in the principles document rest on unpublished records.
- The two Nomen bugs were found while testing Brass's and Chelis's central claims against this worktree's compiler. The result-constraint one is recorded in `FOLLOWUP.md`; the integer-wrap one (CHELIS.md item 1) is not yet.
