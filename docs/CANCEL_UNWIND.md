# Implicit cancellation unwind

Status: built for `while` loops (`src/check/utils/cancel_unwind.ts`).
Works alongside the stuck-cancellation report
(`src/build_common/cancel_watch_runtime.ts`), which names what the unwind
can't stop.

## Goal

A cancelled task stops even if its code never calls
`Task.current_cancelled()`, and every live frame still runs its `#destroy`
on the way out, so owned memory is freed.

## Mechanism: compiler-inserted checks + implicit early return

No stack walking and no signals. A pass over the parsed tree, before
checking, inserts plain Nomen that the checker and all three backends
already handle (scope-exit `#destroy` runs on every `return`):

1. **Loop checkpoint** at the head of each `while` body, asking every 1024th
   iteration (`_cancel_tick` is declared once at the top of the function):

   ```
   _cancel_tick += 1
   if (_cancel_tick & 1023) == 0 && Task.current_cancelled() { return <zero> }
   ```

2. **Propagation** after each statement that calls a function that may
   unwind (one with a `while`, or one that calls such a function — a
   fixpoint over the call graph), exactly, since the callee has just
   returned its zero value:

   ```
   const v = f(x)
   if Task.current_cancelled() { return <zero> }
   ```

   The check also goes at the head of each branch whose `if`/`match`/
   `switch` header made the call, and at the head of a `for` body that
   calls one. It never goes after a list's last statement (the enclosing
   statement or the loop's next checkpoint takes over), so a value
   function still ends in its own `return`.

3. **Stop** at the task's entry: the spawned function returns its zero
   value, the same thing a cancelled `wait()` already yields.

The zero is `0`, `""`, `false`, `'\0'` or `null`; an `out T ! E` function
returns the zero of `T` as success, and an `out ! E` function returns
success. A dedicated `.cancelled` failure would change every error set.

`Task.current_cancelled()` answers from one global load
(`__nomen_cancels_pending`, set by the first cancellation anywhere) until
something cancels; every cancel-flag write goes through
`__nomen_cancel_cell_cancel`, which sets it first.

## Scope

- **Which functions:** user functions a spawn can reach — `Thread(f(..))`,
  `Coroutine(f(..))`, `spawn f(..)`, then their callees, matched by name (an
  over-approximation that only adds checks). The call a spawn wraps runs in
  the new task, so it doesn't make the spawning function unwind. Code only
  `main` reaches gets nothing.
- **Left cooperative:** generic functions, methods of generic structs,
  lambdas, arrow bodies, `#init`/`#destroy`, foreign functions, the System
  library, and functions whose zero isn't one of those above (struct, enum,
  array or class returns).
- **Which loops:** only `while`. A bounded `for` loop can't run forever, and
  a side exit stops clang vectorizing it.

## Cost

Measured on a trivial spawned `while` loop (2e9 iterations of an add and
an xor, release builds): C 0.40 s → 1.21 s (the side exit stops
vectorization), aarch64 1.43 s → 1.85 s. Asking on every iteration instead
of every 1024th cost 15× and 5.5×. A loop that does real work per iteration
pays proportionally less; the post-call checks cost a call each, only after
calls to functions that may unwind.

## Semantics (SPEC, "Cancellation")

- A cancelled task stops at its next `while` iteration, or right after a
  call that stopped there; code after that point does not run, but every
  `#destroy` does. Cleanup belongs in `#destroy`.
- A `Mutex` locked by hand stays locked if the unwind leaves between
  `lock()` and `unlock()`.
- A call nested inside an expression lets the rest of that statement run
  with the zero value before the check after the statement fires.

## Coverage

| Hang                                                                                     | Watchdog report       | Implicit unwind                                                    |
| ---------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------ |
| cancelled task spinning in a `while`, someone waiting                                    | reported              | stops                                                              |
| cancelled task nobody waits on until the exit-time drain                                 | not seen              | stops                                                              |
| cooperative-mode coroutine spinning on the waiting thread, cancel issued before the wait | not seen              | stops                                                              |
| same, cancel due from that thread (a nursery deadline)                                   | not seen              | not stopped (no cancel is ever issued; see the deadline extension) |
| long bounded loop (`for i of 0..n`, `for x of list`)                                     | reported if waited on | not stopped                                                        |
| blocking call in a `#raw` body or a `foreign` function                                   | reported if waited on | not stopped                                                        |
| a loop in a function left cooperative (see Scope)                                        | reported if waited on | not stopped                                                        |

The two are complementary: the unwind stops what it can, and the watchdog
names what still hangs.

## Extension: off-thread deadline enforcement

A nursery deadline is noticed by the thread running the nursery's join. In
cooperative mode that thread may be busy running the very coroutine that
overran, so the timeout never fires and no cancel is issued. The cancel
watchdog thread (or a timer thread like it) could own the deadlines too:
a nursery with `timeout = N` registers its deadline, and the watchdog
cancels the nursery's tasks when it passes, so the running coroutine's next
checkpoint sees the flag. Not built.

## Open questions

1. An opt-out (`@no_cancel`) for a region that must not be interrupted.
2. Recursion without loops can also run forever: a checkpoint at the entry
   of recursive functions (a cycle in the call graph)?
3. Structs and enums as unwind zeros (insertion inside check, using
   `zero_value_for_type`), and whether "a zeroed struct must be
   destroyable" becomes a rule.
