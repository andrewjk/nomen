# Env

## `struct Env`

This program's environment variables. `get` reads one (null when it isn't set), `set`
and `remove` change them for this program and the child processes it starts afterwards.
To change only one child's environment, use `Process.set_env` instead.

```
const home = Env.get("HOME") ?? "/"
Env.set("APP_MODE", "test")
Env.remove("DEBUG")
```

The environment is shared by every thread: change it before starting threads, not while
they might be reading it.

**Members:**

- `func get = (string name, out string?)` — The value of the environment variable `name`, or null when it isn't set (an empty value is "", not null).
- `func has = (string name, out bool)` — Whether the environment variable `name` is set (even to "").
- `func set = (string name, string value, out bool)` — Set the environment variable `name` to `value`, replacing any value it had. Returns false when `name` is empty or contains `=` (which the environment can't hold).
- `func remove = (string name, out bool)` — Remove the environment variable `name` (doing nothing when it isn't set). Returns false when `name` is empty or contains `=`.
- `func erase = (string name, out bool)` — Remove the environment variable `name` and blank its value in this program's memory. Other programs of the same user can read the environment a program was started with, so use this for a secret passed that way, right after reading it. Returns whether it was set.
