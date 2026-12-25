# Console

## `struct ConsoleSize`

The size of a terminal in character cells, from `Console.size`

**Members:**

- `var int cols` — The number of columns.
- `var int rows` — The number of rows.

## `struct Console`

The standard console — writing text to, and reading input from, the terminal

**Members:**

- `func write = (string line)` — Print `line` to standard output with no newline after it.
- `func write_line = (string line)` — Print `line` to standard output followed by a newline.
- `func write_error = (string line)` — Print `line` to standard error with no newline after it: for errors and progress, so they don't mix with what the program prints. It is written at once.
- `func write_error_line = (string line)` — Print `line` to standard error followed by a newline (see `write_error`).
- `func unbuffered = ()` — Turn off standard-output buffering so every write reaches the terminal (or pipe) immediately. Useful when a program may crash, since buffered output is lost on an abnormal exit.
- `func read_line = (mv out string)` — Read one line from standard input and return it without its trailing newline. Returns "" at end of input.
- `func read_password = (view string prompt, out string?)` — Print `prompt`, then read one line from standard input without showing what is typed, for passwords and other secrets. Returns the line without its newline, or null at end of input.
- `func read_char = (out char)` — Read a single byte from standard input.
- `func size = (out ConsoleSize?)` — The size of the terminal the program is running in, in character cells, or null when neither stdout nor stdin is a terminal.
- `func resized = (out bool)` — Whether the terminal has changed size since the last call to `size` or `resized`. Poll it (between keys, say) and redraw when it reports true. A terminal sends no input when it resizes, so a program waiting in `read_char` only notices afterwards.
- `func set_raw = (bool on, out bool)` — Put the terminal in raw mode (`on`), or back the way it was. In raw mode each key arrives at `read_char` as soon as it is pressed, with no echo and no line editing, and Ctrl-C arrives as a byte (3) rather than stopping the program. Output still turns "\n" into a new line. Returns false when stdin isn't a terminal. Turn raw mode off before the program exits, or the shell it returns to stays raw.
- `func input_is_terminal = (out bool)` — Whether standard input is a terminal, rather than a file or a pipe.
- `func output_is_terminal = (out bool)` — Whether standard output is a terminal, rather than a file or a pipe. Check it before writing colours or a progress bar.
- `func terminal_name = (out string?)` — The device path of the terminal on standard input (such as "/dev/ttys003"), or null when standard input isn't a terminal.
- `func platform = (mv out string)` — The name of the platform the program was built for: "macos", "ios", "linux", "android", "windows" or "web".
