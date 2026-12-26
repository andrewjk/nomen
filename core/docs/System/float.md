# float

## `struct float: Stringable`

A double-precision (64-bit) floating-point number

**Members:**

- `func to_string = (self, mv out string)` — The value as the shortest decimal text that reads back as exactly the same float: `0.1` is "0.1", `3.0` is "3.0", `1.0 / 3.0` is "0.3333333333333333". Values below 1e-4 or from 1e16 up use exponent form ("1e-05", "1.5e+20"); the rest are written out, always with a digit after the point. Infinities and NaN are "inf", "-inf" and "nan". For a fixed number of decimals, interpolate with a precision: `\{x:.2}`.
- `func to_bits = (self, out uint64)` — The value's IEEE 754 binary64 bit pattern: sign, 11-bit exponent, 52-bit fraction. `1.0.to_bits()` is 0x3FF0000000000000. The inverse of `float.from_bits`, for binary formats such as protobuf doubles.
- `func from_bits = (uint64 bits, out float)` — The float whose IEEE 754 binary64 bit pattern is `bits` (any pattern is a float; some are NaNs). The inverse of `to_bits`.
- `func parse = (view string s, out float)` — Parse a decimal number from the start of `s`, like C's `strtod`: leading whitespace, a sign, digits with an optional point, and an exponent (`"-1.5e3"` is -1500.0), or `inf`/`nan`. Parsing stops at the first character that can't continue the number, and a string that doesn't start with one gives 0.0. `float.parse(x.to_string())` is exactly `x`.
- `func parse_or_null = (view string s, out float?)` — Parse all of `s` as a decimal number: an optional sign, digits with an optional point, and an optional exponent, or the `inf`, `-inf` and `nan` that `to_string` writes. null when `s` is anything else (empty, spaces, hex, other text after the number) or the number is too large for a float.
