# TaskRuntime

## `class TaskRuntime`

Low-level runtime hooks for user-defined async primitives: a class declaring
`#spawn` drives its packed task through these, exactly as `Thread` and
`Coroutine` do. Ordinary code spawns with `Thread(...)` or `Coroutine(...)`.

**Members:**

- `pool_submit(uint64 closure)` (static)
- `future_wait(uint64 future)` (static)
- `future_result_uint64(uint64 future) -> uint64` (static)
- `future_set_refs(uint64 future, int refs)` (static)
- `future_release(uint64 future)` (static)
