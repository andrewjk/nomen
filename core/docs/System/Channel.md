# Channel

## `class Channel<T>`

A typed, thread-safe, blocking FIFO queue for passing values between tasks. `T` is a
number type, `bool`, `char`, a payload-less enum, `string` or a non-`mv` struct.

**Members:**

- `send(T value)` (a string or struct is copied in — the sender keeps its own)
- `receive() -> T` (waits for a message; the caller owns the value)
