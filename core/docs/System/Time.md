# Time

## `struct Time`

Wall-clock time as a plain number, and sleeping.

All members are static — no instance is constructed. The wall clock jumps when the
computer's clock is set, so use `Instant` to time something, and `DateTime` for dates.

```
const stamp = Time.now_ms()
Time.sleep(Duration.milliseconds(50))
```

**Members:**

- `func now_ms = (out uint64)` — Wall-clock milliseconds since the Unix epoch.
- `func now_ns = (out uint64)` — Wall-clock nanoseconds since the Unix epoch.
- `func now_unix = (out uint64)` — Wall-clock seconds since the Unix epoch.
- `func sleep = (Duration length)` — Pause the calling task for `length`, rounded up to a whole millisecond; zero or less doesn't pause. Inside a coroutine it parks, so its worker runs other coroutines meanwhile. A cancelled task stops sleeping early.
- `func sleep_ms = (uint64 ms)` — Pause the calling task for `ms` milliseconds. Inside a coroutine it parks, so its worker runs other coroutines meanwhile. A cancelled task stops sleeping early.
