# StringBuilder

## `mv struct StringBuilder`

A growable byte buffer for building a string piece by piece. Appending is O(1) amortized,
so it avoids the quadratic cost of repeated `string +` in a loop. Call `to_string` at the
end to take the result.

```
var sb = StringBuilder()
sb.append("x = ")
sb.append(42)
const text = sb.to_string()
```

**Members:**

- `func append_char = (ref self {}, char c)` — Append a single byte.
- `func append_int = (ref self {}, int n)` — Append `n` in base 10, writing the digits straight into the buffer without creating an intermediate string.
- `func append_float = (ref self {}, float f)` — Append `f` with the same text `float.to_string` produces: the shortest decimal that reads back as exactly `f`, fixed for decimal exponents -4 to 15 (with at least one decimal), `d.ddde±XX` otherwise, and "inf", "-inf", "nan".
- `func append = (ref self {}, view string s)` — Append the bytes of `s` (borrowed; nothing is copied besides the bytes themselves).
- `func append = (ref self {}, int n)` — Append `n` in base 10 (see `append_int`).
- `func append = (ref self {}, float f)` — Append `f` as text (see `append_float`).
- `func append = (ref self {}, char c)` — Append a single byte, so `sb.append(c)` works for a `char`.
- `func append_string_view = (ref self {}, view string s)` — Append the bytes of a borrowed `view string`, such as a `slice`, without copying it to an owned string first.
- `func seed = (ref self {}, view string s)` — Replace the builder's contents with a copy of `s`'s bytes. This is the way to start a builder from a slice without a `to_string()` copy; the result is independent of the source.
- `func length = (self, out int: out == self.len)` — The number of bytes currently in the buffer. Record it as a mark before appending a section to use with `truncate` or `take_since`.
- `func ends_with = (ref self {}, view string suffix, out bool)` — Whether the bytes written so far end with `suffix`. An empty `suffix` is always true.
- `func truncate = (ref self {}, int new_len)` — Cut the contents back to the first `new_len` bytes (clamped to `[0, length()]`). The capacity is kept, so later appends reuse the storage.
- `func chomp = (ref self {})` — Drop the last byte, such as a trailing separator. Does nothing when the builder is empty.
- `func take_since = (ref self {}, int mark, mv out string)` — Remove the bytes from `mark` to the end and return them as a new string, leaving the builder holding the first `mark` bytes. `mark` is clamped to `[0, length()]`. Use it to measure a section after appending it (record `length()` first) and then re-emit it decorated.
- `func to_string = (ref self {}, out string)` — Return the built string and reset the builder to empty. The buffer is handed over without a copy; the builder can be reused afterwards and starts fresh.
