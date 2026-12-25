# int32

## `struct int32: Stringable, Hashable, Equatable`

A 32-bit signed integer

**Members:**

- `func #op_div = (self, int32 divisor: divisor != 0, out int32)` — `a / b`: integer division, truncating toward zero. The divisor must be provably non-zero.
- `func #op_mod = (self, int32 divisor: divisor != 0, out int32)` — `a % b`: the remainder of integer division. The divisor must be provably non-zero.
- `func hash = (self, out uint)` — A hash of the value, so it can be a `Map` key or `Set` element.
- `func to_string = (self, mv out string)` — The value in base 10, as a new string.
