# ChildProcess

## `mv struct ChildProcess`

A running child process with pipes to its stdin, stdout and stderr, returned by
`Process.spawn`.

Write to its stdin with `write`, signal end of input with `close_stdin`, read its output
with `read_stdout` / `read_stderr` (or all at once with `wait_output`), and collect its
exit code with `wait`. `kill` stops it.

```
var child = Process("sort").spawn() !! return
var _ = child.write("pear\napple\n")
match child.wait_output() {
    case .ok(res) -> Console.write(res.stdout)   // apple, pear
    case .fail(e) -> Console.write_line("sort failed")
}
```

Inside a `Coroutine`, writes, reads and waits park the coroutine instead of blocking its
worker; on a thread they block. A cancelled task's wait fails with `cancelled` and leaves
the child running. `wait` alone doesn't drain the pipes, so a child
that writes more than a pipe holds (about 64 KB) would never finish: read its output
first, or use `wait_output`, which reads both streams while it waits.

A `ChildProcess` owns its pipes; they are closed when it goes out of scope. Dropping it
doesn't stop the child.

**Members:**

- `var pid = -1` — The child's process id.
- `func write = (ref self, view string data, out ! ProcessError)` — Write `data` to the child's stdin. Fails with `closed` once stdin is closed or the child has stopped reading.
- `func close_stdin = (ref self)` — Close the child's stdin, so it sees the end of its input. Does nothing if stdin is already closed.
- `func read_stdout = (ref self, out string ! ProcessError)` — Read the next chunk the child wrote to stdout (up to 64 KB), waiting until some arrives. "" means the child closed its stdout (usually because it exited).
- `func read_stderr = (ref self, out string ! ProcessError)` — Read the next chunk the child wrote to stderr (up to 64 KB), waiting until some arrives. "" means the child closed its stderr (usually because it exited).
- `func wait = (ref self, out int ! ProcessError)` — Close stdin and wait for the child to exit, returning its exit code (128 + the signal number when a signal ended it). Waiting again returns the same code.
- `func is_running = (ref self, out bool)` — Whether the child is still running. Doesn't block; once it reports `false`, `wait` returns the exit code without waiting.
- `func wait_output = (ref self, out ProcessOutput ! ProcessError)` — Close stdin, read everything the child writes to stdout and stderr until it exits, and return its output and exit code.
- `func kill = (ref self, out ! ProcessError)` — Stop the child immediately (SIGKILL). Fails with `not_running` if it was already waited on. Call `wait` afterwards to collect it; its exit code is then 137.
