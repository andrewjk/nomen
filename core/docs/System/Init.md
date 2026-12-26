# Init

## `mv struct Init`

Program startup state — the argument count and argument list passed to `main`,
plus whether stdout is a terminal (for renderer selection).

**Members:**

- `var int argc` — The number of command-line arguments, including the program name.
- `var string[16] args` — The first 16 command-line arguments, starting with the program name. Slots past `argc` are `""`, so a fixed index such as `init.args.at(1)` needs no guard.
- `var Array<string> argv` — All the command-line arguments, starting with the program name: `argc` of them.
- `var bool is_tty` — Whether standard output is a terminal (rather than a file or pipe).

## `func parse_int = (view string s, out int)`

Parses a decimal string into an int: the same as `int.parse`.
