# char

## `struct char: Stringable, Hashable, Equatable`

A single character

**Members:**

- `func hash = (self, out uint)` — A hash of the character, so it can be a `Map` key or `Set` element.
- `func to_string = (self, mv out string)` — A one-character string holding this character.
- `func is_digit = (self, out bool)` — Whether this is an ASCII digit, '0' to '9'. Non-ASCII bytes are false.
- `func is_alpha = (self, out bool)` — Whether this is an ASCII letter, 'A' to 'Z' or 'a' to 'z'. Non-ASCII bytes are false.
- `func is_alphanumeric = (self, out bool)` — Whether this is an ASCII letter or digit.
- `func is_ascii_space = (self, out bool)` — Whether this is ASCII whitespace: space, tab, CR, LF, VT or FF. Unicode spaces are false.
