# Explicit cancellation (design draft)

Status: draft, not built. Replaces the implicit unwind (built in
`4f77e3e6`, reverted in `d6e36604`): compiler-inserted checks that made a
cancelled task's functions return zero values at `while` loops. That made
control flow change in ways the source didn't show, which is out of step
with checked errors — and it is the asynchronous-exception model Haskell
needs `mask`/`bracket` to make safe.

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
  `ChannelError.cancelled`.
- A warning on `while` loops in tasks that never check (proposal 3).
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
     checked-discard error, across `core/`, demos and user code.

3. **A warning for loops that can't be cancelled.** **Built**
   (`src/check/utils/cancel_loops.ts`). As built, counted `while cond;
update` loops are skipped like `for` loops, and only the outermost
   unchecked loop of a nest is reported. Reuse the reachability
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
