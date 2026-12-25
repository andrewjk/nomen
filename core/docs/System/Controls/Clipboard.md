# Clipboard

## `struct Clipboard`

The system clipboard's text

`Clipboard.read_text()` returns the text on the clipboard ("" when it holds none);
`Clipboard.write_text(text)` replaces the clipboard's contents with `text`.

**Members:**

- `func read_text = (out string)` — The text on the clipboard, or "" when it holds no text.
- `func write_text = (view string text)` — Put `text` on the clipboard, replacing what was there.
