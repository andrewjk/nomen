# Spinner

## `mv struct Spinner: Control`

A spinning activity indicator

Show activity with `start` and `stop`. For a progress bar, use `Progress`.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `var spinning = false` — Whether the spinner is animating (read it with `is_spinning`).
- `func #init = (self, Window window)` — A stopped activity spinner in `window`.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func start = (ref self {})` — Start the spinning animation.
- `func stop = (ref self {})` — Stop the spinning animation.
- `func is_spinning = (self, out bool)` — Whether the spinner is animating.
- `func set_hidden = (self, bool hidden)` — Show or hide the control.
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
