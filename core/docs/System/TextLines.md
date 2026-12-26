# TextLines

## `struct TextLines: Iterable<view string>`

The lines of a text, found one at a time as a loop asks for them. It's what
`string.lines` returns. Each line is a view of the text, without its line ending.

**Members:**

- `view string text` — The text being read (borrowed).
- `var at = 0` — The byte offset of the next line.
- `func has_next = (self, out bool)` — Whether there is another line.
- `func next = (ref self {}, out view string)` — The next line, moving past it. Panics when there are no more; check `has_next` first.
- `func to_list = (self, out List<string>)` — Every line from here on, as strings of their own.
