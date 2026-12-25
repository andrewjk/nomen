# ImageView

## `mv struct ImageView: Control`

A static image, from a file or a named system symbol

Load it with `set_path` or `set_symbol`. A failed load leaves the view empty, which
`has_image` reports.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window)` — An empty image view in `window`.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func set_path = (self, string path)` — Show the image file at `path`. A missing or unreadable file clears the view.
- `func set_symbol = (self, string name)` — Show the named system symbol (an SF Symbols name). An unknown name clears the view.
- `func has_image = (self, out bool)` — Whether the view is showing an image.
- `func set_hidden = (self, bool hidden)` — Show or hide the control.
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
