# Utf8

## `struct DecodedChar`

A decoded character: its Unicode code point and UTF-8 byte length

**Members:**

- `var int code_point` — The Unicode code point.
- `var int byte_length` — How many bytes it takes up in UTF-8 (1 to 4).

## `struct Utf8`

UTF-8 scalar helpers (`decode_at`/`width_at`/`encode`/`char_count`)

**Members:**

- `func decode_at = (view string text, int byte_index, out DecodedChar)` — Decode the character starting at byte `byte_index` of `text`. A malformed byte decodes as U+FFFD with a length of 1. Panics if `byte_index` is out of range (use `Chars` to iterate safely).
- `func width_at = (view string text, int byte_index, out int)` — The UTF-8 length (1 to 4) of the character starting at byte `byte_index`; 1 for a malformed byte. Panics if `byte_index` is out of range.
- `func encode = (int code_point, mv out string)` — `code_point` encoded as UTF-8. Out-of-range values and surrogate halves encode as U+FFFD.
- `func char_count = (view string text, out int)` — The number of characters (code points) in `text`. Each malformed byte counts as one.
