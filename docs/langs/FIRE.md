# Fire

Fire is a small language for AI agents with Lean-like syntax. Every function is checked by the Z3 solver before it compiles: no overflow, no out-of-range index, no zero divisor, and every written contract holds. It generates its own ARM64 and x86-64 code for macOS, Linux and Windows, plus WebAssembly for a scalar subset, and it is self-hosted. It calls itself experimental and a research prototype.

**Facts.** [justrach/firelang](https://github.com/justrach/firelang), [firelang.si](https://firelang.si), 120 stars, created 2026-12-15, last commit 2026-12-24, MIT, compiler in Fire with Lean, Python and C around it. Read at `230a073`. Not run. Nomen results marked _(ran)_ come from this branch's compiler.

Of the languages in this batch, Fire is the closest to Nomen's own position: bounds are proved on every build, with no runtime check to fall back on, in ordinary loops with no annotations.

## How it differs from Nomen

| Area            | Fire                                                                         | Nomen                                                                |
| --------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Types           | `u64`, `bool`, `nat`, byte buffers, a few more; no user structs that I found | Structs, enums, generics, traits                                     |
| What must hold  | Bounds, divisors, overflow, shifts, contracts                                | Bounds, divisors, constraints; overflow wraps                        |
| Prover          | Z3, with a fixed work limit so the answer doesn't depend on the machine      | Own rules over known facts                                           |
| Loop facts      | Guessed from the shape of the loop, then proved                              | Taken from facts known before the loop, then proved                  |
| Result contract | `ensures`, checked on every return path                                      | `out int: out >= 0`, believed but not checked ([TRUSS.md](TRUSS.md)) |
| Named types     | `type Stop := u64 where self < 8`                                            | Not yet (BLOOD.md item 4)                                            |
| Effects         | `uses [Io]`, required of every caller                                        | Not in signatures                                                    |
| Errors          | `throws [Zero]`, `try … catch`; a call that can't fail needs no `try`        | `T ! E`, postfix `!`, `!!`                                           |
| Ownership       | One owner per buffer; borrowing is inferred from the body                    | Declared: plain, `ref`, `mv`                                         |
| Parallelism     | `parRows`, `parFor`, `parSum` over one buffer                                | `Thread`, `Coroutine`, `async { }`                                   |

**What is actually proved.** The source program's bounds, arithmetic and contracts, by Z3. A second command, `fire verify`, exports goals to Lean and proves them again, but only for functions over plain numbers and booleans. A function with a loop is "partial": its promises hold only if it returns.

**What is trusted.** Everything between the source and Z3, and everything after it. [SECURITY.md](https://github.com/justrach/firelang/blob/main/SECURITY.md) is blunt about how that went. In release 0.0.3.12 the checker _accepted false claims_ of eight kinds, such as one about the value of a stored byte. It also lists dozens of miscompiles of correctly checked programs, many of them reading or writing outside a buffer. Because an accepted claim removes a runtime check, both kinds were memory-safety bugs. The [Lean files about the compiler](https://github.com/justrach/firelang/blob/main/docs/formal-compiler-proofs.md) describe hand-written models, and would still pass if the compiler pass they describe were deleted.

Nomen has the same exposure, with less written down about it. We also emit unchecked loads for proved indices, from our own AArch64 backend.

**What it costs.** For ordinary loops, nothing. A contract on a loop means rewriting it as a function that calls itself, because `while` takes no invariant. The larger cost is the small language: the solver can only work with what it can encode.

## A taste

```fire
def next(i: u64, n: u64) : u64
  requires i < n
  ensures result < n
:= (i + 1) % n
```

```nomen
func next = (int i, int n: n > 0 && i >= 0 && i < n, out int: out >= 0 && out < n) {
	return (i + 1) % n
}
```

These say the same thing. Fire proves the last line; Nomen accepts it whether or not it is true.

## Worth adapting

**1. Guess more loop facts.** _Medium; the best idea in this batch._ Both compilers propose facts about a loop and keep those that survive a round. Nomen proposes only what it knew before the loop. Fire also proposes facts from the loop's _shape_. Its [guide](https://github.com/justrach/firelang/blob/main/docs/language.md) lists them, and a [test file](https://github.com/justrach/firelang/tree/main/tests/language) holds each pattern together with a version that is off by one and must be rejected.

I wrote the common ones in Nomen. All of these are correct, and all were rejected with "cannot be verified" _(ran)_. Since 2026-12-27 the first three are proved (`src/check/utils/linear_proof.ts`):

| Pattern          | Code                                                                 | Fact it needs              |
| ---------------- | -------------------------------------------------------------------- | -------------------------- |
| Binary search    | `while lo < hi`, `mid = lo + (hi - lo) / 2`, `xs.at(mid)`            | `lo <= mid < hi <= length` |
| Two ends meeting | `i = 0`, `j = xs.length - 1`, `while i < j`, both `.at`              | `i >= 0`, `j < length`     |
| Counting down    | `n = xs.length`, `while n > 0; n -= 1`, `xs.at(n - 1)`               | `n <= length`              |
| Scan, then slice | `while j < s.length && s.at(j) != ' '; j += 1`, then `s.slice(0, j)` | `j <= length` afterwards   |
| Wrapping cursor  | `total += xs.at(a)`, `a = (a + 1) % xs.length`                       | `0 <= a < length`          |

Stepping by two (`while i + 1 < xs.length; i += 2`) already works.

The machinery is there: LOOP_FACTS.md's trial assumes candidates, checks a copy of the body and keeps what holds. This adds candidate sources:

- for each variable the loop changes, its starting value as a bound, on the side it moves away from (`n <= xs.length`, `hi <= xs.length`);
- the loop condition, weakened by one (`j < s.length` gives `j <= s.length`), kept for the code after the loop as well;
- for `a = … % m`, `0 <= a < m`.

A wrong guess costs time, not safety, because every candidate must be proved. Binary search needs one thing more. It still fails when `hi <= xs.length` and `lo >= 0` are written into the loop condition _(ran)_, so the midpoint rule seems to lack the strict half: `mid < hi` when `lo < hi`. That fix is small and separate.

Some of these look like cases the current trial should already catch (`hi` starts equal to `xs.length`), so begin by finding out why it doesn't.

**2. A folder of false claims.** _Small; do it with the contract fix._ `bench/false_claims` holds twenty tiny programs. Each claims something untrue and names the error it must produce. Fire's author found eight holes in a few hours of looking, and tells readers to assume there are more. An hour of the same here found three (listed in TRUSS.md). Our tests mostly ask whether true things are accepted. For Nomen: one test file with a false version of every contract form in SPEC (parameter, field, variable, result, length effect, returned field, field set) in each position (free function, method, trait method, generic, closure, raw body), where every entry must be an error. Take the off-by-one twins too: each accepted loop pattern, wrong by one.

**3. Publish what went wrong.** _Small._ SECURITY.md lists fixed soundness bugs and miscompiles, by version and effect, next to what is trusted. For a language that removes runtime checks on the strength of its own proofs, users need this to decide whether to upgrade. We have at least the loop bug in BLOOD.md to start the list.

**4. "Break the body" as a rule for agents.** _Small._ Fire's `AGENTS.md` tells agents to break a function on purpose and confirm that the checker objects, and never to get a pass by weakening a contract. One line in `NOMEN_AGENTS.md` would do. It only becomes true advice once result contracts are checked.

`parRows`, which cuts a buffer into equal rows and gives each to a worker, is one more instance of the idea in [BEND.md](BEND.md) item 1. It adds a useful detail: inside the worker, the row's length is a known fact, so its bounds are proved as usual.

## Not worth adapting

- **Z3.** It proves more, but it is a large dependency, and Fire allows about 15 seconds for a hard goal. The patterns above need no solver. Keep the good habit of limiting work by count, not time; LOOP_FACTS already does.
- **Overflow proved everywhere.** In Fire `+` must be proved and `+%` wraps. It is consistent, but it would reject most existing Nomen code.
- **Ownership inferred from the body.** A change in a body would then change the signature. Nomen's written modifiers are better.
- **Reading outside a list gives 0.** Used in its standard library. See ULTRA.md.
- **Code generation tuned to benchmark shapes.** The README says that its square root and edit distance results come from recognizing those particular loops.
- **"Evolving" the compiler with agents.** Its published trial reduced instruction counts in two functions. That is a search method, not a language feature.

## Evidence and gaps

Read: README, the language guide (most of it), SECURITY.md (most), the page on compiler proofs, parts of `AGENTS.md`, two false-claim programs and the rejected-loop tests. I did not run Fire, so "Fire proves these loops" rests on its guide and tests. The project is ten days old, and the miscompile list is long partly because the author looked hard. Its speed figures are its own, and by its own words describe specific optimized paths.
