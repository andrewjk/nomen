# Task

## `mv struct Task<T> : Awaitable, AsyncScoped`

A handle to a computation running in the background, returned by `Thread.start` and
`Coroutine.start`. `wait` blocks until it finishes, `result` takes its return value,
`is_done` polls and `cancel` asks it to stop. Inside a coroutine, waiting parks the coroutine
instead of blocking a worker thread.

```
var task = Thread(work(10)).start()
const answer = task.result() !! 0
```

The static functions configure the shared worker pool that runs every task.

**Members:**

- `func wait = (self)` — Block until the task finishes. Safe to call more than once, and on a task that its `async` block will also wait for.
- `func result = (ref self {}, mv out T ! Cancelled)` — Wait for the task to finish, then move its result out. Fails with `.cancelled` if the task doing the waiting is cancelled first (the awaited task may still be running). A fallible task's errors compose with it: `out int ! FetchError` gives `int ! FetchError, Cancelled`. Call it once; a second call gets the zero value.
- `func result_uint64 = (ref self {}, out uint64)` — Deprecated: use `result()`, which returns the task's own type. Like `result`, for a task whose result is a `uint64`.
- `func race<U> = (mv ...Task<U> tasks, out Task<U>)` — A task that finishes with whichever of `tasks` finishes first, and takes its result; the others are cancelled. Its result is the winner's, errors included: the first task to finish wins even if it failed. The tasks stay in their own `async` block, which still waits for the cancelled ones to stop.
- `func any<U> = (mv ...Task<U> tasks, out Task<U>)` — A task that finishes with the first of `tasks` to succeed, and takes its result; the others are cancelled. If every task fails, it fails with the last failure. A task whose result can't fail succeeds when it finishes, so over those `any` is `race`.
- `func all<A, B> = (mv Task<A> a, mv Task<B> b, out Task<[A, B]>)` — A task that finishes once both `a` and `b` have, with both results, errors included: a failed task doesn't stop the other. Cancelling it cancels both.
- `func all<A, B, C> = (mv Task<A> a, mv Task<B> b, mv Task<C> c, out Task<[A, B, C]>)`
- `func is_done = (ref self {}, out bool)` — Whether the task has finished, without waiting.
- `func cancel = (ref self {})` — Ask the task to stop. Cancellation is cooperative: the task notices only when it checks `Task.current_cancelled()`.
- `func discard = (ref self {})` — Ignore this task's error. A fallible task (`out T ! E`) whose handle is dropped after it failed, without `result()` reading the error, stops the program with an error; `discard()` opts out. `var _ = spawn ...` calls it for you.
- `func current_cancelled = (out bool)` — Whether the task this code is running in has been asked to cancel. False outside any task.
- `func check_cancelled = (out ! Cancelled)` — Fail with `Cancelled.cancelled` if the task this code is running in has been asked to cancel; succeed otherwise (always, outside any task). Put it at a loop's checkpoints and pass the error on with `!`, so a cancelled task leaves through an ordinary early return:
- `func sleep = (Duration length, out ! Cancelled)` — Pause the calling task for `length`, like `Time.sleep`, then fail with `Cancelled.cancelled` if the task has been asked to cancel (a cancelled task stops sleeping early). Use it in task code, where a sleep that returns early unnoticed would let a polling or retry loop spin:
- `func sleep_ms = (uint64 ms, out ! Cancelled)` — `Task.sleep` for a number of milliseconds.
- `func set_pool_size = (int n, out int)` — Set the number of worker threads the pool starts with (default 4). Only takes effect before the first task is started; returns 1 if the size was set and 0 if it was too late.
- `func shutdown_pool = ()` — Wait for every outstanding task, then stop the worker pool (it restarts on the next spawn). This also happens automatically at exit. Never call it from inside a task: it would deadlock.
