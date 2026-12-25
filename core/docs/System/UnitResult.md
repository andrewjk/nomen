# UnitResult

## `checked enum UnitResult<E>`

The outcome of a fallible operation that returns nothing on success: `.ok` or `.fail(err)`.
It is what a function declared `out ! E` returns (also `out ! E1, E2` or
`out ! [.notfound]`), and is handled like `Result`: `match`, or postfix `!` to propagate.
A bare `return` or falling off the end is success.

**Members:**

- `case ok` — Success.
- `case fail(E err)` — Failure, with the error `err`.
