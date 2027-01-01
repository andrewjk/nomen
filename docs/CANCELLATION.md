# Explicit cancellation (design draft)

> **The design, as it was made for 0.19.** The files and tests that this names were those of a compiler in TypeScript, and are
> gone. [SPEC.md](../SPEC.md) says what the language does now, and the compiler is in [`compiler/`](../compiler/README.md).

Status: built (proposals 1–4 below; option (b) for proposal 2). Replaces the
implicit unwind (built in `4f77e3e6`, reverted in `d6e36604`):
compiler-inserted checks that made a cancelled task's functions return zero
values at `while` loops. That made control flow change in ways the source
didn't show, which is out of step with checked errors — and it is the
asynchronous-exception model Haskell needs `mask`/`bracket` to make safe.

## What other languages do

- **Kotlin, Swift, Trio/asyncio, Rust async, Java, .NET:** cancellation is
  delivered at _suspension points_ (await, receive, sleep, blocking IO) as
  an ordinary unwind — an exception or a dropped future — and a CPU loop
  opts in with an explicit check (`ensureActive()`,
  `Task.checkCancellation()`). Java's `Thread.stop` and .NET's
  `Thread.Abort` (forced unwinding at arbitrary points) were removed
  because they broke invariants mid-update.
- **Haskell, Erlang:** interrupt arbitrary code — Haskell with `mask` to
  protect critical sections, Erlang because processes share no memory.

Nomen takes the first model, with checked errors in place of exceptions.

## Today

- `Task.check_cancelled()!` — a checked `! Cancelled` early return (built:
  proposal 1 below). `Task.current_cancelled()` is the plain `bool` poll.
- Waits return early when the _waiting_ task is cancelled: `Task.result()`
  fails with `Cancelled.cancelled` (built: option (b) below), `wait()` and
  `Time.sleep_ms` return, and `Channel.receive` fails with
  `ChannelError.cancelled`. `Task.sleep_ms()!` is the sleep that reports:
  it fails with `Cancelled.cancelled` after returning early.
- A warning on `while` loops in tasks that never check (proposal 3); a call
  counts as a check when its result type can carry a cancellation.
- The cancel watchdog (`src/build_common/cancel_watch_runtime.ts`) names a
  cancelled task that something has waited on past `NOMEN_CANCEL_GRACE_MS`.

## Proposal

1. **`Task.check_cancelled()` → `out ! Cancelled`.** **Built.** Swift's
   `checkCancellation()`: a loop writes

   ```
   while more {
       Task.check_cancelled()!
       step()
   }
   ```

   and the `!` exit is visible, checked, and runs `#destroy` like any
   other early return. `pub error Cancelled { case cancelled }` is a new
   System error; functions that pass it on add it to their error set
   (`out T ! IoError, Cancelled`). Building it lifted an old rule: a
   value-less result's `!` was refused inside a function that returns a
   value; it now works in any fallible function.

2. **A cancelled wait reports it, where a silent zero is wrong data.**
   `Task.result()` returning the zero value to a cancelled waiter is
   indistinguishable from a real zero. Options, in rising cost:

   - (a) leave `result()` as is; add `Task.result_or_cancelled()` →
     `T ! Cancelled` for code that needs to tell them apart;
   - (b) change `result()` to `T ! Cancelled`, flattening a fallible
     task's `U ! E` into `U ! E, Cancelled` (composed sets exist; needs
     the checker to compose inside a generic return). **Built.** A generic
     body can't compose a set over a type parameter, so each `Task` mono
     over a `Result` gets a concrete `result()` parsed and checked at
     specialization (`src/check/utils/task_result.ts`). An anonymous error
     set can't join a set and stays whole inside `T`;
   - (c) also make `wait()`, `Time.sleep_ms` and the IO waits `! Cancelled`
     — consistent, but every statement `Time.sleep_ms(10)` becomes a
     checked-discard error, across `core/`, demos and user code. Instead
     `Task.sleep_ms` was added beside it (**built**): the reporting sleep
     for task code, with `Time.sleep_ms` unchanged.

3. **A warning for loops that can't be cancelled.** **Built**
   (`src/check/utils/cancel_loops.ts`). As built, counted `while cond;
   update` loops are skipped like `for` loops, and only the outermost
   unchecked loop of a nest is reported. A call counts as a check by its
   result type, not its name: its error can be a cancellation (see
   "Result" below), or it is the `current_cancelled()` poll. A loop around
   `wait()` or `Time.sleep_ms` spins on once cancelled, and
   when it sleeps with `Time.sleep_ms` the message suggests
   `Task.sleep_ms(ms)!`. The original plan, kept for the record: reuse the reachability
   analysis from the reverted pass (spawn roots → callees by name; the
   spawn's wrapped call doesn't count as a call in the spawner): warn on a
   `while` loop in a spawn-reachable user function whose body has no wait
   (`receive`, `result`, `wait`, `sleep_ms`, IO) and no
   `current_cancelled()`/`check_cancelled()` call, directly or through a
   callee. Message: "this loop runs in a task but never checks for
   cancellation — add `Task.check_cancelled()!`". Advisory, like the
   planned parking lint; suppressed by any check in the loop.

4. **Keep the watchdog** as the runtime backstop for what slips through
   (bounded `for` loops, raw/foreign blocking calls, ignored warnings).

## Open questions

1. Which option for (2)? Settled: (b).
2. Does the warning fire for loops in functions only `main` runs if the
   function is also reachable from a spawn? (Yes, by name — the
   over-approximation errs toward warning.)
3. Shielding (Trio): a region that must finish even when cancelled.
   With explicit checks it is just "don't check inside it", so probably
   unnecessary.
4. Off-thread deadline enforcement in cooperative mode (from the old
   draft): a nursery deadline can't fire while the thread that would
   notice it is running the overrunning coroutine. Still open; the
   watchdog thread could own deadlines.

## Result

Cancellation is visible in the types. A cancelled task leaves its work
through an ordinary checked early return, a cancelled waiter is told it was
cancelled, and the compiler points at loops that will never notice.

No new keywords or grammar — library API, one relaxed rule and a warning:

- **`Cancelled`** (`case cancelled`), a System error type.
- **`Task.result()` returns `T ! Cancelled`** (breaking). A fallible task's
  errors join `Cancelled` in one flat set: `out int ! FetchError` gives
  `int ! FetchError, Cancelled`. Call sites handle it like any result:
  `t.result() !! 0`, `t.result()!`, or a `match`.
- **`Task.check_cancelled()`** (static, `! Cancelled`): the loop
  checkpoint, `Task.check_cancelled()!`.
- **I/O reports cancellation** (breaking): `Tcp.accept` and
  `HttpServer.accept` return `! Cancelled`, `HttpRequestError` gains
  `.cancelled`, and `Tcp` sets `last_error` 9 when a `send`/`recv` is cut
  short by cancellation.
- **`Task.sleep_ms(ms)`** (static, `! Cancelled`): `Time.sleep_ms` that
  fails once the task is cancelled, for polling and retry loops.
  `Time.sleep_ms` is unchanged.
- **Relaxed rule:** `!` on a unit result (`out ! E`) works in any fallible
  function, including one that returns a value — which is what lets
  `check_cancelled()!` sit in an `out int ! Cancelled` function.
- **The loop warning** (proposal 3). A call counts as a check by its type: a
  result whose error can be a cancellation (an error enum with a `cancelled`
  case, such as `Cancelled`, `ChannelError` or `ProcessError`, or a composed
  set with one) — plus the `bool` poll `Task.current_cancelled()`, and user
  functions that check inside. `wait()` and `Time.sleep_ms` return early
  without saying so and don't count; for a `Time.sleep_ms` loop the warning
  suggests `Task.sleep_ms(ms)!`.

What improved:

- A cancelled wait is no longer a silent zero: `result()` used to hand a
  cancelled waiter the zero value, indistinguishable from a real 0 or "".
- Leaving on cancellation is explicit and safe: `check_cancelled()!` is a
  normal early return, so `#destroy` runs, and callers see `Cancelled` in
  the signature.
- Likely hangs are caught at compile time, with the runtime watchdog as the
  backstop.
- A thread blocked in `result()`/`wait()` wakes on cancel; it used to wait
  for the child to finish.

Pre-existing bugs fixed along the way: `!!` on aarch64 when the success type
is a payload-less enum; spawning an `out T ! A, B` function crashed on
aarch64; a JS `out ! E` function that ended without `return` gave
`undefined`; static calls inside a generic struct's own methods (and on
other structs, such as `Time.sleep_ms` in a `Task<T>` method) produced
broken C, and a static call on a never-instantiated generic failed to link;
the hidden variable behind `x !! return` was numbered by a counter that
carried over between compiles (nondeterministic C).

## Gaps

- **Still cooperative.** A loop that never checks can't be stopped. The
  watchdog aborts the whole program after the grace period; it doesn't stop
  just that task.
- **The warning is approximate.** Reach is by function name. It misses
  `for` loops over huge ranges, recursion, blocking foreign or raw calls,
  and counted `while cond; update` loops (skipped). A short `while k < m`
  loop with no update clause is still flagged, deliberately: one pass can
  take arbitrarily long. A check counts only when its failure is acted on
  (`!`, a `match`, `!! break`/`!! return`); one thrown away
  (`var _ = Task.sleep_ms(1)`) or swallowed (`ch.receive() !! 0`,
  `!! continue`) doesn't.
- **Not every wait reports.** `wait()` and `Time.sleep_ms` return quietly
  on cancel. Making them report is option (c) — rejected for `sleep_ms`
  (every statement sleep would need handling; `Task.sleep_ms` was added
  instead). The I/O waits do report: `Tcp.accept` and `HttpServer.accept`
  return `! Cancelled`, `HttpRequestError` has a `cancelled` case, and
  `Tcp`'s `send`/`recv`/`recv_all` set `last_error` 9 (they keep the
  error-code API rather than returning results).
- **Single-threaded cooperative mode:** a nursery deadline can't fire while
  a coroutine spins without yielding (open question 4).
- **Smaller limits:** nothing is ever cancelled on the JS backend
  (`check_cancelled`/`Task.sleep_ms` always succeed there); a cancelled
  thread waiter can take up to 20ms to notice; a task whose error type is an
  anonymous set (`! [.a, .b]`) keeps its `Result` nested inside the value
  instead of flattening; `t.result() !! 0` still lets a caller swallow
  cancellation deliberately.

## Compared with other approaches

- **Swift** is the closest model: `try Task.checkCancellation()` throws
  `CancellationError` and `Task.isCancelled` is the poll; Nomen copies both.
  Swift's `throws` is untyped, while Nomen's `Cancelled` is in the checked
  error set; and awaiting a Swift task's value doesn't return early when the
  awaiting task is cancelled, while Nomen's `result()` does.
- **Kotlin:** `ensureActive()` throws `CancellationException` and suspend
  points are cancellation points; a CPU loop must still check — the same
  rule.
- **Trio / AnyIO** go further: every `await` is a checkpoint that raises
  `Cancelled`, and cancel scopes can shield a region. In Nomen only some
  waits report, and shielding is just "don't check inside it".
- **Go, .NET:** a context or cancellation token threaded through every
  signature by hand. Nomen keeps cancellation ambient, like Swift, Kotlin
  and Trio, so signatures don't change.
- **Rust async:** cancels by dropping a future at any `.await` — implicit
  and unignorable at await points, but it brings cancel-safety problems, and
  CPU loops still need to yield. Nomen tried implicit unwinding and reverted
  it in favour of explicit, checked exits.
- **Java:** `InterruptedException`, a checked exception on blocking calls,
  plus polling `Thread.interrupted()` — the closest precedent for a checked
  cancellation error, and notorious for being swallowed. Nomen's rule
  against silently discarding a result makes accidental swallowing harder;
  `!!` still allows a deliberate one.

What's unusual in Nomen: cancellation is a typed, checked error, and the
compiler warns about loops that can't be cancelled — no mainstream language
we know of builds that warning in — with a runtime watchdog behind both that
names the stuck task instead of hanging silently.
