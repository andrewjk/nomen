# Equatable

## `trait Equatable`

Trait for value equality. A struct that conforms to `Equatable` and does
not define its own `#op_eq` gets a field-by-field equality method bound
from the reflection default below (`#self` becomes the struct's name, the
`#op_eq` walk unrolls over `META.info(#self).fields`), so `==` — and `!=`
as its negation — work between two instances. A field whose type cannot
compare (`==` resolving to nothing) is a per-field compile error in the
generated body; a hand-written `#op_eq` always wins.

**Members:**

- `func eq = (self, #self other, out bool)` — Whether `self` and `other` are equal. The default compares every field with `==`.
