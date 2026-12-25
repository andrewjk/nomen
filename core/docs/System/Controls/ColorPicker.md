# ColorPicker

## `struct Rgb`

A picked color's 0-255 components (`ColorPicker.rgb`'s return value)

**Members:**

- `var red = 0` — Red, from 0 to 255.
- `var green = 0` — Green, from 0 to 255.
- `var blue = 0` — Blue, from 0 to 255.

## `mv struct ColorPicker: Control`

A color well: a swatch that opens the system color panel when clicked

Read the chosen color with `rgb` and set it with `set_rgb`, each component 0 to 255.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window)` — A color well in `window`; clicking it opens the system color panel.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func set_rgb = (self, int red, int green, int blue)` — Set the color from red, green and blue components, each 0 to 255.
- `func rgb = (self, out Rgb)` — The current color as 0–255 components. A color picked in the panel is rounded to the nearest step.
- `func set_hidden = (self, bool hidden)` — Show or hide the control.
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
