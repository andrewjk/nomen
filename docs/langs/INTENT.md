# Intent

Intent is a contract language for AI assistants to write. Functions carry `requires` and `ensures`, data types carry invariants, and `intent` blocks link a sentence in English to the contracts that should back it. It compiles to Rust, JavaScript and WebAssembly. Its compiler, formatter, linter and checker also exist in Intent and reproduce themselves byte for byte. It calls itself an exploration.

**Facts.** [lhaig/intent](https://github.com/lhaig/intent), 8 stars, created 2026-02-13, last commit 2026-12-19, Apache-2.0, first compiler in Go. Read at `c8933f0`; latest release notes are v0.4.0. Not run: what I say about its verifier comes from reading the source.

## How it differs from Nomen

| Area         | Intent                                                    | Nomen                                                      |
| ------------ | --------------------------------------------------------- | ---------------------------------------------------------- |
| Memory       | Rust's, through generated code; copies inserted as needed | Owned values and borrows in the language                   |
| Contracts    | `requires`, `ensures`, `invariant`, `old(...)`            | Constraints on parameters, fields, variables and results   |
| When checked | At run time, in every build, unless stripped              | At compile time only                                       |
| Solver       | `intentc verify`, separate and optional, uses Z3          | Own prover, on every build                                 |
| Can't decide | `TIMEOUT`, separate from `UNVERIFIED`; both fail `verify` | "Cannot be verified", a compile error                      |
| Integers     | 64-bit; the solver treats them as unbounded               | Fixed width, wrap; the prover also ignores wrap (FOLLOWUP) |
| Errors       | `Result`, `Option`, postfix `?`                           | `T ! E`, postfix `!`, `!!`                                 |
| Tests        | `test` blocks beside the code, run on Rust and JavaScript | `*.test.nm`, one back end per run                          |

**The safety net is the run-time check, not the proof.** Each contract becomes an assertion in the generated code. `--strip-contracts` removes them all, proved or not. Its authors [considered](https://github.com/lhaig/intent/blob/c8933f0/docs/decisions/0033-release-flag-strip-policy.md) removing only the proved ones and left that for later. Given what follows, that was the right call.

**The verifier doesn't look at the function body.** This matters most on this page, and I checked it in [`smt.go`](https://github.com/lhaig/intent/blob/c8933f0/internal/verify/smt.go) and [`verifier.go`](https://github.com/lhaig/intent/blob/c8933f0/internal/verify/verifier.go):

- For an `ensures`, the solver is told the parameters, the `requires` and a `result` with no connection to what the function returns. So `ensures result >= 0` on a correct `abs` is `UNVERIFIED`, "counterexample found". Only a guarantee that follows from the `requires` alone can pass.
- For a `requires`, `VERIFIED` means that some input satisfies it. Calls aren't checked against it.
- For a loop invariant, the solver assumes the invariant and asks for the same invariant, with no loop step in between. That always succeeds.
- An `intent` block then reports "all contracts verified" from these results.

A design note, [ADR 0047](https://github.com/lhaig/intent/blob/c8933f0/docs/decisions/0047-contract-integrity.md), proposes a warning for guarantees that can be proved without the body. In the code as it stands, those are the only ones that can be proved. The roadmap marks solver verification as complete. Most of its tests check the text sent to the solver, and the ones that run the solver don't insist on a verdict.

**Nomen is close to the same mistake.** We check calls and loops properly, but a result constraint is believed and not checked against the body (FOLLOWUP.md, "Result constraints are trusted"). The difference is what happens next. Intent's assertion still fires. In Nomen the claim removes a bounds check.

## A taste

Shortened from its [`verify_example.intent`](https://github.com/lhaig/intent/blob/c8933f0/examples/verify_example.intent):

```intent
function increment(x: Int) returns Int
    requires x < 2147483647
    ensures result == x + 1
{
    return x + 1;
}
```

```nomen
func add_one = (int x: x < 2147483647, out int: out == x + 1) => x + 1
```

Change the Nomen body to `x + 2` and it still passes `check` _(ran)_. FOLLOWUP.md says the equality form is checked. That holds for a returned field (`out == self.count`), not for an expression like this one.

## Worth adapting

**1. Replace the body and expect a refusal.** _Small, once result constraints are checked. New._ ADR 0047 names a good test for a contract: swap the body for one that returns any value of the right type, and verify again. If the contract still passes, the body was never used.

Intent wants this as a warning for users. For Nomen it is a better test of **the compiler**. Take each function in `core/` that has a result constraint, replace its body with one that returns an unrelated parameter, and require `check` to reject it. Today I'd expect most forms to be accepted, which is the known bug. After the fix, it catches any position the fix missed: methods, generics, trait methods, closures. It is cheap, because it needs no hand-written cases and grows with the library. It adds a generated half to the folder of false claims in [SUMMARY.md](SUMMARY.md) item 3. Functions with `#raw` bodies need their own answer, since nothing checks those. List them.

**2. Run one test file on every back end and compare.** _Small. New._ `intentc test --all-targets` runs each test on Rust and JavaScript and marks a test that passes on one and fails on the other. A test tied to one target says so with `@target_specific`, and shows as skipped, not missing.

Nomen has aarch64, C and JavaScript, and `nomen test` takes one `--arch` at a time. `nomen test --arch all` would build each file once per back end and report only the differences. Our own suite already covers two back ends, so users gain most: anyone shipping a library needs to know it works on C as well. The probes for these pages show why. Several bad reads printed `0` on aarch64 and crashed on C, and a function named `div` compiles on aarch64 but not on C, where it clashes with the C library's `div` _(ran)_. JavaScript needs a skip rule, because it has no raw blocks and runs tasks in order.

**3. Say what was not proved.** _Small. Adds to SUMMARY item 8._ [ADR 0048](https://github.com/lhaig/intent/blob/c8933f0/docs/decisions/0048-verification-trust-manifest.md) proposes a report whose loudest section is the list of things nobody proved. It isn't built. SUMMARY item 8 is one page about the compiler. This is the same list for one **program**: each `foreign func`, `#raw` body and result constraint on a raw body that it reaches, with file and line. For a language with no run-time check, those are exactly the places to review. It could be a section of the dependency report in BLOOD.md item 5.

## Not worth adapting

- **`intent` blocks.** The link from a sentence to a contract only checks that the contract's name exists. A comment beside the constraint says as much and claims less.
- **Assertions in every build.** SUMMARY item 4 gives the same net on request.
- **Separate `check` and `verify`.** An optional verifier is one that nobody notices is broken. Nomen's proof failures stop the build.
- **Contracts that call a language model to compare English with code.** Only proposed, and marked as advice. It doesn't belong in a compiler.

## Evidence and gaps

- Read: README, the verifier's translation and driver, its test names and some bodies, the `verify` command, the decision records on stripping, counterexamples, contract integrity and the trust manifest, parts of the design document, roadmap and harness guide, and one example.
- I didn't run `intentc verify`. The source is short and direct, but a run would settle it.
- Counterexamples, integrity checks and the manifest are proposals from June 2026. I found no code for them.
- The self-hosting claim rests on its own gates, which I didn't run. It shows that two compilers agree, not that either is right.
