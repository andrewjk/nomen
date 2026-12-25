# OtpInput

## `mv struct OtpInput`

A five-box one-time code entry

Add it to your grid with `add_to` and read the entered code with `code`. Focus doesn't
move between boxes automatically.

**Members:**

- `mv SecureField f0` — Digit field 1.
- `mv SecureField f1` — Digit field 2.
- `mv SecureField f2` — Digit field 3.
- `mv SecureField f3` — Digit field 4.
- `mv SecureField f4` — Digit field 5.
- `func #init = (ref self, Window window)` — A five-digit code entry in `window`.
- `func add_to = (ref self {}, ref Container grid { aligns, cols, dirty, dirty_idx, gaps, grows, h_kinds, h_vals, handles, kinds, measured_count, mh, mw, pads, pars, prh, prw, prx, pry, rh, rw, rx, ry, shrinks, spans, w_kinds, w_vals }, int parent, int span)` — Add the five fields to `grid` under `parent`, as a row of fixed-width boxes.
- `func code = (self, out string)` — The text of the five fields joined in order.
- `func clear = (ref self {})` — Empty every field.
