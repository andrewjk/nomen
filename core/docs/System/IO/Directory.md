# Directory

## `struct Directory`

Helpers for working with filesystem directories.

`Directory` is a namespace of static helpers — no instance is constructed.
Fallible operations return a `Result` whose error side is a
`DirectoryError`.

```
var _ = Directory.create_all("scratch/logs")
match Directory.list("scratch") {
    case .ok(names) {
        for name of names {
            Console.write_line(name)
        }
    }
    case .fail(e) -> Console.write_line("failed")
}
var _ = Directory.remove_all("scratch")
```

**Members:**

- `func error_of = (int err, out DirectoryError)` — The `DirectoryError` case for an errno value.
- `func create = (string path, out Result<bool, DirectoryError>)` — Create a directory at `path`. `.ok(true)`, or `.fail(DirectoryError)` (`already_exists` when it is already there).
- `func create_all = (string path, out Result<bool, DirectoryError>)` — Create a directory at `path`, along with any folders above it that don't exist yet. `.ok(true)`, also when the directory is already there, or `.fail(DirectoryError)` (`already_exists` when `path` is a file).
- `func remove = (string path, out Result<bool, DirectoryError>)` — Remove the empty directory at `path`. `.ok(true)`, or `.fail(DirectoryError)` (`not_empty` when it still has entries).
- `func remove_all = (string path, out Result<bool, DirectoryError>)` — Remove the directory at `path` and everything in it. This can't be undone. `.ok(true)`, also when nothing is there, or `.fail(DirectoryError)`: it removes all it can, and reports the first failure.
- `func exists = (string path, out bool)` — Whether a directory exists at `path` (following symlinks). A missing path is `false`, not an error, and so is a file: use `File.exists` for those.
- `func list = (string path, out Result<List<string>, DirectoryError>)` — The names of the entries in the directory at `path`, sorted, without `.` and `..`. They are names, not paths: `Path.join` puts `path` in front. `.ok(names)`, or `.fail(DirectoryError)` when the directory can't be opened.
- `func walk = (string path, out Result<List<string>, DirectoryError>)` — The paths of everything under the directory at `path`, however deep, each starting with `path` itself. A folder comes right before its contents, and the entries of each folder are sorted. `.ok(paths)`, or `.fail(DirectoryError)` when `path` or a folder under it can't be opened.
