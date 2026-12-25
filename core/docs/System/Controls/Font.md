# Font

## `struct Font`

A font for drawing text on a `Canvas`, with its bold, italic and bold-italic faces

`Font("Menlo", 13)` loads a font by name and falls back to the system monospaced font when
the name isn't installed; `Font.monospace(13)` asks for the system monospaced font
directly. Its cell size (`cell_width`, `cell_height`) is the grid a monospaced font lays
text out on, in points: `Canvas.draw_text` pins every character to that width.

**Members:**

- `func #init = (ref self {}, string name, float size)` — The font called `name` at `size` points, or the system monospaced font when no font has that name.
- `func monospace = (float size, out Font)` — The system monospaced font at `size` points.
- `func cell_width = (self, out float)` — One character cell's width, in points.
- `func cell_height = (self, out float)` — One line's height, in points.
- `func ascent = (self, out float)` — The distance from the top of a line to its baseline, in points.
- `func size = (self, out float)` — The point size the font was made with.
