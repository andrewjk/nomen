# CleverLang

CleverLang ("Clever") is a systems language with Kotlin-like syntax and built-in proofs, aimed at cryptography and at agents writing code that nobody has time to review. Next to a function you write a `law`; the compiler proves it for every input or returns an input that breaks it. It compiles to C (through clang), native code, WebAssembly, JavaScript, GPU kernels and a Lean 4 model. It calls itself beta software, and the version numbering disagrees with itself (README "0.1 beta", release branch 0.4.3).

**Facts.** [cleverlang/cleverlang](https://github.com/cleverlang/cleverlang), [cleverlang.org](https://cleverlang.org), 90 stars, created 2026-11-17, last commit 2026-12-24, Apache-2.0 with LLVM exceptions, written in Lean 4. Read at `3193573`. Not run.

## How it differs from Nomen

| Area             | Clever                                                               | Nomen                                                            |
| ---------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Claims           | `law` about any functions, plus `requires`, `ensures`, `invariant`   | `name: <bool expr>` on parameters, fields, variables and results |
| If unproved      | Bounds, overflow and `requires` trap at run time                     | Compile error; no trap to fall back on                           |
| Prover           | SAT solver, small proof scripts, or Lean tactics                     | Built-in facts about comparisons and lengths                     |
| Speed of proving | Explicit `clever prove` step, with a cache                           | Part of every check                                              |
| Overflow         | Traps; `+%` wraps                                                    | Wraps                                                            |
| Borrows          | Only as parameters: never stored, never returned                     | Also `ref out`, `view` results and local `ref` aliases           |
| Heap values      | Copy-on-write buffers with a reference count; `.share()` is explicit | Single owner; `.copy()` is explicit                              |
| Outside access   | Capability values handed to `main(io: Io)` and passed down           | Any function may do I/O                                          |
| Secrets          | `Secret<T>` can't affect a branch, an index or a division            | Constant-time code by care and comments                          |
| Concurrency      | `suspend fun`, `scope`, `spawn`, `par for`, actors                   | `async { }` with no function colouring                           |
| Dependencies     | Lockfile pins each package's capabilities, contracts and unsafe use  | Lockfile pins versions                                           |

**What is actually proved.** Three separate things, which its [verification page](https://github.com/cleverlang/cleverlang/blob/main/docs/verification.md) keeps apart with care:

- _Laws._ `proof by bv` turns a claim about machine integers into a SAT problem and checks the solver's certificate with Lean's verified checker. Proof scripts handle data structures. Anything harder is Lean tactic text written inside the source file.
- _Some cryptography._ X25519, ChaCha20-Poly1305 and SHA-256 are proved against their standards, each with a listed gap (for X25519, one unproved bound on the inversion).
- _Parts of the compiler._ Removal of range checks, a validator for the optimizer on straight-line and branching code, and most of one WebAssembly emitter.

**What is trusted.** Lean, the front end (including the ownership checker), most of the lowering, clang and the runtime. [SECURITY.md](https://github.com/cleverlang/cleverlang/blob/main/SECURITY.md) lists each as proven, tested or trusted, and says plainly that every proof is about a model of the program. The [ledger of laws](https://github.com/cleverlang/cleverlang/blob/main/docs/guides/PROOF_STATUS.md) is checked by a script, so it can't quietly go stale.

**What it costs.** Nothing if you write no laws: checks stay in and trap. For claims about bits and words the cost is one line, `proof by bv`, until the solver gives up; its own ledger records a 128-bit reduction that wasn't solved in 10 minutes and needed Lean. Loops need `invariant` and `decreases`. Beyond that, you are writing Lean.

The contrast with Nomen is where the claim lives. A Nomen constraint is part of a signature and must hold for the program to compile. A Clever law is a separate statement, more like a test that covers every input, and the program builds without it.

## A taste

```clever
fun average(a: U32, b: U32): U32 = a + (b - a) / 2

law average_between(a: U32, b: U32):
  a > b || (a <= average(a, b) && average(a, b) <= b)
  proof by bv
```

Nomen can require `a <= b`, but has nowhere to state the second half and have it checked:

```nomen
func average = (uint32 a, uint32 b: a <= b, out uint32) => a + (b - a) / 2
```

Writing the bounds as `out uint32: out >= a && out <= b` compiles, but the body is not checked against it. See "Found on our side" in [TRUSS.md](TRUSS.md): that is a bug on our side with memory-safety consequences.

## Worth adapting

**1. Show an input that breaks the constraint.** _Small to medium._ `clever laws --cex` answers "traps at a = 4294967295, b = 4294967295" rather than "can't prove it". Nomen says `Parameter constraint cannot be verified: index` and repeats the constraint. The checker holds the facts it knows about each name, so it could try a few boundary values that fit them (`-1`, `0`, `1`, `length - 1`, `length`) and report the first that breaks the constraint:

```
Parameter constraint cannot be verified: index
  index >= 0 && index < self.length
  Known here: n >= 0. Fails if n = 3 and src.length = 3.
```

It must be worded as "from what is known here", since the checker's facts may be incomplete and the input impossible. When no value breaks it, say that instead: it means the prover is too weak, not the code. This changes the error text only, so it can't affect soundness. It should also help agents, who tend to add the wrong guard.

**2. Laws that come with a trait.** _Small, after property tests (BLOOD.md item 1)._ In Clever, `Eq` carries reflexive, symmetric and transitive laws, `Ord` its own three, and every implementation inherits them. Nomen has the same unwritten rules: `#op_cmp` must be a consistent order or sorting misbehaves, and `Hashable` values that are equal must hash the same or `Map` loses keys. As a library call it needs no syntax:

```nomen
// proposed, in System::Test
pub func test_version_order = (ref Tester t, ref Tape tape) {
	t.check_order<Version>(ref tape)      // antisymmetric, transitive, agrees with ==
}
```

**3. Test the tests.** _Medium._ `clever spec-mutate` plants one-token bugs (`>` for `>=`, a dropped `+ 1`) and reports the ones no law or test notices; the repository does the same to its own proofs. For Nomen, `nomen test --mutate <file>` could compile every mutant into one binary and choose one with an environment variable, since a build per mutant would be too slow. The first target should be our own checker and `core/`: deleting a condition in `flow_bounds.ts` and seeing no test fail is how gaps like the ones in TRUSS.md show up. That part is a script over TypeScript, not a language feature.

**4. Check our constant-time code.** _Small, as an internal test._ `Secret<T>` as a type is a large addition for few users. But `Ed25519.nm` and `ChaCha20Poly1305.nm` promise constant time in comments only. Clever also scans the generated assembly of functions that handle secrets, failing on a division or a forward branch. We emit our own AArch64 assembly, so a test could do the same for the handful of functions that make the promise. It says nothing about the C backend, where clang decides.

## Smaller things

- **Sandbox from capabilities.** Clever can have the OS deny whatever the program's capabilities don't need (Seatbelt, Landlock). This is a natural last step for BLOOD.md item 5: once we compute what a program reaches, `nomen build --sandbox` could enforce it, including for `foreign func`, which the analysis can't see into.
- **Say what is trusted.** One page listing which parts of memory safety are proved, tested or assumed (raw blocks, `foreign func`, the bounds prover) would be honest and short.

## Not worth adapting

- **SAT solving in the checker.** It is right for bit-level crypto and gives counterexamples for free. It also adds a solver to install, unpredictable times and a separate "prove" step. Nomen's constraints work because they are instant and always on.
- **Lean inside source files.** Different audience.
- **Parameter-only borrows.** The rule is simple and removes a lot of checker, but Nomen's `ref out` accessors and stored views are the reason container reads don't copy.
- **Copy-on-write buffers with a reference count.** GROUP_BORROWING.md explains why Nomen avoids counting.
- **`suspend fun`.** Function colouring, already rejected in ASYNC.md.
- **Capabilities passed as values.** The plumbing problem in BLOOD.md item 6, in its purest form.

## Evidence and gaps

Read: README, verification page, SECURITY.md, book chapters 2 to 5 (4 in full), the proof ledger (in part), `proofs/README.md` and the 0.4.3 audit report (first three findings). I didn't run it or check any proof. The README reports beating OpenSSL and others by 1.7x to 4x on an M5 Max; I reproduced nothing. The audit report is a good sign: it lists an out-of-bounds read in vectorized `unsafe` scans and a deadlock in the compiler, both found by the project itself.
