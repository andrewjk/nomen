# GroupBox

## `mv struct GroupBox: Control`

A titled, bordered box for grouping related controls

Lay it out behind its controls, for example in a `ZStack`. macOS only.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window, string title)` — A titled box in `window` for grouping related controls.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func set_title = (self, string title)` — Set the control's title.
- `func get_title = (self, out string)` — The control's title.
- `func box_type = (self, out int)` — The native box style (0 is the standard boxed style), for tests and diagnostics.
- `func set_hidden = (self, bool hidden)` — Show or hide the control.
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
