# SplitView

## `mv struct SplitView: Control`

Side-by-side or stacked panes with draggable dividers between them

The number of panes and the direction are set when it is created. Put controls in a pane
with `content_window(index)` as their window and a grid of the pane's own, registered
with `grid.set_pane(...)` so it is laid out again when the panes resize. Move a divider
with `set_position`. macOS only.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window, int count: count > 0, bool vertical)` — A split view in `window` with `count` resizable panes, side by side when `vertical` is set and stacked otherwise.
- `func content_window = (self, int index, out Window)` — A `Window` handle for pane `index`: pass it to control constructors and `Container.layout` to put controls in that pane. Keep the split view alive at least as long as the handle.
- `func count = (self, out int)` — The number of panes.
- `func set_position = (ref self {}, float position, int divider)` — Move divider number `divider` to `position` points: for a vertical split, the left edge of the pane after it, measured from the left.
- `func position = (self, out float)` — The first divider's position: the first pane's width (vertical split) or height (horizontal split), in points.
- `func set_hidden = (self, bool hidden)` — Show or hide the control.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
