# FileLock

## `mv struct FileLock`

A lock on a file or directory that keeps other programs out of the same work.

Only one `FileLock` can hold a path at a time, across all the programs on the machine. It
is released by `release`, when the `FileLock` goes out of scope, and when the program ends,
however it ends. The lock is advisory: it stops other programs that take it too, and
doesn't stop anyone from reading or writing the file.

```
var lock = FileLock()
match lock.try_take("data") {
    case .ok(taken) {
        if !taken {
            Console.write_line("already running")
        }
    }
    case .fail(e) -> Console.write_line("can't open data")
}
```

**Members:**

- `func try_take = (ref self {}, string path, out Result<bool, FileError>)` — Try to take the lock on the file or directory at `path`, which must exist, without waiting. `.ok(true)` when this `FileLock` now holds it, `.ok(false)` when something else does, `.fail(FileError)` when the path can't be opened. A lock this `FileLock` already held is released first.
- `func is_held = (self, out bool)` — Whether this `FileLock` holds a lock.
- `func release = (ref self {})` — Let the lock go now rather than at the end of the scope. Does nothing when none is held.
