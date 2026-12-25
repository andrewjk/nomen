# DateTime

## `struct DateTime: Equatable, Hashable, Stringable`

A date and time: a moment, to the nanosecond, with the offset from UTC it is read in. The
offset is zero (UTC) unless you ask for another one. The calendar is today's (Gregorian)
for all years, past ones too.

```
const now = DateTime.now()                       // UTC
const launch = DateTime.from_parts(2026, 12, 25, hour = 9) ?? now
Console.write_line("\{launch} is a \{launch.weekday()}")
const wait = launch - now                        // a Duration
const reminder = launch.add_days(-1) + Duration.hours(3)
const next = launch.add_months(1)
```

Two are equal, and compare, by their moment alone: 09:00 at +02:00 is 07:00 in UTC.

**Members:**

- `func #init = (ref self)` — The Unix epoch: the start of 1970, in UTC.
- `func now = (out DateTime)` — This moment, in UTC.
- `func now_local = (out DateTime)` — This moment, in the computer's local time.
- `func from_unix = (int seconds, out DateTime)` — The moment `seconds` after the Unix epoch, or before it when negative, in UTC.
- `func from_unix_ms = (int ms, out DateTime)` — The moment `ms` milliseconds after the Unix epoch, in UTC.
- `func from_unix_ns = (int ns, out DateTime)` — The moment `ns` nanoseconds after the Unix epoch, in UTC.
- `func from_parts = (int year, int month, int day, int hour = 0, int minute = 0, int second = 0, int nanosecond = 0, out DateTime?)` — The date and time with these parts, in UTC, or null when there is no such time: 30 February, a month 13, an hour 24. The year is 0 to 9999, and the month 1 to 12.
- `func from_local_parts = (int year, int month, int day, int hour = 0, int minute = 0, int second = 0, int nanosecond = 0, out DateTime?)` — Like `from_parts`, for a time on the computer's local clock. When the clocks go back and show it twice, it is the first of the two. When they go forward and skip it, it is as much later as they skip: 02:30 becomes 03:30.
- `func is_leap_year = (int year, out bool)` — Whether `year` has a 29 February.
- `func days_in_month = (int year, int month, out int)` — How many days `month` (1 to 12) of `year` has; 0 for any other month.
- `func to_unix = (self, out int)` — The whole seconds since the Unix epoch, rounded down; negative before it.
- `func to_unix_ms = (self, out int)` — The whole milliseconds since the Unix epoch, rounded down.
- `func to_unix_ns = (self, out int)` — The nanoseconds since the Unix epoch. They fit in an `int` from 1677 to 2262; outside those years the result wraps.
- `func year = (self, out int)` — The year.
- `func month = (self, out int)` — The month, 1 to 12.
- `func day = (self, out int)` — The day of the month, 1 to 31.
- `func hour = (self, out int)` — The hour, 0 to 23.
- `func minute = (self, out int)` — The minute, 0 to 59.
- `func second = (self, out int)` — The second, 0 to 59.
- `func nanosecond = (self, out int)` — The nanoseconds past the second, 0 to 999999999.
- `func weekday = (self, out Weekday)` — The day of the week.
- `func day_of_year = (self, out int)` — The day of the year: 1 for 1 January, to 365, or 366 in a leap year.
- `func offset = (self, out Duration)` — How far ahead of UTC it is read; negative when behind.
- `func to_utc = (self, out DateTime)` — The same moment in UTC.
- `func to_local = (self, out DateTime)` — The same moment in the computer's local time, at the offset in force then, daylight saving included. The offset is fixed from there on: after moving the result to another date, call `to_local` again to have that date's.
- `func to_offset = (self, Duration offset, out DateTime)` — The same moment read `offset` ahead of UTC, in whole seconds: `to_offset(Duration.hours(-5))`.
- `func start_of_day = (self, out DateTime)` — Midnight at the start of the same day.
- `func add_days = (self, int n, out DateTime)` — The same time `n` days later, or earlier when negative.
- `func add_months = (self, int n, out DateTime)` — The same day and time `n` months later, or earlier when negative. When that month is too short, it is the month's last day: a month after 31 January is 28 February, or 29.
- `func add_years = (self, int n, out DateTime)` — The same day and time `n` years later, or earlier when negative. 29 February becomes 28 February in a year without one.
- `func #op_add = (self, Duration by, out DateTime)` — The moment `by` later, at the same offset.
- `func #op_sub = (self, Duration by, out DateTime)` — The moment `by` earlier, at the same offset.
- `func #op_sub = (self, DateTime other, out Duration)` — The time from `other` to this: negative when `other` is later. Past the 292 years a `Duration` holds, it is the longest one.
- `func #op_eq = (self, DateTime other, out bool)` — Whether both are the same moment, whatever their offsets.
- `func #op_cmp = (self, DateTime other, out int)` — Orders earlier moments first.
- `func hash = (self, out uint)` — A hash of the moment, so it can be a `Map` key or `Set` element.
- `func to_string = (self, mv out string)` — It in RFC 3339 (ISO 8601): `2026-12-25T09:30:00Z`, or `2026-12-25T09:30:00.5+02:00` with a fraction and an offset. The fraction has only the digits it needs. `parse_or_null` reads it back.
- `func format = (self, string pattern, mv out string)` — It as text in the form of `pattern`, as in C#: `format("dddd d MMMM yyyy, h:mm tt")` gives `Friday 25 December 2026, 9:30 AM`.
- `func parse_or_null = (string text, out DateTime?)` — Read all of `text` as an RFC 3339 (ISO 8601) date and time, or null when it isn't one or there is no such time. `2026-12-25T09:30:00Z` can also have a fraction, an offset such as `+02:00`, a space for the `T`, or no seconds. Without an offset it is in UTC, and a date alone is its midnight.
- `func parse_or_null = (string text, string pattern, out DateTime?)` — Read all of `text` in the form of `pattern` (see `format`), or null when it doesn't match, there is no such time, or the weekday is wrong. A part the pattern leaves out is that of the start of 1970 in UTC. `yy` is 1969 to 2068, a single letter takes one digit or two, and names match in capitals or not.
