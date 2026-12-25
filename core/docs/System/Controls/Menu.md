# Menu

## `mv struct Menu: Control`

A context menu shown when the user right-clicks a control

Add items with `add_item`, `attach` the menu to a control, then respond to choices with
`on_item_select` (reading which with `selected_item`) or poll `clicked_item` each frame.
macOS only.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self)` — An empty context menu. Add items, then `attach` it to a control.
- `func add_item = (self, string title)` — Add a clickable item. Its number (reported by `clicked_item` and `selected_item`) is its position in the menu, counting separators.
- `func add_separator = (self)` — Add a separator line. It takes up a position too.
- `func attach = (self, uint64 handle)` — Show this menu when the control with native handle `handle` is right-clicked.
- `func item_count = (self, out int)` — The number of entries, separators included.
- `func clicked_item = (self, out int)` — The number of the item clicked since the last call, or -1 if none was. Each click is reported once.
- `func take_item_select = (self, out bool)` — Handler hook behind `on_item_select`: whether an item was chosen since the last poll. Read which with `selected_item()`. Use either the handler or `clicked_item`, not both.
- `func selected_item = (self, out int)` — The item the `on_item_select` handler is reporting (-1 before the first choice).
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
