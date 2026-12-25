# Instant

## `struct Instant: Equatable, Hashable`

A moment on the monotonic clock, for measuring how long something takes. Changes to the
computer's clock don't affect it, and it never goes backwards. It says nothing about the
date (see `DateTime`), and means nothing to another program or after a restart. Time the
computer spends asleep doesn't count.

```
const started = Instant.now()
work()
Console.write_line("took \{started.elapsed()}")

const deadline = Instant.now() + Duration.seconds(5)
while Instant.now() < deadline {
    Time.sleep(Duration.milliseconds(100))
}
```

**Members:**

- `func #init = (ref self)` — The clock's own zero, before any `now`.
- `func now = (out Instant)` — This moment.
- `func elapsed = (self, out Duration)` — How long ago this was.
- `func #op_sub = (self, Instant other, out Duration)` — The time from `other` to this: negative when `other` is later.
- `func #op_sub = (self, Duration by, out Instant)` — The moment `by` before this.
- `func #op_add = (self, Duration by, out Instant)` — The moment `by` after this.
- `func #op_cmp = (self, Instant other, out int)` — Orders earlier moments first.
