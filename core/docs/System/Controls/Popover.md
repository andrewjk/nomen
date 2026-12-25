# Popover

## `struct PopSize`

The popover content area's size (`Popover.content_size`'s return value)

**Members:**

- `var width = 0` — Width in points.
- `var height = 0` — Height in points.

## `mv struct Popover: Control`

A transient popup anchored to a control. `show(handle)` anchors it to any control by its
native handle: it appears above that control and closes when the user clicks elsewhere.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window)` — A popover belonging to `window`. Size it, then `show` it next to a control.
- `func set_content_size = (self, int width, int height)` — Set the size of the popover's content area, in points.
- `func content_size = (self, out PopSize)` — The size of the content area.
- `func show = (self, uint64 anchor)` — Show the popover above the control with native handle `anchor`. Returns at once; the popover closes when the user clicks elsewhere.
- `func dismiss = (self)` — Close the popover.
- `func is_shown = (self, out bool)` — Whether the popover is on screen.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
