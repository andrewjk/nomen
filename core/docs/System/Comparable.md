# Comparable

## `trait Comparable`

A trait for values that `<`, `<=`, `>` and `>=` put in order: numbers, `char`,
`string`, and any struct with `#op_cmp`, which doesn't need to declare it. Use it
as a bound: `func larger<T: Comparable>`.

**Members:**

- `func #op_cmp = (self, #self other, out int)` — Negative when `self` comes before `other`, zero when they are equal in order, and positive when `self` comes after.
