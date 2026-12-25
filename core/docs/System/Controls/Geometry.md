# Geometry

## `struct Size`

A 2D size (width and height)

**Members:**

- `var width = 0` — Width in points.
- `var height = 0` — Height in points.

## `struct Frame`

A rectangle (x, y, width, height) — a control's assigned position and size

**Members:**

- `var x = 0` — Left edge, in points from the parent's left.
- `var y = 0` — Top edge, in points from the parent's top.
- `var width = 0` — Width in points.
- `var height = 0` — Height in points.

## `struct Insets`

Per-edge padding (top, right, bottom, left)

**Members:**

- `var top = 0` — Top padding.
- `var right = 0` — Right padding.
- `var bottom = 0` — Bottom padding.
- `var left = 0` — Left padding.

## `struct BoxConstraints`

Min/max size bounds a parent passes to a child during the layout measure phase

**Members:**

- `var min_width = 0` — The smallest width allowed.
- `var min_height = 0` — The smallest height allowed.
- `var int max_width = MAX_DIM` — The largest width allowed (unbounded by default).
- `var int max_height = MAX_DIM` — The largest height allowed (unbounded by default).
- `func tighten_width = (self, int min, int max, out BoxConstraints)` — A copy with the width range narrowed to fit inside both this range and `min`–`max`.
- `func tighten_height = (self, int min, int max, out BoxConstraints)` — A copy with the height range narrowed to fit inside both this range and `min`–`max`.
- `func clamp_width = (self, int value, out int)` — `value` limited to the allowed width range.
- `func clamp_height = (self, int value, out int)` — `value` limited to the allowed height range.
- `func is_width_bounded = (self, out bool)` — Whether there is a maximum width.
- `func is_height_bounded = (self, out bool)` — Whether there is a maximum height.
