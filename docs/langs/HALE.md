# Hale

Hale is a general-purpose language built around the _locus_: a single-threaded component that owns state, has a lifecycle, and talks to other loci through typed topics on a message bus. It is for long-running services, and it puts most of its effort into whole-program checks: effects, allocation budgets, thread placement and message topology. It compiles through LLVM to native code and WebAssembly. It is pre-1.0 and says any release can break compatibility.

[Repo](https://github.com/hale-lang/hale) · [site](https://hale-lang.org/docs) · 50 stars · created 2026-05-15, last commit 2026-12-24 · Apache-2.0 · written in Rust · read at `9112025`

## How it differs from Nomen

| Area           | Hale                                                                              | Nomen                                                             |
| -------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Memory         | One arena per locus, freed when the locus ends; scratch regions per call and loop | Ownership, `#destroy`, checked borrows                            |
| Shared state   | None between threads: a cross-pool method call is a compile error                 | `Locked<T>` with `with`, `Mutex`, `Atomic`, `Channel`             |
| Task structure | A tree of loci with `birth`, `run`, `drain`, `dissolve`                           | A tree of `async { }` blocks                                      |
| Where it runs  | A `placement { }` block on `main` assigns each component to a pool or thread      | Chosen at the call: `Coroutine(...)` or `Thread(...)`             |
| Errors         | `fallible(E)`; every call needs an `or` clause                                    | `T ! E`, `!`, `!!`, `try / catch`; `checked` results              |
| Failure        | `violate` goes to the owner's `on_failure`: restart, quarantine or pass up        | The error is the task's result; `panic` ends the program          |
| Stopping       | `self.draining` flag, then `drain()` and `dissolve()` hooks                       | `Task.check_cancelled()!`, a loop warning, a watchdog             |
| Effects        | Inferred for every function; opt-in contracts such as `@no_block`                 | Not visible, apart from declared field effects (`ref self { x }`) |
| Bounds         | Trapping index; `@no_panic` rejects it                                            | `.at(i)` proved at compile time                                   |
| Tooling        | Record and replay, effect manifests, model checking of the runtime                | `--trace`, `--audit`, deadlock detector                           |

**Memory.** Hale has no borrow checker because references only point from parent to child, and messages are copied on delivery. The cost is that memory is freed in bulk. A loop that carries a string from one pass to the next (`acc = acc + s`) falls back to the enclosing region, so in `main` it grows until exit. The [memory guide](https://github.com/hale-lang/hale/blob/main/docs/src/systems/memory.md) says this plainly, and `hale check` warns about allocations that build up in a long-lived arena. Nomen frees each value at a known point and needs none of that analysis.

**Effects.** This is the most useful difference. The compiler works out what every function can reach (`syscall`, `block`, `time`, `entropy`, `env`, `ffi`, `alloc`, `spawn` and a few more). A function that says nothing is never rejected, and its callers write nothing. An author who cares adds one assertion, and a violation prints the call chain that breaks it. So Hale has effect checking without the spreading that [BLOOD.md](BLOOD.md) item 6 and the effects section of [ULTRA.md](ULTRA.md) worry about.

## A taste

Adapted from the [effects guide](https://github.com/hale-lang/hale/blob/main/docs/src/effects.md):

```hale
@no_block @deterministic
@budget(alloc_per_call = 0)
fn on_tick(a: Int, b: Int) -> Int { return a * 2 + b; }
```

The same function in Nomen can promise nothing about blocking or allocation:

```nomen
func on_tick = (int a, int b, out int) => a * 2 + b
```

## Worth adapting

**1. Opt-in effect assertions, inferred underneath (medium).** A negative contract on one function, checked through everything it calls.

- _There:_ each function gets a bit mask of effects, joined over the call graph. `@effects(none: {…})` tests the mask. Unknown calls count as having every effect, so the check fails closed.
- _In Nomen:_ attributes attach to structs and fields today and the compiler gives them no meaning (SPEC, "Attributes"), so this needs a compiler-owned form on functions. Two are worth having first:

  ```nomen
  @no_wait                                  // proposed
  func on_draw = (ref self) { ... }

  @no_alloc                                 // proposed
  func hash_block = (view uint8 block, out uint64) { ... }
  ```

- `@no_wait` suits UI handlers and code called inside a `with`. Pieces exist: `src/check/utils/lock_parking.ts` knows which calls wait (it looks only at calls written directly in the `with` body, so a helper that waits is missed), and `src/check/utils/cancel_loops.ts` already walks from spawns to callees.
- `@no_alloc` complements `--trace`, which reports what one run allocated rather than what any run could.
- _Conflicts:_ FIELD_EFFECTS.md rejected inferring effects from bodies, because the signature should be the whole truth. An assertion keeps that rule: only written contracts bind, and the inferred part is a diagnostic. `cancel_loops.ts` matches callees by name, which over-approximates; an assertion that is an error needs resolved calls, plus a policy for closures and trait calls.

**2. An effect manifest that CI can diff (small, after item 1).** `hale check --dump-effects-manifest` writes one line per function with everything it reaches; `--check-effects-manifest` fails when a line changes. For Nomen this is the natural output of BLOOD.md item 5, step 2: record what each _dependency_ reaches in `package.lock.jsonc`. Per-function lines for your own code would be noisy, so keep it to dependencies and `pub` functions.

**3. Model-check the C runtime with GenMC (medium).** GenMC runs C11 code under every thread interleaving the memory model allows. Hale keeps [small C models](https://github.com/hale-lang/hale/blob/main/verification/README.md) of its queues, wake-ups and teardown, each with a deliberately broken version that must fail. ULTRA.md item 1 covers state machines written in Nomen and notes that the `Task` runtime would need a separate copy; this is the tool for that part. Good first targets are the PARKED → READY claim in `fiber_runqueue.ts`, park-before-signal on a channel, and the timer against cancel race. The `tcp_scale` crash in FOLLOWUP.md (1 run in 100) is the class of bug it finds. The catch, which Hale states, is that models are transcribed by hand and can drift.

**4. Record and replay the schedule (large).** Hale can log each message delivery and each clock, random and environment read, then [re-run the program](https://github.com/hale-lang/hale/blob/main/docs/src/systems/replay.md) in that order and stop a debugger at step N. BLOOD.md item 2 (virtual time and a seeded scheduler) gives most of the benefit for tests at less cost. Do that first, and design its scheduler hook so a recorded order can drive it as well as a seed.

**5. Say whether a timed-out call ran (small).** A Hale request ends as `Refusal` (it never started) or `Lost` (it may have taken effect). Nomen's `Cancelled` has one case for both. A task cancelled before a worker picked it up is safe to retry; one cancelled midway may not be. A `t.was_started()` query would be enough, and avoids another error case at every call.

## Not worth adapting

- **The locus as the unit of everything.** It merges struct, actor, arena and lifecycle. docs/ASYNC.md already plans actors as a pattern over `Channel` and an `mv struct`.
- **Arenas in place of ownership.** Weaker guarantees about when memory is freed.
- **`placement` and CPU topology blocks.** Useful for trading systems; too specialised here.
- **Restart and quarantine hooks.** Same idea as ULTRA.md item 6. Hale adds one detail for that item: a restart budget that is exhausted ends in a defined state instead of an endless retry.
- **Architectural claims and Lean proofs.** They depend on a closed, statically declared message graph, which Nomen programs don't have.

## Evidence and gaps

- Read: the README; the guides on effects, memory, concurrency, failure, fallible calls, claims, verification, replay, requests and lifecycle; `verification/README.md`; and the header of [`budget_check.rs`](https://github.com/hale-lang/hale/blob/main/crates/hale-types/src/budget_check.rs). Nothing was built or run.
- `@budget` has a hole its source admits: foreign calls and most standard-library calls are not counted, so `alloc_per_call = 0` means "none that the compiler can see". The guide states the bound without that caveat.
- The ownership proofs are conditional. The verification guide says the cross-pool check still allows inline scalar stores and field reads, so a data race on a scalar is possible.
- One GenMC model, the hashmap iterator, passes only under sequential consistency and reports a use-after-free under the weaker default model. It is tracked as open.
- The README reports that Hale beats Go on message dispatch and loses on function calls (1.5×) and locus creation (9.9×). Not reproduced.
