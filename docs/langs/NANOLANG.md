# NanoLang

NanoLang is a small garbage-collected language for models to write and people to read. Its two marks are **shadow tests**, a test block attached to each function and run while compiling, and call syntax with the operator first: `(+ a b)`. It compiles to C, or to bytecode for its own virtual machine. By Jordan Hubbard, a co-founder of FreeBSD, it is the most starred of the four languages I read in this batch, and very broad: effects, async, a capability-based service layer, a Forth front end, GPU targets and an editor. Its documents are written in the first person, as the language speaking.

**Facts.** [jordanhubbard/nanolang](https://github.com/jordanhubbard/nanolang), [user guide](https://jordanhubbard.github.io/nanolang/), 646 stars, created 2025-09-30, last commit 2026-12-24, Apache-2.0, written in C and NanoLang. Read at `d359fc1` (after 5.1.0). Not run.

## How it differs from Nomen

| Area           | NanoLang                                                                       | Nomen                                          |
| -------------- | ------------------------------------------------------------------------------ | ---------------------------------------------- |
| Memory         | Reference counting, with a collector for cycles                                | Ownership and borrows                          |
| Resources      | `resource struct` must be passed to something that consumes it; partly checked | `mv struct` with `#destroy`, run automatically |
| Array access   | Checked at run time; a failure exits                                           | Proved at compile time                         |
| Operators      | Infix is allowed, but all operators have equal precedence, left to right       | Usual precedence                               |
| Tests          | `shadow f { … }` beside `f`, run by the compiler                               | `*.test.nm`, run by `nomen test`               |
| Effects        | `effect`, `perform`, `handle`                                                  | None                                           |
| Exhaustiveness | A missing `match` case is a warning                                            | Compile error                                  |
| Foreign calls  | Can run in a separate process, so a crash there is survivable (VM only)        | Direct                                         |
| Formal work    | A model of a core subset proved in Rocq (formerly Coq)                         | None                                           |

**How mandatory are the tests?** The [shadow test page](https://github.com/jordanhubbard/nanolang/blob/d359fc1/docs/SHADOW_TESTS.md) says a function without a test won't compile. The newer [style guide](https://github.com/jordanhubbard/nanolang/blob/d359fc1/docs/CANONICAL_STYLE.md) says the opposite: the compiler warns, and exempts `main`, foreign functions, functions that call them, and lambdas. The README agrees with the style guide. The project's stricter rule for its own code is a script that looks for a `shadow` block for each function added in a diff. As the guide notes, it can't judge whether the test is any good; the README's own example ends with `shadow main { assert true }`.

**What is proved?** The [proofs](https://github.com/jordanhubbard/nanolang/blob/d359fc1/formal/README.md) show that a well-typed program in the core model doesn't get stuck and always gives the same result. The page says plainly that they cover the model, not the compiler. The model also differs from what a user meets: it defines division by zero as 0. The README's "my core is formally proved" is true only in that narrower sense.

**Resources that must be closed.** Forgetting to pass a `FileHandle` to a closing function is an error, on every path out. That is [SUMMARY.md](SUMMARY.md) item 25. NanoLang adds a simplification worth remembering: resources can't be put in arrays or lists at all, and a struct holding one must be taken apart completely. The guide labels itself a target that neither compiler fully enforces yet.

## A taste

```nano
fn double(x: int) -> int {
    return (* x 2)
}

shadow double {
    assert (== (double 5) 10)
}
```

In a Nomen package the test is a function in a `.test.nm` file in the same folder, which can see functions that aren't `pub`:

```nomen
func double = (int x, out int) => x * 2

pub func test_double = (ref Tester t) {
	t.expect(double(5) == 10, "double(5)")
}
```

## Worth adapting

Nothing new in the language. Two small additions for the tools:

1. **List the functions no test reaches (small).** The useful half of the shadow idea is not where the test sits, but that a missing one is noticed. Nomen has no test coverage report. `nomen test` could print which functions in the user's own package never ran. `--trace` already counts calls per function ([ULTRA.md](ULTRA.md) item 2), so most of the parts exist: turn it on for test builds, merge the counts across test files, and list the zeros. Make it an option, not an error. Limit it to functions; line coverage is much more work. It says only that code ran, so it is the first step before [ENT.md](ENT.md)'s mutation testing, not a replacement for it. Generic functions need one entry for all their instances.

2. **Check the claims in our own documents (small, adds to [SUMMARY.md](SUMMARY.md) item 8).** NanoLang has a `make test-language-claims` target for this. The mismatch above shows both why it is needed and that it doesn't catch everything. Nomen's tests compile the examples in README and SPEC but not the sentences around them, and [FOLLOWUP.md](../../FOLLOWUP.md) already lists two false statements in the testing docs. The page on what a passing check guarantees is the place to start: give every sentence there a link to the test that shows it.

## Not worth adapting

- **Tests required by the compiler.** It produces empty tests, as the README's example shows, and it means `check` has to run user code. [AVER.md](AVER.md) has a better form of the idea, for pure functions only.
- **Tests beside the function.** It reads well, but Nomen's test files already see unexported functions, and keeping tests out of the source keeps files shorter.
- **Equal precedence for all operators.** `a + b * c` means `(a + b) * c`. It is unambiguous to a parser and wrong to nearly every reader, model or human.
- **Foreign calls in another process.** It suits a virtual machine. In Nomen it would turn a direct call into copying and messages. Limiting which packages may make foreign calls ([BLOOD.md](BLOOD.md) item 5) addresses the same risk at no run-time cost.
- **Proving a core model.** Nomen's risk is in the prover and the borrow rules as implemented. All the bugs in [FOLLOWUP.md](../../FOLLOWUP.md) are there, and a proof about a model wouldn't have found them.
- **Breadth.** The repository has more than 6,000 files, and its [roadmap](https://github.com/jordanhubbard/nanolang/blob/d359fc1/docs/ROADMAP.md) is largely about making several compilers and backends agree.

## Evidence and gaps

- Read: README, shadow test page, style guide (tests and resources), affine types guide, array safety, design review, core subset for models, the proofs' README, profiling page (in part), effects-to-policy page (in part), roadmap (start), and one example. Not the compiler's source.
- I didn't build it, run it or check the proofs. The proof page reports a clean build with an independent checker on 2026-09-11.
- A "5.6x" speed-up in its [profiling case study](https://github.com/jordanhubbard/nanolang/blob/d359fc1/docs/PROFILING_CASE_STUDY_PRIMES.md) comes from replacing trial division with a sieve. It says nothing about the language's speed.
- I found no measurements of how well models write NanoLang.
- The Nomen test above was checked and run at `213c5d78c`.
