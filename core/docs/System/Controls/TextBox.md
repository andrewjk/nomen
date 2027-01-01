# TextBox

## `mv struct TextBox: Control`

A single-line text field

Read it with `get_text`. Respond to typing with `on_input`, to Return with `on_submit`,
and to focus changes with `on_focus` and `on_blur`.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window)` — An empty single-line text field in `window`.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func set_text = (self, string text)` — Replace the control's text.
- `func set_placeholder = (self, string text)` — Set the hint text shown while the field is empty.
- `func take_click = (self, out bool)` — Handler hook behind `on_click`: whether the control was clicked since the last poll. Use either `on_click` or `was_clicked` for a control, not both.
- `func take_focus = (self, out bool)` — Handler hook behind `on_focus`: whether the control gained keyboard focus this frame.
- `func take_blur = (self, out bool)` — Handler hook behind `on_blur`: whether the control lost keyboard focus this frame.
- `func take_input = (self, out bool)` — Handler hook behind `on_input`: whether the control's text changed since the last poll.
- `func get_text = (self, out string)` — The control's current text.
- `func take_submit = (self, out bool)` — Handler hook behind `on_submit`: whether the user pressed Return in the field since the last poll. Read the text with `get_text()`.
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).

## `struct TextBoxHandle`

Refers to a TextBox, and can be copied.

**Members:**

- `func #init = (self, TextBox from)`
- `func set_text = (self, string text)`
- `func set_placeholder = (self, string text)`
- `func take_click = (self, out bool)`
- `func take_focus = (self, out bool)`
- `func take_blur = (self, out bool)`
- `func take_input = (self, out bool)`
- `func get_text = (self, out string)`
- `func take_submit = (self, out bool)`
- `func intrinsic_size = (self, out Size)`
- `func measure = (self, BoxConstraints constraints, out Size)`
