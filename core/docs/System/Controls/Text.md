# Text

## `mv struct Text: Control`

A text label

Set its text with `set_text` and its weight with `set_bold`.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window)` — An empty text label in `window`. Set its text with `set_text`.
- `func set_text = (self, string text)` — Replace the control's text.
- `func get_text = (self, out string)` — The control's current text.
- `func set_bold = (self, bool bold)` — Use the bold system font (for section headings) or the regular one.
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).

## `struct TextHandle`

Refers to a Text, and can be copied.

**Members:**

- `func #init = (self, Text from)`
- `func set_text = (self, string text)`
- `func get_text = (self, out string)`
- `func set_bold = (self, bool bold)`
- `func measure = (self, BoxConstraints constraints, out Size)`
- `func intrinsic_size = (self, out Size)`
