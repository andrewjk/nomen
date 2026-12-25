# ListView

## `mv struct ListView: Control`

A scrolling list of text rows

Add rows with `add_row`, change them with `set_row` and `remove_row`, and read the
selection with `selected_row` or respond to it with `on_select`. Only one `ListView` can
exist at a time. macOS only.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window)` — An empty single-column list in `window`.
- `func add_row = (self, string text)` — Add a row with `text` at the end.
- `func set_row = (self, int index, string text)` — Replace the text of row `index`.
- `func remove_row = (self, int index)` — Remove row `index`.
- `func clear = (self)` — Remove every row.
- `func row_count = (self, out int)` — The number of rows.
- `func row = (self, int index, out string)` — The text of row `index`.
- `func selected_row = (self, out int)` — The selected row, or -1 when nothing is selected.
- `func take_select = (self, out bool)` — Handler hook behind `on_select`: whether the selection changed since the last poll. Read the new selection from the control.
- `func select_row = (self, int index)` — Select row `index`, deselecting any other.
- `func set_hidden = (self, bool hidden)` — Show or hide the control.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
