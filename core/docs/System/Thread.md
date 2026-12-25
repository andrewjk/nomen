# Thread

## `mv struct Thread<T> : Spawnable<T>`

A function call to run on the shared worker pool. `Thread(work(n))` evaluates the
arguments now and defers the call; `start()` runs it and returns a `Task` to wait on,
and `detach()` runs it in the background with no handle.

```
var t = Thread(work(n))
var task = t.start()
task.wait()
```

A `Thread` must be started (or detached): dropping one that never ran is a programming
error that aborts the program. The pool starts with 4 workers (see `Task.set_pool_size`)
and grows on demand up to 64.

**Members:**

- `var started = false` — Whether the call has been started (or detached).
- `func start = (ref self {}, mv out Task<T>)` — Start the call on the shared worker pool and return a `Task` for it.
- `func detach = (ref self {})` — Run the call on its own background thread with no handle to wait on. It is never joined: it is stopped if the program exits first.
