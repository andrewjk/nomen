# Segmented

## `mv struct Segmented: Control`

A row of buttons where exactly one is selected

The number of segments is set when it is created. Label them with `set_label`, and read
the selection with `selected_index` or respond to it with `on_select`.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window, int count)` — A segmented control with `count` segments in `window`. Label them with `set_label`.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func set_label = (self, int index, string title)` — Set the label of segment `index`.
- `func set_selected = (self, int index)` — Select segment `index`.
- `func selected_index = (self, out int)` — The selected segment's index, or -1 when none is selected.
- `func take_select = (self, out bool)` — Handler hook behind `on_select`: whether the selection changed since the last poll. Read the new selection from the control.
- `func count = (self, out int)` — The number of segments.
- `func set_hidden = (self, bool hidden)` — Show or hide the control.
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
