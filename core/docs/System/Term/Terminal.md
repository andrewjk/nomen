# Terminal

## `mv struct Terminal`

A terminal emulator's screen: feed it a program's output and read back the grid of
cells it draws

`Terminal` parses the bytes a terminal program writes — text, control codes, and the
VT100/xterm escape sequences for moving the cursor, erasing, scrolling, colours and
modes — into a grid of `Cell`s, with a cursor, an alternate screen for full-screen
programs and a scrollback of lines that scrolled off the top. It draws nothing and owns
no process: a host (such as `Controls::TerminalView`) feeds it bytes from a pty, draws
the cells, writes `take_replies` back to the program, and sends it input made with
`encode_key` and `encode_paste`.

```
var term = Terminal(80, 24, 1000)
term.feed("\x1b[1;31mError:\x1b[0m disk full\r\n")
const c = term.cell(0, 0)             // 'E', bold, palette colour 1 (red)
Console.write_line(term.row_text(0))  // "Error: disk full"
```

Rows and columns count from 0 at the top left. Text may arrive split anywhere, even
inside a UTF-8 character or an escape sequence: `feed` keeps the partial state for the
next call.

**Members:**

- `func #init = (ref self, int cols, int rows, int scrollback)` — A blank `cols` × `rows` terminal that keeps up to `scrollback` lines that scroll off the top of its main screen (0 for none).
- `func cols = (self, out int)` — The number of columns.
- `func rows = (self, out int)` — The number of rows.
- `func cell = (self, int row, int col, out Cell)` — The cell at `row`, `col`. Outside the grid, a blank cell.
- `func text = (self, int row, int col, out string)` — The text of the cell at `row`, `col`: its character, with any combining marks; "" for a blank or the right half of a wide character.
- `func row_text = (self, int row, int start, int end, out string)` — The text of columns `start` to `end` (exclusive) of `row`, blanks as spaces. A wide character covers two columns and appears once.
- `func row_text = (self, int row, out string)` — The text of the whole of `row`, without its trailing blanks.
- `func cursor = (self, out TermCursor)` — The cursor: where it is, whether it is shown and its shape.
- `func title = (self, out string)` — The window title the program last set (OSC 0 or 2).
- `func alternate_screen = (self, out bool)` — Whether the alternate screen (the one full-screen programs draw on) is showing.
- `func application_cursor = (self, out bool)` — Whether the program asked for application cursor keys (DECCKM), which change what the arrow keys send. `encode_key` follows it.
- `func bracketed_paste = (self, out bool)` — Whether the program turned on bracketed paste (mode 2004). `encode_paste` follows it.
- `func mouse_mode = (self, out int)` — The mouse reporting mode the program asked for: 0 none, 1000 clicks, 1002 clicks and drags, 1003 all motion.
- `func take_bells = (ref self, out int)` — How many times the program rang the bell (BEL) since the last call; resets the count.
- `func take_replies = (ref self, mv out string)` — The replies the terminal owes the program (to cursor-position and device-attribute queries), to be written back to it; clears them.
- `func scrollback_lines = (self, out int)` — How many lines the scrollback holds.
- `func scrollback_cell = (self, int line, int col, out Cell)` — Cell `col` of scrollback line `line`, where line 0 is the oldest and `scrollback_lines() - 1` the one just above the screen.
- `func scrollback_text = (self, int line, int start, int end, out string)` — The text of columns `start` to `end` (exclusive) of scrollback line `line`, blanks as spaces.
- `func scrollback_text = (self, int line, out string)` — The text of the whole of scrollback line `line`, without its trailing blanks.
- `func clear_scrollback = (ref self)` — Empty the scrollback.
- `func dirty_rows = (self, out List<int>)` — The rows that changed since `clear_dirty`, top to bottom, including the rows the cursor left and arrived on.
- `func is_dirty = (self, int row, out bool)` — Whether `row` changed since `clear_dirty`.
- `func clear_dirty = (ref self)` — Mark every row as drawn.
- `func mark_all_dirty = (ref self)` — Mark every row as changed, so the host redraws them all.
- `func resize = (ref self, int cols, int rows)` — Change the size to `cols` × `rows`. Lines keep their text, cut off on the right when the terminal narrows (no reflow); when it gets shorter, lines above the cursor move into the scrollback so the cursor stays on screen.
- `func feed = (ref self, view string bytes)` — Process `bytes` of program output.
- `func encode_key = (self, TermKey key, int mods, view string text, out string)` — The bytes to send the program for `key` pressed with modifiers `mods` (a sum of `MOD_SHIFT`, `MOD_ALT` and `MOD_CTRL`). For `TermKey.text`, `text` is what the key typed. Follows xterm: the arrows and Home/End honour application cursor mode, Ctrl-letter gives its control code, Alt adds an ESC prefix, and modified special keys carry the modifiers in a parameter.
- `func encode_paste = (self, view string text, out string)` — The bytes to send the program to paste `text`: line breaks become carriage returns, as typed, and when the program turned on bracketed paste the text is wrapped in the paste markers (with any ESC in it removed, so it can't end the paste early).
- `func encode_mouse = (self, int action, int button, int col, int row, int mods, out string)` — The bytes that report a mouse event to the program, or "" when its mouse mode (`mouse_mode`) doesn't ask for this one. `action` is `MOUSE_PRESS`, `MOUSE_RELEASE` or `MOUSE_DRAG`; `button` is 0 left, 1 middle, 2 right, 64 wheel up or 65 wheel down; `col` and `row` count from 0 at the top left of the screen; `mods` is a sum of `MOD_SHIFT`, `MOD_ALT` and `MOD_CTRL`. Follows xterm: the SGR form (`ESC [ < b ; x ; y M`) once the program turned on mode 1006, else the classic `ESC [ M` bytes, whose positions stop at 223.
