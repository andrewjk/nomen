# Bend

Bend 2 is a pure functional language with Python-like syntax in which a type can state a theorem and a program can be its proof. It has two pitches: people write laws and an AI must prove that its code keeps them, and pure code runs in parallel on CPU cores or a GPU without threads or locks. It compiles to C (clang only), Metal, CUDA and JavaScript. It is a new language that shares a name with Bend 1, and Bend 1 programs don't run on it.

**Facts.** [bendlang/bend](https://github.com/bendlang/bend), [bend-lang.com](https://bend-lang.com), 26,474 stars (the repository dates from 2023-08-29, before Bend 2), last commit 2026-12-18, version 2.0.41, Apache-2.0, compiler in TypeScript, kernel in Lean. Read at `6dda209`. Not run.

## How it differs from Nomen

| Area          | Bend                                                                  | Nomen                                                    |
| ------------- | --------------------------------------------------------------------- | -------------------------------------------------------- |
| Style         | Pure functions; effects only inside `IO`                              | Imperative, with ownership                               |
| Use of values | Every variable is used at most once; `+x` allows reuse of plain data  | Moves are explicit; borrows are free                     |
| Claims        | `law` states any theorem; a `def` of the same name proves it          | Constraints on parameters, fields, variables and results |
| Prover        | None: the proof is written by hand, or by an AI                       | Built-in, automatic, much weaker                         |
| Array bounds  | An index wraps around the length, which must be a power of two        | Proved at compile time                                   |
| Termination   | Every function must be shown to end; no mutual recursion              | Not checked                                              |
| Integers      | `Nat` (stops the program past 2^48 - 1), `U32`; no `U64` or `I64` yet | 8 to 64 bits, signed and unsigned, wrapping              |
| Control flow  | `match` on variables only; no `if` syntax                             | `if`, `switch`, `match`, loops                           |
| Parallelism   | `a b = f(x) f(y)`; `f!(x)` sends the call to the GPU                  | `async { }`, `Thread`, `Coroutine`, channels             |
| Memory        | Nodes freed when matched; reused data is reference-counted            | Owner frees at a known point                             |
| Inference     | Almost none, on purpose, to keep checking fast                        | Preferred everywhere                                     |

**What is actually proved.** Whatever the law says, for every input, about the program as written in Bend. Proof is by computation and hand-written induction, and an unproved law fails `bend PROOF.bend`. This is the most powerful system of the six I read alongside it, because laws can mention any function and any data.

**What is trusted.** There are two checkers. The everyday one is TypeScript; the README says it is unproved and may have bugs, and that the compiler is almost entirely AI-written and not fully audited. `--verdict` checks the proofs again with a small kernel [written in Lean](https://github.com/bendlang/bend/blob/main/bend2/bendtt.lean), which contains proofs that it is consistent and that accepted code halts (I found no `sorry` or added axiom in the file). The translation into that kernel is unproved, and so are the backends: laws hold for Bend's semantics, and [WONTFIX.txt](https://github.com/bendlang/bend/blob/main/WONTFIX.txt) records known ways a compiled program can differ. The README lists all of this itself.

**What it costs.** The headline demo is a 194-line grid game with a law that you can never win. Its [proof file](https://github.com/bendlang/bend/tree/main/demos/app_win_is_bug_2d) is 485 lines. Insertion sort is about 53 lines of program, 61 lines of specification and laws, and 84 of proof, and it sorts a linked list, not an array. The program also has to be shaped for proof: `sort` calls a comparison that returns evidence instead of a `Bool`. Floating point can't be reasoned about at all.

## A taste

```python
law add_zero:
  for x: Nat
  {Nat.add(x, 0n) == x : Nat}

def add_zero(x):
  match x:
    case 0n:
      {==}
    case 1n+xp:
      %add_zero(xp) : {1n+Nat.add(xp, 0n) == 1n+_ : Nat}
      {==}
```

(From the README.) There is no Nomen equivalent, and there shouldn't be: this is proof by induction, written out by hand. The useful comparison is with the game's law, that no moves lead to the flag. The map has 12 × 8 cells, so the game has at most a couple of hundred states. The model checker proposed in ULTRA.md item 1 would visit all of them and settle the same question with a step function and a one-line rule. The proof in Bend works for a map of any size only in principle: its author's comment says the geometry is settled by enumerating the map.

## Worth adapting

**1. Tasks that write disjoint parts of one array.** _Medium to large._ Bend makes parallel divide-and-conquer safe because each half owns its data. Truss (`parallel_each`) and Clever (`par for … in out.chunksExact(n)`) allow the same on ordinary mutable arrays, by checking that the parts don't overlap. Nomen has no form for it: `view T` is read-only, and a borrowed root is frozen until the `async` block ends. So `bench/nomen/mandelbrot-mt.nm` has each task return its own band, to be joined afterwards. A version that fits what we have:

```nomen
// proposed
async {
	for band of image.split_mut(rows) {          // each band: a writable, non-overlapping piece
		Thread(render(band)).start()
	}
}
```

- The bands come from one library function that is trusted to split without overlap, so the checker needs no proof about indices.
- `band` needs a new kind of value: a writable slice that can't be stored or returned, and whose owner is frozen, reads included, until the block ends. That is the real cost. It touches the slice types, the freeze (SPEC, "Sendable") and both backends.
- GROUP_BORROWING.md already notes that bounds contracts "could extend to index-disjointness proofs". Fixed splits cover most uses and are much simpler.

Skip the GPU, and skip the automatic scheduling of recursive calls. Bend itself says calls must be balanced to pay off.

**2. Keep the claims in a file the author of the code doesn't edit.** _Small; a convention._ `LAWS.bend` holds what must be true and is written by a person. `PROOF.bend` and the program may be rewritten by an agent. `bend` refuses to run a proof file that ignores the laws file beside it. The point applies to tests: an agent that can edit both code and tests can always go green. For Nomen this could be one paragraph in `NOMEN_AGENTS.md` ("don't edit `*.laws.test.nm`; if one fails, change the code or ask"), and later a CI check that such files didn't change in the same commit as the code. It pairs well with property tests (BLOOD.md item 1), which are the nearest thing to laws that we would have.

**3. A hole that prints what is known.** _Small._ `?name` in Bend prints the goal at that point and what is in scope. `todo("…")` in Nomen already marks an unfinished spot. When `nomen check` reaches one, it could print the facts it holds there: narrowed nulls, bounds, live borrows. It answers the same need as the static `assert` in [TRUSS.md](TRUSS.md) and the counterexample in [CLEVER.md](CLEVER.md), and it is the cheapest of the three because nothing has to be proved.

## Not worth adapting

- **Types that state theorems.** They need purity, mandatory termination and full annotation to work. Each of those contradicts a Nomen decision.
- **Wrapping array indices.** Every access is defined, so nothing crashes, but a wrong index silently reads another element. ULTRA.md rejects returning zero for the same reason.
- **Use-once variables by default.** `mv struct` gives this where it matters.
- **No type inference, for speed.** Nomen's checker is not slow because of inference (BLOOD.md item 7).
- **Packages named by content hash, permanent once published.** Interesting, but a lockfile with hashes gives the integrity half.

## Evidence and gaps

Read: README, about two thirds of the guide, the insertion sort demo in full, the laws, helpers and parts of the game demo, WONTFIX.txt, and the header and theorem list of `bendtt.lean`. I didn't read the two papers, build Bend or check a proof. The README reports CPU speed equal to C, GPU speed close to CUDA and a checker much faster than Lean, Agda, Rocq and Isabelle, but labels the first two as targets and says it lacks benchmarks, above all for the checker. The checker benchmark folder has four generated workloads compared across provers. I didn't run them.
