# PtyChild

## `mv struct PtyChild`

A child process running on a pseudo-terminal, returned by `Process.spawn_pty`.

The child sees a real terminal: its stdin, stdout and stderr are the pty, which is also
its controlling terminal, so shells get job control and full-screen programs work. This
end talks to it like a terminal emulator does: `write` sends keystrokes, `read` returns
what the child drew (text and escape sequences, as raw bytes), and `resize` tells it the
window changed size.

```
var p = Process("/bin/sh", ["-i"])
p.set_env("TERM", "xterm-256color")
var shell = p.spawn_pty(80, 24) !! return
var _ = shell.write("echo hi\r")
const output = shell.read_wait() !! ""
```

`read` never waits: it returns what has arrived, or "" when nothing has, so a frame loop
can poll it. `read_wait` waits for output (parking a `Coroutine`, blocking a thread).
Both fail with `closed` once the child and everything it started have closed the
terminal and all output has been read. A chunk can end partway through a UTF-8
character; the next chunk continues it.

Dropping a `PtyChild` closes the terminal, which hangs up the child (SIGHUP).

**Members:**

- `var pid = -1` — The child's process id.
- `func master_fd = (self, out int)` — The parent's end of the pty as a file descriptor (-1 once closed), for watching it for readiness. Reading or writing it directly bypasses this handle.
- `func read = (ref self, out string ! ProcessError)` — What the child has written since the last read (up to 64 KB), without waiting: "" when nothing has arrived. Fails with `closed` at the end of its output.
- `func read_wait = (ref self, out string ! ProcessError)` — The next output from the child (up to 64 KB), waiting until some arrives. Fails with `closed` at the end of its output.
- `func write = (ref self, view string data, out ! ProcessError)` — Send `data` to the child as if typed (Return is "\r"). Waits while the pty's input buffer is full.
- `func resize = (ref self, int cols, int rows)` — Tell the child the terminal is now `cols` × `rows` (it gets SIGWINCH).
- `func is_running = (ref self, out bool)` — Whether the child is still running. Doesn't block; once it reports `false`, `wait` returns the exit code without waiting.
- `func wait = (ref self, out int ! ProcessError)` — Wait for the child to exit and return its exit code (128 + the signal number when a signal ended it). Waiting again returns the same code. The terminal stays open, so output still buffered in it can be read afterwards.
- `func kill = (ref self, out ! ProcessError)` — Stop the child immediately (SIGKILL). Fails with `not_running` if it was already waited on. Call `wait` afterwards to collect it; its exit code is then 137.
- `func close = (ref self)` — Close the terminal, which hangs up the child (SIGHUP). Reads and writes then fail with `closed`; `wait` still collects the child.
