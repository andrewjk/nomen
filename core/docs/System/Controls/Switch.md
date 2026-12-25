# Switch

## `mv struct Switch: Control`

An on/off switch, for settings

Read it with `is_checked`. Use a `CheckBox` for things like tasks and a `Switch` for
preferences.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window)` — An off switch in `window`.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func set_checked = (self, bool checked)` — Check or uncheck the control.
- `func is_checked = (self, out bool)` — Whether the control is checked.
- `func set_hidden = (self, bool hidden)` — Show or hide the control.
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
