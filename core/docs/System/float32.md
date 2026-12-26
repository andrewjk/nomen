# float32

## `struct float32: Stringable`

A single-precision (32-bit) floating-point number

**Members:**

- `func to_string = (self, mv out string)` — The value as the shortest decimal text that reads back as exactly the same value (see `float.to_string`), e.g. "0.1", "3.0", "1e-05".
- `func to_bits = (self, out uint32)` — The value's IEEE 754 binary32 bit pattern: sign, 8-bit exponent, 23-bit fraction. `(1.0 as float32).to_bits()` is 0x3F800000. The inverse of `float32.from_bits`.
- `func from_bits = (uint32 bits, out float32)` — The float32 whose IEEE 754 binary32 bit pattern is `bits`. The inverse of `to_bits`.
- `func parse = (view string s, out float32)` — Parse a decimal number from the start of `s` (see `float.parse`), rounded to a float32.
- `func parse_or_null = (view string s, out float32?)` — Parse all of `s` as a decimal number (see `float.parse_or_null`), rounded to a float32. null when it isn't one, or is too large for a float32.
