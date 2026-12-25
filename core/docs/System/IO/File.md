# File

## `mv struct File`

A file handle for reading and writing, plus static one-shot helpers.

Open a `File` with a mode string (`"r"`, `"w"`, `"a"`, …). It is closed automatically when
it goes out of scope; call `close` to release it earlier. Read methods set the `eof` flag
when they reach the end of the file.

Every operation that can fail returns a `Result` whose error side is a `FileError`. A
handle whose `open` failed (or that was closed) reports `FileError.not_open` from later
operations instead of crashing.

```
var w = File()
match w.open("notes.txt", "w") {
    case .ok(ok) {
        var _ = w.write_line("hello")
        var _ = w.close()
    }
    case .fail(e) -> Console.write_line("could not open")
}

var r = File()
var _ = r.open("notes.txt", "r")
match r.read_line() {
    case .ok(line) -> Console.write_line(line)
    case .fail(e) -> Console.write_line("could not read")
}
```

The static helpers do the open, read or write, and close in one call:

```
var _ = File.write_all("out.txt", "payload")
var _ = File.append_all("out.txt", " and more")
const body = File.read_all("out.txt")
var _ = File.copy("out.txt", "backup.txt")
if File.exists("out.txt") {
    var _ = File.delete("out.txt")
}
```

`Path` takes file names apart and joins them, and `Directory` works with folders.

**Members:**

- `var eof = false` — Set once a read reaches the end of the file.
- `func open = (ref self {}, string path, string mode, out Result<bool, FileError>)` — Open the file at `path` with a C mode string: `"r"` read, `"w"` write (truncating), `"a"` append, and so on. `.ok(true)` on success, `.fail(FileError)` otherwise.
- `func close = (ref self {}, out Result<bool, FileError>)` — Close the file now rather than when it goes out of scope. Closing a file that is not open (or already closed) is `.ok(true)`.
- `func read_all = (ref self {}, out Result<string, FileError>)` — Read everything from the current position to the end of the file. `.ok(text)` (with `eof` set), or `.fail(FileError)`, including `not_open` when the file isn't open.
- `func write_all = (ref self {}, string data, out Result<bool, FileError>)` — Write `data` at the current position. `.ok(true)`, or `.fail(FileError)`, including `not_open` when the file isn't open.
- `func read_line = (ref self {}, out Result<string, FileError>)` — Read the next line, without its trailing newline. `.ok(text)`, with `eof` set at the end of the file, or `.fail(FileError)`.
- `func write_line = (ref self {}, string data, out Result<bool, FileError>)` — Write `data` followed by a newline. `.ok(true)`, or `.fail(FileError)`.
- `func read_chunk = (ref self {}, int size, out Result<string, FileError>)` — Read up to `size` bytes from the current position. `.ok(text)` (with `eof` set when fewer than `size` bytes were left), or `.fail(FileError)`.
- `func write_chunk = (ref self {}, string data, int size, out Result<bool, FileError>)` — Write the first `size` bytes of `data` (all of it when it is shorter) at the current position. `.ok(true)`, or `.fail(FileError)`.
- `func exists = (string path, out bool)` — Whether a file exists at `path` (following symlinks): anything there that isn't a directory, so devices, pipes and sockets count too. A missing path is `false`, not an error, and so is a directory: use `Directory.exists` for those.
- `func info = (string path, out Result<FileInfo, FileError>)` — The size, modified time, kind and mode of what is at `path`. A symlink is followed: use `link_info` for the link itself. `.ok(info)`, or `.fail(FileError)`.
- `func link_info = (string path, out Result<FileInfo, FileError>)` — Like `info`, but for a symlink describes the link rather than what it points to.
- `func copy = (string from, string to, out Result<bool, FileError>)` — Copy the file at `from` to `to`, with its mode, replacing the contents of any file already there. `.ok(true)`, or `.fail(FileError)`: when it fails part way, what was written so far is left at `to`. Copying a directory, or a file onto itself, fails with `other`.
- `func delete = (string path, out Result<bool, FileError>)` — Delete the file at `path`. `.ok(true)`, or `.fail(FileError)`.
- `func rename = (string from, string to, out Result<bool, FileError>)` — Rename (move) the file at `from` to `to`, replacing any file already at `to`. Within one filesystem the replacement is atomic, which makes this the way to update a file safely: write the new contents to a temporary name, then rename it over the real one, and readers see the old file or the new one, never part of a write. `.ok(true)`, or `.fail(FileError)` (`not_found` when `from` doesn't exist; moving across filesystems fails with `other`).
- `func set_mode = (string path, int mode, out Result<bool, FileError>)` — Set who may read, write and run the file or directory at `path`, as Unix mode bits (`chmod`). `.ok(true)`, or `.fail(FileError)`.
- `func read_all = (string path, out Result<string, FileError>)` — Read the whole file at `path` in one call (open, read, close). `.ok(text)`, or `.fail(FileError)`.
- `func write_all = (string path, string data, out Result<bool, FileError>)` — Write `data` to the file at `path` in one call, replacing anything already there. `.ok(true)`, or `.fail(FileError)`.
- `func append_all = (string path, string data, out Result<bool, FileError>)` — Write `data` at the end of the file at `path` in one call, creating the file if it doesn't exist. `.ok(true)`, or `.fail(FileError)`.
