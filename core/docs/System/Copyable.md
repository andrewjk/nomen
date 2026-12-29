# Copyable

## `trait Copyable`

A trait for structs that can make an independent deep copy of themselves. As a bound,
`func dup<T: Copyable>`, it is met by every type that can be copied: numbers, `string`,
enums, plain structs, and any `mv struct` with a `copy()`.

**Members:**

- `func copy = (self, out #self)` — An independent copy of `self`: nothing the copy owns is shared with `self`.
