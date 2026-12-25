# Logger

## `mv struct Logger: Copyable`

Writes what a program is doing, one line at a time, with the time, how much it matters
and any named values.

```
var log = Logger()
log.info("listening", ["port", "8080"])
// 2026-12-25T09:30:00.125Z INFO listening port=8080
const request = log.with(["id", "7f3a"])       // these go on every line it writes
request.warning("slow reply", ["took", "\{Duration.milliseconds(1500)}"])
log.level = LogLevel.debug                      // debug lines too
log.json = true                                 // a JSON object for each line
log.path = "server.log"                         // to a file, not standard error
```

Lines go to standard error, so they don't mix with what the program prints. A line break
in a message or value is written as `\n`, so one call always writes one line.

**Members:**

- `var level = LogLevel.info` — The least that is written: `info` unless you change it.
- `var json = false` — Whether each line is a JSON object, with `time`, `level` and `message` and then the named values, all as text.
- `mv path = ""` — The file lines are added to, or "" (the default) for standard error. It is opened for each line, so it can be moved or cleared while the program runs. A line that can't be added goes to standard error.
- `func #init = (ref self)` — A logger that writes `info` and above to standard error.
- `func debug = (self, string message, ...[string, string] pairs)` — Write `message` with the `[name, value]` pairs, if `debug` lines are wanted.
- `func info = (self, string message, ...[string, string] pairs)` — Write `message` with the `[name, value]` pairs, if `info` lines are wanted.
- `func warning = (self, string message, ...[string, string] pairs)` — Write `message` with the `[name, value]` pairs, if `warning` lines are wanted.
- `func error = (self, string message, ...[string, string] pairs)` — Write `message` with the `[name, value]` pairs, unless the level is `off`.
- `func writes = (self, LogLevel level, out bool)` — Whether a line at `level` would be written: ask first when a line takes work to put together.
- `func with = (self, ...[string, string] pairs, out Logger)` — A logger like this one that also puts these `[name, value]` pairs on every line.
- `func copy = (self, out Logger)` — A logger of its own with the same settings and named values.
