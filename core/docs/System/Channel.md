# Channel

## `class Channel<T>`

A typed, thread-safe, blocking FIFO queue for passing values between tasks. `T` is a
number type, `bool`, `char`, an enum, `string` or a struct (a `mv` struct
moves in with `send(mv value)`; an enum, even a `mv enum`, is copied in).

**Members:**

- `send(T value)` (a string or struct is copied in — the sender keeps its own)
- `receive() -> T` (waits for a message; the caller owns the value)
