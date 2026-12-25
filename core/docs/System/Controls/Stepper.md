# Stepper

## `mv struct Stepper: Control`

Up and down arrows that step a number through a range

Set the range with `set_min`, `set_max` and `set_increment`, and read the value with
`value`. Next to a text field it makes a number input; `NumberInput` is that pairing.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window)` — An up/down stepper in `window`.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func set_min = (self, float min)` — Set the lowest value.
- `func set_max = (self, float max)` — Set the highest value.
- `func set_increment = (self, float increment)` — Set how much each click changes the value.
- `func set_value = (self, float value)` — Set the value.
- `func value = (self, out float)` — The current value.
- `func set_hidden = (self, bool hidden)` — Show or hide the control.
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
