# Sheet

## `mv struct Sheet: Control`

A dialog that slides down from a window's title bar

Create controls with `content_window()` as their window and lay them out there, then
`present` the sheet and `dismiss` it when done. Neither call waits.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window, int width, int height)` — A `width` × `height` sheet for `window`. Add controls through `content_window`, then `present` it.
- `func content_window = (self, out Window)` — A `Window` handle for the sheet's content: pass it to control constructors and `Container.layout`. Keep the sheet alive at least as long as the handle.
- `func set_title = (self, string title)` — Set the control's title.
- `func get_title = (self, out string)` — The control's title.
- `func present = (self)` — Slide the sheet down from the window's title bar. Returns at once; the sheet stays up until `dismiss`.
- `func dismiss = (self)` — Close the sheet.
- `func is_presented = (self, out bool)` — Whether the sheet is showing.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
