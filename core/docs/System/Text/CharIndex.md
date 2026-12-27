# CharIndex

## `struct CharRun`

A run of consecutive same-width multi-byte characters

**Members:**

- `var int byte_index` — The byte offset where the run starts.
- `var int char_start` — The character index where the run starts.
- `var int width` — The UTF-8 length of each character in the run.
- `var int count: count >= 0` — The number of characters in the run.

## `mv struct CharIndex`

A run-length character-width index (construct with `CharIndex(text)`,
then `byte_offset_of` / `char_index_of` / `char_at` in O(log runs))

**Members:**

- `var view string source` — The indexed text (borrowed).
- `readonly char_count = 0` — The number of characters in the text.
- `func #init = (ref self, view string source)` — Index `source` in one pass. The text is borrowed, not copied, so it must outlive the index.
- `func byte_offset_of = (self, int char_index, out int)` — The byte offset where character `char_index` starts. Panics if `char_index` is outside `[0, char_count)`.
- `func char_index_of = (self, int byte_offset, out int)` — The index of the character containing byte `byte_offset` (an offset inside a character counts as that character; the text's length maps to `char_count`). Panics if the offset is outside `[0, length]`.
- `func char_at = (self, int char_index, out int)` — The code point of character `char_index`. Panics if `char_index` is outside `[0, char_count)`.
