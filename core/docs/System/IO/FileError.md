# FileError

## `error FileError`

The failure mode of a file operation.

```
var _ = File.write_all("out.txt", "payload")
match File.read_all("out.txt") {
    case .ok(text) -> Console.write_line(text)
    case .fail(e) -> Console.write_line("failed")
}
```

Cases map from the underlying errno: `not_found` (ENOENT), `access_denied`
(EACCES), `already_exists` (EEXIST), `not_open` (operating on a `File`
whose open failed, that was already closed, or that was opened for something
else), `other` (anything else).

**Members:**

- `case not_found` — No file exists at the path (ENOENT).
- `case access_denied` — Permission was denied (EACCES).
- `case already_exists` — Something already exists at the path (EEXIST).
- `case not_open` — The `File` isn't open: its `open` failed, or it was already closed. Also when it is open, but not for this: writing to a file opened with `"r"`, or reading one opened with `"w"`.
- `case other` — Any other failure.
