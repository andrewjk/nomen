# March

March is a statically typed functional language for concurrent servers. It takes actors and supervision from Erlang, and adds declared capabilities, linear types, session types and refinement types checked by a solver. Memory is reference counted, with values reused in place when they have one owner. It compiles through LLVM to macOS, Linux and WebAssembly, and also has an interpreter. Version 0.9 is out, with a package tool (`forge`), clustering and hot code reload. It is the most complete treatment of this group's topic that I read.

[Repo](https://github.com/march-language/march) · [site](https://march-lang.org) · 40 stars · created 2026-03-18, last commit 2026-12-24 · MIT · written in OCaml, runtime in C · read at `f32cc84`

## How it differs from Nomen

| Area            | March                                                                           | Nomen                                                  |
| --------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Values          | Immutable; updated in place when unshared                                       | Mutable, with ownership and borrows                    |
| Main unit       | Actor: private state, a mailbox, one handler at a time                          | Nursery with tasks; `Locked<T>` for shared state       |
| A bug in a task | The actor dies, its supervisor restarts it                                      | A panic ends the program                               |
| Tasks           | `Task.async`, `Task.scope`; raw `task_spawn` also allowed                       | Every task belongs to a nursery, or is a marked daemon |
| Full mailbox    | Unbounded, block the sender, drop newest, or drop oldest                        | `Channel<T>` unbounded, or blocks the sender           |
| Message order   | `protocol` types check both sides                                               | An enum and an exhaustive `match`                      |
| Permissions     | `needs IO.FileRead` per module; `main`'s list is a ceiling on the whole program | None                                                   |
| Must-use        | `linear` values                                                                 | `checked` enums and results                            |
| Preconditions   | Refinement types and a solver                                                   | Constraints and compile-time bounds proofs             |

**The capability system is thorough about its limits.** A module lists what it needs. The compiler checks the emitted code against that list, and checks everything reachable from `main` against `main`'s list. The error names the path (`main → Room → Room_Say`). A [threat model page](https://github.com/march-language/march/blob/main/docs/capability-threat-model.md) then states who the attacker is, what is trusted, and what isn't covered: C code, a table of permissions the operating system can't enforce, and someone with a shell. Listing per module instead of per function keeps signatures clean, which answers most of the "it spreads" objection in ULTRA.md.

**Session types cost more than they first appear to.** A two-party channel changes type at each step, so sending out of turn doesn't compile. But the [page itself](https://github.com/march-language/march/blob/main/docs/session-types.md) says that `Chan.recv` never suspends, so each send must run before its receive in the same flow of control. It also says a channel abandoned half way isn't caught. Real concurrent use goes through generated modules with one linear type per state, written as nested callbacks.

## A taste

```march
@[endpoints]
protocol Fan do
  number: A -> C : Int
  second: B -> C : Int
  verdict: C -> A : Bool
end
```

The compiler generates one module per role, with functions such as `Fan_C.recv_Number`. The in-process Nomen equivalent of a typed conversation is one type per state:

```nomen
mv struct AwaitNumber {
	var int id
}

mv struct AwaitSecond {
	var int id
	var int first
}

func got_number = (mv AwaitNumber s, int n, mv out AwaitSecond) => AwaitSecond(s.id, n)
```

Using the old state again is already an error in Nomen. Stopping half way isn't; that needs the `checked mv struct` in [KORU.md](KORU.md), item 1.

## Worth adapting

**1. Choose what a full channel does (small).** March's `Actor.set_queue_limit(pid, 1024, policy)` offers blocking the sender, dropping the new message, or dropping the oldest, and counts what was dropped. Its [overload guide](https://github.com/march-language/march/blob/main/docs/overload-resilience.md) puts the choice well: you are choosing who absorbs the overload. Nomen's bounded channel can only block, and there is no send that reports "full". Two additions cover it:

```nomen
var latest = Channel<Reading>(1, .drop_oldest)   // proposed: only the newest matters
jobs.try_send(mv job) !! return busy()           // proposed: refuse work when behind
```

- `try_send` returns an error with a `.full` case, so a server can answer "busy" instead of growing a queue.
- `.drop_oldest` suits sensor readings and UI updates. A dropped message must run its `#destroy`.
- It touches `core/System/Channel.nm`, both native backends' runtime code, and the JS fallback, where nothing can block anyway.
- A `length()` for monitoring goes with it. It is stale as soon as it is read, and its docs should say so.

**2. Gate only on new permissions, at the moment a dependency changes (small, after BLOOD.md item 5).** That item records each dependency's System access in `package.lock.jsonc`. March's [`forge audit`](https://github.com/march-language/march/blob/main/docs/capability-audit.md) shows how to make the record useful:

- `forge add` and an edited version both compare against the record. On new access they print the difference, restore the lock file and exit 1. `--accept-caps` accepts it, so the acceptance appears in the diff.
- _Losing_ a permission never fails. Their reason is good: people learn to skip a gate that fires when things get safer.
- Installing what the lock file already says is never gated.
- When access is refused, print the call path from `main`. That is the part a reader can act on.
- A function passed as an argument is charged to whoever supplied it. Without that rule, every `List` method would appear to do everything.

**3. Restart with a budget (small, extends ULTRA.md item 6).** `max_restarts 5 within 30` turns a crash loop into a failure of the parent, and backoff spaces the attempts. For `Task.retry` this means a limit over a time window, not only a count. Nomen can retry only on errors, since a panic ends the program, so the rest of supervision (which siblings restart together, names that survive a restart) has nothing to attach to.

**4. Write a threat model page (small).** Before Nomen claims anything about dependencies or `#raw`, one page should say who is trusted and what isn't checked. March labels each claim as enforced or advisory, and each protocol property as "proved", "checked" or "not checked". [JANUS.md](JANUS.md) item 1 reaches the same rule from the other side.

## Not worth adapting

- **Actors and supervision as the main model.** ULTRA.md already decided this. March's own guide agrees on the default: use tasks for "do these things and give me the answers", and an actor only when state has an identity. docs/ASYNC.md plans actors as a pattern, and that still looks right.
- **Session types.** ULTRA.md rejects typed protocols, and nothing here changes that. The two-party form doesn't suspend, the many-party form needs generated code, and the published proofs exclude loops and crashes. The states-as-types pattern above covers the in-process case.
- **Refinement types with a solver.** They would add a solver dependency and a class of errors that depend on its timeouts. Extending constraint facts (BLOOD.md items 3 and 4) is the smaller step.
- **A sandbox the binary installs on itself from its own declarations.** March has this on macOS and Linux and is honest that it protects against your own bugs, not a hostile publisher. The explicit call in [JANUS.md](JANUS.md) item 3 is a better fit. March's table of what each system can really enforce is a useful reference for it: file reads are advisory in this mode on both.
- **Hot code reload and clustering.** Out of scope.

## Evidence and gaps

- Read: README, the pages on actors (parts), supervision (start), choreography (parts), session types (most), linear types (parts), capabilities enforcement, audit and threat model, overload, "safety by construction", the benchmark results, and the scheduler race report. Nothing was built or run.
- The README's tree benchmark shows March well ahead of Rust and OCaml. The README itself says to read it as in-place reuse against allocation, because the other programs rebuild the tree each pass. In the same results it is behind Rust on `fib`, binary trees and list operations.
- [`DEBUG-REPORT-scheduler-race.md`](https://github.com/march-language/march/blob/main/DEBUG-REPORT-scheduler-race.md) is worth reading for anyone touching Nomen's scheduler. The spawner wrote to the task object after publishing it, so a fast worker's result could be overwritten and the waiter hung. Thread Sanitizer found it.
- Many documented behaviours differ between the interpreter and compiled code. The pages say where, but I didn't check that the lists are complete.
