# CharWidth

## `struct CharWidth`

How many terminal cells a character takes up

```
CharWidth.of('a' as int)   // 1
CharWidth.of(0x4E2D)       // 2 (中)
CharWidth.of(0x301)        // 0 (a combining accent)
```

**Members:**

- `func of = (int code, out int)` — The number of cells `code` takes up: 2 for wide characters (CJK, most emoji and the regional indicators that pair into flags), 0 for combining marks, other zero-width characters and controls, and 1 otherwise.
- `func in_table = (Array<int> table, int code, out bool)` — Whether `code` falls in one of `table`'s ranges (see the file comment).
