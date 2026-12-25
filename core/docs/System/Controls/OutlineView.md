# OutlineView

## `mv struct OutlineView: Control`

A tree of expandable rows

Add nodes with `add_item`, giving each one's parent, expand branches with `set_expanded`,
and read the selection with `selected_row` or respond to it with `on_select`. Only one
`OutlineView` can exist at a time. macOS only.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window)` — An empty tree list in `window`.
- `func add_item = (self, string text, int parent)` — Add a node with label `text` under node `parent` (the index from an earlier `add_item`, or -1 for a top-level node). Nodes are numbered in the order they were added.
- `func set_expanded = (self, int index, bool expanded)` — Expand or collapse node `index`.
- `func count = (self, out int)` — The total number of nodes.
- `func selected_row = (self, out int)` — The selected visible row (not a node index), or -1 when nothing is selected.
- `func take_select = (self, out bool)` — Handler hook behind `on_select`: whether the selection changed since the last poll. Read the new selection from the control.
- `func set_hidden = (self, bool hidden)` — Show or hide the control.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
