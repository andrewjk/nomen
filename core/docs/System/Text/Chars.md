# Chars

## `struct Chars: Iterable<int>`

The Unicode scalar values of a text, one at a time: `for code of Chars(text)`

**Members:**

- `var view string source` — The text being read (borrowed).
- `var byte_pos = 0` — The byte offset of the next character.
- `func #init = (ref self, view string source)` — A cursor at the start of `source`. The text is borrowed, not copied.
- `func has_next = (self, out bool)` — Whether there is another character to read.
- `func next = (ref self {}, out int)` — The code point at the cursor, moving past it. A malformed byte reads as U+FFFD. Panics when there are no more characters; check `has_next` first.
