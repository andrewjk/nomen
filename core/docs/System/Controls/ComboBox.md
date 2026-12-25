# ComboBox

## `mv struct ComboBox: Control`

A text field with a drop-down list of suggestions

Fill the list with `add_item`. The user can pick an item or type anything; read the text
with `get_text`, and the picked item with `selected_index` (-1 after free typing).
Respond to picks with `on_select`. macOS only.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window)` — An empty combo box in `window`: a text field with a drop-down list of suggestions.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func add_item = (self, string title)` — Add `title` to the end of the drop-down list.
- `func remove_all = (self)` — Remove every item from the list.
- `func item_count = (self, out int)` — The number of items in the list.
- `func item = (self, int index, out string)` — The text of item `index`.
- `func get_text = (self, out string)` — The control's current text.
- `func set_text = (self, string text)` — Replace the control's text.
- `func selected_index = (self, out int)` — The index of the selected list item, or -1 when none is (typing in the field clears the selection; `set_text` does not).
- `func take_select = (self, out bool)` — Handler hook behind `on_select`: whether the selection changed since the last poll. Read the new selection from the control.
- `func set_selected = (self, int index)` — Select list item `index`.
- `func set_hidden = (self, bool hidden)` — Show or hide the control.
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
