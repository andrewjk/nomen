# Duration

## `struct Duration: Equatable, Hashable, Stringable`

A length of time, to the nanosecond. It can be negative, and reaches about 292 years each
way; arithmetic past that wraps, like an `int`.

```
const timeout = Duration.minutes(1) + Duration.seconds(30)
Console.write_line("\{timeout}")          // 1m30s
const half = timeout / 2
const long = timeout > Duration.minutes(1)
Time.sleep(Duration.milliseconds(50))
```

**Members:**

- `func #init = (ref self)` — No time at all.
- `func days = (int n, out Duration)` — `n` days of exactly 24 hours.
- `func hours = (int n, out Duration)` — `n` hours.
- `func minutes = (int n, out Duration)` — `n` minutes.
- `func seconds = (int n, out Duration)` — `n` seconds.
- `func milliseconds = (int n, out Duration)` — `n` milliseconds.
- `func microseconds = (int n, out Duration)` — `n` microseconds.
- `func nanoseconds = (int n, out Duration)` — `n` nanoseconds.
- `func from_seconds = (float n, out Duration)` — `n` seconds, with a fraction: `Duration.from_seconds(1.5)`. Rounded to the nearest nanosecond.
- `func to_days = (self, out int)` — The whole days (of 24 hours) in it, dropping the rest, as every whole-unit reader does: -36 hours is -1 day.
- `func to_hours = (self, out int)` — The whole hours in it: 90 minutes is 1.
- `func to_minutes = (self, out int)` — The whole minutes in it.
- `func to_seconds = (self, out int)` — The whole seconds in it.
- `func to_milliseconds = (self, out int)` — The whole milliseconds in it.
- `func to_microseconds = (self, out int)` — The whole microseconds in it.
- `func to_nanoseconds = (self, out int)` — All of it in nanoseconds.
- `func to_seconds_float = (self, out float)` — All of it in seconds, with the fraction.
- `func abs = (self, out Duration)` — Its length without the sign.
- `func round_to = (self, Duration unit, out Duration)` — It rounded to the nearest multiple of `unit`, a half away from zero: `elapsed.round_to(Duration.milliseconds(1))`. A `unit` of zero or less changes nothing.
- `func #op_add = (self, Duration other, out Duration)` — `a + b`.
- `func #op_sub = (self, Duration other, out Duration)` — `a - b`.
- `func #op_mul = (self, int n, out Duration)` — `a * n`.
- `func #op_div = (self, int n: n != 0, out Duration)` — `a / n`, dropping what is left under a nanosecond.
- `func #op_cmp = (self, Duration other, out int)` — Orders by length: a negative duration comes before zero.
- `func to_string = (self, mv out string)` — Hours, minutes and seconds, such as `1h2m3.5s`, leaving out the units above the first that counts. Under a second it is a single unit: `1.5ms`, `20us`, `7ns`. Zero is `0s`.
