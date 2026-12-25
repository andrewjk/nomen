# Ansi

## `struct Ansi`

Helpers for styling terminal output with ANSI escape codes. Each function returns its
argument wrapped in a style code and a trailing reset, so the style never leaks past the
text; nest calls to combine styles.

```
Console.write_line(Ansi.bold(Ansi.green("success")))
Console.write_line("\{Ansi.bg_red("ERROR")}: it didn't work")
```

**Members:**

- `func bold = (string s, out string)` — `s` styled bold.
- `func dim = (string s, out string)` — `s` styled dim (faint).
- `func italic = (string s, out string)` — `s` styled italic.
- `func underline = (string s, out string)` — `s` styled underlined.
- `func blink = (string s, out string)` — `s` styled blinking.
- `func reverse = (string s, out string)` — `s` styled reverse-video (foreground and background swapped).
- `func hidden = (string s, out string)` — `s` styled hidden.
- `func strikethrough = (string s, out string)` — `s` styled struck through.
- `func black = (string s, out string)` — `s` in black text.
- `func red = (string s, out string)` — `s` in red text.
- `func green = (string s, out string)` — `s` in green text.
- `func yellow = (string s, out string)` — `s` in yellow text.
- `func blue = (string s, out string)` — `s` in blue text.
- `func magenta = (string s, out string)` — `s` in magenta text.
- `func cyan = (string s, out string)` — `s` in cyan text.
- `func white = (string s, out string)` — `s` in white text.
- `func bright_black = (string s, out string)` — `s` in bright black text.
- `func bright_red = (string s, out string)` — `s` in bright red text.
- `func bright_green = (string s, out string)` — `s` in bright green text.
- `func bright_yellow = (string s, out string)` — `s` in bright yellow text.
- `func bright_blue = (string s, out string)` — `s` in bright blue text.
- `func bright_magenta = (string s, out string)` — `s` in bright magenta text.
- `func bright_cyan = (string s, out string)` — `s` in bright cyan text.
- `func bright_white = (string s, out string)` — `s` in bright white text.
- `func bg_black = (string s, out string)` — `s` on a black background.
- `func bg_red = (string s, out string)` — `s` on a red background.
- `func bg_green = (string s, out string)` — `s` on a green background.
- `func bg_yellow = (string s, out string)` — `s` on a yellow background.
- `func bg_blue = (string s, out string)` — `s` on a blue background.
- `func bg_magenta = (string s, out string)` — `s` on a magenta background.
- `func bg_cyan = (string s, out string)` — `s` on a cyan background.
- `func bg_white = (string s, out string)` — `s` on a white background.
