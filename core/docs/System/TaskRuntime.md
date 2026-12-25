# TaskRuntime

## `struct TaskRuntime`

Low-level runtime hooks for user-defined async primitives: a `Spawnable` launcher drives
its packed task through these, exactly as `Thread` and `Coroutine` do. Ordinary code never
needs them — spawn with `Thread(...)` or `Coroutine(...)`.

**Members:**

- `func pool_submit = (uint64 closure)` — Submit a packed task closure to the worker pool.
- `func future_wait = (uint64 future)` — Wait for the task behind `future`.
- `func future_result_uint64 = (uint64 future, out uint64)` — Read a finished task's `uint64` result.
- `func future_set_refs = (uint64 future, int refs)` — Set a future's reference count before submitting.
- `func future_release = (uint64 future)` — Drop one reference to a future, freeing it at the last one.
- `foreign func __nomen_pool_submit = (uint64 closure)`
- `foreign func __nomen_future_wait = (uint64 future)`
- `foreign func __nomen_future_release = (uint64 future)`
