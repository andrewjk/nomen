# Rattle

Rattle is a Rust-like language in which a program can be proved correct down to the bytes of its executable. It comes with its own proof assistant (AnTT) and a formal model of x86 processors and Linux processes. It is for people who need that level of assurance and can pay for it. It targets x86-64 Linux only, and describes itself as a research preview that is not maintained and takes no contributions.

**Facts.** [anthropics/rattle](https://github.com/anthropics/rattle), 32,936 stars, one public commit on 2026-12-17, Apache-2.0, written in Rattle, Rust, AnTT and Lean. Read at `3237c14`. Not run: building it takes four to six hours on 12 cores. Published by Anthropic, whose model wrote this comparison. Nomen results marked _(ran)_ come from this branch's compiler.

**Community versions.** Anthropic's repository takes no changes, so volunteers carry it on in [rattle-foundation/rattle](https://github.com/rattle-foundation/rattle), itself built on the earlier Open Rattle fork. This page describes the original.

## How it differs from Nomen

| Area             | Rattle                                                                   | Nomen                                                                |
| ---------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| Bounds, divisors | No runtime check; each use is a goal to prove                            | The same                                                             |
| Overflow         | Must be proved; `wrapping_add` opts out                                  | Wraps                                                                |
| Contracts        | Written in a separate proof language, about mathematical values          | Nomen expressions, limited to comparisons                            |
| If unproved      | Build fails; `--unproved` skips, with no guarantee even of memory safety | Build fails; no way to skip                                          |
| Struct rules     | `ghost` invariants: proved on every write, assumed on every read         | Field constraints: proved at construction only, not assumed          |
| Trait rules      | A hand-written `Ord` must prove it is a real ordering                    | By convention                                                        |
| Borrowing        | Rust's, plus values that must be consumed exactly once by default        | Lexical, root-name based, no lifetimes                               |
| Unsafe code      | Proved like the rest, by hand                                            | System library only, trusted                                         |
| Locks            | Optional lock levels rule out deadlock                                   | Nested lock on the same value is an error; deadlock dump at run time |
| Panics           | Abort, no destructors                                                    | `panic` ends the program                                             |
| Backend          | Own optimizing x86 backend, with a proof                                 | Own AArch64 assembly (unproved), C, JavaScript                       |

**What is actually proved.** For a verified program without foreign code: no undefined behaviour for any input or thread schedule, and `main` meets its contract. The proof is about a compiler-internal form of the program, and a separate theorem carries it through the backend to machine code. This goes further than anything else in this batch.

**What is trusted.** Its [threat model](https://github.com/anthropics/rattle/blob/main/rattle/docs/THREAT_MODEL.md) is candid. The proof checker is new and "no person has read the kernel line by line". The front end is trusted and is known to miscompile some programs without warning. These can still verify, because the proof describes what the front end produced. The x86 and Linux models are tested, not proved. Known holes include stale caches that let false statements through. A verified program can still abort on stack overflow at any call, and that counts as meeting its contract.

**What it costs.** Three levels:

- Rust-dialect code with no contracts: often nothing. You get memory safety, and bounds and overflow panic as in Rust.
- Contracts on ordinary code: a loop invariant and a tactic. The guide's ten-line counting loop needs a separate proof file with an invariant as long as the loop.
- Raw pointers: a hand-written proof in separation logic (a logic for reasoning about who owns which memory), which the guide says is far more work.

There is also a cost in understanding contracts. The documentation lists dozens of [contracts that mislead](https://github.com/anthropics/rattle/blob/main/rattle/docs/THREAT_MODEL_DETAILS.md). For example `Some LIMIT` in a pattern matches any `Some`, because `LIMIT` is a new variable.

## A taste

```rattle
#[total]
pub fn at(&self, index: usize) -> &T
    requires { index < length self.now }
    ensures { specs.IsAt self.now index result.now }
{ unsafe { &*self.buffer.as_ptr().add(index) } }
```

The Nomen counterpart in `core/System/List.nm` has the same shape: `at` takes `int i: i >= 0 && i < self.length`, with no runtime check. Two teams reached the same accessor. Rattle also states _which_ element comes back and proves the raw pointer read. Nomen trusts the body.

## Worth adapting

**1. Field constraints that hold everywhere.** _Medium._ In Rattle a struct's `ghost` field is an invariant: code that creates or changes the value proves it, and code that has the value may assume it. Nomen has the syntax, but neither half after construction _(ran)_:

```nomen
struct Span {
	var int start: start >= 0
	var int end: end >= start
}

func need = (int n: n >= 0, out int) => n
func from_span = (Span s, out int) => need(s.start)   // Error: cannot be verified
```

`Span(3, 1)` is rejected, and so is assigning a literal that breaks the rule. But `s.start = k`, with an unknown `k`, compiles, and so the constraint can't be assumed on reads. This is the field form of gap 3 in [TRUSS.md](TRUSS.md). Closing it means:

- every write to a constrained field must prove the constraint, including writes through `ref`;
- a constraint that names another field (`end >= start`) must be proved again when _either_ changes. Two related fields can't then be updated one at a time. The simple answer is to replace the whole value, `s = Span(a, b)`;
- raw bodies that write such a field are trusted, as now.

In return, `s.start` carries its facts everywhere. BLOOD.md item 4 (named constrained types) promises exactly that for "a `Month` read from a field or a list", so this work is a prerequisite for it. `readonly` fields are the easy first step, since only the declaring struct can write them.

**2. Reject constraints the checker can't understand, where they are declared.** _Small._ This is our version of "contracts that mislead". `int x: x % 2 == 0` is accepted as a declaration, but then no call satisfies it, not even `a(4)` _(ran)_. `out int: is_even(out)` and `out int: out == x * 7` are accepted and mean nothing _(ran)_. SPEC lists what constraint expressions support, so anything else should be an error at the declaration: "constraints can't call functions". (`out == self.count` is checked; see [TRUSS.md](TRUSS.md).) Evaluating `%` on constants would be a small bonus.

**3. Lock levels.** _Small to medium._ `Mutex<T, Leveled>` gives each lock a number, and nested locks must be taken from highest to lowest, which rules out the classic two-lock deadlock. Nomen catches locking the same thing twice, and the runtime detector reports a deadlock once _everything_ is stuck (ASYNC.md, "Deadlock detection"); two stuck tasks in a busy server go unnoticed. Without new syntax, a debug or `--audit` build could record the order in which `with` blocks nest, and report the first pair of locks seen in both orders, even if no deadlock happened on that run. A static form (`Locked(value, level = 2)`, checked where `with` blocks nest) could follow, but only sees nesting inside one function.

**4. Write a threat model.** _Small._ One page: what a passing `nomen check` guarantees, what is trusted (raw bodies, `foreign func`, the bounds prover, both backends), and which holes are known. Clever, Fire and Rattle each have one, and in all three it is the most useful document in the repository.

Trait laws appear here too, in proved form. The test-based version is [CLEVER.md](CLEVER.md) item 2.

## Not worth adapting

- **A separate proof language.** Contracts in a second language, in separate files, with "twin" copies of each function they mention, are the price of full correctness. Rattle's own open questions ask how to make them legible.
- **Proving the backend.** Decades of compiler-proof research stand behind it. Differential tests between our C and AArch64 backends are the affordable version (BLOOD.md item 1).
- **Values that must be consumed, by default.** `checked` enums and `#destroy` cover the cases that matter.
- **`--unproved`.** Skipping proofs also removes memory safety, because there are no runtime checks beneath them. A debug build that adds the checks back (BLOOD.md, "Fixed: a hole on our side") is the better escape.
- **Proving no overflow.** Same reasoning as in [FIRE.md](FIRE.md).

## Evidence and gaps

Read: the top-level and `rattle/` READMEs, the guide in full, the threat model and part of its details, one section of the reference, and the zlib and exprc example pages (in part). I didn't build it, check a proof, or read the kernel, the logic or the backend. The performance claims (an optimizing backend about as good as LLVM at `-O3`, a zlib about 1.5 times as fast as libdeflate) are the project's own, and it labels the second preliminary. I found no figures for how much proof text or time the large examples took.
