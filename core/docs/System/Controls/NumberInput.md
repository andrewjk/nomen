# NumberInput

## `mv struct NumberInput`

A number field with up/down arrows beside it

Set the range with `set_range`, add it to your grid with `add_to`, and read it with
`value`. Typed text isn't read back yet; only the arrows and `set_value` change the
value.

**Members:**

- `mv TextBox box` — The text field half.
- `mv Stepper step` — The stepper half.
- `func #init = (ref self, Window window)` — A number field with a stepper beside it, in `window`.
- `func set_range = (ref self {}, float min, float max, float increment)` — Set the lowest and highest values and how much each stepper click changes the value.
- `func set_value = (ref self {}, float v)` — Set the value, updating both the stepper and the text.
- `func value = (self, out float)` — The current value. Text typed into the field isn't read back yet; the next stepper click overwrites it.
- `func add_to = (ref self {}, ref Container grid { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, int parent, int span)` — Add the field and stepper to `grid` under `parent`, as a row with the field filling the width and the stepper at its natural size.
