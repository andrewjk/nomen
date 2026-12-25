# LayoutParams

## `enum LayoutLength`

How a child dimension is sized: auto (to content), fixed, percent, or fill

**Members:**

- `case auto` — Size to the content's natural size.
- `case fixed(int pixels)` — Exactly `pixels` points.
- `case percent(int numerator)` — `numerator` percent of the available space (50 is half).
- `case fill` — Take all the available space (the same as `grow = 1`).

## `enum Alignment`

How a child is positioned within available space (start / center / end / stretch)

**Members:**

- `case start` — Align to the start (top or left).
- `case center` — Center.
- `case end` — Align to the end (bottom or right).
- `case stretch` — Stretch to fill the cross axis.

## `struct LayoutParams`

Per-child layout preferences: requested dimensions, flex grow/shrink weights, and alignment

**Members:**

- `var LayoutLength width = .auto` — How wide the child is.
- `var LayoutLength height = .auto` — How tall the child is.
- `var grow = 0` — The child's share of any spare space along the stack (0 doesn't grow).
- `var shrink = 0` — The child's share of any shortfall along the stack (0 doesn't shrink).
- `var Alignment align_self = .stretch` — How the child sits across the stack, overriding the stack's alignment.
