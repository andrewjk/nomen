# DatePicker

## `mv struct DatePicker: Control`

A date picker showing year, month and day

The value is a time in seconds since 1970 (UTC): read it with `time`, set it with
`set_time`.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self, Window window)` — A date picker in `window`.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func set_time = (self, int64 seconds)` — Set the picker to `seconds` since the Unix epoch (UTC).
- `func time = (self, out int64)` — The picker's value, as seconds since the Unix epoch (UTC).
- `func set_hidden = (self, bool hidden)` — Show or hide the control.
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
