# LevelIndicator

## `mv struct LevelIndicator: Control`

A level display: a capacity bar or a star rating

Choose the look with `set_style`, the full value with `set_max`, and the level with
`set_value`. macOS only.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window)` — A level indicator in `window`.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func set_style = (self, int style)` — Set the look: 0 relevancy bar, 1 discrete capacity, 2 continuous capacity, 3 star rating.
- `func set_max = (self, float max)` — Set the value that shows as full.
- `func set_value = (self, float value)` — Set the level, from 0 to `max()`.
- `func value = (self, out float)` — The current level.
- `func max = (self, out float)` — The value that shows as full.
- `func set_hidden = (self, bool hidden)` — Show or hide the control.
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
