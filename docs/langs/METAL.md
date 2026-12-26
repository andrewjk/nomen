# Metal

Metal is a small language for agents, sold as "one layer above assembly". It is really two languages in one file. Pure functions over 64-bit integers carry contracts and laws that are proved before anything is built. A separate `task` form does input and output on fixed buffers, with checks at run time. It emits machine code directly for x86-64 and ARM64 Linux, plus WebAssembly, and can build console programs for macOS and Windows from Linux. The compiler is written in assembly and calls the Z3 solver only when its own rules can't settle a claim. It is two weeks old, calls itself experimental, and tells you to keep secrets and untrusted code away from it.

Repo: <https://github.com/ParkerrDev/metal-lang> | Site: <https://metal-lang.com> | 22 stars, created 2026-12-12, last commit 2026-12-24 | No licence found, so take ideas and not code | Written in assembly (GitHub labels it Python) | Read at `29c6080`

Its author also runs the [language index](https://language-index.parkerrhunt.workers.dev/) this batch of languages came from. The index says so on its front page.

## How it differs from Nomen

| Area              | Metal                                                                            | Nomen                                                         |
| ----------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Memory            | No heap. Local arrays of up to 256 integers, or fixed global buffers in a task   | Ownership, with growable containers                           |
| Types             | Integers, booleans, enums, record layouts; floats in tasks only                  | Structs, enums with data, generics, traits, strings           |
| Loops in proofs   | One bounded `fold` with an invariant; no recursion or open-ended loops           | Any loop; facts come from guards and loop conditions          |
| Integer overflow  | Must be proved impossible in pure code; stops the program in a task              | Wraps                                                         |
| Contracts         | `req`, `ens`, and `law` / `never` over whole functions, checked against the body | Parameter and result constraints; most result forms unchecked |
| Borrowing         | A block: `borrow var text = line { … }`                                          | `ref` and `view`, tracked by the checker                      |
| Calls and globals | **A call that may touch a borrowed global is rejected**                          | **Not tracked** (item 1)                                      |
| Concurrency       | Worker processes with private memory                                             | Coroutines, threads, channels, locks                          |
| Diagnostics       | JSON with a code and the solver's failing input                                  | Text with position, code and link                             |

**The proved part is very small on purpose.** With no heap, no general loops and no mutation, most claims become questions about integer ranges. That makes "every pure function is overflow-free" affordable. A Nomen program uses all of what Metal leaves out, so its proof method doesn't carry over.

**The task half is closer to Nomen, and weaker.** Its [guide](https://github.com/ParkerrDev/metal-lang/blob/HEAD/docs/tasks.md) says control flow and effects in a task "still require independent verification". An index is checked when it runs.

## A taste

A clamp and the rule it must meet, after the README's example:

```metal
fn clamp(x,lo,hi) req lo <= hi
  ens out >= lo && out <= hi =
  if x < lo { lo } else { if x > hi { hi } else { x } }

law stable(x) = clamp(clamp(x,0,100),0,100) == clamp(x,0,100)
```

Nomen can write the contract but has no `law`, a claim that spans several calls.

## Worth adapting

### 1. Treat a call as a possible write to a global (medium; a safety fix)

**Metal.** The compiler records which globals each procedure reads and writes, including through the procedures it calls. While a global is borrowed, a call that may write it is an error (`E98`) that names the callee and the global ([rules](https://github.com/ParkerrDev/metal-lang/blob/HEAD/docs/tasks.md#borrowing-task-storage)). A branch that would be skipped at run time still counts.

**Nomen has no such step, and it crashes.** A guard on a global stays believed after a call that changes the global. The programs are in [DEWDROP.md](DEWDROP.md#1-forget-what-a-call-may-have-changed-medium-a-safety-fix), which is how I found it.

**In Nomen.** Work out, for each function, the set of mutable globals it may write, following calls. Then, at each call:

- drop guard, null and non-zero facts about those globals;
- end borrows taken from them, as a `ref self` call already does for its receiver;
- reject passing a borrow of a global to a function that may write it.

A call through a function value counts as writing every mutable global some function writes. Nomen prefers declared effects to inferred ones ([FIELD_EFFECTS.md](../FIELD_EFFECTS.md)), because an inferred one lets an edit in one body break a distant caller. Here that cost is limited to programs with mutable globals, which SPEC already discourages. The same walk is what [IYI.md](IYI.md) needs to stop two tasks writing one global, so build it once.

### 2. Chained comparisons (small)

`0 <= i < len(xs)` means both comparisons, with each operand evaluated once. Nomen reads it as comparing a `bool` with an `int` and reports a type mismatch _(ran)_. The pair `x >= 0 && x < …` on one name appears 132 times in `core/System`, and it is the most common guard Nomen asks people to write.

Since the chained form is always an error today, giving it a meaning breaks nothing. Expand it to `&&` in the parser and the prover sees what it sees now. Allow only `<` and `<=` together, or `>` and `>=` together, and evaluate a middle operand that is a call once. The formatter, the tree-sitter grammar and SPEC change too. It is a convenience, so it ranks well below any safety work.

### 3. Ask whether a rule allows two answers (note for later)

Metal treats a contract that permits several results as suspicious. With `--spec`, it proves that the output is the _only_ one allowed, and otherwise prints a second permitted answer. With `--strict`, each law must rule out at least one other implementation ([design](https://github.com/ParkerrDev/metal-lang/blob/HEAD/docs/law-coverage.md)). Vow has a cheaper version that suits Nomen better: see [VOW.md](VOW.md#1-point-out-constraints-that-say-nothing-small).

### 4. "This value must be stored back" (evidence for an existing idea)

`let left into remaining = remaining - n;` is an error unless `remaining = left` follows in the same block, or an early return says `without left`. It targets the bug in [SLOPPY.md](SLOPPY.md) item 1: changing a copy and forgetting the original. In Nomen, `ref p = pts.at(0)` removes the need to store back at all, so Sloppy's warning is the better fix. Metal adds one point: early exits are where the store gets forgotten, so test the warning on those.

## Not worth adapting

- **Failing the build on unused parameters and shadowed names.** Nomen warns, which is enough.
- **Proving that nothing overflows.** Nomen defines wrapping. The prover needs to know about it ([CHELIS.md](CHELIS.md)), but not every `+` needs a proof.
- **Searching for a program from examples.** `metal synth` works on tiny integer functions. It is a tool, not a language feature.
- **Triple storage of a variable against bit flips** (`keep`). Interesting for spacecraft, and out of scope here.
- **Handing Z3 the hard cases.** It would make acceptance depend on a solver's version and time limit.

## Evidence and gaps

- Read: README, most of the language guide, parts of the task guide, law coverage, the opening of the verification scope, the trust model, the guardrail and recovery results, and the project direction. Metal was not run.
- The compiler itself is trusted. The [trust model](https://github.com/ParkerrDev/metal-lang/blob/HEAD/docs/security.md) says so plainly, and says no independent audit exists. Lean proofs cover models of the rules, not the assembly that applies them.
- Its README says Metal blocked six risky edits that Rust built. Its [own table](https://github.com/ParkerrDev/metal-lang/blob/HEAD/bench/guardrails/results.md) shows Clippy with extra shadowing rules blocking all six too, and the README says that as well.
- Speed, memory and token rankings come from the author's index. The programs are public; I didn't rerun them.
- Results marked _(ran)_ used Nomen at `213c5d78c`.
