# int

## `struct int: Stringable, Hashable, Equatable`

A signed integer — the default integer type

**Members:**

- `func #op_div = (self, int divisor: divisor != 0, out int)` — `a / b`: integer division, truncating toward zero. The divisor must be provably non-zero.
- `func #op_mod = (self, int divisor: divisor != 0, out int)` — `a % b`: the remainder of integer division. The divisor must be provably non-zero.
- `func hash = (self, out uint)` — A hash of the value, so it can be a `Map` key or `Set` element.
- `func to_string = (self, mv out string)` — The value in base 10, as a new string.
- `func parse = (view string s, out int)` — Parse a base-10 integer from the start of `s` (leading whitespace and a sign are allowed). Parsing stops at the first non-digit, and a string with no digits gives 0. A number too big for an `int` gives the largest one, or the smallest.
- `func parse_or_null = (view string s, out int?)` — Parse all of `s` as a base-10 integer: an optional sign, then digits. null when `s` is anything else (empty, spaces, other text after the number) or the number doesn't fit in an int.
