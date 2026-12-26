# float64

## `struct float64: Stringable`

A double-precision (64-bit) floating-point number

**Members:**

- `func to_string = (self, mv out string)` — The value as the shortest decimal text that reads back as exactly the same value (see `float.to_string`), e.g. "0.1", "3.0", "1e-05".
- `func to_bits = (self, out uint64)` — The value's IEEE 754 binary64 bit pattern (see `float.to_bits`).
- `func from_bits = (uint64 bits, out float64)` — The float64 whose IEEE 754 binary64 bit pattern is `bits` (see `float.from_bits`).
- `func parse = (view string s, out float64)` — Parse a decimal number from the start of `s` (see `float.parse`), e.g. "-1.5e3".
- `func parse_or_null = (view string s, out float64?)` — Parse all of `s` as a decimal number, or null (see `float.parse_or_null`).
