# Coroutine

## `mv struct Coroutine<T> : Spawnable<T>`

A lightweight coroutine. `Coroutine(work(n)).start()` works like `Thread`, but the call runs
on its own small stack, and whenever it waits (on a `Task`, a `Channel` or I/O) it parks
and frees its worker thread instead of blocking it, so thousands of waiting coroutines are
cheap. `Coroutine.yield()` hands the worker to the next coroutine.

Like `Thread`, a `Coroutine` must be started (or detached); dropping one that never ran
aborts the program.

**Members:**

- `var started = false` — Whether the call has been started (or detached).
- `func start = (ref self {}, mv out Task<T>)` — Start the call as a coroutine and return a `Task` for it.
- `func detach = (ref self {})` — Start the call as a coroutine with no handle to wait on.
- `func yield = ()` — Let the next runnable coroutine use this worker. Does nothing outside a coroutine.
- `func is_coroutine = (out bool)` — Whether the calling code is running inside a coroutine.
- `func set_cooperative = (bool on)` — Run every coroutine on the calling thread with no worker threads, for single-threaded targets. Call it before the first coroutine starts. In this mode a coroutine waiting on something only another thread could provide never resumes.
- `func set_stack_size = (int kb, out int)` — Set the stack size of every coroutine, in KB (1024 by default; rounded up to whole 16 KB pages). Only pages a coroutine touches use memory, so a larger size costs address space, not RAM: raise it for deep recursion, lower it for millions of coroutines. Call it before the first coroutine starts; returns 1 if the size was set and 0 if it was too late or `kb` is outside 1..1048576.
