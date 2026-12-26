# Telos

Telos is a small scripting language meant to be embedded in another program. Everything a script asks of the outside world is an _effect_: a named operation the script performs and some handler answers. The handler may be written in Telos or supplied by the host. Because the host sees every request, a run can be recorded, replayed, moved to another machine and resumed. It is aimed at agent loops and long workflows. The implementation is written in Blood, runs natively and as WebAssembly, and can compile to JavaScript. The README calls it experimental, with a rewrite in progress.

[Repo](https://github.com/just-be-dev/telos) · [site](https://telos.just-be.dev/repl/) · 7 stars · created 2026-12-15, last commit 2026-12-24 · MIT · written in Blood and TypeScript · read at `256b2af`

## How it differs from Nomen

| Area      | Telos                                                                       | Nomen                                                |
| --------- | --------------------------------------------------------------------------- | ---------------------------------------------------- |
| Role      | Script inside a host program                                                | Whole programs, compiled                             |
| Effects   | `requires Die` in the signature; handlers chosen by the caller with `given` | No effect tracking; pass a function or a trait value |
| Callbacks | `..R` in a signature carries the callback's effects to the caller           | A callback's effects aren't tracked                  |
| Tasks     | `Task.scope` and `Task.Fork`; one runs at a time, in a fixed order          | Nurseries on a work-stealing pool, order not fixed   |
| Failure   | A failed child cancels its siblings                                         | The error stays in the task's result                 |
| Waiting   | One choice over timers and messages; losers consume nothing                 | `ChannelSet`, `receive_for`, `Task.race`             |
| Cleanup   | `bracket(acquire, release, use)`                                            | `#destroy`                                           |
| Survival  | A journal of host answers; another worker can continue the run              | None                                                 |
| Memory    | Garbage collected                                                           | Ownership                                            |

**Effects here are for control, not only for tracking.** A handler can answer an operation, forward it, or keep the rest of the computation and resume it later. That one feature gives test doubles, approval prompts, caching and replay. The cost shows in the signatures. Generic code needs row variables (`..R`), a second form for a callback's whole outcome (`-> B ..R` with a postfix `*`), and rules for which handler a closure sees. That is function colouring in its most general form. docs/ASYNC.md says effect handlers aren't planned, and Telos is good evidence for the size of the commitment.

**Determinism comes from giving up parallelism.** Tasks share one thread and switch only at waits, in an order the spec fixes. Nomen can't promise that in production, but it is what a test scheduler (BLOOD.md item 2) should do.

## A taste

```telos
effect Die =
    | Roll -> Int

fn roll_dice() -> Int requires Die {
    Die.Roll + Die.Roll
}

impl FixedDie(value: Int) for Die {
    Roll => value
}

roll_dice() given FixedDie(6)   // 12
```

In Nomen the dependency is a parameter, which is less magical and enough for most tests:

```nomen
func roll_dice = (func(out int) roll, out int) => roll() + roll()

const twelve = roll_dice(() => 6)
```

The difference appears three calls down: Telos functions in between only mention `Die` in `requires`, while Nomen functions pass `roll` along.

## Worth adapting

**1. A lost race must not eat a message (small).** The Telos spec has a rule for waiting on several things: the winner's transfer and the choice are one step, and [a losing receive consumes nothing](https://github.com/just-be-dev/telos/blob/main/spec/09-concurrency.md). I checked what Nomen does when two receives are raced, with one message already queued in each channel:

```nomen
var first = Task.race(Coroutine(next(a)).start(), Coroutine(next(b)).start())
```

`next` just returns `c.receive()`. One message won. Afterwards both channels were empty, so the other message was gone. Nothing is broken here: each task really did receive its message, and the race dropped the loser's result. But it is an easy trap, because Go's `select` has taught people that this is safe. Nomen has the right tool in `ChannelSet`, which picks a channel and leaves the others alone.

- _Document it_ under `Task.race` and `Task.any` in SPEC.md: a losing task's work still happened, so don't race receives, use a `ChannelSet`.
- _Perhaps warn_ when a raced task is a direct call to a function that receives. This has the same reach problem as the lock-parking lint, so the documentation comes first.

**2. Say what happens when cancellation arrives during an acquire (small).** Section 9.7 of the Telos spec sets one rule: a started acquire always finishes, and then releases. A cancellation waits for it, because only the acquire knows whether it holds something. Nomen's checked cancellation gives nearly the same result by construction, since code stops only where it checks. The gap is an acquire that itself waits, such as a connect or a login handshake: it returns `.cancelled`, and the other side may have completed it. docs/CANCELLATION.md, open question 3, says shielding is "probably unnecessary". The rule for library authors belongs next to that answer: inside an acquire, either clean up on `.cancelled` or don't check until the handle is owned by a value with `#destroy`. Then review `Tcp`, the TLS handshake and `ChildProcess` against it.

**3. Keep planted bugs as patch files (small).** Next to several parts of the implementation is a [`seeded/` folder](https://github.com/just-be-dev/telos/tree/main/blood/effects/seeded) of small patches with names like `m3-error-path-uses-forgotten.patch`. Each puts one small mistake into a copy of the checker or runtime. A [script](https://github.com/just-be-dev/telos/blob/main/blood/tools/seeded_bugs.py) applies them one at a time and requires that folder's tests to fail, with the text given on the patch's first line. It says a run takes about a minute per patch. [ENT.md](ENT.md) and [CLEVER.md](CLEVER.md) propose random mutation of user programs. This version is aimed at the compiler itself, and it is cheaper: a dozen hand-picked mistakes in Nomen's borrow and `#destroy` code, taken from bugs already fixed, run now and then rather than on every commit. It answers "would our tests notice if this came back?"

**4. Durable runs, as a library, much later (large).** Telos commits each host request to a [journal](https://github.com/just-be-dev/telos/blob/main/blood/journal/README.md) before sending it, and each answer before the program sees it. A replacement worker replays the answers and carries on. Its documentation is clear about what this doesn't give: an outside action can still happen twice, so the host must send the request's ID along as an idempotency key and ask before resending. A Nomen version would be a `Workflow` type whose `step("charge", …)` records its result, with no replay of ordinary code. It needs no language change, and also no urgency: do it when someone builds a service that needs it. The format rules are reusable sooner, for any append-only file: check the position on each append, cut off a torn last record, refuse damage anywhere else, and test by killing the writer in the middle of an append.

## Not worth adapting

- **Effects and handlers.** Colouring, and a second way to pass dependencies. Tracking without handlers is discussed in [HALE.md](HALE.md) item 1, where it stays optional and doesn't spread.
- **Actors as effect handlers.** Neat in Telos, where an actor answers the same operations as a plain handler. In Nomen the pattern is a task with a `Channel`.
- **A deterministic scheduler in production.** It gives up the thread pool.
- **A three-way result from the checker.** Telos reports "verified", "rejected" or "incomplete", and won't run an incomplete program. That is useful while a checker is unfinished. Nomen's equivalent is an error for anything it can't check.

## Evidence and gaps

- Read: README, `docs/` on concurrency, generics and rows, answer contracts, the host contract and checker coverage (starts of several), the spec's concurrency chapter (parts), the journal's README, the agent example's guide, the standard library guide (start), `std/task` and one example. I read one of the planted-bug patches and the start of the script that runs them. Nothing was built or run. The Nomen race and dice programs were run with this worktree's compiler on AArch64.
- The [status page](https://github.com/just-be-dev/telos/blob/main/docs/implementation.md) marks features as checked, partial or pending, and several concurrency parts are called provisional. Typed channels, a real clock type, fairness and queue limits aren't there yet.
- `Atomic.int` in the spec's examples is described as an assumed library, not something that exists.
- The journal's crash tests are described in its README as comparing the real code with a model across lost workers and failed appends. I didn't read those tests.
