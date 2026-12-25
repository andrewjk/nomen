# TerminalView

## `mv struct TerminalView: Control`

A terminal: a `System::Term` screen drawn on a `Canvas`, with keyboard, paste, selection
and scrollback

Feed it a program's output with `feed`, and send the program what `take_output` returns:
the keys the user typed (encoded the way terminals encode them), pastes, and the
terminal's answers to the program's queries. Call `update` every frame; it handles the
input, follows the view's size and redraws what changed.

To run a program in it, start one on a pseudo-terminal (`Process.spawn_pty`) and call
`run_pty(ref child)` every frame instead of `update`: it moves the bytes both ways and
keeps the pty's size in step with the view.

Command-C copies the selection, Command-V pastes, and Command-K clears the scrollback.
Drag to select (double-click for a word, triple-click for a line); scroll to look back.
A program that asks for the mouse gets the clicks, drags and wheel instead; hold Shift
to select.

**Members:**

- `var uint64 handle = 0` — The control's native handle: pass it to `Container` methods such as `add` to lay the control out, and to `contains` to hit-test it.
- `func #init = (ref self { canvas, palette, term }, Window window, int cols = 80, int rows = 24, int scrollback = 1000)` — A terminal in `window`, `cols` × `rows` characters until it's laid out, keeping `scrollback` lines of history, in the system monospaced font at 13 points.
- `func set_frame = (ref self, int x, int y, int width, int height)` — Place the control at (`x`, `y`) with the given size, in points. Layout containers call this for you (`Control` conformance). The terminal takes as many rows and columns as fit, at the next `update`.
- `func intrinsic_size = (self, out Size)` — The size the terminal's current rows and columns take, in points (`Control` conformance).
- `func measure = (self, BoxConstraints constraints, out Size)` — The size the control wants, within `constraints` (`Control` conformance).
- `func set_font = (ref self, Font font)` — Draw in `font`. The grid's rows and columns follow at the next `update`.
- `func set_colors = (ref self, int fg, int bg)` — Use `fg` and `bg` (0xRRGGBB) for text and background that the program hasn't colored.
- `func set_palette = (ref self, int index, int rgb)` — Use `rgb` (0xRRGGBB) for ANSI color `index` (0 to 15: black, red, green, yellow, blue, magenta, cyan, white, then their bright forms).
- `func set_cursor_color = (ref self, int rgb)` — Draw the cursor in `rgb` (0xRRGGBB).
- `func set_selection_color = (ref self, int rgb)` — Show the selection on an `rgb` (0xRRGGBB) background.
- `func set_cursor_style = (ref self, int shape)` — Draw the cursor as a block (0), a bar (1) or an underline (2); -1 (the default) lets the program choose.
- `func set_cursor_blink = (ref self, bool on)` — Blink the cursor (while the view has the keyboard) when the program leaves the style to the terminal. A program can still ask for a blinking or steady cursor itself (`CSI 1 q` … `CSI 6 q`). A blinking cursor needs a frame every 530 ms: pass `next_frame_ms()` to `Window.wait_for_events`.
- `func set_option_as_meta = (ref self, bool on)` — Make Option work as Meta: Option-key sends ESC then the key, instead of typing the character Option makes.
- `func cols = (self, out int)` — The number of columns.
- `func rows = (self, out int)` — The number of rows.
- `func row_text = (self, int row, out string)` — The screen's text in row `row`, without trailing blanks.
- `func url_at = (self, int col, int row, out string)` — The web or file URL (`http://`, `https://`, `file://`) shown at column `col` of view row `row`, or "" when there's none. Command-click opens it.
- `func scrolled = (self, out int)` — How many lines the view is scrolled back into the scrollback (0 shows the screen).
- `func pixel = (self, int x, int y, out int)` — The color drawn at (`x`, `y`) points, 0xRRGGBB (-1 outside the view): as of the last `update`.
- `func title = (self, out string)` — The title the program set (OSC 0 or 2), or "".
- `func take_title_changed = (ref self, out bool)` — Whether the title changed since the last call.
- `func take_bell = (ref self, out bool)` — Whether the program rang the bell since the last call.
- `func selection_text = (self, out string)` — The selected text, without trailing blanks, its lines joined by "\n" ("" when nothing is selected).
- `func feed = (ref self, view string bytes)` — Show `bytes`, output from the program (text and escape sequences, UTF-8).
- `func next_frame_ms = (self, out int)` — How many milliseconds until the view needs another `update` to blink the cursor, or -1 when nothing is waiting on time. For `Window.wait_for_events(ms)`.
- `func take_output = (ref self, mv out string)` — The bytes to send the program since the last call: typed keys, pastes and the terminal's replies to its queries.
- `func paste = (ref self, view string text)` — Paste `text` as if typed, wrapped for bracketed paste when the program asked for it.
- `func copy_selection = (self, out bool)` — Copy the selection to the clipboard. False when nothing is selected.
- `func focus = (self)` — Give the terminal the keyboard.
- `func update = (ref self)` — Handle this frame's keys, mouse and scrolling, fit the grid to the view, and draw what changed. Call it every frame (`run_pty` calls it for you).
- `func run_pty = (ref self, ref PtyChild child, out bool)` — Run the program on `child`'s pty in the terminal for a frame: show what it wrote, `update`, send it what was typed, and keep its size in step. False once the program has closed the terminal (it exited); the last of its output is shown first.
