# Select

## `mv struct Select: Control`

A pop-up menu button for picking one of several choices

Add choices with `add_item`, and read the choice with `selected_index` or respond to it
with `on_select`. macOS only.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window)` — An empty pop-up menu button in `window`.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func add_item = (self, string title)` — Add a choice. The first one added starts selected.
- `func clear_items = (self)` — Remove every choice.
- `func select_index = (self, int index)` — Select choice `index`.
- `func selected_index = (self, out int)` — The selected choice's index, or -1 when nothing is selected.
- `func take_select = (self, out bool)` — Handler hook behind `on_select`: whether the selection changed since the last poll. Read the new selection from the control.
- `func count = (self, out int)` — The number of choices.
- `func set_hidden = (self, bool hidden)` — Show or hide the control.
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
