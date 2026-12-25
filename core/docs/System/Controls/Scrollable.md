# Scrollable

## `mv struct Scrollable: Control`

A scroll view that holds its own controls

Create controls with `content_window()` as their window and lay them out in a grid of
their own. Register that grid with
`grid.set_document(scroll.handle, scroll.doc_handle())` and `Window.run` keeps the
content sized and laid out. Respond to scrolling with `on_scroll`.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window)` — A scroll view in `window`. Add controls to it through `content_window`.
- `func content_window = (self, out Window)` — A `Window` handle for the scrolling content: pass it to control constructors and `Container.layout`. Keep the scroll view alive at least as long as the handle.
- `func doc_handle = (self, out uint64)` — The native handle of the content view. Pass it with `handle` to `Container.set_document` so the window's relayout keeps the content sized.
- `func set_content_size = (self, int width, int height)` — Set the size of the scrolling content. Call it after measuring the content's grid and before laying it out. Content shorter than the scroll view is stretched to fill it.
- `func scroll_to_top = (self)` — Scroll to the top of the content. Call it once after the first layout, since a new scroll view starts at the bottom.
- `func scroll_offset_y = (self, out int)` — How far the content is scrolled down from its top, in points (0 at the top). Add it to a click's y within the scroll view to find the content point under it.
- `func scroll_to_bottom = (self)` — Scroll to the bottom of the content.
- `func set_hidden = (self, bool hidden)` — Show or hide the control.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
- `func take_scroll = (self, out bool)` — Handler hook behind `on_scroll`: whether the scroll view scrolled this frame. Read the amounts with `win.scroll_dx()` and `win.scroll_dy()`.

## `func content_click = (Scrollable scroll, int cx, int cy, out [int, int])`

Translate a window-space click position (as `click_x` / `click_y` return) into the
document coordinates of `scroll`, so its content can be hit-tested with `contains` while
scrolled. Returns `[x, y]`.
