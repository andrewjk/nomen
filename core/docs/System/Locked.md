# Locked

## `mv struct Locked<T>`

A value that only one task can use at a time. Read and change it inside a
`with(locked) (ref value) { … }` block, which holds the lock for the block and
releases it on every way out. Lend a `Locked` to spawned tasks like any value.

**Members:**

- `func #init = (ref self, mv T value)` — A new lock guarding `value`.
