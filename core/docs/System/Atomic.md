# Atomic

## `struct Atomic<T>`

A lock-free 64-bit integer slot for cross-task shared state

**Members:**

- `func load = (self, out T)` — The current value.
- `func store = (ref self {}, T v)` — Set the value to `v`.
- `func fetch_add = (ref self {}, T v, out T)` — Add `v` and return the value from before the addition.
- `func swap = (ref self {}, T v, out T)` — Set the value to `v` and return the previous value.
