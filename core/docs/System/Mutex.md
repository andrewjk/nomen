# Mutex

## `mv struct Mutex`

A lock for protecting shared mutable state: only one task holds it between `lock` and
`unlock`. A coroutine waiting for the lock parks instead of blocking its worker. Prefer
passing values through a `Channel` where you can.

**Members:**

- `func #init = (ref self)` — A new, unlocked mutex.
- `func lock = (self)` — Wait until the lock is free, then take it.
- `func unlock = (self)` — Release the lock.
