# Radio

## `mv struct Radio: Control`

A radio button

Radio buttons don't group themselves: when one is clicked, check it and uncheck the
others in its group with `set_checked`.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window, string title)` — A radio button labelled `title` in `window`.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func set_title = (self, string title)` — Set the control's title.
- `func set_checked = (self, bool checked)` — Check or uncheck the control.
- `func is_checked = (self, out bool)` — Whether the control is checked.
- `func set_hidden = (self, bool hidden)` — Show or hide the control.
- `func was_clicked = (self, out bool)` — Whether the control was clicked since the last check. Each click is reported once.
- `func take_click = (self, out bool)` — Handler hook behind `on_click`: whether the control was clicked since the last poll. Use either `on_click` or `was_clicked` for a control, not both.
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).

## `struct RadioHandle`

Refers to a Radio, and can be copied.

**Members:**

- `func #init = (self, Radio from)`
- `func set_title = (self, string title)`
- `func set_checked = (self, bool checked)`
- `func is_checked = (self, out bool)`
- `func set_hidden = (self, bool hidden)`
- `func was_clicked = (self, out bool)`
- `func take_click = (self, out bool)`
- `func intrinsic_size = (self, out Size)`
- `func measure = (self, BoxConstraints constraints, out Size)`
