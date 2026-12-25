# Control

## `trait Control`

The polymorphic interface every UI node implements (measure / set_frame / intrinsic_size)

**Members:**

- `func measure = (self, BoxConstraints constraints, out Size)` — The size this control wants, within `constraints`: the result must lie between their minimum and maximum on each axis.
- `func set_frame = (ref self, int x, int y, int width, int height)` — Apply a concrete rectangle, in points. Native controls move their platform view; containers also arrange their children.
- `func intrinsic_size = (self, out Size)` — The size this control would be with unlimited space. Parents use it to decide on wrapping, scrolling and so on.

## `func nomen_control_arm_clicks = (uint64 handle)`

Internal plumbing: arm the native click action for the control `handle` so `was_clicked`
can see its clicks. Called by the button-family constructors; safe to call again.

## `func nomen_control_take_click = (uint64 handle, out bool)`

Internal plumbing: whether the control `handle` was clicked since the last call (each
click is reported once). Backs the button-family `was_clicked` polls.

## `func nomen_control_arm_selects = (uint64 handle)`

Internal plumbing: arm the native selection-change action for the control `handle`
(`Select`, `Segmented`, `ComboBox`). Called by those constructors; safe to call again.

## `func nomen_control_arm_submits = (uint64 handle)`

Internal plumbing: arm the native commit (Return) action for the text field `handle`
(`TextBox`, `SecureField`, `SearchField`). Called by those constructors; safe to call
again.

## `func nomen_control_take_select = (uint64 handle, out bool)`

Internal plumbing: whether the selection of the control `handle` changed since the last
call (each change is reported once). Read the new selection from the control itself.
