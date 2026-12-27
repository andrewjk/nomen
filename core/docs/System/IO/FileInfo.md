# FileInfo

## `struct FileInfo`

What the file system says about a file, directory or symlink: from `File.info`, or
`File.link_info` to look at a symlink itself.

```
match File.info("notes.txt") {
    case .ok(info) -> Console.write_line("\{info.size} bytes")
    case .fail(e) -> Console.write_line("no notes")
}
```

**Members:**

- `var int size: size >= 0 = 0` — The file's length in bytes. For anything but a file, it depends on the platform.
- `var modified = DateTime()` — When the contents last changed, in UTC.
- `var mode = 0` — Who may read, write and run it, as Unix mode bits: what `File.set_mode` takes, such as `0o644`.
- `func is_file = (self, out bool)` — Whether it is an ordinary file: not a directory, symlink, device, pipe or socket.
- `func is_directory = (self, out bool)` — Whether it is a directory.
- `func is_symlink = (self, out bool)` — Whether it is a symlink. Only `File.link_info` reports one: `File.info` follows it.
