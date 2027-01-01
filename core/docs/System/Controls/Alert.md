# Alert

## `mv struct Alert: Control`

A system alert dialog

Set a title, message and buttons, then call `run`, which shows the alert, waits for the
user to pick a button and returns its index:

```
const alert = Alert()
alert.set_title("Delete the file?")
alert.add_button("Delete")
alert.add_button("Cancel")
const choice = alert.run()
```

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it (0 until the control is created).
- `func #init = (self)` — A new alert dialog. Give it a title, message and buttons, then `run` it.
- `func set_title = (self, string title)` — Set the control's title.
- `func title = (self, out string)` — The alert's title.
- `func set_message = (self, string message)` — Set the explanatory text shown under the title.
- `func message = (self, out string)` — The explanatory text.
- `func add_button = (self, string title)` — Add a button, left to right. The first button added is the default (Return) and replaces the built-in "OK" button.
- `func button_count = (self, out int)` — The number of buttons.
- `func run = (self, out int)` — Show the alert and wait until the user dismisses it, then return the index of the clicked button (0 for the first). The rest of the UI keeps drawing meanwhile.
- `func set_frame = (ref self {}, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance).
- `func intrinsic_size = (self, out Size)` — The control's natural size given unlimited space (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).

## `struct AlertHandle`

Refers to a Alert, and can be copied.

**Members:**

- `func #init = (self, Alert from)`
- `func set_title = (self, string title)`
- `func title = (self, out string)`
- `func set_message = (self, string message)`
- `func message = (self, out string)`
- `func add_button = (self, string title)`
- `func button_count = (self, out int)`
- `func run = (self, out int)`
- `func intrinsic_size = (self, out Size)`
- `func measure = (self, BoxConstraints constraints, out Size)`
