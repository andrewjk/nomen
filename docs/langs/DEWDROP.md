# Dewdrop (Dew)

Dewdrop is the compiler for Dew, a systems language with no garbage collector, no general heap and no destructors. Arrays live in numbered slots that are cleared when the function that made them returns, and a reference is a checked handle, so a stale one stops the program instead of reading freed memory. An optional prover checks contracts. It compiles itself and also compiles C99, for x86-64, ARM64, RISC-V and WebAssembly. It is nearly two years old, and v0.6.0 came out the day before this page.

Repo: <https://github.com/dewdrop-org/dewdrop> | Site: <https://dewdrop.sh> | 8 stars, created 2025-02-20, last commit 2026-12-24 | MIT + NO CLAUDE License | Written in Dew (GitHub labels it Python) | Read at `15c373a`

**About the licence.** It is MIT for everyone except Anthropic, which gets no rights. Section 2(c) lets other users work on it with tools of their choice, which is how this page was written, using Claude. The exclusion must stay with any copied or derived code. Nothing here is copied, and nothing should be: take ideas only.

## How it differs from Nomen

| Area             | Dew                                                                   | Nomen                                           |
| ---------------- | --------------------------------------------------------------------- | ----------------------------------------------- |
| Freeing memory   | All of a function's arrays at once, when it returns                   | Each value when its owner ends                  |
| References       | `&T` is a slot number, a generation and an index, checked at each use | Checked at compile time, no cost when running   |
| Stale reference  | Stops the program with exit code 70                                   | Compile error, with the gaps in FOLLOWUP        |
| Passing an array | By value copies it; `&xs` borrows                                     | Plain parameter borrows; copies are written out |
| Limits           | 256 live arrays and 256 nested calls by default; no arrays of arrays  | Memory and stack size                           |
| Bounds           | Checked at run time; `--prove` removes checks it can prove            | Proved, or written with `at_or` and similar     |
| Proof            | Opt-in `requires`, `returns`, `invariant`, `decreases`, lemmas        | Always on, smaller language                     |
| Backends         | Three processors and WebAssembly, no C compiler                       | C, AArch64 and JavaScript                       |

**Region memory works here because the language is restricted.** Clearing slots at return is safe because a handle carries a generation number: reuse the slot and old handles stop matching. References survive an array growing, which Nomen can't offer. The price is a check on each access, a fixed number of slots, and [advice](https://github.com/dewdrop-org/dewdrop/blob/HEAD/docs/guide/04-memory-arrays-and-references.md) such as moving a loop body into a helper so its arrays are cleared. Nomen has the same handle idea in `Arena` and `WeakHandle`, used only where it is needed.

**"100% self-verified" is narrower than it sounds.** Strict mode requires each function to state at least one proved fact, and forbids assumptions. It doesn't require that fact to describe what the function does; many I saw say that a loop counter stays under its limit and that the loop ends. The [verification guide](https://github.com/dewdrop-org/dewdrop/blob/HEAD/docs/formal-verification.md) lists what isn't proved, including all machine-code generation. The proofs are also checked by Dewdrop's own checker.

## A taste

Written for this page:

```dew
fn pick(xs: &Array<U32>, i: U32) -> U32 {
    if i < xs.len { return xs[i]; }
    0
}
```

The Nomen version is the same guard with `xs.at(i)`. In Dew the guard avoids a stop at run time, and in Nomen the program doesn't compile without it.

## Worth adapting

### 1. Forget what a call may have changed (medium; a safety fix)

Dewdrop's prover drops a fact about an array's length whenever something might shorten it, including a call, and has tests that try to sneak past. I tried the same on Nomen. A shrink through `ref` or `ref self`, or inside a loop, is handled correctly. **A shrink of a global inside a called function isn't.** This passes `nomen check` and crashes on both native backends _(ran)_:

```nomen
import System

var names = List<string>()

func wipe = () {
	names = List<string>()
}

pub func main = () {
	names.push("hello")
	if names.length > 0 {
		wipe()
		Console.write_line("[\{names.at(0)}]")   // SIGSEGV
	}
}
```

The other forms I tried are also accepted:

| Shape                                                                             | AArch64     | C                 |
| --------------------------------------------------------------------------------- | ----------- | ----------------- |
| `if name != null { wipe() … \{name} }` on a global `string?`                      | SIGSEGV     | fails in clang    |
| `if d != 0 { zero() … 10 / d }` on a global `int`                                 | prints 0    | prints 0          |
| `ref s = names.at(0)`, then `wipe()`, then `s`                                    | SIGSEGV     | prints freed text |
| `show(names)`, whose body checks `xs.length`, calls `wipe()` and reads `xs.at(0)` | SIGSEGV     | SIGSEGV           |
| A callback parameter that shrinks the global behind a `ref` parameter             | stale value | stale value       |

FOLLOWUP says a global's length "can change behind the caller's back" and recommends a guard before the read. The guard is what goes stale. [METAL.md](METAL.md#1-treat-a-call-as-a-possible-write-to-a-global-medium-a-safety-fix) has a design for the fix. The last two rows need its third rule, since the function being checked can't see that its parameter is a global.

### 2. Point the program generator at the prover (small to medium)

**Dewdrop.** [`fuzz_prove.py`](https://github.com/dewdrop-org/dewdrop/blob/HEAD/scripts/fuzz_prove.py) generates programs with contracts, keeps the ones the prover accepts, and runs them on edge values. Any failure is a prover bug. A second set contains a false claim, and none may pass.

**Nomen** is closer to this than [GOOSE.md](GOOSE.md) item 5 and [VX.md](VX.md) item 2 assumed. `test/differential/gen_program.ts` already writes random programs and compares the two native backends. It masks every index into range and guards every division, so it never tests the prover.

Two changes would do it:

- **Generate risky reads.** Emit `xs.at(<expression>)` under random guards and loops, with calls, `ref` parameters and globals that change the list. Most programs will be rejected; keep the rest.
- **Use `at_or_panic` as the judge.** Rewrite each accepted `.at(i)` to `.at_or_panic(i)`, which needs no proof and checks when it runs. A panic means the prover was wrong. No special build is needed. Done by hand to a variant of the program above, it stops with "index out of range" _(ran)_.

Include values near the largest and smallest `int`, which is how the wrap bug in FOLLOWUP shows up. This is worth doing before the prover learns more loop shapes ([SUMMARY.md](SUMMARY.md) item 21), because each new rule is a new way to be wrong.

## Not worth adapting

- **Slots cleared at return as the main memory model.** It rules out lists of lists and destructors, and adds a check to each access.
- **Copying arrays passed by value, and fixed limits on nesting.** Nomen borrows by default, and its limits are memory and stack.
- **A second small checker behind the prover.** [TRUSS.md](TRUSS.md) covers the idea. It would be large for Nomen, and item 2 finds the same mistakes sooner.
- **Lemmas and proof tactics.** A second language beside the code, already declined in SUMMARY.
- **Tasks that take and return one integer.** Safe, but far less than Nomen's tasks can do.

## Evidence and gaps

- Read: README, licence, memory model, the memory and concurrency guides, most of the verification guide, the security policy, the latest changelog entries, the header of the prover fuzzer, and the contract lines of two source files. Dewdrop was not run.
- I saw contracts in only a small part of the 371 files, so "many" above is an impression and not a count.
- Speed claims, such as 1.05 times Clang's time on an M1 and proofs 25 to 430 times faster than other tools, are its own. Ownership types and effect checks such as `no_alloc` are listed as future work.
- Results marked _(ran)_ used Nomen at `213c5d78c`, each program alone in its own folder.
