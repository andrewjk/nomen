# Tabs

## `mv struct Tabs: Control`

Pages of controls with a tab bar to switch between them

The number of pages is set when it is created. Label tabs with `set_label`, and put
controls on a page with `content_window(index)` as their window and a grid of the page's
own. Switching pages is handled for you. macOS only.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window, int count)` — A tab view in `window` with `count` pages. Label them with `set_label`.
- `func content_window = (self, int index, out Window)` — A `Window` handle for page `index`: pass it to control constructors and `Container.layout` to put controls on that page. Keep the tab view alive at least as long as the handle.
- `func set_label = (self, int index, string title)` — Set the label of tab `index`.
- `func set_selected = (self, int index)` — Show page `index`.
- `func selected_index = (self, out int)` — The index of the page showing.
- `func take_select = (self, out bool)` — Handler hook behind `on_select`: whether the selection changed since the last poll. Read the new selection from the control.
- `func count = (self, out int)` — The number of pages.
- `func set_hidden = (self, bool hidden)` — Show or hide the control.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
