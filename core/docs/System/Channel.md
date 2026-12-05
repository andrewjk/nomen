# Channel

## `class Channel<T>`

A typed, thread-safe, blocking FIFO queue for passing values between tasks. `T` is a
number type, `bool`, `char`, an enum, `string` or a struct (a `mv` struct
moves in with `send(mv value)`; an enum, even a `mv enum`, is copied in).
`Channel<T>()` is unbounded; `Channel<T>(capacity)` holds at most `capacity`
messages, and `send` waits while it is full.

**Members:**

- `send(T value)` (a string or struct is copied in — the sender keeps its own; waits while a bounded channel is full; aborts on a closed channel)
- `receive() -> T ! ChannelError` (waits for a message; the caller owns the value; `.closed` once closed and drained, `.cancelled` if the waiting task is cancelled)
- `receive_for(int ms) -> T ! ChannelTimeoutError` (like `receive`, but `.timeout` if no message arrives within `ms` milliseconds; a negative `ms` checks once without waiting)
- `close()` (no more messages: queued ones still arrive, then `.closed`; wakes every waiter)
- `add_to(ChannelSet set) -> int` (watch this channel from `set`; returns its index there)
- `for v of ch { ... }` receives until the channel is closed
