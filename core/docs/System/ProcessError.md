# ProcessError

## `error ProcessError`

Why starting or talking to a child process failed.

```
match Process.run("no-such-tool", []) {
    case .ok(res) -> Console.write_line(res.stdout)
    case .fail(e) {
        match e {
            case .not_found -> Console.write_line("not installed")
            case _ -> Console.write_line("could not run it")
        }
    }
}
```

`not_found` — no program by that name was found on `PATH` (or at the given path).
`access_denied` — the program exists but can't be executed. `invalid_directory` — the
working directory set with `cwd` doesn't exist. `closed` — a write or read on a pipe that
was already closed (the child exited, or `close_stdin` was called). `not_running` — the
child has already been waited on or killed. `unsupported` — the target can't start
processes (the JS backend in a browser). `cancelled` — the task waiting on the child was
cancelled. `other(code)` — any other OS error, with its
errno.

**Members:**

- `case not_found` — No program with that name was found on `PATH`, or no file exists at the given path.
- `case access_denied` — The program exists but permission to execute it was denied.
- `case invalid_directory` — The working directory set with `cwd` doesn't exist.
- `case closed` — The pipe is closed: the child exited, or its stdin was already closed.
- `case not_running` — The child has already been waited on or killed.
- `case unsupported` — This target can't start processes (the JS backend running in a browser).
- `case cancelled` — The task waiting on the child was cancelled. A child started by `output` or `status` is killed and reaped first; one from `spawn` keeps running.
- `case other(int code)` — Any other failure, carrying the OS error number.
