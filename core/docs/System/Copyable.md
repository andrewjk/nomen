# Copyable

## `trait Copyable`

A trait for structs that can make an independent deep copy of themselves

**Members:**

- `func copy = (self, out #self)` — An independent copy of `self`: nothing the copy owns is shared with `self`.
