# Progress

## `mv struct Progress: Control`

A progress bar

Set how far along it is with `set_value`, from 0 to 1, or make it animate without a value
with `set_indeterminate`. For a spinning indicator, use `Spinner`.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window)` — An empty progress bar in `window`.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func set_value = (self, float value)` — Set how full the bar is, from 0 to 1.
- `func value = (self, out float)` — How full the bar is, from 0 to 1.
- `func set_indeterminate = (self, bool indeterminate)` — Switch between a bar that shows `value` and an animated "busy" bar. The value is kept across the switch, and the busy bar animates by itself.
- `func is_indeterminate = (self, out bool)` — Whether the bar is in its animated "busy" mode.
- `func set_hidden = (self, bool hidden)` — Show or hide the control.
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
