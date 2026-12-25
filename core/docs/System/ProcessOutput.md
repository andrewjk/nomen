# ProcessOutput

## `mv struct ProcessOutput`

What a finished child process left behind: its exit code and everything it wrote to
stdout and stderr.

```
const res = Process.run("git", ["status", "--short"]) !! ProcessOutput()
if res.success() {
    Console.write(res.stdout)
} else {
    Console.write_line("git failed (\{res.exit_code}): \{res.stderr}")
}
```

`exit_code` is the code the program exited with; when a signal ended it, the code is
128 plus the signal number (the shell convention — 137 for `kill`).

**Members:**

- `var exit_code = 0` — The exit code: 0 for success, or 128 + the signal number when a signal ended it.
- `mv stdout = ""` — Everything the child wrote to its stdout.
- `mv stderr = ""` — Everything the child wrote to its stderr.
- `func success = (self, out bool)` — Whether the child exited with code 0.
