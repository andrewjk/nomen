# int64

## `struct int64: Stringable, Hashable, Equatable`

A 64-bit signed integer

**Members:**

- `func #op_div = (self, int64 divisor: divisor != 0, out int64)` — `a / b`: integer division, truncating toward zero. The divisor must be provably non-zero.
- `func #op_mod = (self, int64 divisor: divisor != 0, out int64)` — `a % b`: the remainder of integer division. The divisor must be provably non-zero.
- `func hash = (self, out uint)` — A hash of the value, so it can be a `Map` key or `Set` element.
- `func to_string = (self, mv out string)` — The value in base 10, as a new string.
- `func parse = (view string s, out int64)` — Parse a base-10 integer from the start of `s` (see `int.parse`). A number too big for an `int64` gives the largest one, and one too small the smallest.
- `func parse_or_null = (view string s, out int64?)` — Parse all of `s` as a base-10 integer (see `int.parse_or_null`), or null when it isn't one or doesn't fit in an `int64`.
