# Result

## `checked enum Result<T, E>`

The outcome of an operation that can fail: `.ok(value)` on success or `.fail(err)` with an
error. It is `checked`, so a result can't be silently discarded; handle it with `match`, or
propagate a failure with postfix `!`. A function declared `out T ! E` returns a
`Result<T, E>`.

**Members:**

- `case ok(T value)` — Success, with the result `value`.
- `case fail(E err)` — Failure, with the error `err`.
