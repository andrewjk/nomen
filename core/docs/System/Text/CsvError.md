# CsvError

## `error CsvError`

Why text couldn't be read as CSV. The line is counted from 1.

`unclosed_quote(line)`: a field that starts with `"` on that line never ends.
`unexpected_quote(line)`: a `"` inside a field that doesn't start with one, or
something other than a separator after the closing `"`.

**Members:**

- `case unclosed_quote(int line)`
- `case unexpected_quote(int line)`
