# Channel

## `class Channel<T>`

A typed, thread-safe, blocking FIFO queue for passing values between tasks. `T` is an
integer type, `bool`, `char`, a payload-less enum or `string`.

**Members:**

- `send(T value)` (a string is copied in — the sender keeps its own)
- `receive() -> T` (waits for a message; the caller owns the value)
