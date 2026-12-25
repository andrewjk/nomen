# Path

## `struct Path`

Take file paths apart and put them together.

All members are static, and work on the text alone: they never look at the disk, so a
path needn't exist. The separator is `/`. A trailing `/` doesn't count as part of a
path, so `"src/lib/"` is treated like `"src/lib"`.

```
const path = Path.join("src/lib", "main.nm")   // "src/lib/main.nm"
Console.write_line(Path.parent(path))          // "src/lib"
Console.write_line(Path.file_name(path))       // "main.nm"
Console.write_line(Path.stem(path))            // "main"
Console.write_line(Path.extension(path))       // ".nm"
```

**Members:**

- `func join = (string folder, string name, out string)` — `folder` and `name` with one `/` between them. When either is empty, the other alone. A `name` that starts with `/` still goes under `folder`: `Path.join("site", "/a.css")` is `"site/a.css"`. `.` and `..` are kept: see `normalize`.
- `func parent = (string path, out string)` — The folder that holds `path`: everything before its last part. `"."` when the path is a single name, and `"/"` for a name in the root folder or the root itself.
- `func file_name = (string path, out string)` — The last part of `path`, or `""` when it has none (`"/"` and `""`).
- `func stem = (string path, out string)` — The file name without its extension: `"b.tar"` for `"a/b.tar.gz"`.
- `func extension = (string path, out string)` — The file name's extension, from its last dot and including it: `".gz"` for `"a/b.tar.gz"`. `""` when there is none, as in `"Makefile"` and `".gitignore"` (a dot at the start of a name marks a hidden file).
- `func is_absolute = (string path, out bool)` — Whether `path` starts from the root folder (`/`) rather than the working directory.
- `func normalize = (string path, out string)` — The shortest path that means the same: without `.` parts, repeated or trailing `/`s, or a `..` that follows a folder name. An empty result is `"."`.
