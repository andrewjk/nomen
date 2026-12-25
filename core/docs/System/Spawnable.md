# Spawnable

## `trait Spawnable<T>`

A type that can launch a deferred call and hand back its Task<T> handle

**Members:**

- `func start = (ref self, mv out Task<T>)` — Start the deferred work and return a `Task` for it.
- `func detach = (ref self)` — Start the deferred work with no handle to wait on.
