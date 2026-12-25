# Form

## `mv struct Form`

A titled box of labeled rows, such as a sign-in form

Create it, add it to your grid with `add_to`, then add up to four rows with `add_row`,
each pairing a label with a control you own. Do this before the first layout.

**Members:**

- `mv GroupBox box` — The framed, titled panel behind the rows.
- `mv Text l0` — The label of row 1.
- `mv Text l1` — The label of row 2.
- `mv Text l2` — The label of row 3.
- `mv Text l3` — The label of row 4.
- `var rows = 0` — The number of rows added so far.
- `func #init = (ref self, Window window, string title)` — A form titled `title` in `window`. Call `add_to`, then `add_row` for each row, before the first layout.
- `func add_to = (ref self {}, ref Container grid { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, int parent, int span)` — Add the form to `grid` under `parent`, spanning `span` cells. The panel fills the form's rect and the rows sit on top of it, inset to clear the title.
- `func add_row = (ref self {}, ref Container grid { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, string label, uint64 control, int control_h)` — Add a row with `label` on the left at its natural width and `control` (the native handle of a control you own) filling the rest, `control_h` tall. A form holds up to 4 rows.
