# Awaitable

## `trait Awaitable`

Something whose completion can be waited on (may park the current context)

**Members:**

- `func wait = (self)` — Block (or, in a coroutine, park) until the work has finished.
