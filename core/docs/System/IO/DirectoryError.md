# DirectoryError

## `error DirectoryError`

The failure mode of a directory operation.

```
var _ = Directory.create("scratch")
match Directory.list("scratch") {
    case .ok(names) -> Console.write_line("\{names.length} entries")
    case .fail(e) -> Console.write_line("failed")
}
```

Cases map from the underlying errno: `not_found` (ENOENT), `access_denied`
(EACCES), `already_exists` (EEXIST), `not_empty` (removing a directory
that still has entries), `other` (anything else).

**Members:**

- `case not_found` — No directory exists at the path (ENOENT).
- `case access_denied` — Permission was denied (EACCES).
- `case already_exists` — Something already exists at the path (EEXIST).
- `case not_empty` — The directory still has entries, so it can't be removed.
- `case other` — Any other failure.
