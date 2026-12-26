# Weir

Weir is a systems language that starts from Rust and adds two things: every effect a function may perform (allocating, panicking, blocking, reading the clock, using the network) is listed in its signature, and the caller chooses the handler that carries each one out. It targets people writing servers and other infrastructure. It compiles through LLVM on Linux and, experimentally, macOS. Version 0.1 was written in seven weeks by one person directing coding agents, and the project answers the obvious worry about that with an unusual amount of checking of its own checker. That checking is the part to borrow.

[Repo](https://github.com/weir-lang/weir) · [site](https://weir-lang.org/) · 13 stars · created 2026-11-23, last push 2026-12-22 · MIT or Apache-2.0 · compiler in Rust · read at `17c1399`

## How it differs from Nomen

| Area                    | Weir                                                                                | Nomen                                                                 |
| ----------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Memory                  | Ownership and borrowing as in Rust, with named regions (`Box<T> in r`)              | Ownership with `mv`, `ref` and `view`; no region names                |
| Borrow conflicts        | An exclusive borrow and any other access can't overlap                              | Scope depth, plus invalidation when the owner is changed              |
| Must-use values         | `linear` types, consumed on every path including errors and cancellation            | None; see [GIG.md](GIG.md) item 2                                     |
| Effects                 | Listed in the signature and checked: `with Alloc, Throw<E>`                         | Error sets only (`T ! E`)                                             |
| Allocator, clock, files | No globals; handed down from `main`                                                 | Available anywhere                                                    |
| Index out of range      | Proved, or needs the `Panic` effect                                                 | Proved, or a named alternative (`at_or`, `at_or_null`, `at_or_panic`) |
| Integer overflow        | Traps in every build; `+%` wraps                                                    | Wraps                                                                 |
| Async                   | A handler the caller installs                                                       | `async { }`, tasks, channels                                          |
| Evidence for safety     | Run-time monitors, thousands of rejected programs, fuzzing, a partial proof in Lean | Spec tests, unit tests, `--audit` for leaks                           |

### Effects in signatures

A Weir function that adds two integers needs `Panic` in its signature, since `+` can trap. One that builds a string needs `Alloc`. This makes strong statements possible: a `realtime` function is checked not to allocate or lock, and a dependency can be given a ceiling (`with { Panic }`) that fails the build if an update starts using the network.

The price is that a change deep in the code shows up in every signature above it. Nomen's docs have turned that down in the form of function colouring, and BLOOD.md records the same argument at item 6. Weir's own README has an example of the friction: `map(|x| x + 1)` needs `Panic` where the result is consumed.

### How it checks its checker

Weir has a second implementation of the language, an interpreter that tracks things the compiled program doesn't: whether each borrow is still valid, whether each linear value was consumed, whether two threads touched the same place. When one of those 23 monitors fires on a program the checker accepted, that is a soundness bug by definition.

Every rejected program in its test corpus can also be run with the checker switched off, and for about 3,000 of the 4,400 the test then expects a named monitor to fire. So each of those tests shows two things: the rule catches the program, and the rule was needed.

[guarantees.md](https://github.com/weir-lang/weir/blob/master/docs/guarantees.md) then says, property by property, whether it is proved, tested or only stated. The roadmap lists the holes already found, [grouped by what found them](https://github.com/weir-lang/weir/blob/master/docs/roadmap.md): fuzzers, mutation testing, scripted hunts, outside users, review, the proofs. No single method found them all.

## A taste

From the README, a transaction that must be finished:

```rust
#[on_abort = rollback]
struct Tx: linear {}

fn pay(amount: Int) {
    with Declined;
    let tx = begin();
    charge(amount);     // may throw: rollback runs
    commit(tx)          // leaving this out is an error
}
```

## Worth adapting

### 1. Run accepted programs under AddressSanitizer (small)

**Weir.** The interpreter's monitors decide whether the checker was right.

**Nomen today.** `--audit` counts allocations and spots double frees. It doesn't notice a **read** of freed memory: it reported nothing for the use-after-free described in [GIG.md](GIG.md#found-on-the-way-a-hole-in-nomen). I found no use of a sanitizer in the docs, the CLI or the tests.

**In Nomen.** No interpreter is needed, because the C backend already gives clang what it wants. I compiled that program's generated C with `-fsanitize=address` and ran it. It stopped at the bad read and named the right line of Nomen source:

```
ERROR: AddressSanitizer: heap-use-after-free
READ of size 8 ... in main h4.nm:15
freed by thread T0 here: ... in Buffer_int_grow Buffer.nm:472
```

- Add `nomen build --arch c --sanitize` (and `nomen test --sanitize`), passing the flag through to clang. ThreadSanitizer is the same change with a different flag, and would test the claims behind `Sendable` and `Locked`.
- Run the existing output tests this way now and then. Any report is a hole in the borrow checker, in the generated code, or in a `#raw` block.
- Two limits. It needs the C backend, so it says nothing about hand-written AArch64. And one of the two programs I tried didn't compile when I ran clang on its generated file directly, so it needs the CLI's own flags.

This is the cheapest item here, and it makes the next one possible.

### 2. Check that each rejected program deserved it (small to medium)

**In Nomen.** Add a hidden `--unchecked-borrows` switch for the compiler's own tests, which reports borrow errors as warnings. For each program in the borrow error tests, build it that way under AddressSanitizer:

- **It reports an error:** the rule is needed, and the test proves it.
- **It runs cleanly:** the program is either safe and rejected too eagerly, or fails in a way the sanitizer can't see. Both are worth a list. The first kind is the evidence needed when deciding whether to relax a rule.

With [GIG.md](GIG.md) item 1 (a grid of borrow sources against mutations), this covers both directions: accepted programs that shouldn't be, and rejected programs that needn't be.

### 3. A page that says what each guarantee rests on (small)

**Nomen today.** docs/MEMORY.md has "Known Soundness Gaps", which is the right idea with one column.

**In Nomen.** One table: the property (no use after free, no double free, no out-of-range index, no data race, no leak), what enforces it, what tests it, and which code is outside it (`#raw`, `unsafe`, `foreign func`). Add a list of holes already closed and how each was found. ULTRA.md's "say what wasn't checked" and "list the losses" are the same habit.

### 4. Try the fewest faults first (small, a refinement of ULTRA.md item 4)

**Weir.** Its simulated network and disk have a normal answer and a rare one at each step. The search runs every history with one rare answer, then every history with two. The first failure it finds is therefore already a minimal one, and "passes with at most two faults" is a statement about all such histories, where a run of random seeds is not. In the README's example, 341 histories find a lost deposit that random seeds first hit at seed 439.

**In Nomen.** If simulated faults are built, count faults and search in that order. Report the bound that was covered.

## Not worth adapting

- **Effects in every signature.** Covered above. BLOOD.md item 5 (limits on what a dependency may use) gets the most useful part without touching signatures.
- **Region names in types.** `Arena<T>` and scope depth cover the common uses. Weir's `fn f<r>() … with Alloc in r` is what the general version costs.
- **Handlers for allocation.** Nomen has one allocator, and docs/PERF_TODO.md records that a faster one made little difference.
- **A proof in Lean.** Weir's own numbers: 54 of its 2,924 real functions fall inside the part the model can describe. The sanitizer gets more for less.
- **Durable functions,** which journal each answer and replay them after a crash. Clever, but they depend on the signature ruling out clocks and random numbers.
- **`linear` as its own kind of type.** The `checked` struct in GIG.md item 2 is the version that fits Nomen.

## Evidence and gaps

- **Read:** README, guarantees.md for most of its length, concepts.md, parts of the roadmap, and several of the example bugs. I did not build or run Weir.
- **Soundness.** The README and the roadmap disagree: the README says six holes were open on 2026-12-06, and the roadmap now says none is known. The roadmap looks newer.
- **Speed** is its own measurement on one machine. The README reports an HTTP server level with a C one and 1.0 to 1.3 times a tokio one, and says nobody else has reproduced it.
- **The sanitizer run** was on Nomen's current source, C backend, on this Mac.
- **Limits it lists:** no IPv6, UDP or TLS, no C structs or callbacks, and clang 23.1 or newer for native builds.
