# Process

## `mv struct Process`

A command to run as a child process: the program, its arguments, and optionally a
working directory and environment changes.

The quick form runs a program, waits for it, and captures its output:

```
match Process.run("git", ["status", "--short"]) {
    case .ok(res) -> Console.write(res.stdout)
    case .fail(e) -> Console.write_line("could not run git")
}
```

Arguments are passed to the program as a list, exactly as given — no shell sees them, so
spaces, quotes and `;` in an argument are just characters and nothing can be injected.
The program is looked up on `PATH` unless it contains a `/`. When you do want a shell
(pipes, globs, redirection), say so with `Process.shell`.

Build a `Process` to set more options, then start it with `output` (wait and capture),
`status` (wait, sharing this program's terminal) or `spawn` (a `ChildProcess` you can
write to and read from while it runs):

```
var p = Process("ls", ["-l"])
p.cwd = "/tmp"
p.set_env("LC_ALL", "C")
const listing = p.output() !! ProcessOutput()
```

Inside a `Coroutine` every wait parks the coroutine rather than blocking its worker, so
many tasks can each run a child at once. If the task is cancelled, `output` and `status`
kill the child and fail with `cancelled`.

Failures to start come back as a `ProcessError` (`not_found`, `access_denied`,
`invalid_directory`, …); a program that starts and then fails is a success with a
non-zero `exit_code`.

**Members:**

- `mv program = ""` — The program to run: a name looked up on `PATH`, or a path containing `/`.
- `mv args = List<string>()` — The arguments passed to the program (not including the program itself).
- `mv cwd = ""` — The directory the child starts in; "" (the default) uses this program's current directory.
- `func #init = (ref self, mv string program, Array<string> args)` — A command running `program` with `args` (add more with `arg`).
- `func #init = (ref self, mv string program)` — A command running `program` with no arguments (add some with `arg`).
- `func arg = (ref self, mv string value)` — Add one argument to the end of the list.
- `func set_env = (ref self, string name, string value)` — Set the environment variable `name` to `value` for the child. Its other variables are inherited from this program unless `clear_env` was called.
- `func remove_env = (ref self, mv string name)` — Remove the environment variable `name` from the child's environment.
- `func clear_env = (ref self)` — Start the child with an empty environment: only variables set with `set_env` (after or before this call) are passed.
- `func spawn = (self, out ChildProcess ! ProcessError)` — Start the child with its stdin, stdout and stderr connected to pipes, and return it while it runs.
- `func spawn_pty = (self, int cols, int rows, out PtyChild ! ProcessError)` — Start the child on a new pseudo-terminal sized `cols` × `rows`, and return it while it runs. The pty is the child's stdin, stdout, stderr and controlling terminal, so interactive programs (shells, editors) behave as they would in a terminal window. Set `TERM` with `set_env` to say which terminal you emulate.
- `func output = (self, out ProcessOutput ! ProcessError)` — Run the child to completion and capture its stdout and stderr. Its stdin is empty.
- `func output = (self, view string input, out ProcessOutput ! ProcessError)` — Run the child to completion with `input` as its stdin, capturing its stdout and stderr.
- `func status = (self, out int ! ProcessError)` — Run the child to completion sharing this program's stdin, stdout and stderr, and return its exit code.
- `func exit = (int code)` — End this program now with exit status `code` (0 to 255; 0 means success). Text already written with `Console.write` is flushed, but open values are not cleaned up, so close a file or restore the terminal (`Console.set_raw(false)`) first.
- `func id = (out int)` — This program's process id.
- `func parent_id = (out int)` — The process id of this program's parent. When the parent exits first the program is re-parented (to 1, or a subreaper), so a changed value means the parent has gone.
- `func run = (string program, Array<string> args, out ProcessOutput ! ProcessError)` — Run `program` with `args`, wait for it to finish, and capture its output. Shorthand for `Process(program, args).output()`.
- `func shell = (string command, out ProcessOutput ! ProcessError)` — Run `command` through the system shell (`/bin/sh -c`), wait for it, and capture its output. Use this only when you need shell features such as pipes or globs, and never with untrusted text in `command`: the shell interprets all of it. `run` passes arguments safely.
