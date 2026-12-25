# Cell

## `const WIDE_TAIL = -1`

`Cell.code` for the right half of a wide character.

## `const GRAPHEME_BASE = 0x110000`

The first `Cell.code` that names a grapheme (a character with combining marks, or an
emoji sequence) rather than a single code point.

## `const ATTR_BOLD = 1`

Bold text (SGR 1): a `Cell.attrs` bit.

## `const ATTR_DIM = 2`

Dim (faint) text (SGR 2): a `Cell.attrs` bit.

## `const ATTR_ITALIC = 4`

Italic text (SGR 3): a `Cell.attrs` bit.

## `const ATTR_UNDERLINE = 8`

Underlined text (SGR 4): a `Cell.attrs` bit.

## `const ATTR_BLINK = 16`

Blinking text (SGR 5): a `Cell.attrs` bit.

## `const ATTR_INVERSE = 32`

Foreground and background swapped (SGR 7): a `Cell.attrs` bit.

## `const ATTR_HIDDEN = 64`

Hidden text (SGR 8), drawn as background only: a `Cell.attrs` bit.

## `const ATTR_STRIKE = 128`

Struck-through text (SGR 9): a `Cell.attrs` bit.

## `struct Cell`

One cell of a terminal's grid, from `Terminal.cell`

`code` says what the cell shows: 0 for a blank, a Unicode code point, `WIDE_TAIL` for
the right half of a wide character (draw nothing there: the character in the cell to
its left covers it), or a value from `GRAPHEME_BASE` up for a character with combining marks
or an emoji sequence (read its text with `Terminal.text`). `fg` and `bg` are colours as
`TermColor` encodes them, and `attrs` is a set of the `ATTR_` bits.

**Members:**

- `var code = 0` — The cell's character: 0 blank, a code point, `WIDE_TAIL` or a grapheme id.
- `var fg = 0` — The foreground colour (`TermColor`).
- `var bg = 0` — The background colour (`TermColor`).
- `var attrs = 0` — The attribute bits: `ATTR_BOLD`, `ATTR_DIM`, `ATTR_ITALIC`, `ATTR_UNDERLINE`, `ATTR_BLINK`, `ATTR_INVERSE`, `ATTR_HIDDEN` and `ATTR_STRIKE`.
- `var width = 1` — How many columns the character covers: 1, 2 for a wide character, 0 for the right half of one.
- `func has = (self, int attr, out bool)` — Whether the cell has attribute bit `attr`.

## `struct TermCursor`

Where a terminal's cursor is and how it looks, from `Terminal.cursor`

**Members:**

- `var row = 0` — The row, from 0 at the top.
- `var col = 0` — The column, from 0 at the left.
- `var visible = true` — Whether the program wants the cursor shown (DECTCEM).
- `var style = 0` — The shape the program asked for (DECSCUSR): 0 the default, 1 a blinking block, 2 a steady block, 3 a blinking underline, 4 a steady underline, 5 a blinking bar, 6 a steady bar.

## `struct TermColor`

Terminal colours, packed into an `int`

A colour is 0 for the terminal's default (foreground or background, by position), a
palette index 0–255 (stored as the index + 1), or a 24-bit RGB colour (stored with bit
24 set). Use these helpers rather than the raw values.

```
const c = term.cell(0, 0)
if TermColor.is_rgb(c.fg) {
    const rgb = TermColor.rgb(c.fg)   // 0xRRGGBB
}
```

**Members:**

- `func is_default = (int color, out bool)` — Whether `color` is the default colour.
- `func is_palette = (int color, out bool)` — Whether `color` is a palette index.
- `func index = (int color, out int)` — The palette index (0–255) of a palette colour.
- `func is_rgb = (int color, out bool)` — Whether `color` is a 24-bit RGB colour.
- `func rgb = (int color, int fallback = 0, out int)` — A colour's RGB value as 0xRRGGBB: an RGB colour's own, or a palette colour's from the standard xterm palette. The default colour gives `fallback`.
- `func palette = (int index, out int)` — The palette colour with index `index` (0–255).
- `func from_rgb = (int rgb, out int)` — The RGB colour 0xRRGGBB.
- `func palette_rgb = (int index, out int)` — The standard xterm palette's colour `index` (0–255) as 0xRRGGBB: the 16 ANSI colours, a 6×6×6 colour cube and a 24-step grey ramp.
- `func cube_level = (int n, out int)` — The xterm colour cube's channel value for step `n` (0–5).
- `func ansi_rgb = (int index, out int)` — xterm's default for the 16 ANSI colours.
