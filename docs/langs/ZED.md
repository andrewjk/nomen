# Zed

Zed is a dataflow language: you can't read the current value of a changeable variable, only values from named steps, so every program is a graph the compiler can run in parallel. It is aimed at numerical and systems work. It targets x86-64 and ARM64 on Linux, macOS and Windows, WebAssembly, and GPUs. Version 0.9.0 is its first public beta.

**Facts.** [ZedPL/zedc](https://github.com/ZedPL/zedc), [zedpl.org](https://zedpl.org/), 335 stars, created 2026-10-25, last commit 2026-12-24, MIT. Self-hosted in Zed, with a pinned Rust compiler as its origin (GitHub lists Rust). Read at `ebe3dee`. Unrelated to the Zed editor.

**Is this the Zed from the thread?** Yes, as far as the repository shows. Its README credits Luke Hutchison as the author, gives the X handle as [@ZedLang](https://twitter.com/ZedLang) (the language itself is just "Zed"), and the release notes call v0.9.0 the first public beta. I didn't read the thread itself.

## How it differs from Nomen

| Area            | Zed                                                          | Nomen                                               |
| --------------- | ------------------------------------------------------------ | --------------------------------------------------- |
| State           | Loop steps: `acc' = acc + v` defines the next `acc`          | Ordinary `var`                                      |
| Number ranges   | Part of the type: `int[0..=15]`, `int[0..<n]`                | `name: <bool expr>` on a parameter, field, variable |
| Unproved index  | `xs[i]` has type `T \| #outOfBounds`, and you handle it      | `.at(i)` is an error; `at_or` and friends check     |
| Proved index    | The failure disappears from the type                         | `.at(i)` compiles, no runtime check                 |
| Overflow        | `int` is unbounded; its range picks the machine type         | Wraps                                               |
| General claims  | `law`, `@ensure`, `@invariant`, with optional written proofs | None                                                |
| Unproved claims | Error; `x.refine(p)` is an explicit runtime check            | Error; write an `if`                                |
| Memory          | Reference counting, updated in place when unshared           | One owner, freed at scope end                       |
| Parallelism     | Automatic                                                    | `async`, `Coroutine`, `Thread`                      |
| Tests           | `test { 0 -> "0" }` attached to a function                   | `*.test.nm` files                                   |

**What is really proved.** Three separate things use the word.

1. _Facts about your program._ The checker tracks ranges, remainders, and simple linear relations. The [design](https://github.com/ZedPL/zedc/blob/main/design/04-type-system-and-verification/02-domains-and-solvers.md) allows only methods with a known polynomial cost, with no timeouts, so an answer never depends on the machine. This is Nomen's approach with a wider set of facts.
2. _Laws you write._ These go through a [fixed ladder of nine methods](https://github.com/ZedPL/zedc/blob/main/design/04-type-system-and-verification/06-contracts-and-proofs.md): try every value, arithmetic, rewriting, induction, bounded checking, tests, then a written proof. Testing alone never counts as proof. An `@assume` is recorded, and rejected in the stricter build modes.
3. _Lean theorems about the compiler._ `verify/lean/` has 273 files, and the design counts 1,327 theorems in the main one. The three I opened prove facts about a Lean _model_ written to mirror a Zed source file. A script rejects escape hatches such as `sorry`, and a lock file pins the theorem statements. I found nothing that ties a model to the code it mirrors, so the code can change while the theorem stays true. They are checked designs, not a verified compiler.

**What is trusted.** The checker and range solvers for ordinary facts, code generation, the operating system layer, and the match between Lean models and source. Linear-arithmetic certificates and written proofs are replayed by a separate package that may not import the solver, the same split as in [TRUSS.md](TRUSS.md).

**What it costs.** For ranges, about what Nomen costs: annotate parameters and guard loops. For laws, nothing when a method succeeds, otherwise a written proof. The larger cost is the language: the authoring prompt alone runs past 500 dense lines.

## A taste

```zed
hex_digit(n: int[0..=15]) -> Utf8String {
    code = if n < 10 then 48 + n else 87 + n;
    from_codepoint(code)
} test { 0 -> "0", 9 -> "9", 10 -> "a", 15 -> "f" }
```

In Nomen the range is `int n: n >= 0 && n <= 15`, and the table is a separate `test_` function.

## Worth adapting

**1. Prove `y * width + x`.** _Done 2026-12-27, for sides with numeric limits_ (`src/check/utils/linear_proof.ts`). Zed's design multiplies two known facts together once, so `0 <= x < w` and `0 <= y < h` give `y * w + x < h * w`. Nomen rejected this code _(ran)_:

```nomen
func cell = (int[] xs, int w, int h, int x, int y, out int) {
	if x >= 0 && x < w && y >= 0 && y < h && w * h <= xs.length {
		return xs.at(y * w + x)      // Error: cannot be verified
	}
	return -1
}
```

Every image, grid, matrix and table needs it. Today's way out is a second guard, `const i = y * w + x` and then `if i >= 0 && i < xs.length` _(ran)_, which is a runtime check in the inner loop. A rule for this one shape is enough; general multiplication isn't needed.

There is a trap. Zed's integers don't wrap and ours do: with `w` and `h` both 2^32, `w * h` is 0, so the guard above passes and proves nothing. The rule must also require `w` and `h` to have known upper bounds small enough that the product fits. FOLLOWUP.md, "The constraint prover ignores integer wrap", is the same problem for `+`. Fix that first.

**2. Say "couldn't decide" when that is what happened.** _Small._ Zed separates "this is wrong, and here is a value that shows it" from "the checker could not decide", and names the part of the expression that was beyond it. Nomen says `cannot be verified` for a false claim, a true one it can't follow, and a constraint it can't read at all: a call `a(4)` against `x % 2 == 0` gets the same message as `a(3)` _(ran)_. Three wordings would tell the reader whether to fix the code, add a guard, or rewrite the constraint. With the counterexample from [CLEVER.md](CLEVER.md) item 1, this covers the "wrong" case too.

**3. Offer only fixes that were tried.** _Medium._ A Zed diagnostic may offer an edit only if the checker has applied it and the file then checks. Anything else is plain advice. For Nomen the obvious case is an unproved index: build the guard, check the patched source, and offer it only if it passes. Agents apply suggestions without judgement, so a wrong one costs a whole round. The cost is a second check per suggestion, so limit it to the first few errors.

Ranges in the type (`type Nibble = int[0..=15]`) are BLOOD.md item 4, named constrained types. Zed is one more vote for it, and shows the benefit in fields and element types. [RATTLE.md](RATTLE.md) item 1 has to come first.

## Not worth adapting

- **The dataflow model.** Banning reads of current state is what gives Zed automatic parallelism. It is a different language, not a feature.
- **Failure as part of an index's type.** Elegant, but `at_or` and a guard already cover both choices, and unions would spread through every signature.
- **Laws with nine proof methods.** Property tests (BLOOD.md item 1) give most of the value for a small part of the machinery.
- **Lean models of compiler passes.** Without a link to the code they drift. Tests that run both backends and compare are tied to the real thing.
- **Unbounded `int`.** It needs ranges everywhere, or big integers at run time.
- **Required `@cost` claims, unit types, secret-data types.** Large additions for few of our users.

## Evidence and gaps

Read: the README, the v0.9.0 release notes, the design chapters on solvers, contracts and diagnostics (most of each), the proof-checking script, the opening parts of three Lean files, and the opening of the law-checking engine and its driver. I built and ran nothing, so what the table says about behaviour is what the design documents say. The engine for the nine methods exists in the source, but I didn't check that it does everything described. The public history is one commit, so the pace and order of the work can't be seen. The benchmarks page is the project's own and I didn't assess it.
