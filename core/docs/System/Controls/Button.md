# Button

## `mv struct Button: Control`

A push button

Create it with its title, add its `handle` to a `Container`, and respond to clicks with
`on_click`.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window, string title)` — A push button labelled `title` in `window`.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func set_title = (self, string title)` — Set the control's title.
- `func get_title = (self, out string)` — The control's title.
- `func set_hidden = (self, bool hidden)` — Show or hide the control.
- `func is_hidden = (self, out bool)` — Whether the control is hidden.
- `func was_clicked = (self, out bool)` — Whether the control was clicked since the last check. Each click is reported once.
- `func take_click = (self, out bool)` — Handler hook behind `on_click`: whether the control was clicked since the last poll. Use either `on_click` or `was_clicked` for a control, not both.
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).

## `struct ButtonHandle`

Refers to a Button, and can be copied.

**Members:**

- `func #init = (self, Button from)`
- `func set_title = (self, string title)`
- `func get_title = (self, out string)`
- `func set_hidden = (self, bool hidden)`
- `func is_hidden = (self, out bool)`
- `func was_clicked = (self, out bool)`
- `func take_click = (self, out bool)`
- `func intrinsic_size = (self, out Size)`
- `func measure = (self, BoxConstraints constraints, out Size)`
