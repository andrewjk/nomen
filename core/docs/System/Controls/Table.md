# Table

## `mv struct Table: Control`

A table of text with several columns and a header row

The number of columns is set when it is created. Label them with `set_header`, add rows
with `add_row` and fill them with `set_cell`. Read the selection with `selected_row` or
respond to it with `on_select`. Only one `Table` can exist at a time. macOS only.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window, int cols: cols > 0)` — An empty table with `cols` columns in `window`.
- `func set_header = (self, int col, string title)` — Set the header label of column `col`.
- `func add_row = (self)` — Add an empty row at the end; its cells are blank until `set_cell`.
- `func set_cell = (self, int row, int col, string text)` — Set the text of the cell at `row`, `col`.
- `func remove_row = (self, int index)` — Remove row `index`.
- `func clear = (self)` — Remove every row.
- `func row_count = (self, out int)` — The number of rows.
- `func col_count = (self, out int)` — The number of columns.
- `func cell = (self, int row, int col, out string)` — The text of the cell at `row`, `col`.
- `func selected_row = (self, out int)` — The selected row, or -1 when nothing is selected.
- `func take_select = (self, out bool)` — Handler hook behind `on_select`: whether the selection changed since the last poll. Read the new selection from the control.
- `func select_row = (self, int index)` — Select row `index`, deselecting any other.
- `func set_hidden = (self, bool hidden)` — Show or hide the control.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
