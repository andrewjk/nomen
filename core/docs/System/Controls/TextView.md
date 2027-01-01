# TextView

## `mv struct TextView: Control`

A scrolling, multi-line text editor

Give it an explicit size when adding it to a `Container`; it has no natural size of its
own. Read it with `get_text`.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window)` — An empty multi-line text editor in `window`.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func set_text = (self, string text)` — Replace the control's text.
- `func set_placeholder = (self, string text)` — Set the hint text shown while the field is empty.
- `func get_text = (self, out string)` — The control's current text.
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).

## `struct TextViewHandle`

Refers to a TextView, and can be copied.

**Members:**

- `func #init = (self, TextView from)`
- `func set_text = (self, string text)`
- `func set_placeholder = (self, string text)`
- `func get_text = (self, out string)`
- `func intrinsic_size = (self, out Size)`
- `func measure = (self, BoxConstraints constraints, out Size)`
