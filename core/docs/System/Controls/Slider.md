# Slider

## `mv struct Slider: Control`

A horizontal slider for picking a value in a range

Set the range with `set_min` and `set_max`, and read the value with `value`, typically
each frame in `App.frame`.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window, float min, float max)` — A slider in `window` ranging from `min` to `max`.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func set_min = (self, float min)` — Set the lowest value.
- `func set_max = (self, float max)` — Set the highest value.
- `func set_value = (self, float value)` — Move the slider to `value`.
- `func value = (self, out float)` — The slider's current value.
- `func set_hidden = (self, bool hidden)` — Show or hide the control.
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
