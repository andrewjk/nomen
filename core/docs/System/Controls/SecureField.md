# SecureField

## `mv struct SecureField: Control`

A password field that hides what the user types

Read it with `get_text`, and respond to Return with `on_submit`.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window)` — An empty password field in `window`: typed characters are hidden.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func set_text = (self, string text)` — Replace the control's text.
- `func set_placeholder = (self, string text)` — Set the hint text shown while the field is empty.
- `func get_text = (self, out string)` — The control's current text.
- `func take_submit = (self, out bool)` — Handler hook behind `on_submit`: whether the user pressed Return in the field since the last poll. Read the text with `get_text()`.
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
