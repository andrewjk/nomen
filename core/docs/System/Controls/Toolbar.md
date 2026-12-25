# Toolbar

## `mv struct Toolbar: Control`

A row of labeled buttons at the top of a window

The number of buttons is set when it is created; label them with `set_label`. Respond to
clicks with `on_item_select` or poll `clicked_item`. Create it before the window's first
layout, since adding a toolbar shrinks the content area. Only one `Toolbar` can exist at
a time. macOS only.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window, int count)` — A toolbar with `count` buttons at the top of `window`. Label them with `set_label`.
- `func set_label = (self, int index, string label)` — Set the label under button `index`.
- `func count = (self, out int)` — The number of buttons.
- `func clicked_item = (self, out int)` — The index of the button clicked since the last call, or -1 if none was. Each click is reported once.
- `func take_item_select = (self, out bool)` — Handler hook behind `on_item_select`: whether a button was clicked since the last poll. Read which with `selected_item()`. Use either the handler or `clicked_item`, not both.
- `func selected_item = (self, out int)` — The button the `on_item_select` handler is reporting (-1 before the first click).
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
