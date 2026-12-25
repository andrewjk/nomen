# uint16

## `struct uint16: Stringable, Hashable, Equatable`

A 16-bit unsigned integer

**Members:**

- `func #op_div = (self, uint16 divisor: divisor != 0, out uint16)` — `a / b`: integer division, truncating toward zero. The divisor must be provably non-zero.
- `func #op_mod = (self, uint16 divisor: divisor != 0, out uint16)` — `a % b`: the remainder of integer division. The divisor must be provably non-zero.
- `func hash = (self, out uint)` — A hash of the value, so it can be a `Map` key or `Set` element.
- `func to_string = (self, mv out string)` — The value in base 10, as a new string.
