# TextSplit

## `struct TextSplit: Iterable<view string>`

The pieces of a text between a separator, found one at a time as a loop asks for them.
It's what `string.split` returns. Each piece is a view of the text, so splitting makes no
strings.

```
var fields = "ada,36".split(",")
view name = fields.next()
view age = fields.next()
Console.write_line("\{name.to_string()} is \{age.to_string()}")   // "ada is 36"
```

**Members:**

- `view string text` — The text being split (borrowed).
- `view string separator` — What separates the pieces (borrowed).
- `var at = 0` — The byte offset of the next piece, or -1 after the last one.
- `func has_next = (self, out bool)` — Whether there is another piece. There is always at least one.
- `func next = (ref self {}, out view string)` — The next piece, moving past it. Panics when there are no more; check `has_next` first.
- `func to_list = (self, out List<string>)` — Every piece from here on, as strings of their own: `"a,b,,c".split(",").to_list()` is `["a", "b", "", "c"]`.
