# Chelis

Chelis is a language for numerical computing, "for code that agents write and people supervise". Arrays of numbers (tensors) carry named dimensions and element precision in their types, so multiplying a 3 by a 3x1 is a compile error instead of a silent 3x3 result. It also has derivatives as a compiler feature, a `prove` command that uses a constraint solver or random sampling, and native builds through C. It is a large, fast-moving project: about 5,100 files after nine months, with prebuilt binaries for Linux and macOS and libraries for finance, dataframes and numerical methods.

Repo: [Chelis-Lang/chelis](https://github.com/Chelis-Lang/chelis) | Site: [chelis.ch](https://chelis.ch/docs/chelis/) | 8 stars | created 2026-04-04, last commit 2026-12-17 | MIT | written in Rust | read at `5ed725a`

## How it differs from Nomen

| Area         | Chelis                                                                          | Nomen                                     |
| ------------ | ------------------------------------------------------------------------------- | ----------------------------------------- |
| Purpose      | Tensor programs, gradients, quantitative finance                                | General systems and application code      |
| Programs     | Immutable values, no classes; pipelines                                         | Structs, methods, in-place mutation       |
| Ownership    | Tensors owned, `&T` borrows; the compiler inserts copies for most repeated uses | `mv` / `ref` / `view`; copies are written |
| Shapes       | In the type, by name: `tensor[batch, seq, f32]`                                 | Lengths, as constraints                   |
| Numbers      | No mixing of `f32` and `f64` without `cast`                                     | Literal coercion, casts                   |
| Effects      | Inferred; an optional upper bound, `! { IO }` or `! {}`                         | Not in signatures                         |
| Properties   | Separate `chelis prove`: types, solver, induction, or sampling                  | Constraints proved during every `check`   |
| Randomness   | An explicit key that can be used at most once                                   | Library generator                         |
| Native build | Emits C, plus a runtime library                                                 | AArch64 directly, or C                    |

**Where proof happens.** Nomen has one built-in prover that must succeed on every compile, so it is small and fast, and it rejects what it can't prove. Chelis checks types on every compile and leaves stated properties to a separate command that can be slow, can fail to decide, and says so. Nomen gets safety from every build; Chelis can state more.

**How strong a pass is.** Each result names its method and its limits: `fuzz_validated` with a sample count, or `proven_modulo_real_arithmetic` when the solver worked with ideal real numbers and not machine floats. "Not decided" has its own exit code. This is ULTRA.md's "say what wasn't checked", worked out further than I have seen elsewhere.

## A taste

An invariant on a type, from the [guide](https://github.com/Chelis-Lang/chelis/blob/5ed725a/docs/book/src/opaque-invariants.md):

```
@opaque
@invariant(p) ((p.value >= 0.0) && (p.value <= 1.0))
type Probability =
  | Probability { value: f32 }
def combine(p: Probability, q: Probability) -> Probability =
  Probability { value: (p.value * q.value) }
```

In Nomen the invariant is a field constraint, checked wherever a `Probability` is built:

```nomen
struct Probability {
	var float value: value >= 0.0 && value <= 1.0
}

func parse = (float x, out Probability?) {
	if x >= 0.0 && x <= 1.0 {
		return Probability(x)
	}
	return null
}
```

This compiles. `combine` written the same way as in Chelis does not: Nomen can't show that a product of two such values stays in range, so it needs a guard. Chelis's solver proves it, over real numbers. _(Both Nomen versions ran through `nomen`.)_

## Worth adapting

1. **Check the prover's arithmetic against the machine's (medium, and a real bug today).** Chelis doesn't stop at a solver proof, because the solver reasons about ideal numbers. It then samples the same property with machine arithmetic, and a counterexample overrides the proof. Nomen's prover has the same gap with integers: it reasons as if `+` can't wrap, while SPEC says it does.

   ```nomen
   func pick = (int[] xs, int i, int j, out int) {
   	if i >= 0 && j >= 0 && i + j < xs.length {
   		return xs.at(i + j)
   	}
   	return 0
   }
   ```

   This is accepted. Called with both values at the largest `int`, `i + j` wraps to -2, passes the guard, and `xs.at(-2)` read memory in front of the array and printed `-2999674700805604355` _(ran, AArch64)_. The same shape with `xs.set` is accepted too. BLOOD.md warned that a mistake in the prover is a memory-safety bug; this is one.

   Ways to close it, which can be combined:

   - Treat `a + b` as non-negative only when both sides are known to be bounded: a literal, or a value below some length. `i + 1` after `i < xs.length` stays free, and that is the common case.
   - When the bound isn't known, compile the guard's addition as a checked one.
   - Generate programs that the prover accepts, run them with extreme values, and compare. This is the Chelis method applied to the compiler's own tests, and it would find the next gap as well.

   The checked arithmetic methods in BLOOD.md's smaller list give users a way to write the guard safely.

2. **State how strong each result is (small).** If BLOOD.md item 1 (property tests) or ULTRA.md item 1 (model checker) is built, copy three details: the result names its method and how many cases ran; "couldn't decide" is a separate outcome that doesn't exit 0; and a set of edge values is always tried first, whatever the seed. The edge values are the ends of the constraint and their neighbours, zero, and the smallest and largest values. Nomen's constraints supply the ends for free, as in NUTRIA.md item 1.

3. **A close-enough comparison for floats (small).** `test_assert_close_tensor(actual, expected, tol, label)` compares whole arrays with an absolute tolerance, never treats "not a number" as close, and names the first element that differs. In Nomen this is `t.close(actual, expected, tolerance)`, next to the `t.equal` in POLAR.md item 1.

4. **Named dimensions already work as a library (small, if someone needs matrices).** With empty marker structs `Row` and `Col`, this rejects a product whose inner dimensions differ, at no run-time cost _(ran)_:

   ```nomen
   struct Matrix<R, C> {
   	var float a

   	pub func mul<K> = (self, Matrix<C, K> other, out Matrix<R, K>) {
   		return Matrix<R, K>(self.a * other.a)
   	}
   }
   ```

   Multiplying a `Matrix<Row, Col>` by itself gives "Type mismatch in param: Matrix<Row, Col> (expected Matrix<Col, Col>)". It is worth an example in the docs. The same trick covers simple cases of units of measure (MAGE.md item 1), though not multiplying one unit by another.

## Not worth adapting

- **Derivatives in the compiler.** `grad(f)` is the centre of Chelis, and supporting it touches every operation, every control-flow form and both back ends. The [list of limits](https://github.com/Chelis-Lang/chelis/blob/5ed725a/docs/book/src/transforms.md) shows how long that takes to finish. A Nomen library can offer dual numbers (a value carried with its derivative) for small cases.
- **A solver in the compiler.** It would prove `combine` above, at the cost of a large dependency, variable compile times and errors that are hard to explain. A separate `prove` command avoids some of that, but Nomen's guards are a cheap answer.
- **Copies inserted by the compiler.** It suits numeric scripts. Nomen's rule that a copy is visible is better for the code it targets.
- **Use-once random keys.** A good fit for repeatable parallel sampling. Nomen can express one as an `mv struct` whenever a library wants it.
- **Bit-identical floating point everywhere.** Chelis fixes compiler flags and ships its own `exp`, `log` and `sin` so that its evaluator and native builds agree. Nomen's AArch64, C and JavaScript builds may differ in the last digit; a sentence in SPEC saying so would be enough.

## Evidence and gaps

- Read: README, architecture notes, the latest changelog entries, and the guide's pages on types, effects, transforms, proving, invariants, testing, backends and known issues. I read little of the compiler and ran nothing.
- The README says a core of the language is formalized in Lean 4 (a proof assistant). There are no Lean files in this repository, so I couldn't look at it.
- The guide is unusually frank about limits, including forms that `check` accepts and `build` rejects. The changelog shows wrong-result bugs in the C backend still being fixed at 0.23.
- Most of the files are tests, fixtures and internal reports, so the file count overstates the size of the compiler.
